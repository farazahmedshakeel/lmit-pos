// SQLite-backed stand-ins for Durable Object storage and D1, used by the
// integration tests. The real worker/DO code runs unchanged on top of these.
import { DatabaseSync } from 'node:sqlite';

const plain = (row) => (row ? { ...row } : row);

function isSelectLike(sql) {
  const s = sql.trim();
  return /^(SELECT|PRAGMA|WITH|EXPLAIN|VALUES)\b/i.test(s) || /\bRETURNING\b\s/i.test(s);
}

function totalChanges(db) {
  try { return Number(db.prepare('SELECT total_changes() AS n').get().n); } catch { return 0; }
}

// Durable Object SQL API: exec(query, ...params) -> cursor with toArray(),
// rowsRead and rowsWritten. The node:sqlite driver cannot expose workerd's
// real cursor counters, so the shim reports the closest equivalent: rows
// returned for reads, rows changed (total_changes delta) for writes. Real
// cursor counters are measured under `wrangler dev` (see dev-tools/measure.mjs).
export class SqlExec {
  constructor(db) {
    this.db = db;
    this.stats = { statements: 0, reads: 0, writes: 0, rows_read: 0, rows_written: 0, log: [] };
  }
  exec(query, ...params) {
    const sql = String(query);
    let rows = [];
    let reads = 0;
    let writes = 0;
    const trimmed = sql.trim();
    const select = isSelectLike(trimmed);
    const before = select ? 0 : totalChanges(this.db);
    if (!select && params.length === 0) {
      // Possibly several DDL statements (schema, triggers). exec() runs them all.
      this.db.exec(sql);
      rows = [];
      writes = totalChanges(this.db) - before;
    } else if (select) {
      const stmt = this.db.prepare(trimmed.replace(/;\s*$/, ''));
      rows = stmt.all(...params).map(plain);
      reads = rows.length;
    } else {
      const info = this.db.prepare(trimmed.replace(/;\s*$/, '')).run(...params);
      rows = [];
      writes = Number(info.changes || 0);
    }
    this.stats.statements += 1;
    this.stats.rows_read += reads;
    this.stats.rows_written += writes;
    if (select) this.stats.reads += 1; else this.stats.writes += 1;
    if (this.stats.log.length < 5000) this.stats.log.push({ sql: trimmed.slice(0, 200), params, reads, writes });
    return { toArray: () => rows, rowsRead: reads, rowsWritten: writes };
  }
}

export class TestDOState {
  constructor(db) {
    this.db = db;
    this.sqlExec = new SqlExec(db);
    this.pending = [];
    this.errors = [];
    this._sp = 0;
    this.storage = {
      sql: this.sqlExec,
      transactionSync: (fn) => {
        const name = `sp${++this._sp}`;
        db.exec(`SAVEPOINT ${name}`);
        try {
          const out = fn();
          db.exec(`RELEASE ${name}`);
          return out;
        } catch (error) {
          try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch { /* ignore */ }
          throw error;
        }
      },
    };
  }
  blockConcurrencyWhile(fn) { return fn(); }
  waitUntil(promise) {
    const p = Promise.resolve(promise).catch((error) => { this.errors.push(error); });
    this.pending.push(p);
    return p;
  }
  async settle() {
    for (let i = 0; i < 100; i++) {
      if (!this.pending.length) return;
      const list = this.pending.splice(0);
      await Promise.allSettled(list);
    }
  }
}

function runD1Select(db, sql, params) {
  return db.prepare(sql.trim().replace(/;\s*$/, '')).all(...params).map(plain);
}

function runD1Write(db, sql, params) {
  return db.prepare(sql.trim().replace(/;\s*$/, '')).run(...params);
}

// D1 binding over node:sqlite. Tracks statement counts, rows returned and rows
// changed, and can be told to fail matching statements to test retries.
export function createD1(db) {
  const stats = { queries: 0, batches: 0, rows_read: 0, rows_written: 0, log: [] };
  const failures = [];
  const d1 = {
    stats,
    db,
    failNext(count, match) {
      failures.push({ count, match: match instanceof RegExp ? match : new RegExp(String(match || '.')), always: false });
    },
    failAlways(match) {
      failures.push({ count: Infinity, match: match instanceof RegExp ? match : new RegExp(String(match || '.')), always: true });
    },
    clearFailures() { failures.length = 0; },
    prepare(sql) {
      const make = (params) => ({
        __sql: sql,
        __params: params,
        bind: (...next) => make(next),
        first: async () => {
          const out = executeSelect(sql, params);
          return out[0] ?? null;
        },
        all: async () => ({ results: executeSelect(sql, params), success: true, meta: { changes: 0 } }),
        run: async () => {
          if (isSelectLike(sql)) {
            const rows = executeSelect(sql, params);
            return { success: true, results: rows, meta: { changes: 0 } };
          }
          const changes = executeWrite(sql, params);
          return { success: true, meta: { changes, last_row_id: 0 } };
        },
      });
      return make([]);
    },
    async batch(list) {
      stats.batches += 1;
      const sp = `d1b${Math.floor(Math.random() * 1e9)}`;
      db.exec(`SAVEPOINT ${sp}`);
      const out = [];
      try {
        for (const stmt of list) {
          const sql = stmt.__sql;
          const params = stmt.__params || [];
          maybeFail(sql, params);
          if (isSelectLike(sql)) {
            out.push({ success: true, results: executeSelect(sql, params), meta: { changes: 0 } });
          } else {
            const info = runD1Write(db, sql, params);
            const changes = Number(info.changes || 0);
            stats.queries += 1;
            stats.rows_written += changes;
            stats.log.push({ sql: sql.slice(0, 200), params, writes: changes, inBatch: true });
            out.push({ success: true, meta: { changes, last_row_id: Number(info.lastInsertRowid || 0) } });
          }
        }
        db.exec(`RELEASE ${sp}`);
      } catch (error) {
        try { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); } catch { /* ignore */ }
        throw error;
      }
      return out;
    },
  };

  function maybeFail(sql, params) {
    for (const f of failures) {
      if (f.count > 0 && f.match.test(sql)) {
        f.count -= 1;
        throw new Error(`D1 simulated failure: ${sql.slice(0, 60)} [${String(params?.[0] ?? '')}]`);
      }
    }
  }
  function executeSelect(sql, params) {
    stats.queries += 1;
    maybeFail(sql, params);
    const rows = runD1Select(db, sql, params);
    stats.rows_read += rows.length;
    if (stats.log.length < 5000) stats.log.push({ sql: sql.slice(0, 200), params, reads: rows.length, writes: 0 });
    return rows;
  }
  function executeWrite(sql, params) {
    stats.queries += 1;
    maybeFail(sql, params);
    const info = runD1Write(db, sql, params);
    const changes = Number(info.changes || 0);
    stats.rows_written += changes;
    if (stats.log.length < 5000) stats.log.push({ sql: sql.slice(0, 200), params, reads: 0, writes: changes });
    return changes;
  }
  return d1;
}

export { DatabaseSync };
