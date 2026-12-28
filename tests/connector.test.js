import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startLocalServer } = await import('../desktop/local/server.js');

test('connector syncs a product from inventory to cashier', async () => {
  const baseA = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-conn-a-'));
  const baseB = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-conn-b-'));
  let srvA, srvB;
  try {
    srvA = await startLocalServer({ dataDir: baseA, publicDir: path.join(root, 'public'), noLogin: true, port: 0 });
    srvB = await startLocalServer({ dataDir: baseB, publicDir: path.join(root, 'public'), noLogin: true, port: 0 });
    const base1 = `http://127.0.0.1:${srvA.port}`;
    const base2 = `http://127.0.0.1:${srvB.port}`;
    const secret = 'test-secret-123';

    // configure roles
    let r = await fetch(`${base1}/local-connector/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, role: 'inventory', peers: [base2], secret }),
    });
    assert.equal(r.status, 200);
    r = await fetch(`${base2}/local-connector/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, role: 'cashier', peers: [base1], secret }),
    });
    assert.equal(r.status, 200);

    // inventory inserts a product
    r = await fetch(`${base1}/local-connector/products`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-connector-secret': secret },
      body: JSON.stringify({ products: [{ id: 7, name_ar: 'حليب', name_en: 'Milk', price: 10, cost: 0, category: '', barcode: '', unit: '', low_stock: 5, expiry: '', stop_sale: 0, note: '', discount: 0, tax: 15, active: 1, sort: 0 }] }),
    });
    assert.equal(r.status, 200);

    // wait for sync
    await new Promise((resolve) => setTimeout(resolve, 8000));

    r = await fetch(`${base2}/local-connector/products`, {
      method: 'GET', headers: { 'x-connector-secret': secret },
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    const found = (data.products || []).find((p) => p.id === 7);
    assert.ok(found, 'product should sync to cashier');
    assert.equal(found.name_en, 'Milk');
  } finally {
    if (srvA) await srvA.close();
    if (srvB) await srvB.close();
    fs.rmSync(baseA, { recursive: true, force: true });
    fs.rmSync(baseB, { recursive: true, force: true });
  }
});

test('connector rejects requests with wrong secret', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-conn-sec-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir: baseDir, publicDir: path.join(root, 'public'), noLogin: true, port: 0 });
    const base = `http://127.0.0.1:${srv.port}`;
    await fetch(`${base}/local-connector/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, role: 'inventory', secret: 'abc' }),
    });
    const r = await fetch(`${base}/local-connector/products`, {
      method: 'GET', headers: { 'x-connector-secret': 'wrong' },
    });
    assert.equal(r.status, 401);
    const r2 = await fetch(`${base}/local-connector/products`, {
      method: 'GET', headers: { 'x-connector-secret': 'abc' },
    });
    assert.equal(r2.status, 200);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});