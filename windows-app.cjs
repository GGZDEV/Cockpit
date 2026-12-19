'use strict';
// CO-114 : application Windows — construction à la demande (sans IA), téléchargement et mises à jour.
// L'application installée n'embarque que la fenêtre (desktop*.cjs) : l'interface vient du Cockpit hébergé, donc une
// nouvelle fonction de la page n'exige pas de reconstruire l'exe. Seuls les fichiers de la fenêtre (SHELL_FILES)
// l'exigent : leur empreinte est comparée à celle de la dernière construction.
// La construction part du code en service (le checkout déployé par Deployer, commit Git connu), dans un dossier de
// travail du dossier d'état (pas /tmp : PrivateTmp du service le rendrait invisible pour Docker), puis l'installateur
// et la version portable sont rangés dans $COCKPIT_STATE_DIR/windows-app/ avec latest.json.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const PREFIX = '/api/windows-app';
const SHELL_FILES = ['desktop.cjs', 'desktop-preload.cjs', 'desktop-features.cjs', 'desktop-games.cjs', 'desktop-web.cjs', 'desktop-titlebar.html', 'desktop-titlebar-preload.cjs', 'public/brand/icon.png'];
const BUILD_FILES = [...SHELL_FILES, 'package.json', 'scripts/build-windows.js'];
const BUILD_TIMEOUT = 40 * 60 * 1000;
const handles = pathname => pathname === PREFIX || pathname.startsWith(PREFIX + '/');

const parse = v => String(v || '').split('.').map(n => Number.parseInt(n, 10) || 0);
// Comparaison x.y.z : > 0 si a est plus récent que b.
function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
const normalizeRepo = url => String(url || '').trim().toLowerCase().replace(/^git@github\.com:/, 'https://github.com/').replace(/(\.git)?\/*$/, '');

function shellHash(appDir) {
  const hash = crypto.createHash('sha256');
  for (const file of SHELL_FILES) { hash.update(file + '\0'); try { hash.update(fs.readFileSync(path.join(appDir, file))); } catch { hash.update('absent'); } }
  return hash.digest('hex').slice(0, 16);
}
// Version de l'exe : majeure.mineure de package.json, puis le nombre de commits (toujours croissant, < 65536 pour
// Windows) ; jamais en dessous de la dernière construction + 1 pour qu'une reconstruction soit vue comme une mise à jour.
function nextVersion(base, commits, previous) {
  const [major, minor] = parse(base);
  let patch = Number(commits) > 0 ? Number(commits) : 0;
  if (previous) { const p = parse(previous); if (p[0] === major && p[1] === minor && patch <= p[2]) patch = p[2] + 1; }
  return `${major}.${minor}.${Math.min(patch, 65535)}`;
}
const fileDigest = file => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha512'); let size = 0;
  fs.createReadStream(file).on('data', c => { size += c.length; hash.update(c); }).on('error', reject).on('end', () => resolve({ sha512: hash.digest('base64'), size }));
});

function createWindowsApp({ stateDir, appDir = __dirname, runner = spawn, git = args => execFileSync('git', ['-C', appDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim() } = {}) {
  const dir = path.join(stateDir, 'windows-app'), latestFile = path.join(dir, 'latest.json');
  let job = null, lastError = '', lastLog = [];
  const readLatest = () => { try { const l = JSON.parse(fs.readFileSync(latestFile, 'utf8')); return l && l.version && l.setup?.file ? l : null; } catch { return null; } };
  const gitInfo = () => { const out = {}; try { out.commit = git(['rev-parse', 'HEAD']); out.commits = Number(git(['rev-list', '--count', 'HEAD'])); } catch {} try { out.repository = normalizeRepo(git(['remote', 'get-url', 'origin'])); } catch {} return out; };
  const pkgVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version || '0.1.0'; } catch { return '0.1.0'; } };

  function status() {
    const latest = readLatest(), current = shellHash(appDir), info = gitInfo();
    const pub = latest && { version: latest.version, commit: latest.commit || '', builtAt: latest.builtAt, shellHash: latest.shellHash,
      setup: { name: path.basename(latest.setup.file), size: latest.setup.size, sha512: latest.setup.sha512 },
      portable: latest.portable ? { name: path.basename(latest.portable.file), size: latest.portable.size } : null };
    return { latest: pub, shellHash: current, needsBuild: !latest || latest.shellHash !== current, commit: info.commit || '', repository: info.repository || '',
      building: !!job, startedAt: job?.startedAt || null, error: job ? '' : lastError, log: (job ? job.log : lastLog).slice(-25) };
  }

  function build() {
    if (job) throw Object.assign(new Error('Une construction est déjà en cours.'), { status: 409 });
    const info = gitInfo(), previous = readLatest(), version = nextVersion(pkgVersion(), info.commits, previous?.version), hash = shellHash(appDir);
    const work = path.join(dir, 'work');
    fs.rmSync(work, { recursive: true, force: true });
    for (const file of BUILD_FILES) { const to = path.join(work, file); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(appDir, file), to); }
    job = { startedAt: new Date().toISOString(), version, log: [] }; lastError = '';
    const push = chunk => { for (const line of String(chunk).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) if (line.trim()) job.log.push(line.slice(0, 300)); if (job.log.length > 200) job.log.splice(0, job.log.length - 200); };
    push(`Construction de Cockpit ${version}${info.commit ? ' (commit ' + info.commit.slice(0, 7) + ')' : ''}…`);
    const child = runner(process.execPath, [path.join(work, 'scripts', 'build-windows.js')], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COCKPIT_WINDOWS_VERSION: version, COCKPIT_BUILD_NAME: 'cockpit-windows-build-' + process.pid } });
    const timer = setTimeout(() => { push('Délai dépassé : construction arrêtée.'); child.kill('SIGTERM'); }, BUILD_TIMEOUT); timer.unref?.();
    child.stdout?.on('data', push); child.stderr?.on('data', push);
    const finish = async code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw Error('La construction a échoué (code ' + code + ').');
        const out = path.join(work, 'dist', 'windows'), files = fs.existsSync(out) ? fs.readdirSync(out) : [];
        const setup = files.find(f => /^Cockpit-Setup-.*\.exe$/.test(f)), portable = files.find(f => /-win-x64\.zip$/.test(f));
        if (!setup) throw Error('Installateur introuvable après la construction.');
        for (const old of fs.readdirSync(dir)) if (/\.(exe|zip)$/.test(old)) fs.rmSync(path.join(dir, old), { force: true });
        const move = name => { const to = path.join(dir, name); fs.renameSync(path.join(out, name), to); return to; };
        const setupFile = move(setup), portableFile = portable ? move(portable) : '';
        const latest = { version, commit: info.commit || '', shellHash: hash, builtAt: new Date().toISOString(), setup: { file: path.basename(setupFile), ...await fileDigest(setupFile) },
          ...(portableFile ? { portable: { file: path.basename(portableFile), ...await fileDigest(portableFile) } } : {}) };
        fs.writeFileSync(latestFile + '.tmp', JSON.stringify(latest, null, 2)); fs.renameSync(latestFile + '.tmp', latestFile);
        push(`Cockpit ${version} prêt : ${setup}.`);
      } catch (e) { lastError = e.message; push(e.message); }
      lastLog = job.log; job = null;
      fs.rmSync(work, { recursive: true, force: true });
    };
    child.on('error', e => { push(e.message); finish(1); });
    child.on('close', code => { if (job) finish(code); });
    return status();
  }

  function download(res, kind) {
    const latest = readLatest(), entry = kind === 'portable' ? latest?.portable : latest?.setup;
    const file = entry && path.join(dir, path.basename(entry.file));
    if (!file || !fs.existsSync(file)) return false;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(file).size, 'Content-Disposition': `attachment; filename="${path.basename(file)}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  async function handle(req, res, url, json) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const route = url.pathname.slice(PREFIX.length).replace(/^\//, ''), m = req.method;
    try {
      if (route === '' && m === 'GET') return json(res, 200, status());
      if (route === 'build' && m === 'POST') return json(res, 202, build());
      if (route === 'download' && (m === 'GET' || m === 'HEAD')) { if (!download(res, url.searchParams.get('kind'))) json(res, 404, { error: 'Aucune application Windows construite pour l’instant.' }); return; }
      return json(res, 404, { error: 'Route inconnue.' });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  }
  return { handle, status, build };
}

module.exports = { createWindowsApp, handles, compareVersions, nextVersion, normalizeRepo, shellHash, SHELL_FILES };
