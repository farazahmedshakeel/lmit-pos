import builder from 'electron-builder';
import fs from 'node:fs';
import path from 'node:path';

const { build, Platform, Arch } = builder;

const edition = process.argv[2] === 'admin' ? 'admin' : 'user';
const isAdmin = edition === 'admin';
const pkgPath = path.join(process.cwd(), 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.edition = edition;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const productName = isAdmin ? 'SnS PoS Admin' : 'SnS PoS';
const artifactName = `SnS-PoS-Setup-${isAdmin ? 'Admin' : 'User'}.\${ext}`;

await build({
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  config: {
    appId: `com.snspos.${edition}`,
    productName,
    copyright: 'SnS PoS',
    directories: {
      output: `dist-${edition}`,
      buildResources: 'build',
    },
    files: ['main.js', 'package.json', 'app/**/*', 'build/icon.png'],
    extraMetadata: { edition, main: 'main.js' },
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: 'build/icon.png',
      artifactName,
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: productName,
      uninstallDisplayName: productName,
      deleteAppDataOnUninstall: false,
      installerIcon: 'build/icon.png',
      uninstallerIcon: 'build/icon.png',
      installerHeaderIcon: 'build/icon.png',
    },
  },
});

console.log(`Built ${artifactName} for ${edition} edition in dist-${edition}`);
