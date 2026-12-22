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
  'return stub.fetch(new Request(target.toString(), { method: request.method, headers, body: request.body }));',
  "return stub.fetch(new Request(target.toString(), { method: request.method, headers, body: request.body, duplex: 'half' }));",
);
fs.mkdirSync(path.join(desktopDir, 'local'), { recursive: true });
fs.writeFileSync(path.join(desktopDir, 'local', 'worker-local.js'), source, 'utf8');

for (const [from, to] of [['public', 'public'], ['lib', 'lib']]) {
  const src = path.join(rootDir, from);
  const dst = path.join(desktopDir, to);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

console.log('Desktop local assets synced from the existing POS.');
