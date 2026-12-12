'use strict';
// CO-78 : quota de l'abonnement Claude (fenêtre de 5 h, semaine) lu comme le fait Claude Code lui-même,
// avec le jeton OAuth déjà présent sur le serveur (~/.claude/.credentials.json). Lecture seule : Cockpit ne renouvelle
// jamais le jeton (Claude Code s'en charge à chaque exécution) et ne l'envoie qu'à api.anthropic.com.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';
const TZ = 'Europe/Paris';
const LABELS = { session: 'Session (5 h)', weekly: 'Semaine' };
const PLANS = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise' };

function credentialsFile(env = process.env) {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json');
}
// Réponse brute → fenêtres utiles. « limits » (format récent) d'abord, sinon five_hour / seven_day.
function parse(raw) {
  const iso = value => { const t = Date.parse(value || ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
  const pct = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : null;
  const windows = [];
  const limits = Array.isArray(raw?.limits) ? raw.limits : [];
  for (const l of limits) {
    const id = l.group === 'session' || l.kind === 'session' ? 'session' : l.kind === 'weekly_all' ? 'weekly' : null;
    if (!id || windows.some(w => w.id === id)) continue;
    const percent = pct(l.percent_precise ?? l.percent);
    if (percent !== null) windows.push({ id, label: LABELS[id], percent, resetsAt: iso(l.resets_at), severity: String(l.severity || 'normal') });
  }
  for (const [key, id] of [['five_hour', 'session'], ['seven_day', 'weekly']]) {
    const w = raw?.[key]; if (!w || windows.some(x => x.id === id)) continue;
    const percent = pct(w.utilization_precise ?? w.utilization);
    if (percent !== null) windows.push({ id, label: LABELS[id], percent, resetsAt: iso(w.resets_at), severity: percent >= 90 ? 'critical' : percent >= 75 ? 'warning' : 'normal' });
  }
  return windows.sort((a, b) => (a.id === 'session' ? -1 : 1) - (b.id === 'session' ? -1 : 1));
}

// Lecture de secours (CO-107) : un jeton « claude setup-token » (CLAUDE_CODE_OAUTH_TOKEN) n'a que le droit user:inference,
// refusé par /api/oauth/usage (403). Un appel minimal à /v1/messages (Haiku, 1 jeton) renvoie les mêmes taux dans ses en-têtes.
const MESSAGES = 'https://api.anthropic.com/v1/messages';
function parseHeaders(get) {
  const windows = [];
  for (const [key, id] of [['5h', 'session'], ['7d', 'weekly']]) {
    const raw = get('anthropic-ratelimit-unified-' + key + '-utilization');
    if (raw == null || raw === '' || !Number.isFinite(Number(raw))) continue;
    const percent = Math.max(0, Math.min(100, Math.round(Number(raw) * 1000) / 10));
    const reset = Number(get('anthropic-ratelimit-unified-' + key + '-reset'));
    const status = String(get('anthropic-ratelimit-unified-' + key + '-status') || '');
    const severity = status === 'rejected' || percent >= 90 ? 'critical' : status === 'allowed_warning' || percent >= 75 ? 'warning' : 'normal';
    windows.push({ id, label: LABELS[id], percent, resetsAt: reset > 0 ? new Date(reset * 1000).toISOString() : null, severity });
  }
  return windows;
}

// Anthropic limite fortement cette lecture (429 + retry-after) : 5 min de cache, 30 s minimum entre deux relectures forcées,
// respect du retry-after, et dernière valeur conservée sur disque pour survivre à un redémarrage.
function createUsage({ fetchImpl = fetch, file = credentialsFile(), env = process.env, probeModel = env.COCKPIT_USAGE_MODEL || 'claude-haiku-5-5', ttl = 5 * 60000, minGap = 30000, clock = Date.now, cacheFile = '' } = {}) {
  let cache = null, pending = null, retryAt = 0, endpointRetryAt = 0;
  try { const saved = cacheFile && JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (saved?.value?.windows) cache = { at: Date.parse(saved.value.fetchedAt) || 0, value: saved.value }; } catch { /* pas encore de valeur */ }
  // Jeton du fichier de Claude Code s'il est valide, sinon jeton longue durée de l'environnement.
  function token() {
    let data, problem;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { problem = error.code === 'ENOENT' ? 'Claude Code n’est pas connecté sur le serveur : aucun abonnement à lire.' : 'Identifiants Claude Code illisibles.'; }
    const o = data?.claudeAiOauth;
    if (!problem && !o?.accessToken) problem = 'Claude Code n’est pas connecté à un abonnement sur le serveur.';
    if (!problem && o.expiresAt && o.expiresAt < clock()) problem = 'Jeton Claude expiré : il sera renouvelé au prochain lancement de Claude Code.';
    const plan = PLANS[o?.subscriptionType] || (o?.subscriptionType ? String(o.subscriptionType) : '');
    if (!problem) return { accessToken: o.accessToken, plan, source: 'file' };
    if (env.CLAUDE_CODE_OAUTH_TOKEN) return { accessToken: env.CLAUDE_CODE_OAUTH_TOKEN, plan, source: 'env' };
    throw Object.assign(new Error(problem), { quiet: true });
  }
  const retryDelay = response => Math.max(60, Math.min(1800, Number(response.headers?.get?.('retry-after')) || 120));
  async function probe({ accessToken, plan }) {
    const response = await fetchImpl(MESSAGES, { method: 'POST', headers: { Authorization: 'Bearer ' + accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'User-Agent': 'cockpit', Accept: 'application/json' },
      body: JSON.stringify({ model: probeModel, max_tokens: 1, system: 'You are Claude Code, Anthropic\'s official CLI for Claude.', messages: [{ role: 'user', content: '.' }] }), redirect: 'error', signal: AbortSignal.timeout(15000) });
    // Même un 429 (quota épuisé) porte les en-têtes de quota.
    const windows = parseHeaders(name => response.headers?.get?.(name));
    if (windows.length) return { plan, windows };
    if (response.status === 401 || response.status === 403) throw new Error('Abonnement Claude refusé (' + response.status + ') : reconnectez Claude Code sur le serveur.');
    if (response.status === 429) {
      const wait = retryDelay(response); retryAt = clock() + wait * 1000;
      throw new Error('Lecture du quota limitée par Anthropic : nouvel essai dans ' + Math.ceil(wait / 60) + ' min.');
    }
    throw new Error(response.ok ? 'Quota Claude non communiqué pour cet abonnement.' : 'Quota Claude indisponible (' + response.status + ').');
  }
  async function load() {
    const auth = token();
    if (auth.source !== 'file' || clock() < endpointRetryAt) return probe(auth);
    const response = await fetchImpl(ENDPOINT, { headers: { Authorization: 'Bearer ' + auth.accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'cockpit', Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (response.status === 401) throw new Error('Abonnement Claude refusé (401) : reconnectez Claude Code sur le serveur.');
    if (response.ok) { const windows = parse(await response.json()); if (windows.length) return { plan: auth.plan, windows }; }
    // 403 (droit user:profile absent), 429 ou panne : on passe par les en-têtes, l'API de quota est laissée au repos.
    endpointRetryAt = clock() + (response.status === 429 ? retryDelay(response) * 1000 : 3600000);
    return probe(auth);
  }
  // En cas d'échec, la dernière valeur connue reste affichée (marquée « stale »).
  async function read({ force = false } = {}) {
    const age = cache ? clock() - cache.at : Infinity;
    if (cache && (age < (force ? minGap : ttl) || clock() < retryAt)) return cache.value;
    if (pending) return pending;
    pending = (async () => {
      try {
        const value = { ...(await load()), fetchedAt: new Date(clock()).toISOString(), timeZone: TZ }; cache = { at: clock(), value };
        if (cacheFile) try { fs.writeFileSync(cacheFile, JSON.stringify({ value })); } catch { /* cache facultatif */ }
        return value;
      } catch (error) {
        const value = cache?.value?.windows?.length ? { ...cache.value, stale: true, error: error.message } : { windows: [], error: error.message, timeZone: TZ };
        cache = { at: Math.max(clock() - ttl + 60000, cache?.at || 0), value }; // nouvel essai dans une minute au plus tôt
        return value;
      } finally { pending = null; }
    })();
    return pending;
  }
  // Date du prochain reset d'une fenêtre, pour programmer une tâche « au reset ».
  async function resetOf(id = 'session') {
    const usage = await read();
    const w = usage.windows.find(x => x.id === id);
    if (!w?.resetsAt) return { at: null, error: usage.error || (id === 'session' ? 'Aucune session de 5 h en cours : le quota est déjà disponible.' : 'Date de reset inconnue.') };
    return { at: w.resetsAt };
  }
  return { read, resetOf };
}

// « 2026-12-07T23:30 » saisi à Paris → instant UTC (heure d'été comprise).
function parisToIso(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const offset = t => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t; };
  let t = wall - offset(wall); t = wall - offset(t);
  return new Date(t).toISOString();
}
const parisLabel = iso => new Date(iso).toLocaleString('fr-FR', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

module.exports = { createUsage, parse, parseHeaders, parisToIso, parisLabel, credentialsFile, TZ };
