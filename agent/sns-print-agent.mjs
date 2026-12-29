#!/usr/bin/env node
// SnS Print Agent for Windows (also runs on macOS/Linux).
// A small background service that sends ESC/POS receipt jobs from SnS PoS to
// network thermal printers over raw TCP (port 9100 by default).
//
// The Windows desktop app starts this agent inside itself through
// startPrintAgent(). The same module still runs as a standalone service for
// the browser edition.
//
// Security:
//  - listens on 127.0.0.1 only, never on the network
//  - requires the pairing token in the X-Print-Token header
//  - rejects requests whose Origin is not in allowedOrigins, so other websites
//    open in the same browser cannot submit print commands
//  - de-duplicates by job id so a retried job never prints twice
//
// Run:  node sns-print-agent.mjs [--config path/to/config.json]
// Node.js 18 or newer. No npm packages needed.

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildReceiptBytes } from '../public/js/escpos.js';

const VERSION = '1.0.1';
const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_CONFIG = {
  host: '127.0.0.1',
  port: 17890,
  token: '',
  allowedOrigins: ['https://sns-pos.obiz.workers.dev', 'http://localhost:3000', 'http://127.0.0.1:3000',
    'http://127.0.0.1:47821', 'http://localhost:47821', 'http://127.0.0.1:47822', 'http://localhost:47822',
    'http://127.0.0.1:47823', 'http://localhost:47823'],
  stateFile: path.join(HERE, 'printed-jobs.json'),
  printerTimeoutMs: 8000,
};

function resolveConfig(options = {}) {
  let file = {};
  const configPath = options.configPath;
  if (configPath) {
    try { file = JSON.parse(fs.readFileSync(configPath, 'utf8')); }
    catch (e) { if (fs.existsSync(configPath)) console.error(`Cannot read config: ${e.message}`); }
  }
  const cfg = { ...DEFAULT_CONFIG, ...file, ...options };
  delete cfg.configPath;
  if (!cfg.token || String(cfg.token).length < 16) {
    const error = new Error('Agent token is missing or too short. Run install-windows.ps1 or put a random 32+ character token in config.json.');
    error.code = 'bad_token_config';
    throw error;
  }
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && cfg.host !== '::1') {
    const error = new Error('The agent must listen on 127.0.0.1 only.');
    error.code = 'bad_host';
    throw error;
  }
  return cfg;
}

// ---------- helpers ----------
const tokenHash = (v) => crypto.createHash('sha256').update(String(v || '')).digest();
function isLoopbackOrigin(origin) {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch { return false; }
}
function originAllowed(origin, cfg) {
  if (!origin) return true; // non-browser client; still needs the token
  // The Windows app is served from 127.0.0.1 on a fixed or custom port.
  return cfg.allowedOrigins.includes(origin) || isLoopbackOrigin(origin);
}
function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'content-type, x-print-token',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    // Chrome asks this before a public page calls http://127.0.0.1.
    'access-control-allow-private-network': 'true',
    vary: 'Origin',
  };
}
function validHost(host) { return typeof host === 'string' && /^[A-Za-z0-9.\-:\[\]]+$/.test(host) && host.length <= 100; }
function validPort(port) { return Number.isInteger(port) && port >= 1 && port <= 65535; }

function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Request is too large.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('Send JSON.')); }
    });
    req.on('error', reject);
  });
}

// ---------- raw TCP printing ----------
function tcpProbe(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok ? { ok: true } : { ok: false, error: error || 'No connection' });
    };
    socket.setTimeout(timeoutMs, () => finish(false, 'Connection timed out'));
    socket.once('connect', () => finish(true));
    socket.once('error', (e) => finish(false, e.code || e.message));
  });
}

function sendToPrinter(host, port, bytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(err);
    };
    socket.setTimeout(timeoutMs, () => fail(new Error('Printer connection timed out')));
    socket.once('error', (e) => fail(new Error(e.code ? `${e.code}: printer not reachable` : e.message)));
    socket.once('connect', () => {
      socket.write(bytes, (err) => {
        if (err) { fail(err); return; }
        // Give the printer a moment to drain its buffer before closing.
        setTimeout(() => {
          if (done) return;
          done = true;
          // Send FIN after all bytes, let the stacks deliver the data, then release
          // the socket. Resolving on the end callback means the OS accepted the full job.
          socket.end(() => { resolve(); });
          setTimeout(() => socket.destroy(), 1500).unref?.();
        }, 350);
      });
    });
  });
}

// Start the HTTP agent. Resolves with { url, host, port, token, version, close }.
export async function startPrintAgent(options = {}) {
  const cfg = resolveConfig(options);
  const EXPECTED = tokenHash(cfg.token);
  function tokenOk(value) {
    if (!value) return false;
    const given = tokenHash(value);
    return crypto.timingSafeEqual(given, EXPECTED);
  }

  // ---------- job de-duplication ----------
  const DONE_TTL = 7 * 24 * 3600_000;
  const UNKNOWN_TTL = 10 * 60_000;
  let jobs = new Map();
  try {
    const saved = JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8'));
    if (saved && typeof saved === 'object') jobs = new Map(Object.entries(saved));
  } catch { /* first run */ }
  function saveJobs() {
    // Write immediately so a crash or power cut cannot forget a completed job.
    const cutoff = Date.now() - DONE_TTL;
    const now = Date.now();
    for (const [id, rec] of jobs) {
      if (rec.ts < cutoff) jobs.delete(id);
      if (rec.status === 'unknown' && now - rec.ts > UNKNOWN_TTL) jobs.delete(id);
    }
    try { fs.writeFileSync(cfg.stateFile, JSON.stringify(Object.fromEntries(jobs))); } catch (e) { console.error('Cannot save job log:', e.message); }
  }

  function sendJson(res, status, data, origin) {
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
    if (origin && originAllowed(origin, cfg)) Object.assign(headers, corsHeaders(origin));
    res.writeHead(status, headers);
    res.end(JSON.stringify(data));
  }

  // ---------- HTTP API ----------
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const url = new URL(req.url, 'http://127.0.0.1');
    const cors = origin ? origin : null;
    if (origin && !originAllowed(origin, cfg)) {
      sendJson(res, 403, { ok: false, error: 'Origin is not allowed.' }, null);
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(origin));
      res.end();
      return;
    }
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true, name: 'sns-print-agent', version: VERSION, uptime: Math.round(process.uptime()) }, cors);
        return;
      }
      if (!tokenOk(req.headers['x-print-token'])) {
        sendJson(res, 401, { ok: false, error: 'Bad or missing agent token.' }, cors);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/probe') {
        const body = await readJson(req);
        const host = String(body.host || '').trim();
        const port = Number(body.port);
        if (!validHost(host) || !validPort(port)) { sendJson(res, 400, { ok: false, error: 'Invalid printer address.' }, cors); return; }
        sendJson(res, 200, await tcpProbe(host, port), cors);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/print') {
        const body = await readJson(req);
        const jobId = String(body.job_id || '');
        if (!/^[A-Za-z0-9-]{8,64}$/.test(jobId)) { sendJson(res, 400, { ok: false, error: 'Invalid job id.' }, cors); return; }
        const printer = body.printer || {};
        const host = String(printer.host || '').trim();
        const port = Number(printer.port) || 9100;
        if (!validHost(host) || !validPort(port)) { sendJson(res, 400, { ok: false, error: 'Invalid printer address.' }, cors); return; }
        const prior = jobs.get(jobId);
        if (prior?.status === 'done') {
          sendJson(res, 200, { ok: true, duplicate: true, printed: false, message: 'Job was already printed.' }, cors);
          return;
        }
        if (prior?.status === 'unknown' && Date.now() - prior.ts < UNKNOWN_TTL) {
          sendJson(res, 409, { ok: false, error: 'The previous attempt may have printed. Check the printer before retrying.' }, cors);
          return;
        }
        let bytes;
        try {
          bytes = buildReceiptBytes(body.doc || {}, {
            encoding: ['cp1256', 'cp1252', 'utf8'].includes(printer.encoding) ? printer.encoding : 'cp1256',
            paperWidth: String(printer.paper_width || '80') === '58' ? '58' : '80',
            copies: Number(printer.copies) || 1,
            autocut: printer.autocut !== false,
            arabic: printer.arabic !== false,
          });
        } catch (e) {
          sendJson(res, 400, { ok: false, error: `Cannot build receipt: ${e.message}` }, cors);
          return;
        }
        jobs.set(jobId, { ts: Date.now(), status: 'unknown' });
        try {
          await sendToPrinter(host, port, bytes, cfg.printerTimeoutMs);
          jobs.set(jobId, { ts: Date.now(), status: 'done' });
          saveJobs();
          sendJson(res, 200, { ok: true, printed: true, bytes: bytes.length }, cors);
        } catch (e) {
          // The socket never confirmed a write, so the printer most likely did not
          // print. A connection error clears the entry so a retry can run; a partial
          // write keeps the "unknown" marker so the agent cannot print it twice.
          const message = e.message || 'Printer error';
          if (/not reachable|timed out|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/i.test(message)) jobs.delete(jobId);
          else jobs.set(jobId, { ts: Date.now(), status: 'unknown' });
          saveJobs();
          sendJson(res, 502, { ok: false, error: message }, cors);
        }
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Unknown route.' }, cors);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message || 'Bad request.' }, cors);
    }
  });

  const listen = (p) => new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(p, cfg.host);
  });
  try {
    await listen(cfg.port);
  } catch (error) {
    // In the Windows app the fixed port may already be used by another program
    // (or the old standalone agent). Use a free loopback port instead.
    if (options.portFallback && error?.code === 'EADDRINUSE') await listen(0);
    else throw error;
  }
  const port = server.address().port;
  const host = cfg.host;
  return {
    url: `http://${host}:${port}`,
    host,
    port,
    token: cfg.token,
    allowedOrigins: cfg.allowedOrigins,
    version: VERSION,
    close: () => new Promise((resolve) => {
      try { server.close(() => resolve()); } catch { resolve(); }
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
    }),
  };
}

// ---------- CLI entry ----------
const isMain = (() => {
  try { return !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();
if (isMain) {
  const argConfig = process.argv.indexOf('--config');
  const configPath = argConfig > 0
    ? path.resolve(process.argv[argConfig + 1])
    : (process.env.SNS_AGENT_CONFIG ? path.resolve(process.env.SNS_AGENT_CONFIG) : path.join(HERE, 'config.json'));
  startPrintAgent({ configPath }).then((agent) => {
    console.log(`SnS Print Agent v${agent.version} listening on ${agent.url}`);
    console.log(`Allowed origins: ${agent.allowedOrigins.join(', ')}`);
  }).catch((e) => {
    console.error(e?.code === 'bad_token_config' || e?.code === 'bad_host' ? e.message : `Agent cannot start: ${e.message}`);
    process.exit(1);
  });
}
