// Builds the Android copy of the shared Worker logic and copies the shared POS
// UI, fonts, icons and libraries into the APK assets. The same files are used
// by the Electron app and the website.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const androidDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(androidDir, '..');
const assetsDir = path.join(androidDir, 'app', 'src', 'main', 'assets');
const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');

// worker-local.js sits next to lib/ inside the assets root, so './lib/' works.
let source = fs.readFileSync(path.join(rootDir, 'worker.js'), 'utf8');
source = source.replace(
  "import { DurableObject } from 'cloudflare:workers';",
  "// Android local edition: Durable Object base class is provided by the local runtime.\nclass DurableObject {\n  constructor(ctx, env) { this.ctx = ctx; this.env = env; }\n}",
);
source = source.replace(
  'body: request.body })));',
  "body: request.body, duplex: 'half' })));",
);
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'worker-local.js'), source, 'utf8');

for (const [from, to] of [['public', 'public'], ['lib', 'lib']]) {
  const src = path.join(rootDir, from);
  const dst = path.join(assetsDir, to);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

// Launcher icons from the same brand set as the Windows app and website.
const icons = [
  ['mipmap-mdpi', 'app-icon-48x48.png'],
  ['mipmap-hdpi', 'app-icon-64x64.png'],
  ['mipmap-xhdpi', 'app-icon-128x128.png'],
  ['mipmap-xxhdpi', 'app-icon-192x192.png'],
  ['mipmap-xxxhdpi', 'app-icon-256x256.png'],
];
for (const [folder, file] of icons) {
  const src = path.join(rootDir, 'public', 'brand', file);
  if (!fs.existsSync(src)) continue;
  const dir = path.join(resDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, 'ic_launcher.png'));
}

console.log('Android assets synced from the shared POS files.');
