'use strict';
// Construction préalable des Applications (recette Compose, moteur /usr/local/bin/application-deploy).
// Avant d'envoyer une fusion sur GitHub, Cockpit construit l'image Docker exactement comme le fera Deployer :
// même recette, même fichier Compose, même nom de projet, sur une copie propre du commit fusionné (git worktree).
// - La fusion ne se construit pas (ex. deux tâches correctes séparément mais incompatibles une fois réunies) :
//   rien ne part sur GitHub, la production n'est pas touchée et l'erreur exacte est rendue à la tâche.
// - Elle se construit : l'image reste dans le cache Docker local, que Deployer partage (même machine) ;
//   sa propre construction est alors immédiate et le déploiement se réduit au redémarrage du conteneur.
// Désactivable avec COCKPIT_PREBUILD=0.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const APP = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Commande Deployer écrite par scripts/applicationctl.cjs (recipe) : seule cette forme est reconnue.
const COMMAND = /^\/usr\/local\/bin\/application-deploy ([a-z0-9][a-z0-9-]{0,39}) \. ([\w./-]{1,200}) "\$DEPLOY_COMMIT"$/;
const MAX_LINES = 4000;

// Recette de construction d'un projet Cockpit (réglages de déploiement), ou null si ce n'est pas une Application Compose.
function planFor(settings) {
  if (process.env.COCKPIT_PREBUILD === '0') return null;
  const match = COMMAND.exec(String(settings?.config?.deploy_cmd || '').trim());
  if (!match || match[2].split('/').includes('..')) return null;
  return { app: match[1], recipe: match[2] };
}

const inside = (root, value) => {
  const file = path.resolve(root, String(value || ''));
  if (!value || (file !== root && !file.startsWith(root + path.sep))) throw new Error('chemin hors du dépôt : ' + value);
  return file;
};

// Lignes utiles d'un journal de construction Docker : sans le bruit des couches, l'erreur d'abord.
function summarize(lines, max = 40) {
  const useful = lines.map(l => l.replace(/\u001b\[[0-9;]*m/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trimEnd().slice(0, 300))
    .filter(l => l.trim() && !/^\s*---> |^Removing intermediate container|^\s*---> Using cache|^Successfully (built|tagged)/.test(l));
  const errors = useful.filter(l => /\berror\b|ERR!|failed|Failed|cannot|Cannot|not found|returned a non-zero code/i.test(l));
  const tail = useful.slice(-max);
  // Erreurs repérées plus haut que la fin du journal (ex. TypeScript suivi d'un résumé npm) : gardées en tête.
  const extra = errors.filter(l => !tail.includes(l)).slice(0, 10);
  return [...extra, ...tail.slice(extra.length)];
}

function runCommand(command, args, { cwd, env, timeoutMs, onLine, spawnImpl = spawn }) {
  return new Promise(resolve => {
    const lines = []; let rest = '', done = false, timedOut = false;
    const push = chunk => {
      const parts = (rest + chunk).split(/\r?\n|\r/); rest = parts.pop();
      for (const l of parts) { lines.push(l); if (lines.length > MAX_LINES) lines.shift(); onLine?.(l); }
    };
    let child;
    try { child = spawnImpl(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ code: -1, lines: [String(error.message)], timedOut }); return; }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch {} setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000).unref?.(); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', d => push(String(d)));
    child.stderr?.on('data', d => push(String(d)));
    const finish = code => { if (done) return; done = true; clearTimeout(timer); if (rest) lines.push(rest); resolve({ code, lines, timedOut }); };
    child.on('error', error => { lines.push(String(error.message)); finish(-1); });
    child.on('close', code => finish(code ?? -1));
  });
}

function createPrebuilder({ git, run = runCommand, tmpRoot = os.tmpdir(), timeoutMs = 20 * 60000, compose = 'docker-compose', log = () => {} } = {}) {
  // repoDir : copie locale du projet (branche de production, fusion faite, pas encore envoyée). commit : commit fusionné.
  // Résultat : { ok, seconds, lines } — lines : extrait lisible du journal en cas d'échec.
  async function build({ repoDir, commit, app, recipe }) {
    if (!APP.test(app) || !/^[a-f0-9]{7,40}$/.test(commit)) return { ok: false, seconds: 0, lines: ['Identifiant d’application ou commit invalide.'] };
    const started = Date.now(), seconds = () => Math.round((Date.now() - started) / 1000);
    const dir = path.join(tmpRoot, `cockpit-prebuild-${app}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await git(['-C', repoDir, 'worktree', 'add', '-q', '--detach', dir, commit]);
    } catch (error) { return { ok: false, seconds: seconds(), lines: ['Copie du commit fusionné impossible : ' + String(error.message || '').slice(0, 300)] }; }
    try {
      const root = fs.realpathSync(dir);
      let config;
      try {
        const manifest = inside(root, recipe);
        config = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        if (!config || typeof config.compose !== 'string') throw new Error('« compose » manquant');
      } catch (error) { return { ok: false, seconds: seconds(), lines: [`Recette ${recipe} illisible dans la version fusionnée : ${String(error.message).slice(0, 300)}`] }; }
      // Image construite depuis un autre dépôt (« source ») : Deployer la récupère lui-même, rien à vérifier ici.
      if (config.source) return { ok: true, skipped: 'source', seconds: seconds(), lines: [] };
      const file = inside(root, config.compose);
      const env = { ...process.env, APP_IMAGE: `application-${app}:${commit}`, DEPLOY_COMMIT: commit };
      log(`Construction préalable de ${app} (${commit.slice(0, 7)})`);
      const result = await run(compose, ['-p', 'application-' + app, '-f', file, 'build'], { cwd: root, env, timeoutMs });
      if (result.code === 0) return { ok: true, seconds: seconds(), lines: [] };
      const lines = summarize(result.lines);
      if (result.timedOut) lines.push(`Construction interrompue après ${Math.round(timeoutMs / 60000)} min.`);
      return { ok: false, seconds: seconds(), lines: lines.length ? lines : [`${compose} build a échoué (code ${result.code}).`] };
    } finally {
      await git(['-C', repoDir, 'worktree', 'remove', '--force', dir]).catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
      await git(['-C', repoDir, 'worktree', 'prune']).catch(() => {});
    }
  }
  return { build };
}

module.exports = { planFor, createPrebuilder, summarize, runCommand, COMMAND };
