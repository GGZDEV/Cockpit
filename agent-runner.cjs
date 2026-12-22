'use strict';
// CO-147 · Exécuteur d'agent détaché : le moteur (Claude Code, Codex) tourne hors du service Cockpit, qui peut donc redémarrer
// (publication, mise à jour, panne) sans couper l'exécution. Tout passe par un dossier propre à l'exécution, sans réseau :
//   job.json   programme, arguments, dossier, environnement (lu puis effacé aussitôt : il contient le jeton du moteur)
//   in.jsonl   ordres de Cockpit, un par ligne : { w: texte } { end: true } { stop: true }
//   out.jsonl  sortie du moteur, telle quelle ; err.log : ses erreurs
//   state.json { runner, pid } ; exit.json { code, signal } ou { error } une fois le moteur arrêté
// Lancé en programme (« node agent-runner.cjs <dossier> »), c'est l'exécuteur ; chargé par Cockpit, il fournit create().
const fs = require('node:fs'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');

const TICK = 100;
const writeAtomic = (file, value) => { fs.writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// Lit un fichier qui grandit, depuis la dernière position ; rend les octets ajoutés (au plus 1 Mo à la fois).
function tail(file) {
  let at = 0;
  return () => {
    let fd; try { fd = fs.openSync(file, 'r'); } catch { return null; }
    try {
      const size = fs.fstatSync(fd).size; if (size <= at) return null;
      const chunk = Buffer.alloc(Math.min(size - at, 1024 * 1024)), n = fs.readSync(fd, chunk, 0, chunk.length, at);
      at += n; return chunk.subarray(0, n);
    } finally { fs.closeSync(fd); }
  };
}
// Découpe un flux d'octets en lignes complètes (un caractère accentué coupé entre deux lectures est recollé).
function lineReader(onLine) {
  let rest = Buffer.alloc(0);
  return chunk => { rest = rest.length ? Buffer.concat([rest, chunk]) : chunk; let i; while ((i = rest.indexOf(10)) >= 0) { const line = rest.subarray(0, i).toString('utf8'); rest = rest.subarray(i + 1); if (line.trim()) onLine(line); } };
}

// ----- L'exécuteur ---------------------------------------------------------------------------
function runner(dir) {
  const at = name => path.join(dir, name), job = readJson(at('job.json'));
  fs.rmSync(at('job.json'), { force: true });
  if (!job) return writeAtomic(at('exit.json'), { error: { message: 'Consigne d’exécution illisible.' } });
  const out = fs.openSync(at('out.jsonl'), 'a', 0o600), err = fs.openSync(at('err.log'), 'a', 0o600);
  let child, over = false;
  const finish = value => { if (over) return; over = true; try { writeAtomic(at('exit.json'), value); } catch { /* dossier effacé */ } process.exit(0); };
  try { child = spawn(job.file, job.args, { cwd: job.cwd, env: job.env, stdio: ['pipe', out, err], detached: true }); }
  catch (error) { return finish({ error: { code: error.code, message: error.message } }); }
  child.on('error', error => finish({ error: { code: error.code, message: error.message } }));
  child.stdin.on('error', () => {});
  writeAtomic(at('state.json'), { runner: process.pid, pid: child.pid || 0 });
  const kill = signal => { try { process.kill(-child.pid, signal); } catch { /* déjà arrêté */ } };
  const stop = () => { kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 5000); };
  const read = tail(at('in.jsonl'));
  const feed = lineReader(raw => {
    let order; try { order = JSON.parse(raw); } catch { return; }
    if (order.stop) stop(); else if (order.end) child.stdin.end(); else if (typeof order.w === 'string' && child.stdin.writable) child.stdin.write(order.w);
  });
  let gone = false; // dossier effacé : plus personne ne peut suivre ni arrêter l'agent, il ne doit pas rester orphelin
  setInterval(() => { const chunk = read(); if (chunk) feed(chunk); else if (!gone && !fs.existsSync(dir)) { gone = true; stop(); } }, TICK);
  process.on('SIGTERM', stop);
  child.on('exit', (code, signal) => finish({ code, signal }));
}

// ----- Côté Cockpit --------------------------------------------------------------------------
// systemd : unité utilisateur transitoire, hors du groupe de processus de cockpit-web ; à défaut, processus détaché simple.
function systemdLauncher(execFileImpl = execFile) {
  return (dir, id) => new Promise((resolve, reject) => execFileImpl('systemd-run', ['--user', '--quiet', '--collect', '--unit=cockpit-agent-' + id, '--description=Cockpit · agent',
    '-p', 'UMask=0077', '-p', 'NoNewPrivileges=yes', '--', process.execPath, __filename, dir], { timeout: 15000 }, error => error ? reject(error) : resolve()));
}
const plainLauncher = async dir => { spawn(process.execPath, [__filename, dir], { detached: true, stdio: 'ignore' }).unref(); };

function create({ root, launcher = systemdLauncher(), log = () => {} }) {
  const dirOf = id => path.join(root, String(id).replace(/[^\w-]/g, ''));
  const alive = state => { try { return fs.readFileSync(`/proc/${state.runner}/cmdline`, 'utf8').includes(path.basename(__filename)); } catch { return false; } };
  // Objet au même contrat qu'un processus de child_process (stdin, stdout, stderr, événements), pour direct-harness.cjs.
  function follow(id, { launched = null } = {}) {
    const dir = dirOf(id), at = name => path.join(dir, name), child = new EventEmitter();
    const order = value => { try { fs.appendFileSync(at('in.jsonl'), JSON.stringify(value) + '\n', { mode: 0o600 }); } catch (error) { log('Agent détaché : ' + error.message); } };
    let answered = null;
    Object.assign(child, { detached: true, exitCode: null, pid: 0,
      stdin: Object.assign(new EventEmitter(), { write: w => order({ w: String(w) }), end: w => { if (w) order({ w: String(w) }); order({ end: true }); } }),
      stdout: Object.assign(new EventEmitter(), { setEncoding() {} }), stderr: Object.assign(new EventEmitter(), { setEncoding() {} }),
      cockpitStop: () => order({ stop: true }), cockpitDetach: () => clearInterval(timer),
      // Demandes déjà traitées avant un redémarrage : réponses présentes dans in.jsonl.
      cockpitAnswered: request => { answered ||= new Set([...String((() => { try { return fs.readFileSync(at('in.jsonl'), 'utf8'); } catch { return ''; } })()).matchAll(/\\"request_id\\":\\"([^"\\]+)\\"/g)].map(m => m[1])); return answered.has(request); } });
    const out = tail(at('out.jsonl')), err = tail(at('err.log')), decoder = new (require('node:string_decoder').StringDecoder)('utf8');
    // Tant que la sortie écrite avant la reprise n'est pas relue, l'exécution est « en relecture » (rien n'est rejoué à l'utilisateur).
    let replayTo = 0, seen = 0; if (!launched) try { replayTo = fs.statSync(at('out.jsonl')).size; } catch { /* rien encore */ }
    child.cockpitReplaying = () => seen < replayTo;
    const born = Date.now(); let quiet = 0, ready = launched ? false : true;
    launched?.then(() => { ready = true; }, error => { clearInterval(timer); child.emit('error', error); });
    const pump = () => {
      const exit = readJson(at('exit.json')); // lu avant la sortie : tout ce qui précède l'arrêt est déjà écrit
      let chunk; while ((chunk = out())) { const text = decoder.write(chunk); child.stdout.emit('data', text); seen += chunk.length; }
      while ((chunk = err())) child.stderr.emit('data', chunk.toString('utf8'));
      if (replayTo && seen >= replayTo) { replayTo = 0; child.emit('replayed'); }
      if (exit) {
        clearInterval(timer); child.exitCode = exit.code ?? null;
        if (exit.error) return child.emit('error', Object.assign(new Error(exit.error.message), { code: exit.error.code }));
        return child.emit('close', exit.code, exit.signal);
      }
      if (!ready) return;
      const state = readJson(at('state.json')); if (state) child.pid = state.pid;
      // Exécuteur disparu sans laisser de fin (machine redémarrée, arrêt forcé) : confirmé deux fois avant de conclure.
      if (state ? !alive(state) : Date.now() - born > 20000) { if (++quiet >= 5) { clearInterval(timer); child.lost = true; child.emit('close', null, 'SIGKILL'); } } else quiet = 0;
    };
    const timer = setInterval(() => { try { pump(); } catch (error) { log('Agent détaché : ' + error.message); } }, TICK);
    return child;
  }
  return {
    has: id => fs.existsSync(path.join(dirOf(id), 'in.jsonl')),
    attach: id => follow(id),
    spawn(id, file, args, { cwd, env }) {
      const dir = dirOf(id); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ file, args, cwd, env }), { mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'in.jsonl'), '', { mode: 0o600 });
      return follow(id, { launched: launcher(dir, id).catch(error => { log('systemd-run indisponible, agent lancé dans le service : ' + error.message); return plainLauncher(dir); }) });
    },
    // Fin enregistrée par Cockpit : le dossier ne sert plus.
    forget: id => fs.rmSync(dirOf(id), { recursive: true, force: true }),
    list: () => { try { return fs.readdirSync(root); } catch { return []; } },
    stop: id => { if (fs.existsSync(dirOf(id))) fs.appendFileSync(path.join(dirOf(id), 'in.jsonl'), '{"stop":true}\n'); },
  };
}

module.exports = { create, plainLauncher, systemdLauncher, lineReader };
if (require.main === module) runner(process.argv[2]);
