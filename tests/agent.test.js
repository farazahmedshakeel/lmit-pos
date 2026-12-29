import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT = path.join(ROOT, 'agent', 'sns-print-agent.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function waitFor(fn, ms = 6000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try { const v = await fn(); if (v) return resolve(v); } catch { /* retry */ }
      if (Date.now() - start > ms) return reject(new Error('timeout waiting'));
      setTimeout(tick, 80);
    };
    tick();
  });
}

test('print agent: auth, origin guard, TCP print, probe and duplicate protection', async (t) => {
  const agentPort = await freePort();
  const printerPort = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-agent-'));
  const cfgPath = path.join(tmp, 'config.json');
  const token = 'test-token-0123456789abcdef0123456789abcdef';
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: agentPort, token, allowedOrigins: ['https://sns-pos.obiz.workers.dev'],
    stateFile: path.join(tmp, 'jobs.json'), printerTimeoutMs: 4000,
  }));
  const received = [];
  const printer = net.createServer((socket) => {
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => received.push(Buffer.concat(chunks)));
  });
  await new Promise((r) => printer.listen(printerPort, '127.0.0.1', r));
  const child = spawn(process.execPath, [AGENT, '--config', cfgPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  t.after(() => {
    child.kill();
    printer.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const base = `http://127.0.0.1:${agentPort}`;
  const health = await waitFor(async () => {
    const r = await fetch(`${base}/health`, { headers: { Origin: 'https://sns-pos.obiz.workers.dev' } });
    return r.ok ? r.json() : null;
  });
  assert.equal(health.ok, true);
  assert.equal(health.name, 'sns-print-agent');

  // The Windows app runs on 127.0.0.1 at a fixed or custom port. Its origin
  // must pass, and the preflight must allow Chrome private network access.
  const preflight = await fetch(`${base}/health`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://127.0.0.1:47822', 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'x-print-token', 'Access-Control-Request-Private-Network': 'true',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://127.0.0.1:47822');
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  const helloSelf = await fetch(`${base}/health`, { headers: { Origin: 'http://localhost:3000' } });
  assert.equal(helloSelf.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  // A random website is still blocked even though loopback origins are allowed.
  const evilPreflight = await fetch(`${base}/health`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(evilPreflight.status, 403);

  const doc = {
    title: 'TEST', store: { name: 'SnS Store' },
    items: [{ name: 'Coffee', qty: 1, price: 1000, total: 1000 }],
    totals: [{ label: 'TOTAL', value: '10.00', bold: true }],
  };
  const payload = {
    job_id: 'job-12345678-abcd',
    printer: { host: '127.0.0.1', port: printerPort, paper_width: '80', encoding: 'utf8', copies: 1, autocut: true },
    doc: { ...doc, openDrawer: true },
  };
  const allowedOrigin = 'https://sns-pos.obiz.workers.dev';

  // Wrong origin is blocked even with a valid token.
  const badOrigin = await fetch(`${base}/print`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': token, Origin: 'https://evil.example' }, body: JSON.stringify(payload),
  });
  assert.equal(badOrigin.status, 403);

  // Missing token is rejected.
  const noToken = await fetch(`${base}/print`, {
    method: 'POST', headers: { 'content-type': 'application/json', Origin: allowedOrigin }, body: JSON.stringify(payload),
  });
  assert.equal(noToken.status, 401);

  // Probe confirms the mock printer is reachable.
  const probe = await fetch(`${base}/probe`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': token, Origin: allowedOrigin },
    body: JSON.stringify({ host: '127.0.0.1', port: printerPort }),
  });
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).ok, true);

  // Real print goes over TCP as ESC/POS bytes.
  const res = await fetch(`${base}/print`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': token, Origin: allowedOrigin }, body: JSON.stringify(payload),
  });
  const data = await res.json();
  assert.equal(res.status, 200, stderr);
  assert.equal(data.ok, true);
  assert.equal(data.printed, true);
  await waitFor(() => received.some((b) => b.length > 0));
  const bytes = received.find((b) => b.length > 0);
  assert.equal(bytes[0], 0x1B);
  assert.equal(bytes[1], 0x40);
  assert.ok(bytes.includes(Buffer.from([0x1D, 0x56, 0x42, 0x00])), 'cut command reached printer');
  assert.ok(bytes.includes(Buffer.from([0x1B, 0x70, 0x00, 0x19, 0xFA])), 'drawer pulse reached printer');
  assert.match(bytes.toString('utf8'), /TOTAL/);

  // Same job id again: duplicate, nothing new is sent to the printer.
  const again = await fetch(`${base}/print`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': token, Origin: allowedOrigin }, body: JSON.stringify(payload),
  });
  const againData = await again.json();
  assert.equal(again.status, 200);
  assert.equal(againData.duplicate, true);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(received.filter((b) => b.length > 0).length, 1, 'printer received the job only once');
});

test('print agent: unreachable printer returns an error and allows a later retry', async (t) => {
  const agentPort = await freePort();
  const closedPort = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-agent-'));
  const cfgPath = path.join(tmp, 'config.json');
  const token = 'test-token-0123456789abcdef0123456789abcdef';
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: agentPort, token, allowedOrigins: ['https://sns-pos.obiz.workers.dev'],
    stateFile: path.join(tmp, 'jobs.json'), printerTimeoutMs: 1500,
  }));
  const child = spawn(process.execPath, [AGENT, '--config', cfgPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
  const base = `http://127.0.0.1:${agentPort}`;
  await waitFor(async () => {
    const r = await fetch(`${base}/health`, { headers: { Origin: 'https://sns-pos.obiz.workers.dev' } });
    return r.ok;
  });
  const body = JSON.stringify({
    job_id: 'job-offline-0001',
    printer: { host: '127.0.0.1', port: closedPort, paper_width: '58', encoding: 'utf8', copies: 1, autocut: true },
    doc: { title: 'TEST', store: { name: 'SnS' }, items: [], totals: [{ label: 'TOTAL', value: '1.00' }] },
  });
  const res = await fetch(`${base}/print`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': token, Origin: 'https://sns-pos.obiz.workers.dev' }, body,
  });
  const data = await res.json();
  assert.equal(res.status, 502);
  assert.equal(data.ok, false);
  assert.ok(data.error);
  // The failed job was not marked done, so the same job id can be sent again later.
  const state = JSON.parse(fs.readFileSync(path.join(tmp, 'jobs.json'), 'utf8'));
  assert.equal(state['job-offline-0001'], undefined);
});

test('print agent: starts in-process for the desktop app and exposes its config', async (t) => {
  const { startPrintAgent } = await import('../agent/sns-print-agent.mjs');
  const agentPort = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-agent-inproc-'));
  const token = 'desktop-token-0123456789abcdef0123456789abcdef';
  const agent = await startPrintAgent({
    host: '127.0.0.1', port: agentPort, token,
    stateFile: path.join(tmp, 'jobs.json'), printerTimeoutMs: 1500,
  });
  t.after(async () => {
    await agent.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  assert.equal(agent.url, `http://127.0.0.1:${agentPort}`);
  assert.equal(agent.token, token);
  const health = await fetch(`${agent.url}/health`, { headers: { Origin: 'http://127.0.0.1:47821' } });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).name, 'sns-print-agent');
  // The desktop page uses the built-in agent config instead of saved pairing data.
  globalThis.window = { snsDesktop: { isDesktop: true, printAgent: { url: agent.url, token: agent.token } } };
  try {
    const printing = await import('../public/js/printing.js');
    assert.deepEqual(printing.getAgentConfig(), { url: agent.url, token: agent.token });
  } finally { delete globalThis.window; }
});
