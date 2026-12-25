// Native Windows app background service.
// It reuses the existing local POS server and SQLite database without any browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverCandidates = [
  path.resolve(__dirname, '..', 'desktop', 'local', 'server.js'),
  path.resolve(__dirname, '..', '..', 'desktop', 'local', 'server.js'),
];
const serverPath = serverCandidates.find((p) => fs.existsSync(p));
if (!serverPath) {
  console.error('SnS PoS backend files were not found.');
  process.exit(1);
}
const { startLocalServer } = await import(pathToFileURL(serverPath).href);

const isTest = process.argv.includes('--test');
const edition = isTest ? 'test' : 'user';
const folderName = isTest ? 'SnS PoS Test' : 'SnS PoS';
function pickDataDir() {
  if (process.env.SNS_DATA_DIR) return process.env.SNS_DATA_DIR;
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.ProgramData || 'C:\\ProgramData', folderName),
        // Same folder as the Electron app when ProgramData is not writable.
        path.join(process.env.APPDATA || os.homedir(), folderName, 'data'),
        path.join(process.env.APPDATA || os.homedir(), 'sns-pos-desktop', 'data'),
        path.join(process.env.LOCALAPPDATA || os.homedir(), folderName, 'data'),
      ]
    : [path.join(os.homedir(), '.sns-pos')];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch { /* try the next place */ }
  }
  return candidates[candidates.length - 1];
}
const dataDir = pickDataDir();
const publicDir = path.join(path.dirname(serverPath), '..', 'public');

let srv;
try {
  srv = await startLocalServer({
    dataDir,
    publicDir: fs.existsSync(publicDir) ? publicDir : path.join(os.tmpdir(), 'sns-pos-public-unused'),
    port: 0,
    noLogin: isTest,
    onlineLock: !isTest,
    netFetch: globalThis.fetch,
  });
} catch (error) {
  console.error('SnS PoS backend failed to start: ' + (error?.message || error));
  process.exit(1);
}

// A protected local control port for native backup and clean shutdown.
const token = crypto.randomBytes(24).toString('hex');
let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try { await srv.close(); } catch { /* ignore */ }
  try { control.close(); } catch { /* ignore */ }
  process.exit(code);
}
const control = http.createServer(async (req, res) => {
  const reply = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  if (req.headers['x-native-token'] !== token) return reply(403, { ok: false });
  if (req.method === 'POST' && req.url === '/backup') {
    try {
      const backup = srv.createBackup('manual');
      return reply(200, { ok: true, backup, folder: path.join(srv.dataDir, 'backups') });
    } catch (error) {
      return reply(500, { ok: false, message: error?.message || String(error) });
    }
  }
  if (req.method === 'POST' && req.url === '/shutdown') {
    reply(200, { ok: true });
    setTimeout(() => shutdown(0), 20);
    return true;
  }
  return reply(404, { ok: false });
});
await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve));
const controlPort = control.address().port;

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

console.log('SNS_READY ' + JSON.stringify({
  port: srv.port, controlPort, token, dataDir: srv.dataDir, edition,
}));
