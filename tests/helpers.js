import path from 'node:path';
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

// Test setup only: put an owner account in a local POS database before the
// local server starts. The app itself cannot create accounts; only the platform
// admin can create them, and the Windows app copies an existing online account.
export async function seedLocalAccount(dataDir, { email = 'owner@store.local', password = 'secret123' } = {}) {
  const sqlite = await openSqlite(path.join(dataDir, 'database', 'pos.sqlite'));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, { LOCAL_POS: '1' });
  await pos.adminInit({ password, email });
  sqlite.close();
}
