'use strict';
// CO-72 : construit l'application Windows de Cockpit (client du Cockpit hébergé) dans dist/windows/.
// Electron et electron-builder sont téléchargés à la volée par npx : aucune dépendance ajoutée au projet.
// Usage : node scripts/build-windows.js   (variables : ELECTRON_VERSION, ELECTRON_BUILDER_VERSION,
//   COCKPIT_WINDOWS_VERSION : version de l'exe (CO-114, posée par windows-app.cjs), COCKPIT_BUILD_NAME : nom du conteneur)
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const version = /^\d+\.\d+\.\d+$/.test(process.env.COCKPIT_WINDOWS_VERSION || '') ? process.env.COCKPIT_WINDOWS_VERSION : pkg.version;
const config = {
  appId: 'local.cockpit.desktop',
  productName: 'Cockpit',
  electronVersion: process.env.ELECTRON_VERSION || '45.6.1',
  directories: { output: 'dist/windows', buildResources: 'public/brand' },
  extraMetadata: { main: 'desktop.cjs', name: 'cockpit', version, description: pkg.description, author: 'Cockpit' },
  // Le client n'embarque que la fenêtre : tout le reste est servi par le Cockpit hébergé.
  files: ['desktop.cjs', 'desktop-preload.cjs', 'desktop-features.cjs', 'desktop-games.cjs', 'desktop-web.cjs', 'desktop-titlebar.html', 'desktop-titlebar-preload.cjs', 'public/brand/icon.png', 'package.json'],
  win: { target: [{ target: 'nsis', arch: ['x64'] }, { target: 'zip', arch: ['x64'] }], icon: 'public/brand/icon.png', artifactName: 'Cockpit-${version}-win-x64.${ext}', signAndEditExecutable: true },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Cockpit', artifactName: 'Cockpit-Setup-${version}.${ext}' },
  npmRebuild: false,
  publish: null,
};
const file = path.join(root, '.tmp', 'electron-builder.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(config, null, 2));
const builder = ['electron-builder@' + (process.env.ELECTRON_BUILDER_VERSION || '26'), '--win', '--x64', '--config', path.relative(root, file), '--publish', 'never'];
const hasWine = process.platform === 'win32' || spawnSync('wine', ['--version'], { stdio: 'ignore' }).status === 0;
// Sous Linux sans Wine (CT113) : l'installateur et l'icône de l'exécutable sont produits dans l'image officielle d'electron-builder.
const [command, args] = hasWine ? ['npx', ['--yes', ...builder]] : ['docker', ['run', '--rm', '--name', process.env.COCKPIT_BUILD_NAME || 'co72-cockpit-windows-build', '-v', root + ':/project', '-v', 'cockpit-electron-cache:/root/.cache', '-w', '/project', '-e', 'LANG=C.UTF-8', 'electronuserland/builder:wine', 'sh', '-c', 'npx --yes ' + builder.join(' ') + '; s=$?; chown -R ' + process.getuid() + ':' + process.getgid() + ' dist .tmp 2>/dev/null; exit $s']];
const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
process.exitCode = result.status ?? 1;
