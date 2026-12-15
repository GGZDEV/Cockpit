'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createWindowsApp, compareVersions, nextVersion, normalizeRepo, shellHash, SHELL_FILES } = require('../windows-app.cjs');

function fakeApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co114-app-'));
  for (const f of [...SHELL_FILES, 'package.json', 'scripts/build-windows.js']) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), f === 'package.json' ? '{"version":"0.1.0"}' : 'x ' + f); }
  return root;
}
const git = args => ({ 'rev-parse': 'abcdef1234567', 'rev-list': '42', remote: 'https://github.com/GGZDEV/Cockpit.git' })[args[0]];
// Simule build-windows.js : écrit l'installateur et le zip dans dist/windows du dossier de travail.
function fakeRunner(code = 0, calls = []) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    setImmediate(() => {
      const v = opts.env.COCKPIT_WINDOWS_VERSION, out = path.join(opts.cwd, 'dist', 'windows');
      if (code === 0) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `Cockpit-Setup-${v}.exe`), 'EXE' + v); fs.writeFileSync(path.join(out, `Cockpit-${v}-win-x64.zip`), 'ZIP'); }
      child.stdout.emit('data', 'construction\n'); child.emit('close', code);
    });
    return child;
  };
}
const until = async cond => { for (let i = 0; i < 100 && !cond(); i++) await new Promise(r => setTimeout(r, 10)); };

test('versions : comparaison, suivante toujours croissante, dépôt normalisé', () => {
  assert.ok(compareVersions('0.1.42', '0.1.0') > 0);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.ok(compareVersions('0.1.9', '0.1.10') < 0);
  assert.equal(nextVersion('0.1.0', 42, null), '0.1.42');
  assert.equal(nextVersion('0.1.0', 42, '0.1.42'), '0.1.43');
  assert.equal(nextVersion('0.2.0', 42, '0.1.90'), '0.2.42');
  assert.equal(normalizeRepo('https://github.com/GGZDEV/Cockpit.git'), 'https://github.com/ggzdev/cockpit');
  assert.equal(normalizeRepo('git@github.com:GGZDEV/Cockpit'), 'https://github.com/ggzdev/cockpit');
});

test('construction : copie la fenêtre, publie latest.json, signale les changements de la fenêtre', async () => {
  const appDir = fakeApp(), stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co114-state-')), calls = [];
  const w = createWindowsApp({ stateDir, appDir, runner: fakeRunner(0, calls), git });
  fs.mkdirSync(path.join(stateDir, 'windows-app'), { recursive: true });
  let s = w.status();
  assert.equal(s.latest, null); assert.equal(s.needsBuild, true); assert.equal(s.repository, 'https://github.com/ggzdev/cockpit');
  s = w.build();
  assert.equal(s.building, true);
  assert.throws(() => w.build(), /déjà en cours/);
  assert.equal(calls[0].opts.env.COCKPIT_WINDOWS_VERSION, '0.1.42');
  assert.ok(fs.existsSync(path.join(calls[0].opts.cwd, 'desktop.cjs')));
  await until(() => !w.status().building);
  s = w.status();
  assert.equal(s.error, '');
  assert.equal(s.latest.version, '0.1.42'); assert.equal(s.latest.commit, 'abcdef1234567');
  assert.equal(s.latest.setup.name, 'Cockpit-Setup-0.1.42.exe'); assert.equal(s.latest.setup.size, 9); assert.ok(s.latest.setup.sha512);
  assert.equal(s.needsBuild, false);
  assert.ok(!fs.existsSync(path.join(stateDir, 'windows-app', 'work')));
  // Une modification de la fenêtre rend la construction obsolète ; une page web, non.
  fs.writeFileSync(path.join(appDir, 'public', 'app.js'), 'nouvelle fonction');
  assert.equal(w.status().needsBuild, false);
  fs.appendFileSync(path.join(appDir, 'desktop.cjs'), '// changement');
  assert.equal(w.status().needsBuild, true);
  assert.notEqual(shellHash(appDir), s.shellHash);
  // Reconstruction au même commit : version suivante, ancien installateur retiré.
  w.build(); await until(() => !w.status().building);
  assert.equal(w.status().latest.version, '0.1.43');
  assert.deepEqual(fs.readdirSync(path.join(stateDir, 'windows-app')).filter(f => f.endsWith('.exe')), ['Cockpit-Setup-0.1.43.exe']);
});

test('échec : erreur et journal conservés, dernière version intacte', async () => {
  const appDir = fakeApp(), stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co114-state-'));
  fs.mkdirSync(path.join(stateDir, 'windows-app'), { recursive: true });
  const w = createWindowsApp({ stateDir, appDir, runner: fakeRunner(1), git });
  w.build(); await until(() => !w.status().building);
  const s = w.status();
  assert.match(s.error, /échoué/); assert.ok(s.log.includes('construction')); assert.equal(s.latest, null);
});

test('routes : état, téléchargement, 404 sans construction', async () => {
  const appDir = fakeApp(), stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co114-state-'));
  const w = createWindowsApp({ stateDir, appDir, runner: fakeRunner(0), git });
  const json = (res, status, body) => { res.status = status; res.body = body; };
  const call = async (method, p) => { const res = { headers: null, chunks: [], writeHead(st, h) { this.status = st; this.headers = h; }, write(c) { this.chunks.push(c); }, end(c) { if (c) this.chunks.push(c); this.ended = true; }, on() { return this; }, once() { return this; }, emit() { return true; } }; await w.handle({ method }, res, new URL('http://x' + p), json); return res; };
  assert.equal((await call('GET', '/api/windows-app/download')).status, 404);
  assert.equal((await call('POST', '/api/windows-app/build')).status, 202);
  await until(() => !w.status().building);
  const state = await call('GET', '/api/windows-app');
  assert.equal(state.body.latest.version, '0.1.42');
  assert.ok(!JSON.stringify(state.body).includes(stateDir), 'aucun chemin du serveur exposé');
  const dl = await call('GET', '/api/windows-app/download');
  assert.equal(dl.status, 200); assert.match(dl.headers['Content-Disposition'], /Cockpit-Setup-0\.1\.42\.exe/);
  assert.equal((await call('DELETE', '/api/windows-app')).status, 404);
});
