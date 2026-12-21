'use strict';
// CO-142 : Paramètres › Moteurs — moteur par défaut des nouveaux projets (Claude Code ou Codex/ChatGPT) et réglages associés,
// enregistrés depuis Cockpit sans toucher au serveur. Rangés dans le dossier d'état (engine-settings.json, 0600), hors du clone.
// Le jeton de Claude Code (CLAUDE_CODE_OAUTH_TOKEN, `claude setup-token`) est en écriture seule : le navigateur sait seulement
// s'il existe et d'où il vient. Codex n'a pas de clé : il s'authentifie par la connexion ChatGPT enregistrée dans son CODEX_HOME
// (codex-direct.cjs retire volontairement OPENAI_API_KEY) ; seuls son exécutable et ce dossier se règlent ici.
// Priorité : réglage enregistré ici, puis l'environnement (COCKPIT_CLAUDE_BIN, CLAUDE_CODE_OAUTH_TOKEN, COCKPIT_CODEX_BIN, COCKPIT_CODEX_HOME).
// Le moteur par défaut s'applique tout de suite ; exécutables, jeton et dossier, au prochain démarrage de Cockpit (les moteurs sont créés une fois).
const fs = require('node:fs');
const path = require('node:path');

const ENGINES = ['claude', 'codex'];
const LABELS = { claude: 'Claude Code', codex: 'Codex (ChatGPT)' };
const bad = message => Object.assign(new Error(message), { status: 400 });
const text = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
// Chemin absolu sans caractère de contrôle ; '' = vide, null = invalide.
const absolute = value => { const v = text(value, 1000); if (!v) return ''; return v.length <= 500 && !/[\x00-\x1f]/.test(v) && (path.isAbsolute(v) || path.win32.isAbsolute(v)) ? v : null; };
const validToken = value => /^[\x21-\x7e]{20,500}$/.test(value);

// Réglages lus seulement dans l'environnement : comportement d'avant CO-142.
function fromEnv(env = process.env) {
  const token = text(env.CLAUDE_CODE_OAUTH_TOKEN, 1000);
  return {
    defaultEngine: 'claude',
    claude: { bin: text(env.COCKPIT_CLAUDE_BIN, 500), token, tokenSource: token ? 'environnement' : '' },
    codex: { bin: text(env.COCKPIT_CODEX_BIN, 500), home: text(env.COCKPIT_CODEX_HOME, 500) },
  };
}

function createEngineSettings({ stateDir = '', env = process.env, onChange = () => {} } = {}) {
  const file = stateDir ? path.join(stateDir, 'engine-settings.json') : '';
  const read = () => { if (!file) return {}; try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  function write(data) {
    if (!file) throw Object.assign(new Error('Aucun dossier d’état pour enregistrer les réglages.'), { status: 500 });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.chmodSync(file + '.tmp', 0o600); fs.renameSync(file + '.tmp', file);
  }
  // Réglages effectifs (avec le jeton) : usage serveur uniquement.
  function resolve() {
    const saved = read(), base = fromEnv(env), c = saved.claude || {}, x = saved.codex || {};
    return {
      defaultEngine: ENGINES.includes(saved.defaultEngine) ? saved.defaultEngine : base.defaultEngine,
      claude: { bin: c.bin || base.claude.bin, token: c.token || base.claude.token, tokenSource: c.token ? 'Paramètres' : base.claude.tokenSource },
      codex: { bin: x.bin || base.codex.bin, home: x.home || base.codex.home },
    };
  }
  // Moteur des nouveaux projets.
  const defaultEngine = () => resolve().defaultEngine;
  // Options de création des moteurs (projects.cjs) : seulement ce qui est réglé, le reste garde les valeurs par défaut des moteurs.
  function engineOptions(baseEnv = env) {
    const r = resolve();
    return {
      claude: { ...(r.claude.bin ? { command: r.claude.bin } : {}), ...(r.claude.token && r.claude.tokenSource === 'Paramètres' ? { baseEnv: { ...baseEnv, CLAUDE_CODE_OAUTH_TOKEN: r.claude.token } } : {}) },
      codex: { ...(r.codex.bin ? { command: r.codex.bin } : {}), ...(r.codex.home ? { codexHome: r.codex.home } : {}) },
    };
  }
  // Vue pour le navigateur : jamais le jeton.
  function status() {
    const r = resolve(), saved = read();
    return {
      defaultEngine: r.defaultEngine, engines: ENGINES.map(id => ({ id, label: LABELS[id] })),
      claude: { bin: r.claude.bin, binSaved: !!saved.claude?.bin, tokenSet: !!r.claude.token, tokenSource: r.claude.tokenSource },
      codex: { bin: r.codex.bin, binSaved: !!saved.codex?.bin, home: r.codex.home, homeSaved: !!saved.codex?.home, auth: 'Connexion ChatGPT enregistrée dans CODEX_HOME' },
    };
  }
  // Corps : { defaultEngine, claude: { bin, token }, codex: { bin, home } }. Chemins : '' = effacer. Jeton : chaîne = remplacer,
  // null = effacer, absent ou '' = garder. Tout est validé avant d'écrire : une erreur n'enregistre rien.
  function update(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Réglages invalides.');
    const saved = read(), next = { ...saved, claude: { ...(saved.claude || {}) }, codex: { ...(saved.codex || {}) } };
    if ('defaultEngine' in body) { if (!ENGINES.includes(body.defaultEngine)) throw bad('Moteur inconnu : claude ou codex attendu.'); next.defaultEngine = body.defaultEngine; }
    const paths = { claude: { bin: 'exécutable de Claude Code' }, codex: { bin: 'exécutable de Codex', home: 'dossier CODEX_HOME' } };
    for (const [id, fields] of Object.entries(paths)) {
      const b = body[id]; if (b === undefined) continue;
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad(`${LABELS[id]} : réglages invalides.`);
      for (const [field, label] of Object.entries(fields)) if (field in b) {
        const v = absolute(b[field]); if (v === null) throw bad(`${LABELS[id]} : ${label} invalide, chemin absolu attendu.`);
        if (v) next[id][field] = v; else delete next[id][field];
      }
    }
    const t = body.claude?.token;
    if (t === null) delete next.claude.token;
    else if (typeof t === 'string' && t.trim()) { if (!validToken(t.trim())) throw bad('Claude Code : jeton invalide.'); next.claude.token = t.trim(); }
    for (const id of ENGINES) if (!Object.keys(next[id]).length) delete next[id];
    write(next); onChange(resolve());
    return status();
  }

  async function readJson(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw bad('Requête trop volumineuse.'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw bad('JSON invalide.'); }
  }
  async function handle(req, res, url, json) {
    try {
      if (url.pathname === '/api/engine-settings' && req.method === 'GET') return json(res, 200, status());
      if (url.pathname === '/api/engine-settings' && req.method === 'PUT') return json(res, 200, update(await readJson(req)));
      return json(res, 405, { error: 'Opération indisponible.' });
    } catch (error) { return json(res, error.status || 500, { error: error.status ? error.message : 'Réglages des moteurs indisponibles.' }); }
  }
  return { resolve, defaultEngine, engineOptions, status, update, handle, file };
}

const handles = pathname => pathname === '/api/engine-settings';
module.exports = { createEngineSettings, fromEnv, handles, ENGINES };
