// Builds the SnS PoS Android APK without Gradle.
// Needs: JDK 17+, Android SDK build-tools (aapt2, aidl, d8, zipalign, apksigner)
// and platforms/android-35. Vendor printer SDK files are downloaded to
// android/libs on the first build (internet needed once) or can be placed there.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const androidDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(androidDir, '..');
const appMain = path.join(androidDir, 'app', 'src', 'main');
const buildDir = path.join(androidDir, 'build');
const libsDir = path.join(androidDir, 'libs');
const distDir = path.join(androidDir, 'dist');

const args = process.argv.slice(2);
const argVersion = (() => {
  const i = args.indexOf('--version');
  return i >= 0 ? args[i + 1] : '';
})();
const version = String(argVersion || process.env.APP_VERSION || process.env.GITHUB_REF_NAME || '1.0.0').replace(/^v/, '');
const semver = version.match(/^(\d+)\.(\d+)\.(\d+)/);
const versionCode = Number(process.env.APP_VERSION_CODE) || (semver ? Number(semver[1]) * 10000 + Number(semver[2]) * 100 + Number(semver[3]) : 1);
const apkName = `SnS-PoS-${version}.apk`;

function findDirWith(base, test, label) {
  if (!base) return '';
  try {
    if (test(base)) return base;
    for (const name of fs.readdirSync(base)) {
      const full = path.join(base, name);
      if (fs.statSync(full).isDirectory() && test(full)) return full;
    }
  } catch { /* ignore */ }
  return '';
}
function jdkHome() {
  const candidates = [process.env.JAVA_HOME, '/tmp/toolchain', '/usr/lib/jvm'];
  for (const base of candidates) {
    if (!base) continue;
    if (fs.existsSync(path.join(base, 'bin', 'javac'))) return base;
    const found = findDirWith(base, (d) => fs.existsSync(path.join(d, 'bin', 'javac')), 'JDK');
    if (found) return found;
  }
  throw new Error('JDK not found. Set JAVA_HOME.');
}
const javaHome = jdkHome();
const tool = (name) => {
  const win = process.platform === 'win32' ? '.exe' : '';
  return path.join(javaHome, 'bin', name + win);
};
function androidSdk() {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, '/tmp/toolchain/sdk', '/usr/local/lib/android/sdk', '/opt/android-sdk'];
  for (const base of candidates) {
    if (!base) continue;
    if (fs.existsSync(path.join(base, 'platforms')) && fs.existsSync(path.join(base, 'build-tools'))) return base;
  }
  throw new Error('Android SDK not found. Set ANDROID_HOME.');
}
const sdkDir = androidSdk();
const buildTools = path.join(sdkDir, 'build-tools', '35.0.0');
const bt = (name) => {
  const win = process.platform === 'win32' ? '.exe' : '';
  const inFixed = path.join(buildTools, name + win);
  if (fs.existsSync(inFixed)) return inFixed;
  // Fall back to the newest installed build-tools folder.
  const dirs = fs.readdirSync(path.join(sdkDir, 'build-tools')).sort().reverse();
  for (const d of dirs) {
    const p = path.join(sdkDir, 'build-tools', d, name + win);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Android build tool not found: ${name}`);
};
const androidJar = (() => {
  const platforms = path.join(sdkDir, 'platforms');
  const preferred = path.join(platforms, 'android-35', 'android.jar');
  if (fs.existsSync(preferred)) return preferred;
  const dirs = fs.readdirSync(platforms).sort().reverse();
  for (const d of dirs) {
    const p = path.join(platforms, d, 'android.jar');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('android.jar not found. Install platforms;android-35.');
})();

const childEnv = {
  ...process.env,
  JAVA_HOME: javaHome,
  PATH: path.join(javaHome, 'bin') + path.delimiter + (process.env.PATH || ''),
};
function run(cmd, cmdArgs, opts = {}) {
  const res = execFileSync(cmd, cmdArgs, { stdio: 'inherit', cwd: opts.cwd || rootDir, env: { ...childEnv, ...(opts.env || {}) } });
  return res;
}

// ---------- vendor SDK files ----------
const downloads = [
  ['sunmi-printer.jar', 'https://repo1.maven.org/maven2/com/sunmi/printerlibrary/1.0.24/printerlibrary-1.0.24.aar', 'aar'],
  ['imin-printer.jar', 'https://imin-sg-resources.oss-ap-southeast-1.aliyuncs.com/docs/demo/iMinPrinter_SDK2.0/iMinPrinter_SDK2_V2.0.0.19_20260422.jar', 'jar'],
  ['pax-neptunelite.jar', 'https://raw.githubusercontent.com/MAHAulia/flutter_pax_printer_utility/master/android/libs/NeptuneLiteApi_V4.09.00_20240909.jar', 'jar'],
  ['topwise-sdk.jar', 'https://raw.githubusercontent.com/TrunksIV/Topwise-SDK/main/libs/T1_V2_20230816.jar', 'jar'],
];
// PAX helper libraries. Only matching-architecture files are bundled (the
// public arm64 libDCL.so is a 32-bit file, so it is included for armeabi-v7a only).
const paxAbis = [
  ['arm64-v8a', 'libDeviceConfig.so'],
  ['armeabi-v7a', 'libDCL.so'], ['armeabi-v7a', 'libDeviceConfig.so'],
];
async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
async function ensureLibs() {
  fs.mkdirSync(libsDir, { recursive: true });
  for (const [name, url, kind] of downloads) {
    const target = path.join(libsDir, name);
    if (fs.existsSync(target) && fs.statSync(target).size > 500) continue;
    console.log(`Downloading ${name} ...`);
    const data = await download(url);
    if (kind === 'aar') {
      // Extract classes.jar from the AAR without external tools.
      const zlib = await import('node:zlib');
      const jar = extractFirstZipEntry(data, 'classes.jar', zlib);
      if (!jar) throw new Error('classes.jar not found in ' + url);
      fs.writeFileSync(target, jar);
    } else {
      fs.writeFileSync(target, data);
    }
  }
  for (const [abi, lib] of paxAbis) {
    const target = path.join(libsDir, `pax-${abi}-${lib}`);
    if (fs.existsSync(target) && fs.statSync(target).size > 500) continue;
    const url = `https://raw.githubusercontent.com/MAHAulia/flutter_pax_printer_utility/master/android/src/main/jniLibs/${abi}/${lib}`;
    console.log(`Downloading PAX ${abi}/${lib} ...`);
    fs.writeFileSync(target, await download(url));
  }
}
// Minimal stored/deflated ZIP reader: returns the first entry that matches a name.
function extractFirstZipEntry(buf, wanted, zlib) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    if (name === wanted) {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      return method === 8 ? zlib.inflateRawSync(data) : data;
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// ---------- keystore ----------
function ensureKeystore() {
  const dir = path.join(androidDir, 'keystore');
  const file = path.join(dir, 'snspos-release.jks');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) return file;
  console.log('Creating Android signing key ...');
  run(tool('keytool'), [
    '-genkeypair', '-keystore', file, '-alias', 'snspos', '-keyalg', 'RSA', '-keysize', '2048',
    '-validity', '10000', '-storepass', 'snspos-release', '-keypass', 'snspos-release',
    '-dname', 'CN=SnS PoS, O=SnS, C=SA',
  ]);
  return file;
}

async function main() {
  await ensureLibs();
  // 1. Shared web app, worker logic and icons.
  run(process.execPath, [path.join(androidDir, 'sync-assets.mjs')]);

  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  const genDir = path.join(buildDir, 'gen');
  const resZip = path.join(buildDir, 'res.zip');
  const baseApk = path.join(buildDir, 'base.apk');
  const classesDir = path.join(buildDir, 'classes');
  fs.mkdirSync(genDir, { recursive: true });
  fs.mkdirSync(classesDir, { recursive: true });

  // 2. AIDL for the generic iPos printer service.
  const aidlDir = path.join(appMain, 'aidl');
  const aidlFiles = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.aidl')) aidlFiles.push(full);
    }
  };
  walk(aidlDir);
  if (aidlFiles.length) {
    const aidlArgs = ['--lang=java', '-o', genDir, '-I', aidlDir];
    const frameworkAidl = path.join(path.dirname(androidJar), 'framework.aidl');
    if (fs.existsSync(frameworkAidl)) aidlArgs.push('-p', frameworkAidl);
    run(bt('aidl'), [...aidlArgs, ...aidlFiles]);
  }

  // 3. Resources + manifest.
  run(bt('aapt2'), ['compile', '--dir', path.join(appMain, 'res'), '-o', resZip]);
  const linkArgs = [
    'link', '-o', baseApk, '-I', androidJar, '--manifest', path.join(appMain, 'AndroidManifest.xml'),
    '-A', path.join(appMain, 'assets'), '--java', genDir,
    '--min-sdk-version', '23', '--target-sdk-version', '35',
    '--version-code', String(versionCode), '--version-name', version,
    '--auto-add-overlay', resZip,
  ];
  run(bt('aapt2'), linkArgs);

  // 4. Compile Java.
  const javaFiles = [];
  const walkJava = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walkJava(full);
      else if (name.endsWith('.java')) javaFiles.push(full);
    }
  };
  walkJava(path.join(appMain, 'java'));
  walkJava(genDir);
  const libJars = ['sunmi-printer.jar', 'imin-printer.jar', 'pax-neptunelite.jar', 'topwise-sdk.jar'].map((n) => path.join(libsDir, n));
  run(tool('javac'), [
    '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-nowarn',
    '-classpath', [androidJar, ...libJars].join(path.delimiter),
    '-d', classesDir, ...javaFiles,
  ]);

  // 5. Package classes and convert to DEX (all vendor classes are merged too).
  const appJar = path.join(buildDir, 'app-classes.jar');
  run(tool('jar'), ['cf', appJar, '-C', classesDir, '.']);
  const dexDir = path.join(buildDir, 'dex');
  fs.mkdirSync(dexDir, { recursive: true });
  run(bt('d8'), [
    '--release', '--min-api', '23', '--lib', androidJar, '--output', dexDir,
    appJar, ...libJars,
  ]);

  // 6. Add DEX and native printer libraries (PAX Neptune helpers).
  const nativeDir = path.join(buildDir, 'native');
  for (const [abi, lib] of paxAbis) {
    const src = path.join(libsDir, `pax-${abi}-${lib}`);
    const dstDir = path.join(nativeDir, 'lib', abi);
    fs.mkdirSync(dstDir, { recursive: true });
    fs.copyFileSync(src, path.join(dstDir, lib));
  }
  const unaligned = path.join(buildDir, 'unaligned.apk');
  fs.copyFileSync(baseApk, unaligned);
  run(tool('jar'), ['--update', '--file', unaligned, '-C', dexDir, 'classes.dex', '-C', nativeDir, 'lib']);

  // 7. Align and sign.
  const aligned = path.join(buildDir, 'aligned.apk');
  run(bt('zipalign'), ['-f', '4', unaligned, aligned]);
  const keystore = process.env.ANDROID_KEYSTORE || ensureKeystore();
  const storePass = process.env.ANDROID_STORE_PASS || 'snspos-release';
  const keyAlias = process.env.ANDROID_KEY_ALIAS || 'snspos';
  const keyPass = process.env.ANDROID_KEY_PASS || storePass;
  fs.mkdirSync(distDir, { recursive: true });
  const out = path.join(distDir, apkName);
  run(bt('apksigner'), ['sign', '--ks', keystore, '--ks-key-alias', keyAlias, '--ks-pass', `pass:${storePass}`, '--key-pass', `pass:${keyPass}`, '--out', out, aligned]);
  run(bt('apksigner'), ['verify', out]);
  console.log(`\nAPK ready: ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB, version ${version}, code ${versionCode})`);
}

main().catch((error) => {
  console.error('Android build failed:', error && error.message ? error.message : error);
  process.exit(1);
});
