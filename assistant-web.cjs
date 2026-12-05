'use strict';
// CO-56 : outils web de l'assistant, exécutés par le serveur Cockpit.
// Recherche : SearXNG auto-hébergé (recommandé, sans clé), Brave Search, Tavily, Gemini (recherche Google, offre payante)
// ou Wikipédia (sans clé, encyclopédique). Repli automatique sur Wikipédia si le moteur choisi ne répond pas.
// Lecture d'une page : seulement des adresses publiques (jamais le réseau maison), texte brut limité.
const dns = require('node:dns');
const { publicAddress } = require('./openradio.cjs');

const UA = 'Mozilla/5.0 (compatible; CockpitAssistant/1.0)';
const fail = message => Object.assign(new Error(message), { status: 502 });
const clean = (value, max = 400) => String(value || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim().slice(0, max);
const ENGINES = { searxng: 'SearXNG', brave: 'Brave Search', tavily: 'Tavily', gemini: 'Gemini (recherche Google)', wikipedia: 'Wikipédia', none: 'Désactivée' };

async function getJson(fetchImpl, url, options = {}, label) {
  let r; try { r = await fetchImpl(url, { ...options, headers: { 'User-Agent': UA, Accept: 'application/json', ...(options.headers || {}) }, signal: AbortSignal.timeout(15000) }); }
  catch { throw fail(label + ' ne répond pas.'); }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw fail(label + ' a refusé la recherche (' + r.status + ').');
  return data;
}

const BACKENDS = {
  async searxng({ query, cfg, language, fetch }) {
    if (!cfg.url) throw fail('Adresse SearXNG manquante.');
    const data = await getJson(fetch, cfg.url.replace(/\/+$/, '') + '/search?format=json&q=' + encodeURIComponent(query) + '&language=' + encodeURIComponent(language), {}, 'SearXNG');
    return { results: (data.results || []).map(r => ({ titre: clean(r.title, 200), url: r.url, extrait: clean(r.content) })), reponses: (data.answers || []).map(a => clean(a.answer || a, 400)).filter(Boolean) };
  },
  async brave({ query, key, language, fetch }) {
    if (!key) throw fail('Clé Brave Search manquante.');
    const data = await getJson(fetch, 'https://api.search.brave.com/res/v1/web/search?count=8&q=' + encodeURIComponent(query) + '&search_lang=' + language.slice(0, 2), { headers: { 'X-Subscription-Token': key } }, 'Brave Search');
    return { results: (data.web?.results || []).map(r => ({ titre: clean(r.title, 200), url: r.url, extrait: clean(r.description) })) };
  },
  async tavily({ query, key, fetch }) {
    if (!key) throw fail('Clé Tavily manquante.');
    const data = await getJson(fetch, 'https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body: JSON.stringify({ query, max_results: 8, include_answer: true }) }, 'Tavily');
    return { results: (data.results || []).map(r => ({ titre: clean(r.title, 200), url: r.url, extrait: clean(r.content) })), reponses: data.answer ? [clean(data.answer, 800)] : [] };
  },
  async gemini({ query, geminiKey, model, fetch }) {
    if (!geminiKey) throw fail('Clé Gemini manquante.');
    const data = await getJson(fetch, 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model || 'gemini-3.5-flash-lite') + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Recherche sur le web et résume les faits utiles, avec dates : ' + query }] }], tools: [{ google_search: {} }] }) }, 'Gemini');
    const c = data.candidates?.[0];
    return { results: (c?.groundingMetadata?.groundingChunks || []).map(g => ({ titre: clean(g.web?.title, 200), url: g.web?.uri, extrait: '' })), reponses: [clean((c?.content?.parts || []).map(p => p.text || '').join(''), 2000)].filter(Boolean) };
  },
  async wikipedia({ query, language, fetch }) {
    const host = 'https://' + language.slice(0, 2) + '.wikipedia.org';
    const data = await getJson(fetch, host + '/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=6&srsearch=' + encodeURIComponent(query), {}, 'Wikipédia');
    return { results: (data.query?.search || []).map(r => ({ titre: r.title, url: host + '/wiki/' + encodeURIComponent(r.title.replace(/ /g, '_')), extrait: clean(r.snippet) })) };
  },
};

async function search({ query, settings, keys, language = 'fr-FR', fetch: fetchImpl = fetch }) {
  query = String(query || '').trim().slice(0, 300);
  if (!query) throw Object.assign(new Error('Requête vide.'), { status: 400 });
  const engine = settings.search?.engine || 'wikipedia';
  if (engine === 'none') throw fail('La recherche web est désactivée dans Paramètres › Assistant.');
  const args = { query, cfg: settings.search || {}, key: keys.search, geminiKey: keys.gemini, model: settings.text?.model, language, fetch: fetchImpl };
  try {
    const out = await BACKENDS[engine](args);
    return { moteur: ENGINES[engine], ...out, results: out.results.filter(r => /^https?:\/\//.test(r.url || '')).slice(0, 8) };
  } catch (error) {
    if (engine === 'wikipedia') throw error;
    const out = await BACKENDS.wikipedia(args);
    return { moteur: 'Wikipédia (repli : ' + error.message + ')', ...out };
  }
}

// Résolution DNS vérifiée à chaque saut : jamais d'adresse privée, locale ou réservée.
async function assertPublic(url) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw Object.assign(new Error('Adresse non autorisée.'), { status: 400 });
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await dns.promises.lookup(host, { all: true }).catch(() => { throw fail('Site introuvable : ' + host + '.'); });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw Object.assign(new Error('Adresse du réseau local refusée : seule une page publique peut être lue.'), { status: 400 });
}
function pageText(html) {
  const title = clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1], 200);
  const body = html.replace(/<head[\s\S]*?<\/head>/i, ' ').replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|title)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return { titre: title, texte: body.replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() };
}
async function read({ url, fetch: fetchImpl = fetch, lookup = assertPublic }) {
  let target; try { target = new URL(String(url || '')); } catch { throw Object.assign(new Error('Adresse invalide.'), { status: 400 }); }
  for (let hop = 0; hop < 4; hop++) {
    await lookup(target);
    let r; try { r = await fetchImpl(target, { redirect: 'manual', headers: { 'User-Agent': UA, Accept: 'text/html,text/plain;q=0.9' }, signal: AbortSignal.timeout(15000) }); }
    catch { throw fail('La page ne répond pas.'); }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { target = new URL(r.headers.get('location'), target); continue; }
    if (!r.ok) throw fail('La page a répondu ' + r.status + '.');
    const type = r.headers.get('content-type') || '';
    if (!/text\/html|text\/plain|application\/xhtml/.test(type)) throw fail('Ce n’est pas une page lisible (' + type.split(';')[0] + ').');
    const raw = Buffer.from(await r.arrayBuffer()).subarray(0, 2 * 1024 * 1024).toString('utf8');
    const page = /html/.test(type) ? pageText(raw) : { titre: '', texte: clean(raw, 1e6) };
    return { url: target.href, titre: page.titre, texte: page.texte.slice(0, 12000), tronque: page.texte.length > 12000 };
  }
  throw fail('Trop de redirections.');
}

module.exports = { search, read, pageText, ENGINES, BACKENDS };
