'use strict';
// CO-129 · Contrôle d'une tâche par le dépôt lui-même : Cockpit lance `scripts/check.sh` dans le worktree de la tâche, sans agent ni jeton.
// Le résultat décide seul de la sortie de « À valider » : vert → déploiement (ou votre clic sur un projet sensible), rouge → Bloqué.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const h = require('./direct-harness.cjs');

const SCRIPT = path.join('scripts', 'check.sh');
const TIMEOUT_MS = 15 * 60000;
const MAX_LINES = 80;

const has = cwd => !!cwd && fs.existsSync(path.join(cwd, SCRIPT));

// Résout toujours : { ok, code, seconds, timedOut, lines }. Environnement sans secrets (même filtre que les moteurs).
function run(cwd, { timeoutMs = TIMEOUT_MS, env = {}, baseEnv = process.env, spawnImpl = spawn } = {}) {
  const started = Date.now();
  return new Promise(resolve => {
    let out = '', child, timedOut = false, settled = false;
    const done = (code, error) => {
      if (settled) return; settled = true; clearTimeout(timer);
      const lines = h.redact((out + (error ? '\n' + error : '')).replace(/\x1b\[[0-9;]*m/g, '')).split('\n').map(l => l.replace(/\s+$/, '')).filter(Boolean).slice(-MAX_LINES);
      resolve({ ok: code === 0 && !timedOut && !error, code: timedOut ? null : code, seconds: Math.round((Date.now() - started) / 1000), timedOut, lines });
    };
    try {
      child = spawnImpl('bash', [SCRIPT], { cwd, env: h.childEnv(baseEnv, { set: { CI: '1', ...env } }), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    } catch (error) { return done(null, error.message); }
    const timer = setTimeout(() => { timedOut = true; h.killTree(child); }, timeoutMs);
    const take = chunk => { out = (out + chunk).slice(-64000); };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', error => done(null, error.code === 'ENOENT' ? 'bash introuvable sur ce PC' : error.message));
    child.on('close', code => done(code));
  });
}

module.exports = { has, run, SCRIPT };
