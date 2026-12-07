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

// Anthropic limite fortement cette lecture (429 + retry-after) : 5 min de cache, 30 s minimum entre deux relectures forcées,
// respect du retry-after, et dernière valeur conservée sur disque pour survivre à un redémarrage.
function createUsage({ fetchImpl = fetch, file = credentialsFile(), ttl = 5 * 60000, minGap = 30000, clock = Date.now, cacheFile = '' } = {}) {
  let cache = null, pending = null, retryAt = 0;
  try { const saved = cacheFile && JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (saved?.value?.windows) cache = { at: Date.parse(saved.value.fetchedAt) || 0, value: saved.value }; } catch { /* pas encore de valeur */ }
  function token() {
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw Object.assign(new Error(error.code === 'ENOENT' ? 'Claude Code n’est pas connecté sur le serveur : aucun abonnement à lire.' : 'Identifiants Claude Code illisibles.'), { quiet: true }); }
    const o = data?.claudeAiOauth;
    if (!o?.accessToken) throw Object.assign(new Error('Claude Code n’est pas connecté à un abonnement sur le serveur.'), { quiet: true });
    if (o.expiresAt && o.expiresAt < clock()) throw Object.assign(new Error('Jeton Claude expiré : il sera renouvelé au prochain lancement de Claude Code.'), { quiet: true });
    return { accessToken: o.accessToken, plan: PLANS[o.subscriptionType] || (o.subscriptionType ? String(o.subscriptionType) : '') };
  }
  async function load() {
    const { accessToken, plan } = token();
    const response = await fetchImpl(ENDPOINT, { headers: { Authorization: 'Bearer ' + accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'cockpit', Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (response.status === 401 || response.status === 403) throw new Error('Abonnement Claude refusé (' + response.status + ') : reconnectez Claude Code sur le serveur.');
    if (response.status === 429) {
      const wait = Math.max(60, Math.min(1800, Number(response.headers?.get?.('retry-after')) || 120));
      retryAt = clock() + wait * 1000;
      throw new Error('Lecture du quota limitée par Anthropic : nouvel essai dans ' + Math.ceil(wait / 60) + ' min.');
    }
    if (!response.ok) throw new Error('Quota Claude indisponible (' + response.status + ').');
    const windows = parse(await response.json());
    if (!windows.length) throw new Error('Quota Claude non communiqué pour cet abonnement.');
    return { plan, windows };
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

module.exports = { createUsage, parse, parisToIso, parisLabel, credentialsFile, TZ };
