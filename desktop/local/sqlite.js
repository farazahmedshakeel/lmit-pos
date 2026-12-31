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

// Split an SQL script into statements. Semicolons inside strings, quoted names
// or comments do not end a statement.
function splitStatements(text) {
  const out = [];
  let cur = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const nx = text[i + 1];
    if (lineComment) { cur += ch; if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { cur += ch; if (ch === '*' && nx === '/') { cur += nx; i++; blockComment = false; } continue; }
    if (quote) {
      cur += ch;
      if (ch === quote) { if (nx === quote) { cur += nx; i++; } else quote = ''; }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '-' && nx === '-') { lineComment = true; cur += ch; continue; }
    if (ch === '/' && nx === '*') { blockComment = true; cur += ch; cur += nx; i++; continue; }
    if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Remove string literals, quoted names and comments so SQL keywords are found
// only in real SQL. Text values like 'returning customer' are not keywords.
function stripSqlLiterals(sql) {
  let out = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const nx = sql[i + 1];
    if (lineComment) { if (ch === '\n') { lineComment = false; out += '\n'; } continue; }
    if (blockComment) { if (ch === '*' && nx === '/') { blockComment = false; out += ' '; i++; } continue; }
    if (quote) { if (ch === quote) { if (nx === quote) i++; else quote = ''; } continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; out += ' '; continue; }
    if (ch === '-' && nx === '-') { lineComment = true; i++; continue; }
    if (ch === '/' && nx === '*') { blockComment = true; i++; continue; }
    out += ch;
  }
  return out;
}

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
    const statements = splitStatements(text);
    if (!statements.length) return { toArray: () => [] };
    // Multi-statement schema or maintenance script: run it whole. Parameters
    // are not allowed there, so a query with values always stays one statement.
    if (statements.length > 1) {
      if (args.length > 0) throw new Error('Parameters cannot be used with multiple SQL statements.');
      db.exec(text);
      return { toArray: () => [] };
    }
    const one = statements[0];
    let stmt;
    try {
      stmt = db.prepare(one);
    } catch {
      db.exec(one);
      return { toArray: () => [] };
    }
    const clean = stripSqlLiterals(one);
    const firstMatch = /^\s*([A-Za-z_]+)/.exec(clean);
    const first = (firstMatch ? firstMatch[1] : '').toUpperCase();
    const returnsRows = ['SELECT', 'PRAGMA', 'WITH', 'EXPLAIN', 'VALUES'].includes(first) || /\bRETURNING\b/i.test(clean);
    if (returnsRows) {
      try {
        const rows = stmt.all(...args);
        return { toArray: () => rows };
      } catch (error) {
        // A statement such as WITH ... UPDATE can carry no RETURNING rows.
        if (/does not return data|no result/i.test(String(error?.message || ''))) {
          stmt.run(...args);
          return { toArray: () => [] };
        }
        throw error;
      }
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
