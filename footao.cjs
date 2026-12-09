'use strict';
// CO-93 : programme TV du football (chaînes de diffusion des matchs), repris de footao.tv pour la page TV de Cockpit.
// Le serveur lit la page publique, en extrait jour, heure, match, compétition et chaînes, et garde le résultat une heure.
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

module.exports = { parseFootao, parisTime, createFootao, SOURCE };
