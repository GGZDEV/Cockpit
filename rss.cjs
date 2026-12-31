'use strict';
// Veille autonome : Cockpit lit lui-même les flux RSS/Atom, sans l'application PC.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_FEEDS = [
  { url: 'https://www.lemonde.fr/rss/une.xml', category: 'Actualité' },
  { url: 'https://www.numerama.com/feed/', category: 'Tech' },
  { url: 'https://korben.info/feed', category: 'Tech' },
  { url: 'https://hnrss.org/frontpage', category: 'Tech' }
];
const MAX_FEEDS = 100, MAX_BYTES = 4 * 1024 * 1024, PER_FEED = 60, STALE = 15 * 60 * 1000;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', laquo: '«', raquo: '»', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' };

class RssError extends Error { constructor(status, message) { super(message); this.status = status; } }
function decode(text) {
  return String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, code) => code[0] === '#' ? (n => Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '')(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))) : ENTITIES[code.toLowerCase()] ?? all)
    .trim();
}
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? decode(m[1]) : ''; };
// HTML d'un élément (CDATA ou HTML échappé) : décodé une seule fois pour retrouver les balises.
const rawTag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); if (!m) return ''; const v = m[1].trim(); return /^<!\[CDATA\[/.test(v) ? v.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1') : decode(v); };
// Le HTML échappé des résumés laisse souvent des entités doublées (&amp;nbsp;) : second décodage après les balises.
const text = html => decode(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
function atomLink(entry) {
  const links = [...entry.matchAll(/<link\b([^>]*)\/?>/gi)].map(m => m[1]);
  const pick = links.find(a => /rel=["']alternate["']/i.test(a)) || links.find(a => !/rel=/i.test(a)) || links[0] || '';
  return decode((pick.match(/href=["']([^"']+)["']/i) || [])[1] || '');
}
// CO-124 : nom de source lisible (« Le Monde.fr - Actualités et Infos… » → « Le Monde.fr », « Hacker News: Front Page » → « Hacker News »).
function shortSource(title) {
  const head = String(title || '').split(/\s+[-|–—:·]\s+|:\s+/)[0].trim();
  return head.length >= 2 ? head.slice(0, 60) : String(title || '').slice(0, 60);
}
// Vignette d'un article : media:content/thumbnail, enclosure image, sinon première image du contenu.
function feedImage(block, html, base) {
  const medias = [...block.matchAll(/<(?:media:content|media:thumbnail|enclosure)\b([^>]*)>/gi)].map(m => m[1]);
  const media = medias.find(a => /type=["']image\//i.test(a) || /medium=["']image/i.test(a) || /<?media:thumbnail/i.test(a)) || medias.find(a => /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|["'])/i.test(a));
  const url = media ? (media.match(/\burl=["']([^"']+)["']/i) || [])[1] : (String(html).match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i) || [])[1];
  const value = url ? absolute(decode(url), base) : '';
  return /\b(?:pixel|tracking|feeds\.feedburner|gravatar|emoji)\b|\.gif(?:$|\?)/i.test(value) ? '' : value;
}
// Résumés sans intérêt (hnrss : « Article URL: … Comments URL: … »).
const usefulDescription = value => /^(?:Article|Comments) URL:/i.test(value) ? '' : value;
// Lecture volontairement tolérante : RSS 2.0, RSS 1.0 (RDF) et Atom.
function parseFeed(xml, feed) {
  const atom = !/<item[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const head = xml.split(/<(?:item|entry)[\s>]/i)[0];
  const source = shortSource(feed.title || text(tag(head, 'title'))) || new URL(feed.url).hostname;
  const blocks = [...xml.matchAll(atom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi)].map(m => m[0]).slice(0, PER_FEED);
  return { title: source, articles: blocks.map(block => {
    const link = atom ? atomLink(block) : tag(block, 'link') || (block.match(/<guid[^>]*>([^<]+)<\/guid>/i) || [])[1] || '';
    const title = text(tag(block, 'title')) || 'Sans titre';
    const date = new Date(tag(block, 'pubDate') || tag(block, 'published') || tag(block, 'updated') || tag(block, 'dc:date'));
    const description = usefulDescription(text(tag(block, 'description') || tag(block, 'summary') || tag(block, 'content:encoded') || tag(block, 'content')).slice(0, 600));
    const key = tag(block, 'guid') || tag(block, 'id') || link || title;
    const safeLink = /^https?:\/\//i.test(link) ? link : '';
    // Texte complet livré par le flux (content:encoded, Atom content) : secours du mode lecture quand le site bloque.
    const html = (rawTag(block, 'content:encoded') || (atom ? rawTag(block, 'content') : '')).slice(0, 300000);
    return { id: crypto.createHash('sha1').update(feed.url + '\n' + key).digest('hex').slice(0, 20), title, link: safeLink, description, image: feedImage(block, html || rawTag(block, 'description'), safeLink || feed.url), pubDate: Number.isNaN(date.getTime()) ? null : date.toISOString(), source, category: feed.category || '', html };
  }) };
}
// Mode lecture : on extrait du HTML de l'article des blocs de texte simples (jamais de HTML brut renvoyé au navigateur).
const BLOCK = /<(p|h2|h3|h4|li|blockquote|pre)\b[^>]*>([\s\S]*?)<\/\1\s*>|<img\b([^>]*)>/gi;
const attr = (attrs, name) => decode((attrs.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i')) || [])[1] || '');
const meta = (html, prop) => { const m = html.match(new RegExp(`<meta\\b[^>]*(?:property|name)=["']${prop}["'][^>]*>`, 'i')); return m ? attr(m[0], 'content') : ''; };
function absolute(value, base) { if (!value) return ''; try { const u = new URL(value, base); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
function readable(html, base) {
  html = String(html).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|iframe|form|nav|header|footer|aside|button|select|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const pick = tagName => [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\/${tagName}\\s*>`, 'gi'))].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
  const root = pick('article') || pick('main') || pick('body') || html;
  const blocks = [], seen = new Set(); let size = 0;
  for (const m of root.matchAll(BLOCK)) {
    if (blocks.length >= 250 || size > 120000) break;
    if (m[3] !== undefined) {
      const src = absolute(attr(m[3], 'data-src') || attr(m[3], 'src'), base);
      if (src && !/^data:/i.test(src) && !/\b(?:pixel|logo|avatar|icon|tracking)\b/i.test(src) && !seen.has(src)) { seen.add(src); blocks.push({ type: 'img', src, alt: attr(m[3], 'alt').slice(0, 300) }); }
      continue;
    }
    const value = text(m[2]); if (!value || seen.has(value)) continue;
    seen.add(value);
    blocks.push({ type: m[1].toLowerCase(), text: value }); size += value.length;
  }
  // Repli : certains sites ne livrent le texte que dans les données structurées JSON-LD.
  if (blocks.filter(b => b.type === 'p').length < 2) {
    for (const m of html.matchAll(/"articleBody"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
      let body = ''; try { body = JSON.parse(m[1]); } catch { continue; }
      const paragraphs = text(body).length > 200 ? String(body).split(/\n+/).map(p => text(p)).filter(Boolean) : [];
      if (paragraphs.length) return paragraphs.slice(0, 250).map(p => ({ type: 'p', text: p }));
    }
  }
  return blocks;
}
// Requête de page « comme un navigateur » : beaucoup de sites refusent (403) les agents qui s'annoncent comme robots.
const PAGE_HEADERS = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.7,en;q=0.6', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Upgrade-Insecure-Requests': '1' };
const prose = blocks => blocks.reduce((n, b) => n + (b.type === 'img' ? 0 : b.text.length), 0);
// Message compréhensible pour les refus les plus courants.
function blockedReason(response) {
  const status = response.status, header = name => String(response.headers?.get?.(name) || '');
  if (status === 402) return 'Article réservé aux abonnés : le site ne le livre pas à Cockpit.';
  if (header('cf-mitigated') || (/cloudflare/i.test(header('server')) && [403, 429, 503].includes(status))) return 'Le site bloque les lecteurs automatiques (protection anti-robots).';
  if (status === 401 || status === 403) return 'Le site refuse la lecture automatique (HTTP ' + status + ').';
  if (status === 404 || status === 410) return 'L’article n’existe plus sur le site.';
  return 'Le site n’a pas pu être lu (HTTP ' + status + ').';
}
// La page accepte-t-elle d'être affichée dans un cadre (navigateur intégré dans un navigateur web) ?
function frameable(headers) {
  const get = name => String(headers?.get?.(name) || '');
  if (/deny|sameorigin/i.test(get('x-frame-options'))) return false;
  const ancestors = (get('content-security-policy').match(/frame-ancestors([^;]*)/i) || [])[1];
  return ancestors === undefined || /(^|\s)\*(\s|$)/.test(ancestors);
}
function feedUrl(value) {
  let url; try { url = new URL(String(value || '').trim()); } catch { throw new RssError(400, 'Adresse du flux invalide.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new RssError(400, 'Utilisez une adresse HTTP ou HTTPS.');
  url.hash = ''; return url.href;
}

function createRss({ dataDir = path.join(__dirname, 'data'), fetchImpl = fetch, defaults = DEFAULT_FEEDS, log = () => {} } = {}) {
  const file = path.join(dataDir, 'feeds.json');
  let feeds;
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); feeds = Array.isArray(saved.feeds) ? saved.feeds : null; }
  catch (error) { if (error.code !== 'ENOENT') log('Veille : fichier des flux illisible.'); }
  feeds ||= defaults.map(f => ({ ...f }));
  const cache = new Map(); // url -> { at, articles, error }
  const fulls = new Map(); // id -> HTML complet fourni par le flux
  let refreshing = null;
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ version: 1, feeds }));
    fs.renameSync(temp, file);
  }
  async function load(feed) {
    try {
      const response = await fetchImpl(feed.url, { headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5', 'User-Agent': 'Cockpit/1.0 (+lecteur RSS)' }, signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const body = await response.text();
      if (body.length > MAX_BYTES) throw new Error('flux trop volumineux');
      if (!/<(?:rss|feed|rdf:RDF)[\s>]/i.test(body)) throw new Error('ce n’est pas un flux RSS ou Atom');
      const parsed = parseFeed(body, feed);
      if (!feed.title && parsed.title) feed.title = parsed.title;
      cache.set(feed.url, { at: Date.now(), articles: parsed.articles.map(({ html, ...article }) => { if (html) fulls.set(article.id, html); return article; }) });
      while (fulls.size > 3000) fulls.delete(fulls.keys().next().value);
    } catch (error) {
      cache.set(feed.url, { at: Date.now(), articles: cache.get(feed.url)?.articles || [], error: error.message || 'flux injoignable' });
    }
  }
  function refresh(force = false) {
    const due = feeds.filter(f => force || !cache.has(f.url) || Date.now() - cache.get(f.url).at > STALE);
    if (!due.length) return Promise.resolve();
    return refreshing ||= Promise.all(due.map(load)).finally(() => { refreshing = null; });
  }
  async function articles() {
    await refresh();
    const seen = new Set();
    return feeds.flatMap(f => cache.get(f.url)?.articles || []).filter(a => !seen.has(a.id) && seen.add(a.id))
      .sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''));
  }
  const contents = new Map(); // id -> { at, value }
  async function content(id) {
    if (!/^[a-f0-9]{20}$/.test(id)) throw new RssError(404, 'Article introuvable.');
    const article = (await articles()).find(a => a.id === id);
    if (!article) throw new RssError(404, 'Article introuvable.');
    const feedBlocks = fulls.has(id) ? readable(fulls.get(id), article.link || article.source) : [];
    const base = { id, title: article.title, source: article.source, link: article.link, pubDate: article.pubDate, description: article.description, image: article.image || '', blocks: feedBlocks, via: feedBlocks.length ? 'feed' : '', frame: false };
    if (!article.link) return base;
    const cached = contents.get(id); if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.value;
    let value;
    try {
      const get = () => fetchImpl(article.link, { headers: PAGE_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(12000) });
      let response = await get();
      // Certains sites (Le Monde) répondent au hasard 402/403 à la même requête : quelques nouvelles tentatives suffisent.
      for (let retry = 0; retry < 2 && [402, 403].includes(response.status) && !response.headers?.get?.('cf-mitigated'); retry++) { await response.text().catch(() => ''); response = await get(); }
      if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { reason: blockedReason(response) });
      const html = await response.text();
      if (html.length > MAX_BYTES) throw new Error('page trop volumineuse');
      const url = response.url || article.link;
      const blocks = readable(html, url);
      // Le flux livre parfois plus de texte que la page (paywall, page dynamique) : on garde la version la plus fournie.
      const better = prose(blocks) >= prose(feedBlocks) * .8 && prose(blocks) > 0;
      value = { ...base, image: absolute(meta(html, 'og:image'), url) || base.image, blocks: better ? blocks : feedBlocks, via: better ? 'site' : base.via, frame: frameable(response.headers) };
    } catch (error) {
      const reason = error.reason || 'Le site n’a pas pu être lu (' + (error.name === 'TimeoutError' ? 'délai dépassé' : error.message || 'injoignable') + ').';
      value = feedBlocks.length ? { ...base, notice: reason + ' Texte fourni par le flux RSS.' } : { ...base, error: reason };
    }
    // CO-163 : la même photo arrive souvent recadrée (autre adresse, même nom de fichier) dans les premiers blocs.
    const photo = src => (String(src || '').split(/[?#]/)[0].split('/').pop() || '').replace(/-\d+x\d+(?=\.\w+$)/, '');
    if (value.image) value.blocks = value.blocks.filter((b, i) => !(i < 4 && b.type === 'img' && (b.src === value.image || photo(b.src).length > 8 && photo(b.src) === photo(value.image))));
    if (contents.size >= 60) contents.delete(contents.keys().next().value);
    contents.set(id, { at: Date.now(), value });
    return value;
  }
  const list = () => feeds.map(f => ({ ...f, count: cache.get(f.url)?.articles.length ?? null, error: cache.get(f.url)?.error || '' }));
  async function add({ url, category }) {
    const href = feedUrl(url);
    if (feeds.some(f => f.url === href)) throw new RssError(409, 'Ce flux est déjà suivi.');
    if (feeds.length >= MAX_FEEDS) throw new RssError(400, 'Trop de flux suivis.');
    const feed = { url: href, category: String(category || '').trim().slice(0, 40) };
    await load(feed);
    if (cache.get(href).error) { const message = cache.get(href).error; cache.delete(href); throw new RssError(422, 'Flux illisible : ' + message + '.'); }
    feeds.push(feed); save(); return list();
  }
  function remove({ url }) {
    const before = feeds.length; feeds = feeds.filter(f => f.url !== url); cache.delete(url);
    if (feeds.length === before) throw new RssError(404, 'Flux introuvable.');
    save(); return list();
  }
  const ROUTES = { 'GET /api/articles': () => articles(), 'POST /api/articles/refresh': async () => { await refresh(true); return { ok: true }; }, 'GET /api/feeds': async () => { await refresh(); return list(); }, 'POST /api/feeds': add, 'DELETE /api/feeds': remove };
  const CONTENT = /^\/api\/articles\/([a-f0-9]{20})\/content$/;
  const handles = (method, pathname) => !!ROUTES[method + ' ' + pathname] || method === 'GET' && CONTENT.test(pathname);
  async function handle(req, res, pathname, json) {
    try {
      let body = {};
      if (req.method !== 'GET') {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024) throw new RssError(413, 'Requête trop longue.'); chunks.push(chunk); }
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; } catch { throw new RssError(400, 'Requête invalide.'); }
      }
      const match = req.method === 'GET' && pathname.match(CONTENT);
      json(res, 200, match ? await content(match[1]) : await ROUTES[req.method + ' ' + pathname](body || {}));
    } catch (error) { json(res, error.status || 500, { error: error.status ? error.message : 'La veille est indisponible.' }); }
  }
  return { handles, handle, articles, content, list, add, remove, refresh };
}
module.exports = { createRss, parseFeed, readable, shortSource, frameable, DEFAULT_FEEDS, PAGE_HEADERS, meta, absolute };
