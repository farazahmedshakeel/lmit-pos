// Builds the local copy of the Worker logic and copies the existing POS UI and
// shared libraries into the desktop package so the installer is self-contained.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(desktopDir, '..');

let source = fs.readFileSync(path.join(rootDir, 'worker.js'), 'utf8');
source = source.replace(
  "import { DurableObject } from 'cloudflare:workers';",
  "// Local Windows edition: Durable Object base class is provided by the local server.\nclass DurableObject {\n  constructor(ctx, env) { this.ctx = ctx; this.env = env; }\n}",
);
source = source.replaceAll("from './lib/", "from '../lib/");
source = source.replace(
  'body: request.body })));',
  "body: request.body, duplex: 'half' })));",
);
fs.mkdirSync(path.join(desktopDir, 'local'), { recursive: true });
fs.writeFileSync(path.join(desktopDir, 'local', 'worker-local.js'), source, 'utf8');

for (const [from, to] of [['public', 'public'], ['lib', 'lib']]) {
  const src = path.join(rootDir, from);
  const dst = path.join(desktopDir, to);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

// Keep a copy of the print agent next to the desktop app so the installer ships
// it and the app can start it without a separate setup.
const agentSrc = path.join(rootDir, 'agent');
const agentDst = path.join(desktopDir, 'agent');
if (fs.existsSync(agentSrc)) {
  fs.rmSync(agentDst, { recursive: true, force: true });
  fs.cpSync(agentSrc, agentDst, { recursive: true });
  // The agent imports escpos.js from ../public/js; make sure that path resolves.
}

console.log('Desktop local assets synced from the existing POS.');
