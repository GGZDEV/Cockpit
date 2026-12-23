'use strict';
// CO-156 : aperçu des sites dans le module « Marque-page ». Un navigateur ne dit pas à la page qu'un cadre a été refusé
// (il affiche sa propre page d'erreur) : Cockpit interroge donc le site d'abord et répond s'il peut être affiché, à quelle
// adresse finale, et sinon pourquoi. Le contenu du site n'est jamais renvoyé, sauf l'adresse de son image de présentation.
// Les adresses du réseau local sont permises : ce sont les services de la maison, et la route exige la session Cockpit.
const { PAGE_HEADERS, meta, absolute } = require('./rss.cjs');

const PATH = '/api/site-preview', TIMEOUT = 10000, HEAD_BYTES = 256 * 1024, FRESH = 10 * 60 * 1000, RETRY = 30 * 1000, MAX = 200;
const handles = pathname => pathname === PATH;

function target(value) {
  let url; try { url = new URL(String(value || '')); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 2100) return null;
  url.hash = ''; return url;
}
const portOf = url => url.port || (url.protocol === 'https:' ? '443' : '80');
// Une source de frame-ancestors autorise-t-elle l'adresse de Cockpit ? (« * », « https: », « *.exemple.fr », « 'self' »…)
function allows(source, self, site) {
  const value = source.toLowerCase();
  if (value === '*') return true;
  if (value === "'self'") return self.origin === site.origin;
  if (/^https?:$/.test(value)) return value === self.protocol || value === 'http:' && self.protocol === 'https:';
  const m = value.match(/^(?:(https?):\/\/)?(\*\.)?([^/:*]+|\[[^\]]+\])(?::(\d+|\*))?(?:\/.*)?$/);
  if (!m) return false;
  const [, scheme, wildcard, host, port] = m, protocol = scheme ? scheme + ':' : site.protocol;
  if (protocol !== self.protocol && !(protocol === 'http:' && self.protocol === 'https:')) return false;
  if (wildcard ? !self.hostname.endsWith('.' + host) : self.hostname !== host) return false;
  return port === '*' || (port || (self.protocol === 'https:' ? '443' : '80')) === portOf(self);
}
// Le site accepte-t-il d'être affiché dans une page de Cockpit ? Comme dans les navigateurs, frame-ancestors prime sur X-Frame-Options.
function framable(headers, self, site) {
  const policies = String(headers.get('content-security-policy') || '').split(',')
    .map(policy => policy.split(';').map(d => d.trim().split(/\s+/)).find(d => d[0].toLowerCase() === 'frame-ancestors')).filter(Boolean);
  if (policies.length) return policies.every(([, ...sources]) => sources.some(source => allows(source, self, site)));
  const xfo = String(headers.get('x-frame-options') || '').toLowerCase();
  return !(/deny/.test(xfo) || /sameorigin/.test(xfo) && self.origin !== site.origin);
}
function failure(error) {
  const code = String(error?.cause?.code || error?.code || '');
  if (error?.name === 'TimeoutError' || /TIMEOUT|TIMEDOUT/.test(code)) return 'Le site ne répond pas.';
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return 'Site introuvable.';
  if (/CERT|SELF_SIGNED|UNABLE_TO|TLS|SSL/.test(code)) return 'Certificat du site non reconnu.';
  return 'Le site est injoignable.';
}
// Début de la page seulement : l'image de présentation est déclarée dans <head>.
async function start(response) {
  let text = ''; const decoder = new TextDecoder();
  if (response.body) for await (const chunk of response.body) { text += decoder.decode(chunk, { stream: true }); if (text.length > HEAD_BYTES || /<\/head>/i.test(text)) break; }
  return text;
}

function createSitePreview({ fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map(); // origine de Cockpit + adresse -> { at, ttl, value: Promise }
  async function inspect(url, self) {
    const base = { ok: false, frame: false, url: url.href, image: '', reason: '' };
    try {
      const response = await fetchImpl(url.href, { headers: PAGE_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT) });
      const site = target(response.url) || url, type = String(response.headers.get('content-type') || '');
      const done = async (more, body = false) => {
        let image = '';
        if (body) try { image = absolute(meta(await start(response), 'og:image'), site.href); } catch { /* aperçu sans image */ }
        else await response.body?.cancel().catch(() => {});
        return { ...base, url: site.href, image, ...more };
      };
      if (response.status === 401) return await done({ reason: 'Le site demande une identification.' });
      if (response.status >= 500 && !response.headers.get('cf-mitigated')) return await done({ reason: `Le site est en erreur (HTTP ${response.status}).` });
      if (type && !/^(text|image)\/|html|xml/i.test(type)) return await done({ reason: 'Cette adresse n’est pas une page web.' });
      // « ok » : le site répond ; l'application PC peut alors l'afficher même quand il refuse les cadres (desktop-web.cjs).
      if (framable(response.headers, self, site)) return await done({ ok: true, frame: true });
      return await done({ ok: true, reason: 'Ce site n’autorise pas son affichage ici.' }, true);
    } catch (error) { return { ...base, reason: failure(error) }; }
  }
  function preview(url, self) {
    const key = self.origin + ' ' + url.href, known = cache.get(key);
    if (known && now() - known.at < known.ttl) return known.value;
    const entry = { at: now(), ttl: FRESH, value: inspect(url, self) };
    entry.value.then(value => { if (!value.ok) entry.ttl = RETRY; });
    cache.delete(key); cache.set(key, entry);
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return entry.value;
  }
  async function handle(req, res, url, json, { secure = false } = {}) {
    if (req.method !== 'GET') return json(res, 405, { error: 'Méthode indisponible.' });
    const site = target(url.searchParams.get('url'));
    if (!site) return json(res, 400, { error: 'Adresse invalide.' });
    return json(res, 200, await preview(site, new URL((secure ? 'https://' : 'http://') + req.headers.host)));
  }
  return { handle, preview };
}

module.exports = { createSitePreview, handles, framable };
