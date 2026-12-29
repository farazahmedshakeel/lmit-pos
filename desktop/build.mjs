import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
process.chdir(desktopDir);

const arg = process.argv[2];
const edition = arg === 'admin' || arg === 'test' ? arg : 'user';
const productName = edition === 'admin' ? 'SnS PoS Admin' : edition === 'test' ? 'SnS PoS Test' : 'SnS PoS';
const artifactName = edition === 'admin' ? 'SnS-PoS-Setup-Admin.${ext}' : edition === 'test' ? 'SnS-PoS-Setup-Test.${ext}' : 'SnS-PoS-Setup-User.${ext}';

// Copy the existing POS interface and shared business libraries, and regenerate
// the local Worker logic from the current worker.js.
execFileSync(process.execPath, [path.join(desktopDir, 'sync-assets.mjs')], { stdio: 'inherit' });

const pkgPath = path.join(desktopDir, 'package.json');
const originalPkg = fs.readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(originalPkg);
pkg.edition = edition;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

try {
  await build({
    targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
    config: {
      appId: `com.snspos.${edition}`,
      productName,
      copyright: 'SnS PoS',
      asar: false,
      directories: {
        output: `dist-${edition}`,
        buildResources: 'build',
      },
      files: [
        'main.js',
        'agent/**/*',
        'printer-rules.js',
        'preload.cjs',
        'package.json',
        'local/**/*',
        'lib/**/*',
        'public/**/*',
        'build/icon.png',
        'build/icon.ico',
      ],
      extraMetadata: { edition, main: 'main.js' },
      win: {
        target: [{ target: 'nsis', arch: ['x64'] }],
        icon: 'build/icon.ico',
        artifactName,
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: true,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: productName,
        uninstallDisplayName: productName,
        deleteAppDataOnUninstall: false,
        license: 'build/LICENSE.txt',
        include: 'build/installer.nsh',
        installerIcon: 'build/icon.ico',
        uninstallerIcon: 'build/icon.ico',
        installerHeaderIcon: 'build/icon.ico',
        installerSidebar: 'build/installerSidebar.bmp',
        uninstallerSidebar: 'build/installerSidebar.bmp',
        artifactName,
      },
    },
  });
} finally {
  fs.writeFileSync(pkgPath, originalPkg);
}

console.log(`Built ${artifactName} for ${edition} edition in dist-${edition}`);
