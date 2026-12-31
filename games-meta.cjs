'use strict';
// CO-116 : fiches des jeux recoupées en ligne, sans clé ni dépendance.
// - Steam (API publiques du magasin) : recherche par nom, visuels de bibliothèque à jour (adresses avec empreinte des
//   jeux récents), description, développeurs, date, étiquettes, avis des joueurs, captures, bandes-annonces, Metacritic.
// - Backloggd : note moyenne des joueurs (sur 5), jaquette IGDB pour les jeux absents de Steam (Riot, jeux libres…).
// Tout est gardé dans $COCKPIT_STATE_DIR/games-meta.json : si un service ne répond plus, la dernière fiche reste.
const fs = require('node:fs');
const path = require('node:path');

const STORE = 'https://store.steampowered.com', API = 'https://api.steampowered.com';
const CDN = 'https://shared.akamai.steamstatic.com/store_item_assets/', OLD_CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps/';
const VIDEO = 'https://video.akamai.steamstatic.com/store_trailers/', BACKLOGGD = 'https://backloggd.com';
const DAY = 86400000;
// Délai minimal entre deux appels à un même service (limites de Steam : ~200 fiches / 5 min).
const SPACING = { store: 1600, api: 400, backloggd: 2500, cdn: 150 };

// Nom comparable : sans accents, marques, ponctuation ni casse (« Dead Cells: Return… » = « dead cells return… »).
function normName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[™®©]/g, '').replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
const tokens = s => new Set(normName(s).split(' ').filter(Boolean));
function similarity(a, b) {
  const x = tokens(a), y = tokens(b); if (!x.size || !y.size) return 0;
  let common = 0; for (const t of x) if (y.has(t)) common++;
  return common / (x.size + y.size - common);
}
// Meilleur résultat d'une recherche : nom identique d'abord, sinon très proche (« strict » : identique seulement).
function bestMatch(title, results, { strict = false } = {}) {
  const n = normName(title); if (!n) return null;
  const exact = results.find(r => normName(r.name) === n);
  if (exact || strict) return exact || null;
  let best = null, score = 0;
  for (const r of results.slice(0, 5)) { const s = similarity(title, r.name); if (s > score) { best = r; score = s; } }
  if (score >= 0.75) return best;
  // « Dead Cells Return to Castlevania » (dossier d'un jeu + extension) → « Dead Cells ».
  const prefix = results.filter(r => { const x = normName(r.name); return x.includes(' ') && n.startsWith(x + ' '); }).sort((a, b) => normName(b.name).length - normName(a.name).length);
  return prefix[0] || null;
}
const stripHtml = s => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|h\d|li)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
const httpsUrl = s => /^https:\/\/[^\s"'<>]+$/.test(String(s || '')) ? String(s) : '';

// Fiche du magasin (IStoreBrowseService/GetItems) → forme rangée dans le cache.
function storeItem(item, tagNames = {}) {
  if (!item || item.success !== 1 || !item.appid) return null;
  const a = item.assets || {}, fmt = String(a.asset_url_format || ''), asset = f => f && fmt.includes('${FILENAME}') ? CDN + fmt.replace('${FILENAME}', f) : '';
  const r = item.reviews?.summary_filtered;
  const tr = (item.trailers?.highlights || []).concat(item.trailers?.other_trailers || []).slice(0, 4).map(t => {
    const file = f => (t.trailer_url_format || '').includes('${FILENAME}') ? CDN + t.trailer_url_format.replace('${FILENAME}', f) : '';
    const micro = (t.microtrailer || []).find(m => m.type === 'video/mp4')?.filename;
    const hls = (t.adaptive_trailers || []).find(m => m.encoding === 'hls_h264')?.cdn_path;
    const movie = /^(\d+)\//.exec(t.screenshot_full || '')?.[1];
    return { name: String(t.trailer_name || 'Bande-annonce').slice(0, 120), poster: file(t.screenshot_full), micro: micro ? VIDEO + micro : '', hls: hls ? VIDEO + hls : '', movie: movie || '' };
  }).filter(t => t.micro || t.hls);
  const shots = (item.screenshots?.all_ages_screenshots || []).concat(item.screenshots?.mature_content_screenshots || []).slice(0, 14).map(s => {
    const full = CDN + s.filename; return { full, thumb: full.replace(/\.jpg(\?|$)/, '.600x338.jpg$1') };
  });
  const date = item.release?.steam_release_date || item.release?.original_release_date;
  return {
    appid: String(item.appid), name: String(item.name || ''), type: Number(item.type) || 0,
    short: stripHtml(item.basic_info?.short_description).slice(0, 1200),
    developers: (item.basic_info?.developers || []).map(d => d.name).filter(Boolean).slice(0, 4),
    publishers: (item.basic_info?.publishers || []).map(d => d.name).filter(Boolean).slice(0, 4),
    released: date ? new Date(date * 1000).toISOString().slice(0, 10) : '', comingSoon: !!item.release?.is_coming_soon, earlyAccess: !!item.is_early_access,
    tags: (item.tagids || []).map(id => tagNames[id]).filter(Boolean).slice(0, 8),
    reviews: r?.review_count ? { percent: r.percent_positive, count: r.review_count, label: String(r.review_score_label || '') } : null,
    images: { cover: asset(a.library_capsule_2x || a.library_capsule), hero: asset(a.library_hero_2x || a.library_hero), header: asset(a.header), capsule: asset(a.main_capsule) },
    screenshots: shots, trailers: tr, parent: item.related_items?.parent_appid ? String(item.related_items.parent_appid) : '',
  };
}
// Fiche détaillée (api/appdetails) : description longue, genres, Metacritic, site.
function appDetails(data) {
  if (!data?.success || !data.data) return null;
  const d = data.data;
  return {
    about: stripHtml(d.about_the_game || d.detailed_description).slice(0, 6000),
    genres: (d.genres || []).map(g => g.description).filter(Boolean).slice(0, 8),
    metacritic: d.metacritic?.score ? { score: Number(d.metacritic.score), url: httpsUrl(d.metacritic.url) } : null,
    website: httpsUrl(d.website), controller: String(d.controller_support || ''), releaseText: String(d.release_date?.date || ''),
  };
}
// Page d'un jeu sur Backloggd : bloc JSON-LD « AggregateRating » (note sur 5, nombre de notes, jaquette IGDB).
function backloggdPage(html) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(String(html || '')); if (!m) return null;
  let d; try { d = JSON.parse(m[1]); } catch { return null; }
  const cover = httpsUrl(String(d.itemReviewed?.image || '').replace(/^\/\//, 'https://')).replace('/t_cover_big/', '/t_cover_big_2x/');
  const rating = Number(d.ratingValue), count = Number(d.ratingCount);
  return { rating: Number.isFinite(rating) ? Math.round(rating * 100) / 100 : null, count: Number.isFinite(count) ? count : 0, cover, name: String(d.itemReviewed?.name || ''), summary: String(d.itemReviewed?.description || '').slice(0, 2000) };
}

function createGamesMeta({ stateDir, fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), spacing = SPACING } = {}) {
  const file = path.join(stateDir, 'games-meta.json');
  let cache = null, saveTimer = null;
  function load() {
    if (cache) return cache;
    try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cache = {}; }
    for (const k of ['steam', 'search', 'backloggd', 'logos']) if (!cache[k] || typeof cache[k] !== 'object') cache[k] = {};
    return cache;
  }
  function save(soon = true) {
    clearTimeout(saveTimer);
    const write = () => { saveTimer = null; try { if (!fs.existsSync(stateDir)) return; const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 }); fs.renameSync(tmp, file); } catch {} };
    if (soon) { saveTimer = setTimeout(write, 1500); saveTimer.unref?.(); } else write();
  }
  // File d'attente par service : un appel à la fois, espacés.
  const lanes = {};
  function lane(name, fn) {
    const l = lanes[name] ||= { last: 0, chain: Promise.resolve() };
    const run = l.chain.then(async () => {
      const wait = l.last + (spacing[name] || 0) - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
      try { return await fn(); } finally { l.last = Date.now(); }
    });
    l.chain = run.catch(() => {}); return run;
  }
  async function get(laneName, url, { type = 'json', method = 'GET', headers = {} } = {}) {
    return lane(laneName, async () => {
      const res = await fetchImpl(url, { method, headers: { 'User-Agent': 'Mozilla/5.0 (Cockpit)', Accept: type === 'json' ? 'application/json' : 'text/html,*/*', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
      if (method === 'HEAD') return res.ok;
      if (!res.ok) throw Object.assign(Error('HTTP ' + res.status), { status: res.status });
      return type === 'json' ? res.json() : res.text();
    });
  }

  let tagNames = null;
  async function tags() {
    const c = load();
    if (c.tags && now() - (c.tagsAt || 0) < 30 * DAY) return c.tags;
    if (tagNames) return tagNames;
    try { const d = await get('api', API + '/IStoreService/GetTagList/v1/?language=french'); tagNames = Object.fromEntries((d?.response?.tags || []).map(t => [t.tagid, t.name])); c.tags = tagNames; c.tagsAt = now(); save(); }
    catch { tagNames = c.tags || {}; }
    return tagNames;
  }

  async function search(q) {
    const key = normName(q).slice(0, 80); if (!key) return [];
    const c = load(), hit = c.search[key];
    if (hit && now() - hit.at < DAY) return hit.results;
    try {
      const d = await get('store', `${STORE}/api/storesearch/?term=${encodeURIComponent(String(q).slice(0, 80))}&l=french&cc=FR`);
      const results = (d?.items || []).filter(i => i.type === 'app' && i.id).slice(0, 12).map(i => ({ appid: String(i.id), name: String(i.name || ''), image: httpsUrl(i.tiny_image), metascore: Number(i.metascore) || null }));
      c.search[key] = { at: now(), results }; save(); return results;
    } catch (e) { if (hit) return hit.results; throw e; }
  }

  // Fiches du magasin par lots de 50 ; renvoie celles qui sont (désormais) en cache.
  async function items(appids, { maxAge = 14 * DAY } = {}) {
    const c = load(), ids = [...new Set(appids.map(String).filter(id => /^\d{1,10}$/.test(id)))];
    const stale = ids.filter(id => !c.steam[id] || now() - (c.steam[id].at || 0) > maxAge);
    if (stale.length) {
      const names = await tags();
      for (let i = 0; i < stale.length; i += 50) {
        const batch = stale.slice(i, i + 50);
        const input = { ids: batch.map(id => ({ appid: Number(id) })), context: { language: 'french', country_code: 'FR' },
          data_request: { include_assets: true, include_basic_info: true, include_release: true, include_reviews: true, include_screenshots: true, include_trailers: true, include_tag_count: 8 } };
        try {
          const d = await get('api', API + '/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify(input)));
          const got = new Set();
          for (const it of d?.response?.store_items || []) {
            const s = storeItem(it, names); if (!s) continue;
            got.add(s.appid); c.steam[s.appid] = { ...c.steam[s.appid], ...s, at: now() };
          }
          // Application retirée du magasin : on note l'absence pour ne pas redemander sans cesse.
          for (const id of batch) if (!got.has(id)) c.steam[id] = { ...(c.steam[id] || { appid: id, missing: true }), at: now() };
          save();
        } catch {}
      }
    }
    return Object.fromEntries(ids.filter(id => c.steam[id] && !c.steam[id].missing).map(id => [id, c.steam[id]]));
  }
  const seenAt = appid => load().steam[String(appid)]?.at || 0; // dernière réponse du magasin pour ce jeu
  const cached = appid => { const s = load().steam[String(appid)]; return s && !s.missing ? s : null; };

  // Détails (Metacritic, genres, description longue) et logo vérifié : à l'ouverture d'une fiche.
  async function details(appid, { maxAge = 30 * DAY } = {}) {
    const c = load(), id = String(appid);
    if (!/^\d{1,10}$/.test(id)) return null;
    await items([id]);
    const s = c.steam[id]; if (!s || s.missing) return null;
    if (!s.details || now() - (s.detailsAt || 0) > maxAge) {
      try {
        const d = await get('store', `${STORE}/api/appdetails?appids=${id}&l=french&cc=FR`);
        const det = appDetails(d?.[id]); if (det) { s.details = det; s.detailsAt = now(); }
      } catch {}
    }
    if (s.logo === undefined || now() - (s.logoAt || 0) > maxAge) {
      for (const u of [CDN + `steam/apps/${id}/logo.png`, OLD_CDN + `${id}/logo.png`]) {
        let ok = false; try { ok = await get('cdn', u, { method: 'HEAD' }); } catch {}
        if (ok) { s.logo = u; break; }
        s.logo = '';
      }
      s.logoAt = now();
    }
    // Bande-annonce complète en MP4 (anciens jeux) ; sinon flux HLS ou courte boucle.
    const t = s.trailers?.[0];
    if (t?.movie && t.mp4 === undefined) {
      const u = `https://cdn.akamai.steamstatic.com/steam/apps/${t.movie}/movie_max.mp4`;
      let ok = false; try { ok = await get('cdn', u, { method: 'HEAD' }); } catch {}
      t.mp4 = ok ? u : '';
    }
    save(); return s;
  }

  async function backloggd(title, { maxAge = 7 * DAY } = {}) {
    const key = normName(title).slice(0, 120); if (!key) return null;
    const c = load(), hit = c.backloggd[key];
    if (hit && now() - hit.at < (hit.slug ? maxAge : 3 * DAY)) return hit.slug ? hit : null;
    try {
      const d = await get('backloggd', `${BACKLOGGD}/autocomplete.json?query=${encodeURIComponent(String(title).slice(0, 100))}`);
      const results = (d?.suggestions || []).map(s => ({ name: String(s.data?.title || s.value || ''), slug: String(s.data?.slug || ''), year: String(s.data?.year || '') })).filter(s => /^[a-z0-9-]+$/.test(s.slug));
      const m = bestMatch(title, results);
      if (!m) { c.backloggd[key] = { at: now(), slug: '' }; save(); return null; }
      const page = backloggdPage(await get('backloggd', `${BACKLOGGD}/games/${m.slug}/`, { type: 'text' }));
      c.backloggd[key] = { at: now(), slug: m.slug, year: m.year, url: `${BACKLOGGD}/games/${m.slug}/`, ...(page || {}) }; save();
      return c.backloggd[key];
    } catch { return hit?.slug ? hit : null; }
  }
  const backloggdCached = title => { const h = load().backloggd[normName(title).slice(0, 120)]; return h?.slug ? h : null; };

  return { search, items, cached, seenAt, details, backloggd, backloggdCached, flush: () => save(false) };
}
module.exports = { createGamesMeta, normName, similarity, bestMatch, storeItem, appDetails, backloggdPage, stripHtml };
