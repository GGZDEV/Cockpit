const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUpcoming, episodeCode } = require('../upcoming.cjs');

const NOW = Date.parse('2026-12-19T10:00:00Z');
const at = hours => new Date(NOW + hours * 3600000).toISOString();
const day = days => { const d = new Date(NOW + days * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function setup(t, { env = {}, routes = {}, ttl } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upcoming-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    for (const [pattern, handler] of Object.entries(routes)) if (String(url).includes(pattern)) return typeof handler === 'function' ? handler(url, options) : reply(handler);
    return reply({ error: 'inconnu' }, 404);
  };
  const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => {
    if (typeof v !== 'object') return [k, v];
    const f = path.join(dir, v.file); fs.writeFileSync(f, v.value); return [k, f];
  }));
  let clock = NOW;
  const upcoming = createUpcoming({ env: resolved, fetchImpl, now: () => clock, ...(ttl ? { ttl } : {}) });
  return { upcoming, calls, tick: ms => { clock += ms; } };
}

const SONARR = { COCKPIT_SONARR_URL: 'http://sonarr.lan:8989', COCKPIT_SONARR_API_KEY_FILE: { file: 'sonarr', value: 'sonarr-secret\n' }, COCKPIT_SONARR_WEB_URL: 'https://sonarr.example' };
const SEERR = { COCKPIT_SEERR_URL: 'http://seerr.lan:5055', COCKPIT_SEERR_API_KEY_FILE: { file: 'seerr', value: 'seerr-secret' }, COCKPIT_SEERR_WEB_URL: 'https://seerr.example' };
const series = (id, title, extra = {}) => ({ id, title, titleSlug: title.toLowerCase().replace(/\W+/g, '-'), tvdbId: 1000 + id, tmdbId: 2000 + id, monitored: true, network: 'HBO', statistics: { episodeFileCount: 3 }, ...extra });
const ep = (id, s, season, number, hours, extra = {}) => ({ id, seriesId: s.id, seasonNumber: season, episodeNumber: number, title: 'Épisode ' + number, airDateUtc: at(hours), hasFile: false, monitored: true, series: s, ...extra });

test('Sonarr : épisodes à venir, épisodes en retard, épisodes groupés et liens Sonarr / Jellyfin', async t => {
  const a = series(1, 'The Show'), b = series(2, 'Nouvelle Série', { statistics: { episodeFileCount: 0 } });
  const calendar = [
    ep(10, a, 2, 5, 9),                       // ce soir
    ep(11, a, 2, 4, -48),                     // diffusé, manquant → en retard
    ep(12, a, 2, 3, -96, { hasFile: true }),  // diffusé et téléchargé → ignoré
    ep(13, a, 2, 6, 24 * 20, { monitored: false }), // non suivi → ignoré
    ep(20, b, 1, 1, 24 * 3), ep(21, b, 1, 2, 24 * 3), ep(22, b, 1, 3, 24 * 3), // saison publiée d'un coup
  ];
  const { upcoming, calls } = setup(t, { env: SONARR, routes: { '/api/v3/calendar': calendar } });
  const data = await upcoming.snapshot();
  const call = calls.find(c => c.url.includes('/api/v3/calendar'));
  assert.equal(call.options.headers['X-Api-Key'], 'sonarr-secret');
  const q = new URL(call.url).searchParams;
  assert.equal(q.get('includeSeries'), 'true');
  assert.equal(Date.parse(q.get('end')) - NOW, 30 * 86400000);
  assert.equal(NOW - Date.parse(q.get('start')), 30 * 86400000);
  assert.deepEqual(data.items.map(i => [i.title, i.code, i.late]), [['The Show', 'S02E04', true], ['The Show', 'S02E05', false], ['Nouvelle Série', 'S01E01–E03', false]]);
  const [late, tonight, batch] = data.items;
  assert.equal(late.status, 'Diffusé, pas encore téléchargé');
  assert.deepEqual(tonight.links, [{ label: 'Sonarr', target: { type: 'url', url: 'https://sonarr.example/series/the-show' } }, { label: 'Jellyfin', target: { type: 'streaming', query: 'The Show' } }]);
  assert.equal(batch.subtitle, '3 épisodes');
  assert.deepEqual(batch.links.map(l => l.label), ['Sonarr'], 'aucun épisode dans Jellyfin : pas de lien Jellyfin');
  assert.equal(tonight.kind, 'episode'); assert.equal(tonight.sourceLabel, 'Sonarr');
  assert.equal(tonight.tvdbId, undefined, 'identifiants internes non exposés');
  assert.deepEqual(data.sources.map(s => [s.id, s.configured, s.ok, s.count]), [['sonarr', true, true, 3], ['seerr', false, false, 0]]);
  assert.doesNotMatch(JSON.stringify(data), /secret/);
});

test('Seerr : demandes et watchlist à venir, statut, lien Seerr, dates TMDB servies par Seerr, doublons Sonarr retirés', async t => {
  const a = series(1, 'The Show');
  const details = {
    '/api/v1/movie/11': { title: 'Film futur', releaseDate: day(10), mediaInfo: { status: 3 } },
    '/api/v1/movie/12': { title: 'Film en salle', releaseDate: day(-20), releases: { results: [{ iso_3166_1: 'FR', release_dates: [{ type: 3, release_date: day(-20) + 'T00:00:00.000Z' }, { type: 4, release_date: day(5) + 'T00:00:00.000Z' }] }] } },
    '/api/v1/movie/13': { title: 'Film disponible', releaseDate: day(3), mediaInfo: { status: 5 } },
    '/api/v1/movie/14': { title: 'Film ancien', releaseDate: day(-400) },
    '/api/v1/tv/21': { name: 'Série watchlist', nextEpisodeToAir: { airDate: day(2), seasonNumber: 3, episodeNumber: 1, name: 'Retour' }, externalIds: { tvdbId: 5555 }, mediaInfo: { status: 4 } },
    '/api/v1/tv/2001': { name: 'The Show', nextEpisodeToAir: { airDate: day(1), seasonNumber: 2, episodeNumber: 5 }, externalIds: { tvdbId: 1001 } },
    '/api/v1/movie/15': { title: 'Refusé', releaseDate: day(4) },
  };
  const routes = {
    '/api/v3/calendar': [ep(10, a, 2, 5, 9)],
    '/api/v1/request': { results: [
      { id: 1, status: 2, type: 'movie', media: { mediaType: 'movie', tmdbId: 11, status: 3 } },
      { id: 2, status: 1, type: 'movie', media: { mediaType: 'movie', tmdbId: 12, status: 2 } },
      { id: 3, status: 5, type: 'movie', media: { mediaType: 'movie', tmdbId: 13, status: 5 } },
      { id: 4, status: 2, type: 'movie', media: { mediaType: 'movie', tmdbId: 14 } },
      { id: 5, status: 2, type: 'tv', media: { mediaType: 'tv', tmdbId: 2001, status: 4 } },
      { id: 6, status: 3, type: 'movie', media: { mediaType: 'movie', tmdbId: 15 } },
    ] },
    '/api/v1/discover/watchlist': { page: 1, totalPages: 1, results: [{ mediaType: 'tv', tmdbId: 21, title: 'Série watchlist' }, { mediaType: 'movie', tmdbId: 11 }] },
    ...Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v])),
  };
  const { upcoming, calls } = setup(t, { env: { ...SONARR, ...SEERR }, routes });
  const data = await upcoming.snapshot();
  assert.ok(calls.filter(c => c.url.startsWith('http://seerr.lan')).every(c => c.options.headers['X-Api-Key'] === 'seerr-secret'));
  assert.ok(!calls.some(c => /themoviedb/.test(c.url)), 'aucun appel TMDB direct');
  assert.ok(!calls.some(c => c.url.endsWith('/movie/15')), 'demande refusée ignorée');
  const seerr = data.items.filter(i => i.source === 'seerr');
  assert.deepEqual(seerr.map(i => [i.title, i.date, i.subtitle]), [['Série watchlist', day(2), 'Retour'], ['Film en salle', day(5), 'Sortie numérique'], ['Film futur', day(10), 'Sortie']]);
  const [show, digital, movie] = seerr;
  assert.equal(show.code, 'S03E01'); assert.equal(show.status, 'Dans la watchlist'); assert.equal(show.allDay, true);
  assert.deepEqual(show.links.map(l => l.label), ['Seerr', 'Jellyfin']);
  assert.equal(digital.status, 'Demande en attente');
  assert.equal(movie.status, 'Demande approuvée'); assert.equal(movie.kind, 'movie'); assert.equal(movie.watchlist, true);
  assert.deepEqual(movie.links, [{ label: 'Seerr', target: { type: 'url', url: 'https://seerr.example/movie/11' } }]);
  assert.equal(data.items.filter(i => i.title === 'The Show').length, 1, 'série suivie par Sonarr : une seule ligne');
  assert.equal(data.items.find(i => i.title === 'The Show').source, 'sonarr');
});

test('Seerr : watchlist en panne → demandes conservées avec une note ; source en panne signalée sans bloquer Sonarr', async t => {
  const { upcoming } = setup(t, { env: SEERR, routes: {
    '/api/v1/request': { results: [{ id: 1, status: 2, media: { mediaType: 'movie', tmdbId: 11 } }] },
    '/api/v1/discover/watchlist': () => reply({}, 500),
    '/api/v1/movie/11': { title: 'Film', releaseDate: day(1) },
  } });
  const data = await upcoming.snapshot();
  assert.equal(data.items.length, 1);
  const s = data.sources.find(x => x.id === 'seerr');
  assert.equal(s.ok, true); assert.match(s.note, /watchlist indisponible/);

  const broken = setup(t, { env: { ...SONARR, ...SEERR }, routes: { '/api/v3/calendar': () => reply({}, 401), '/api/v1/request': { results: [] }, '/api/v1/discover/watchlist': { results: [] } } });
  const d2 = await broken.upcoming.snapshot();
  assert.deepEqual(d2.sources.map(x => [x.id, x.ok, x.error || '']), [['sonarr', false, 'accès refusé (clé invalide ?)'], ['seerr', true, '']]);
});

test('Cache de 20 minutes, actualisation forcée limitée, route GET /api/upcoming', async t => {
  const { upcoming, calls, tick } = setup(t, { env: SONARR, routes: { '/api/v3/calendar': [] } });
  await upcoming.snapshot(); await upcoming.snapshot();
  assert.equal(calls.length, 1);
  tick(19 * 60000); await upcoming.snapshot(); assert.equal(calls.length, 1);
  tick(2 * 60000); await upcoming.snapshot(); assert.equal(calls.length, 2);
  await upcoming.snapshot({ force: true }); assert.equal(calls.length, 3);
  await upcoming.snapshot({ force: true }); assert.equal(calls.length, 3, 'deux actualisations forcées rapprochées : une seule requête');
  let sent;
  await upcoming.handle({ method: 'GET' }, {}, new URL('http://x/api/upcoming'), (res, status, body) => { sent = { status, body }; });
  assert.equal(sent.status, 200); assert.ok(Array.isArray(sent.body.items));
  await upcoming.handle({ method: 'POST' }, {}, new URL('http://x/api/upcoming'), (res, status) => { sent = { status }; });
  assert.equal(sent.status, 405);
  assert.equal(episodeCode(1, 2), 'S01E02'); assert.equal(episodeCode(10, 1, 12), 'S10E01–E12'); assert.equal(episodeCode(NaN, 1), '');
});

test('Sources non configurées : rien n’est appelé', async t => {
  const { upcoming, calls } = setup(t);
  const data = await upcoming.snapshot();
  assert.equal(calls.length, 0);
  assert.deepEqual(data.sources.map(s => s.configured), [false, false]);
});

test('Tuile : lignes datées en compact, vue groupée en détail ou agrandie', async () => {
  const { upcomingView, dateLabel, episodeLabel, groupOf, compactItems, compactRows, expanded } = await import('../public/upcoming.js');
  const now = new Date(2026, 11, 19, 10).getTime(); // samedi 19 décembre, 10 h, heure locale
  const local = (d, h, m = 0) => new Date(2026, 11, 19 + d, h, m).toISOString();
  assert.equal(dateLabel({ date: local(0, 21) }), 'Samedi 19 Décembre');
  assert.equal(dateLabel({ date: '2026-12-25', allDay: true }), 'Vendredi 25 Décembre');
  assert.equal(dateLabel({ date: '2027-01-01', allDay: true }), 'Vendredi 1 Janvier');
  assert.equal(dateLabel({ date: local(-1, 21), late: true }), 'Vendredi 18 Décembre');
  assert.equal(dateLabel({ date: 'illisible' }), '');
  assert.equal(episodeLabel('S03E05'), 'Saison 3 épisode 5');
  assert.equal(episodeLabel('S02E05–E08'), 'Saison 2 épisodes 5 à 8');
  assert.equal(episodeLabel('S00E03'), 'Hors saison, épisode 3');
  assert.equal(episodeLabel(''), '');
  assert.equal(groupOf({ date: local(-2, 21), late: true }, now), 'En retard');
  assert.equal(groupOf({ date: local(0, 22) }, now), 'Aujourd’hui');
  assert.equal(groupOf({ date: '2026-12-25', allDay: true }, now), 'Cette semaine');
  assert.equal(groupOf({ date: '2026-12-26', allDay: true }, now), 'Plus tard');

  const item = (n, extra = {}) => ({ id: 'i' + n, source: 'sonarr', sourceLabel: 'Sonarr', kind: 'episode', title: 'Série <' + n + '>', code: 'S01E0' + n, subtitle: 'Pilote', status: 'HBO', date: local(n, 21), allDay: false, late: false,
    links: [{ label: 'Sonarr', target: { type: 'url', url: 'https://sonarr.example/series/s' + n } }, { label: 'Jellyfin', target: { type: 'streaming', query: 'Série ' + n } }], ...extra });
  const items = [item(-3, { late: true }), item(-2, { late: true }), item(0), item(1), item(3), item(9, { kind: 'movie', source: 'seerr', code: '' })];
  assert.deepEqual(compactItems(items, 4).map(i => i.id), ['i-3', 'i0', 'i1', 'i3']);
  assert.equal(compactRows({ height: 1 }), 7); assert.equal(compactRows({ height: 4 }), 28);
  assert.equal(expanded({ size: 'wide', height: 4 }), true); assert.equal(expanded({ width: 2, height: 6 }), false); assert.equal(expanded({ size: 'wide', height: 2 }), false);

  const sources = list => ({ demo: true, errors: {}, data: { upcoming: { generatedAt: new Date().toISOString(), items: list, sources: [{ id: 'sonarr', label: 'Sonarr', configured: true, ok: true, count: list.length }, { id: 'seerr', label: 'Seerr', configured: false, ok: false, count: 0 }] } } });
  const compact = upcomingView({ widget: { id: 'w1', size: 'wide', height: 2 }, sources: sources(items) }, now);
  assert.equal((compact.match(/class="upc-row/g) || []).length, 5); // un seul retard, puis toutes les prochaines sorties
  assert.doesNotMatch(compact, /inbox-head|<span>à venir<\/span>/);
  assert.match(compact, /class="upc-foot">.*Tout voir.*2 en retard.*upcoming-refresh/);
  assert.match(compact, /upc-code">Saison 1 épisode 0</);
  assert.match(compact, /upc-late">en retard/);
  assert.match(compact, /Série &lt;0&gt;/);
  assert.match(compact, /data-action="inbox-open" data-kind="url" data-url="https:\/\/sonarr.example\/series\/s0"/);
  assert.match(compact, /data-action="inbox-open" data-kind="streaming" data-url="" data-query="Série 0"/);
  assert.match(compact, /data-action="detail" data-id="w1">Tout voir \(6\)/);
  assert.doesNotMatch(compact, /upc-group/);

  const detail = upcomingView({ widget: { id: 'w1', height: 2 }, detail: true, sources: sources(items) }, now);
  assert.deepEqual([...detail.matchAll(/<h4>([^<]+)<span>(\d+)/g)].map(m => [m[1], Number(m[2])]), [['En retard', 2], ['Aujourd’hui', 1], ['Cette semaine', 2], ['Plus tard', 1]]);
  assert.equal((detail.match(/class="upc-row/g) || []).length, 6);
  assert.doesNotMatch(detail, /Tout voir/);
  assert.match(detail, /<b>Seerr<\/b><span>non configurée<\/span>/);
  assert.match(detail, /data-action="media-settings"/);
  assert.match(detail, /Pilote · HBO/);
  assert.match(detail, /Pilote · HBO · 21:00/);
  assert.doesNotMatch(detail, /inbox-head|S01E0\d/);
  assert.match(detail, /upcoming-refresh/);
  const big = upcomingView({ widget: { id: 'w1', size: 'wide', height: 5 }, sources: sources(items) }, now);
  assert.match(big, /upc-mod is-full"/); assert.doesNotMatch(big, /Sources/);

  assert.match(upcomingView({ widget: { id: 'w1' }, sources: sources([]) }, now), /Rien de prévu/);
  const unconfigured = { demo: true, errors: {}, data: { upcoming: { items: [], sources: [{ id: 'sonarr', configured: false }, { id: 'seerr', configured: false }] } } };
  assert.match(upcomingView({ widget: { id: 'w1' }, sources: unconfigured }, now), /Seerr non configuré.*data-action="media-settings">Configurer Seerr/s);
});

test('Le module est dans la bibliothèque et la page Streaming n’est pas touchée', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'modules.js'), 'utf8');
  assert.match(src, /upcoming: meta\('À venir', 'Quotidien'/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /require\('\.\/upcoming\.cjs'\)\.handles\(url\.pathname\)/);
});
