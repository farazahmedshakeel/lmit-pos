// Local SQLite adapter for the Windows edition.
// It gives the existing Worker business logic the same synchronous SQL surface
// it had on Durable Objects, but backed by a real local SQLite file.
import fs from 'node:fs';
import path from 'node:path';

const normalize = (value) => {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
};

export async function openSqlite(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db;
  let driver;
  try {
    const mod = await import('node:sqlite');
    db = new mod.DatabaseSync(file);
    driver = 'node:sqlite';
  } catch (error) {
    const mod = await import('better-sqlite3');
    const Database = mod.default || mod;
    db = new Database(file);
    driver = 'better-sqlite3';
  }
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec('PRAGMA foreign_keys=ON;');
  db.exec('PRAGMA synchronous=NORMAL;');

  let inTransaction = false;

  function exec(query, ...params) {
    const text = String(query ?? '');
    if (!text.trim()) return { toArray: () => [] };
    const args = params.map(normalize);
    // Multi-statement schema or maintenance script: run it whole.
    const trimmed = text.trim();
    const semi = trimmed.indexOf(';');
    if (semi >= 0 && semi < trimmed.length - 1) {
      db.exec(trimmed);
      return { toArray: () => [] };
    }
    let stmt;
    try {
      stmt = db.prepare(text);
    } catch {
      db.exec(text);
      return { toArray: () => [] };
    }
    const first = text.trim().split(/\s+/)[0].toUpperCase();
    const returnsRows = ['SELECT', 'PRAGMA', 'WITH', 'EXPLAIN', 'VALUES'].includes(first) || /\bRETURNING\b/i.test(text);
    if (returnsRows) {
      const rows = stmt.all(...args);
      return { toArray: () => rows };
    }
    try {
      stmt.run(...args);
    } catch (error) {
      // Some statements (for example PRAGMA assignments) return rows or no rows
      // depending on the SQLite build. Fall back to all() when run() rejects.
      if (/does not return data|no result/i.test(String(error?.message || ''))) {
        const rows = stmt.all(...args);
        return { toArray: () => rows };
      }
      throw error;
    }
    return { toArray: () => [] };
  }

  function transactionSync(fn) {
    if (inTransaction) return fn();
    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* rollback best effort */ }
      throw error;
    } finally {
      inTransaction = false;
    }
  }

  return {
    driver,
    file,
    exec,
    transactionSync,
    close() {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* best effort */ }
      try { db.close(); } catch { /* already closed */ }
    },
    backupTo(targetFile) {
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      const escaped = String(targetFile).replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      return targetFile;
    },
    integrityCheck() {
      const rows = db.prepare('PRAGMA integrity_check').all();
      const value = rows?.[0] ? Object.values(rows[0])[0] : 'unknown';
      return String(value).toLowerCase() === 'ok';
    },
  };
}
