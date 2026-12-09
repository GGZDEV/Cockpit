'use strict';
// CO-93 : programme TV du football (chaînes de diffusion des matchs), repris de footao.tv pour la page TV de Cockpit.
// Le serveur lit la page publique, en extrait jour, heure, match, compétition et chaînes, et garde le résultat une heure.
// Logos des clubs, scores et minute de jeu viennent du tableau des scores public d'ESPN (toutes compétitions, par jour),
// rapproché de chaque match par l'heure du coup d'envoi et le nom des équipes.
const SOURCE = 'https://www.footao.tv/';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TTL = 60 * 60 * 1000, RETRY = 5 * 60 * 1000, MAX_PAGE = 4 * 1024 * 1024;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', raquo: '»', laquo: '«', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ocirc: 'ô', ucirc: 'û', icirc: 'î', ccedil: 'ç', iuml: 'ï', euml: 'ë', uuml: 'ü', ouml: 'ö', auml: 'ä', ntilde: 'ñ', Eacute: 'É', rsquo: '’', middot: '·' };
const decode = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e] ?? m);
const plain = s => decode(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Heure de Paris → instant UTC (les horaires du site sont donnés en heure française).
function parisTime(y, mo, d, h, mi) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(guess).map(p => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return guess - (wall - guess);
}

// Jour d'une section : « j101226 » (jjmmaa) ; la première section (« pjr », aujourd'hui) n'a que « 09/12 » dans son titre.
function sectionDate(id, head, now) {
  let m = id.match(/^j(\d\d)(\d\d)(\d\d)$/);
  if (m) return [2000 + +m[3], +m[2], +m[1]];
  m = plain(head).match(/(\d\d)\/(\d\d)/);
  const today = new Date(now);
  if (!m) return [today.getUTCFullYear(), today.getUTCMonth() + 1, today.getUTCDate()];
  let y = today.getUTCFullYear();
  if (+m[2] === 1 && today.getUTCMonth() === 11) y++; else if (+m[2] === 12 && today.getUTCMonth() === 0) y--;
  return [y, +m[2], +m[1]];
}

function parseFootao(html, now = Date.now()) {
  const matches = [];
  for (const sec of String(html).matchAll(/<section id="(pjr|j\d{6})">([\s\S]*?)<\/section>/g)) {
    const head = (sec[2].match(/<h2>([\s\S]*?)<\/h2>/) || [])[1] || '';
    const [y, mo, d] = sectionDate(sec[1], head, now);
    const day = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    let competition = '';
    for (const row of sec[2].matchAll(/<div([^>]*)>([\s\S]*?)<\/div>/g)) {
      const body = row[2], t = body.match(/<time[^>]*>(\d\d):(\d\d)<\/time>/);
      if (!t) continue;
      const rc = body.match(/<a [^>]*class="rc"[^>]*>([\s\S]*?)<\/a>/);
      if (!rc) continue;
      const tag = plain((rc[1].match(/<span class="agen">([\s\S]*?)<\/span>/) || [])[1] || '');
      const title = plain(rc[1].replace(/<span class="agen">[\s\S]*?<\/span>/g, '').replace(/<i [\s\S]*?<\/i>/g, ''));
      // « » » : même compétition que le match précédent du jour.
      const ap = plain((body.match(/<span class="ap">([\s\S]*?)<\/span>/) || [])[1] || '');
      if (ap && ap !== '»') competition = ap.replace(/^»\s*/, ''); else if (!ap) competition = '';
      const channels = [...body.matchAll(/alt="match (.*?) foot programme soir"/g)].map(m => decode(m[1]).trim()).filter(Boolean);
      const free = (body.match(/<a href="(https:\/\/[^"]+)" class="str"/) || [])[1] || '';
      // Un match entre minuit et 5 h est rangé dans la soirée de la veille.
      const h = +t[1], start = parisTime(y, mo, d + (h < 5 ? 1 : 0), h, +t[2]);
      matches.push({ day, time: t[1] + ':' + t[2], start, title, tag, competition, channels: [...new Set(channels)], finished: /class="fin"/.test(row[1]), ...(free ? { free } : {}) });
    }
  }
  return matches;
}

function createFootao({ now = Date.now, fetchImpl = (...a) => fetch(...a) } = {}) {
  let cache = null, pending = null;
  async function load() {
    const r = await fetchImpl(SOURCE, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'fr-FR,fr;q=0.9' } });
    if (!r.ok) throw new Error('footao ' + r.status);
    const html = await r.text();
    if (html.length > MAX_PAGE) throw new Error('page trop volumineuse');
    const matches = parseFootao(html, now());
    if (!matches.length) throw new Error('programme illisible');
    return matches;
  }
  // Programme en cache (une heure) ; en cas d'échec, l'ancien reste servi et un nouvel essai a lieu 5 min plus tard.
  async function programme() {
    if (cache && now() - cache.at < (cache.failed ? RETRY : TTL)) return cache;
    pending ||= load().then(matches => (cache = { at: now(), matches }), e => {
      if (!cache) throw e;
      cache = { ...cache, at: now(), failed: true }; return cache;
    }).finally(() => { pending = null; });
    return pending;
  }
  return { programme };
}

// ---- Logos et scores (ESPN) ---------------------------------------------------------------------------------
const SCORES = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=';
const STOP = new Set(['fc', 'cf', 'sc', 'ac', 'afc', 'cd', 'ud', 'sd', 'fk', 'sk', 'club', 'de', 'del', 'la', 'le', 'the', 'and', 'v', 'd', 'r', 'c', 'o', 's']);
const tokens = name => {
  const all = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ø/g, 'o').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const kept = all.filter(t => !STOP.has(t)); return kept.length ? kept : all;
};
const same = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));
// Part des mots du nom footao retrouvés dans l'un des noms ESPN de l'équipe (« Shakhtar D. » ↔ « Shakhtar Donetsk »).
function teamScore(name, team) {
  const mine = tokens(name); if (!mine.length) return 0;
  let best = 0;
  for (const other of [team.displayName, team.shortDisplayName, team.name, team.location]) {
    const theirs = tokens(other); if (!theirs.length) continue;
    best = Math.max(best, mine.filter(t => theirs.some(u => same(t, u))).length / mine.length);
  }
  return best;
}
const FR_STATUS = { FT: 'Fin', HT: 'MT', AET: 'a.p.', 'FT-Pens': 't.a.b.', Postponed: 'Reporté', Canceled: 'Annulé', Abandoned: 'Arrêté', Suspended: 'Suspendu', Delayed: 'Retardé' };
const logoUrl = url => { const m = String(url || '').match(/^https:\/\/a\.espncdn\.com(\/i\/teamlogos\/[\w/.-]+\.png)$/); return m ? 'https://a.espncdn.com/combiner/i?img=' + m[1] + '&w=64&h=64' : ''; };
function readEvents(data) {
  return (Array.isArray(data?.events) ? data.events : []).map(e => {
    const c = e.competitions?.[0], st = e.status?.type || {};
    const side = k => c?.competitors?.find(x => x.homeAway === k);
    const home = side('home'), away = side('away');
    if (!home?.team || !away?.team) return null;
    const detail = String(st.shortDetail || '');
    const clock = st.state === 'in' ? (detail === 'HT' ? 'MT' : String(e.status.displayClock || detail).replace(/'\+(\d+)'$/, '+$1\'')) : FR_STATUS[detail] || '';
    return { start: Date.parse(e.date), state: st.state, clock, home, away };
  }).filter(e => e && Number.isFinite(e.start));
}
// Rapproche un match footao (« A · B ») des rencontres ESPN jouées à la même heure (± 30 min).
function enrich(match, events) {
  const parts = match.title.split(' · ');
  if (parts.length !== 2) return match;
  const [a, b] = parts;
  let best = null, bestScore = 0.99;
  for (const e of events) {
    if (Math.abs(e.start - match.start) > 30 * 60000) continue;
    const straight = teamScore(a, e.home.team) + teamScore(b, e.away.team), swapped = teamScore(a, e.away.team) + teamScore(b, e.home.team);
    const sc = Math.max(straight, swapped);
    if (sc > bestScore) { bestScore = sc; best = { e, swapped: swapped > straight }; }
  }
  const team = (name, c) => ({ name, ...(c && logoUrl(c.team.logo) ? { logo: logoUrl(c.team.logo) } : {}), ...(c && best.e.state !== 'pre' && c.score != null ? { score: String(c.score).slice(0, 4) } : {}) });
  if (!best) return { ...match, home: { name: a }, away: { name: b } };
  const [ca, cb] = best.swapped ? [best.e.away, best.e.home] : [best.e.home, best.e.away];
  return { ...match, home: team(a, ca), away: team(b, cb), state: best.e.state, ...(best.e.clock ? { clock: best.e.clock } : {}) };
}

function createScores({ now = Date.now, fetchImpl = (...a) => fetch(...a) } = {}) {
  const cache = new Map();
  // Jour en cours : rafraîchi chaque minute ; autres jours : toutes les 30 min. En cas d'échec, matchs sans logos ni scores.
  async function events(day, live) {
    const hit = cache.get(day);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < (live ? 60000 : 30 * 60000)) return hit.events;
    const pending = (async () => {
      try {
        const r = await fetchImpl(SCORES + day.replace(/-/g, ''), { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error('scores ' + r.status);
        const list = readEvents(await r.json());
        cache.set(day, { at: now(), events: list }); return list;
      } catch { const old = hit?.events || []; cache.set(day, { at: now(), events: old }); return old; }
    })();
    cache.set(day, { ...hit, pending });
    if (cache.size > 30) cache.delete(cache.keys().next().value);
    return pending;
  }
  return { events };
}

const parisDay = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);

module.exports = { parseFootao, parisTime, parisDay, createFootao, createScores, readEvents, enrich, teamScore, SOURCE };
