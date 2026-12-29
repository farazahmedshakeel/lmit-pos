// Builds the Android copy of the shared Worker logic and copies the shared POS
// UI, fonts, icons and libraries into the APK assets. The same files are used
// by the Electron app and the website.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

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

// Sunmi and other Android POS devices can have WebView 62, which has no BigInt.
// Replace the BigInt crypto ZATCA modules (not used unless ZATCA is enabled)
// with small stubs that show a clear message. The rest of the app is lowered
// to Chrome 62 syntax so one APK runs on new and old WebView builds.
const stubDir = path.join(androidDir, 'stubs', 'zatca');
for (const name of ['ec.js', 'csr.js', 'service.js']) {
  fs.copyFileSync(path.join(stubDir, name), path.join(assetsDir, 'lib', 'zatca', name));
}

// Older WebView has no dynamic import() (Chrome 63+). android-local.js loads
// worker-local.js with a static import in the Android build.
const androidLocal = path.join(assetsDir, 'public', 'js', 'android-local.js');
let localSource = fs.readFileSync(androidLocal, 'utf8');
const importLine = "import { patchResponse, createAndroidRuntime } from './android-runtime.js';";
if (!localSource.includes(importLine)) throw new Error('android-local.js import line not found.');
localSource = localSource.replace(importLine, "import * as __androidWorker from '/worker-local.js';\n" + importLine);
const dynamicLoad = "    let worker = null;\n    try { worker = await import('/worker-local.js'); }\n    catch (error) { console.error('Android worker failed to load', error); throw error; }";
if (!localSource.includes(dynamicLoad)) throw new Error('android-local.js dynamic import not found.');
localSource = localSource.replace(dynamicLoad, '    const worker = __androidWorker;');
fs.writeFileSync(androidLocal, localSource, 'utf8');

async function transpile(file) {
  const code = fs.readFileSync(file, 'utf8');
  const out = await transform(code, { loader: 'js', target: 'chrome62', sourcefile: file, legalComments: 'none', charset: 'utf8' });
  fs.writeFileSync(file, out.code, 'utf8');
}
function jsFiles(dir) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) files.push(...jsFiles(full));
    else if (name.endsWith('.js')) files.push(full);
  }
  return files;
}

const files = [
  path.join(assetsDir, 'worker-local.js'),
  ...jsFiles(path.join(assetsDir, 'public', 'js')),
  ...jsFiles(path.join(assetsDir, 'lib')),
];
for (const file of files) await transpile(file);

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

console.log('Android assets synced from the shared POS files and compiled for Chrome 62 WebView.');
