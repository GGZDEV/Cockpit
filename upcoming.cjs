'use strict';
// CO-127 : module « À venir » — prochains épisodes et sorties, rassemblés par le serveur Cockpit (/api/upcoming).
// Le navigateur ne voit jamais une clé : Sonarr et Seerr sont interrogés ici, avec les secrets du serveur
// (Paramètres › Médias, media-settings.cjs ; sinon les variables de web.env ci-dessous), et le résultat est gardé 20 minutes.
//
// Sources :
//   sonarr  /api/v3/calendar de chaque Sonarr (détectés via Seerr, ou renseigné à la main), ±30 jours       COCKPIT_SONARR_URL, COCKPIT_SONARR_API_KEY_FILE, COCKPIT_SONARR_WEB_URL
//           épisodes à venir, et épisodes déjà diffusés mais absents (« en retard »)
//   seerr   watchlist (/api/v1/discover/watchlist) + demandes (/api/v1/request)      COCKPIT_SEERR_URL, COCKPIT_SEERR_API_KEY_FILE, COCKPIT_SEERR_WEB_URL
//           dont la sortie (film) ou le prochain épisode (série) est à venir. Les dates viennent des fiches
//           TMDB que Seerr sert lui-même (/api/v1/movie/:id, /api/v1/tv/:id) : aucune clé TMDB n'est nécessaire.
// Les liens « Jellyfin » passent par la recherche de la page Streaming de Cockpit (même mécanisme que « À traiter »).
const { fromEnv } = require('./media-settings.cjs');

const TTL = 20 * 60000, FORCE_GAP = 30000, TIMEOUT = 10000, DAY = 86400000;
const WINDOW = 30, HORIZON = 365, MAX_TITLES = 60, PARALLEL = 6;
const SOURCES = { sonarr: 'Sonarr', seerr: 'Seerr' };
const REQUEST_STATUS = { 1: 'Demande en attente', 2: 'Demande approuvée', 3: 'Demande refusée', 4: 'Demande en échec', 5: 'Demande traitée' };
const MEDIA_STATUS = { 3: 'En cours de traitement', 4: 'Partiellement disponible', 5: 'Disponible' };

const line = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const pad = n => String(n).padStart(2, '0');
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }; // date locale du serveur
const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
class SourceError extends Error {}

// Code d'épisode : S02E05, ou S02E05–E08 pour plusieurs épisodes publiés ensemble.
function episodeCode(season, first, last = first) {
  if (!Number.isInteger(season) || !Number.isInteger(first)) return '';
  return `S${pad(season)}E${pad(first)}` + (Number.isInteger(last) && last !== first ? `–E${pad(last)}` : '');
}

// En retard d'abord (le plus récent en tête), puis à venir dans l'ordre chronologique.
function sortItems(items) {
  const at = item => isDay(item.date) ? Date.parse(item.date + 'T12:00:00') : Date.parse(item.date) || 0;
  return [...items].sort((a, b) => (b.late - a.late) || (a.late ? at(b) - at(a) : at(a) - at(b)) || a.title.localeCompare(b.title));
}

async function pool(list, size, worker) {
  const out = new Array(list.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await worker(list[i]); } }));
  return out;
}

function createUpcoming({ env = process.env, media = null, fetchImpl = fetch, now = () => Date.now(), ttl = TTL } = {}) {
  // Réglages d'un service : Paramètres › Médias s'ils existent, sinon web.env. null = non configuré.
  const config = service => {
    const c = media ? media.resolve(service) : fromEnv(env, service);
    if (!c.url && !c.key) return null;
    if (!c.url) throw new SourceError('adresse manquante (Paramètres › Médias)');
    if (!c.key) throw new SourceError(c.keySource === 'fichier illisible' ? 'clé illisible' : 'clé manquante (Paramètres › Médias)');
    return c;
  };
  let cache = null, pending = null, lastForced = 0;

  async function getJson(url, headers) {
    let response;
    try { response = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT), redirect: 'error' }); }
    catch (error) { throw new SourceError(error.name === 'TimeoutError' ? 'ne répond pas à temps' : 'injoignable'); }
    if (response.status === 401 || response.status === 403) throw new SourceError('accès refusé (clé invalide ?)');
    if (!response.ok) throw new SourceError('erreur ' + response.status);
    try { return await response.json(); } catch { throw new SourceError('réponse illisible'); }
  }

  // ----- Sonarr : épisodes des séries suivies, sur tous les serveurs (détectés via Seerr ou renseignés) ----------------
  async function sonarrServers() {
    if (media?.sonarrServers) return media.sonarrServers();
    const c = config('sonarr');
    return { servers: c ? [{ id: 'env', name: 'Sonarr', url: c.url, web: c.web, key: c.key }] : [], notes: [] };
  }
  async function fromSonarr() {
    const { servers, notes } = await sonarrServers();
    if (!servers.length) { if (notes.length) throw new SourceError(notes[0]); return null; }
    const t = now(), start = new Date(t - WINDOW * DAY), end = new Date(t + WINDOW * DAY);
    const query = new URLSearchParams({ start: start.toISOString(), end: end.toISOString(), includeSeries: 'true', unmonitored: 'false' });
    const results = await Promise.all(servers.map(server => getJson(`${server.url}/api/v3/calendar?${query}`, { 'X-Api-Key': server.key })
      .then(list => ({ server, list: Array.isArray(list) ? list : [] }), error => ({ server, error: error instanceof SourceError ? error.message : 'erreur inattendue' }))));
    const ok = results.filter(r => !r.error), failed = results.filter(r => r.error);
    const named = r => servers.length > 1 ? r.server.name + ' : ' + r.error : r.error;
    if (!ok.length) throw new SourceError(failed.map(named).join(' · '));
    // Un même épisode peut être suivi par deux serveurs (HD et 4K) : une seule ligne, « téléchargé » s'il l'est quelque part.
    const episodes = new Map();
    for (const { server, list } of ok) for (const e of list) {
      const series = e.series || {}, seriesKey = series.tvdbId ? 'tvdb' + series.tvdbId : server.id + ':' + e.seriesId;
      const k = `${seriesKey}|${e.seasonNumber}|${e.episodeNumber}`, seen = episodes.get(k);
      if (seen) { seen.hasFile = seen.hasFile || !!e.hasFile; if (!seen.servers.includes(server)) seen.servers.push(server); continue; }
      episodes.set(k, { ...e, seriesKey, hasFile: !!e.hasFile, servers: [server] });
    }
    const groups = new Map();
    for (const e of episodes.values()) {
      const when = Date.parse(e.airDateUtc || '');
      if (!Number.isFinite(when) || e.monitored === false || e.series?.monitored === false) continue;
      const aired = when <= t, late = aired && !e.hasFile;
      if (aired && !late) continue; // déjà diffusé et téléchargé : plus « à venir »
      if (Number(e.seasonNumber) === 0 && aired) continue; // épisodes spéciaux manquants : bruit
      const k = `${e.seriesKey}|${e.seasonNumber}|${e.airDateUtc}|${late}`;
      const g = groups.get(k) || groups.set(k, { series: e.series || {}, late, when, season: Number(e.seasonNumber), episodes: [] }).get(k);
      g.episodes.push(e);
    }
    const items = [...groups.values()].map(g => {
      const eps = g.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber), first = eps[0], last = eps[eps.length - 1], s = g.series;
      const title = line(s.title || first.seriesTitle || 'Série', 120);
      const on = [...new Set(eps.flatMap(e => e.servers))];
      const links = on.filter(server => server.web && s.titleSlug).map(server => ({ label: servers.length > 1 ? server.name : 'Sonarr', target: { type: 'url', url: `${server.web}/series/${encodeURIComponent(s.titleSlug)}` } }));
      if (s.statistics?.episodeFileCount > 0 || s.statistics?.sizeOnDisk > 0 || eps.some(e => e.hasFile)) links.push({ label: 'Jellyfin', target: { type: 'streaming', query: title } });
      return {
        id: `sonarr:${first.seriesKey}:${g.season}:${first.episodeNumber}`, source: 'sonarr', kind: 'episode', title,
        code: episodeCode(g.season, Number(first.episodeNumber), Number(last.episodeNumber)),
        subtitle: eps.length > 1 ? `${eps.length} épisodes` : line(first.title, 120),
        date: new Date(g.when).toISOString(), allDay: false, late: g.late,
        status: g.late ? 'Diffusé, pas encore téléchargé' : line(s.network, 40),
        tvdbId: Number(s.tvdbId) || 0, tmdbId: Number(s.tmdbId) || 0, links,
      };
    });
    const where = servers.length > 1 || servers[0].from === 'Seerr' ? `${servers.length} serveur${servers.length > 1 ? 's' : ''} : ${servers.map(x => x.name + (x.from === 'Seerr' ? ' (via Seerr)' : '')).join(', ')}` : '';
    const note = [where, ...failed.map(r => r.server.name + ' en panne (' + r.error + ')'), ...notes].filter(Boolean).join(' · ');
    return { items, note };
  }

  // ----- Seerr : watchlist et demandes dont la sortie est à venir ----------------------------------------------
  // Film : prochaine date parmi la sortie (releaseDate) et les sorties numérique / physique (types TMDB 4 et 5).
  function movieDate(d, today, limit) {
    const dates = [{ date: String(d.releaseDate || '').slice(0, 10), label: 'Sortie' }];
    for (const country of d.releases?.results || []) for (const r of country.release_dates || []) {
      if ([4, 5].includes(Number(r.type))) dates.push({ date: String(r.release_date || '').slice(0, 10), label: Number(r.type) === 4 ? 'Sortie numérique' : 'Sortie physique' });
    }
    return dates.filter(x => isDay(x.date) && x.date >= today && x.date <= limit).sort((a, b) => a.date.localeCompare(b.date))[0] || null;
  }
  function tvDate(d, today, limit) {
    const next = d.nextEpisodeToAir;
    if (next && isDay(next.airDate) && next.airDate >= today && next.airDate <= limit) return { date: next.airDate, season: Number(next.seasonNumber), episode: Number(next.episodeNumber), name: line(next.name, 120) };
    if (isDay(d.firstAirDate) && d.firstAirDate >= today && d.firstAirDate <= limit) return { date: d.firstAirDate, season: 1, episode: 1, name: 'Première diffusion' };
    return null;
  }
  async function fromSeerr() {
    const c = config('seerr'); if (!c) return null;
    const { url: base, key, web } = c;
    const headers = { 'X-Api-Key': key }, wanted = new Map(), notes = [];
    const add = (mediaType, tmdbId, info) => {
      if (!['movie', 'tv'].includes(mediaType) || !Number.isInteger(tmdbId) || tmdbId <= 0) return;
      const k = mediaType + ':' + tmdbId; wanted.set(k, { mediaType, tmdbId, ...wanted.get(k), ...info });
    };
    // Demandes (toutes, les plus récentes d'abord) : la source sûre, disponible pour tout compte Seerr.
    const requests = await getJson(`${base}/api/v1/request?take=100&skip=0&sort=added&filter=all`, headers);
    for (const r of requests?.results || []) {
      if (Number(r.status) === 3) continue; // refusée
      const m = r.media || {};
      add(m.mediaType || r.type, Number(m.tmdbId), { request: REQUEST_STATUS[r.status] || 'Demandée', mediaStatus: Number(m.status) || 0 });
    }
    // Watchlist de l'utilisateur de la clé (administrateur Seerr) ; facultative : une erreur ne masque pas les demandes.
    try {
      for (let page = 1, pages = 1; page <= Math.min(pages, 3); page++) {
        const w = await getJson(`${base}/api/v1/discover/watchlist?page=${page}`, headers);
        pages = Number(w?.totalPages) || 1;
        for (const x of w?.results || []) add(x.mediaType, Number(x.tmdbId), { watchlist: true });
      }
    } catch (error) { notes.push('watchlist indisponible (' + (error instanceof SourceError ? error.message : 'erreur') + ')'); }
    const t = now(), today = dayKey(t), limit = dayKey(t + HORIZON * DAY);
    const list = [...wanted.values()].slice(0, MAX_TITLES);
    const items = await pool(list, PARALLEL, async w => {
      let d;
      try { d = await getJson(`${base}/api/v1/${w.mediaType}/${w.tmdbId}`, headers); } catch { return null; }
      const title = line(d?.title || d?.name || '', 120); if (!title) return null;
      const status = w.request ? (MEDIA_STATUS[w.mediaStatus] && w.mediaStatus >= 4 ? MEDIA_STATUS[w.mediaStatus] : w.request) : 'Dans la watchlist';
      const links = [{ label: 'Seerr', target: { type: 'url', url: `${web}/${w.mediaType}/${w.tmdbId}` } }];
      const inJellyfin = [4, 5].includes(Number(d?.mediaInfo?.status ?? w.mediaStatus));
      if (inJellyfin) links.push({ label: 'Jellyfin', target: { type: 'streaming', query: title } });
      if (w.mediaType === 'movie') {
        if (Number(d?.mediaInfo?.status) === 5) return null; // déjà disponible : rien à attendre
        const next = movieDate(d, today, limit); if (!next) return null;
        return { id: `seerr:movie:${w.tmdbId}`, source: 'seerr', kind: 'movie', title, code: '', subtitle: next.label, date: next.date, allDay: true, late: false, status, watchlist: !!w.watchlist, requested: !!w.request, tmdbId: w.tmdbId, links };
      }
      const next = tvDate(d, today, limit); if (!next) return null;
      return { id: `seerr:tv:${w.tmdbId}`, source: 'seerr', kind: 'episode', title, code: episodeCode(next.season, next.episode), subtitle: next.name, date: next.date, allDay: true, late: false, status, watchlist: !!w.watchlist, requested: !!w.request, tmdbId: w.tmdbId, tvdbId: Number(d?.externalIds?.tvdbId) || 0, links };
    });
    return { items: items.filter(Boolean), note: notes.join(' · ') };
  }

  const READERS = { sonarr: fromSonarr, seerr: fromSeerr };
  async function collect() {
    const results = await Promise.all(Object.entries(READERS).map(async ([id, read]) => {
      try {
        const out = await read();
        if (out === null) return { id, label: SOURCES[id], configured: false, ok: false, items: [] };
        const items = Array.isArray(out) ? out : out.items;
        return { id, label: SOURCES[id], configured: true, ok: true, items, ...(out.note ? { note: out.note } : {}) };
      } catch (error) { return { id, label: SOURCES[id], configured: true, ok: false, error: error instanceof SourceError ? error.message : 'erreur inattendue', items: [] }; }
    }));
    // Une série suivie par Sonarr et demandée dans Seerr n'apparaît qu'une fois : Sonarr donne l'heure exacte.
    const sonarr = results.find(r => r.id === 'sonarr').items;
    const tvdb = new Set(sonarr.map(i => i.tvdbId).filter(Boolean)), tmdb = new Set(sonarr.map(i => i.tmdbId).filter(Boolean));
    const seerr = results.find(r => r.id === 'seerr');
    seerr.items = seerr.items.filter(i => i.kind === 'movie' || !(tvdb.has(i.tvdbId) || tmdb.has(i.tmdbId)));
    const items = sortItems(results.flatMap(r => r.items)).map(({ tvdbId, tmdbId, ...item }) => ({ ...item, sourceLabel: SOURCES[item.source] }));
    return { generatedAt: new Date(now()).toISOString(), items, sources: results.map(({ items: list, ...r }) => ({ ...r, count: list.length })) };
  }
  async function snapshot({ force = false } = {}) {
    const t = now();
    if (force && t - lastForced >= FORCE_GAP) { lastForced = t; cache = null; }
    if (cache && t - cache.at < ttl) return cache.value;
    if (!pending) pending = collect().then(value => { cache = { at: now(), value }; return value; }).finally(() => { pending = null; });
    return pending;
  }

  async function handle(req, res, url, json) {
    if (url.pathname === '/api/upcoming' && req.method === 'GET') return json(res, 200, await snapshot({ force: url.searchParams.get('refresh') === '1' }));
    return json(res, 405, { error: 'Opération indisponible.' });
  }
  const invalidate = () => { cache = null; };
  return { handle, snapshot, invalidate };
}

const handles = pathname => pathname === '/api/upcoming';
module.exports = { createUpcoming, handles, sortItems, episodeCode, SOURCES };
