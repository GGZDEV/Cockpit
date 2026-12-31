// CO-151 : la page Veille affiche directement les flux RSS, sans module.
const { test } = require('node:test');
const assert = require('node:assert/strict');

globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window ||= globalThis;
globalThis.addEventListener ||= () => {};
globalThis.HD ||= { Auth: { servedByHA: () => false } };
globalThis.document ||= { documentElement: {}, addEventListener() {}, querySelector: () => null };

const article = { id: 'a1', title: 'Titre <b>', source: 'Korben', category: 'Tech', pubDate: new Date().toISOString(), link: 'https://exemple.invalid/1' };
const context = (sources, more = {}) => ({ widget: { id: 'veille', type: 'rss' }, sources: { data: {}, errors: {}, status: {}, ...sources }, query: '', favorites: [], readArticles: [], savedArticles: [], hiddenSources: [], reader: null, ...more });

test('page Veille : liste, tri et filtres reliés aux réglages de la page, sans outils de module', async () => {
  const { newsPageHTML } = await import('../public/native-renderers.js');
  const html = newsPageHTML(context({ data: { articles: [article] } }));
  assert.match(html, /^<div class="news-page" data-widget="veille">/);
  assert.match(html, /Titre &lt;b&gt;/);
  // CO-163 : « Tendances » ne changeait rien, aucun flux ne donnant de popularité. Le choix n'apparaît que s'il sert.
  assert.doesNotMatch(html, /data-action="rss-sort"/);
  assert.match(newsPageHTML(context({ data: { articles: [{ ...article, popularity: 3 }] } })), /aria-pressed="true" data-action="rss-sort" data-widget-id="veille" data-id="date"/);
  assert.match(html, /data-action="news-refresh"/);
  assert.match(html, /data-action="rss-category" data-widget-id="veille" data-id="__saved"/);
  assert.doesNotMatch(html, /data-action="(detail|configure|rss-saved)"|rss-reader/);
  const open = newsPageHTML(context({ data: { articles: [article] } }, { reader: { widgetId: 'veille', id: 'a1', article, status: 'ready', data: null } }));
  assert.match(open, /rss-split has-reader/); assert.match(open, /<aside class="rss-reader"/);
});

test('page Veille : chargement, panne et absence de flux sont distingués', async () => {
  const { newsPageHTML } = await import('../public/native-renderers.js');
  assert.match(newsPageHTML(context({ loading: true, errors: { feedme: 'PC absent' } })), /Chargement/);
  assert.match(newsPageHTML(context({ errors: { articles: '<coupure>' } })), /Veille indisponible[^]*&lt;coupure&gt;/);
  assert.match(newsPageHTML(context({ data: { articles: [] } })), /Aucun article[^]*data-action="settings" data-id="services"/);
});

test('page Veille : ni modules ni personnalisation, dans les trois dispositions', async () => {
  const { shell } = await import('../public/shell.js');
  const pages = { overview: ['Bureau', '', 'grid'], news: ['Veille', '', 'rss'] }, profiles = { tablet: ['Grand écran', 'monitor'], phone: ['Téléphone', 'phone'], compact: ['Compact', 'panel'] };
  for (const profile of Object.keys(profiles)) {
    const html = shell({ profile, page: 'news', pages, profiles, sources: { data: {}, status: {}, errors: {}, states: () => [] }, unreadCount: 0, editing: false, rooms: [], list: [], widgetHTML: () => '', pageHTML: '<i id="contenu"></i>' });
    assert.match(html, /news-panel"><i id="contenu">/, profile);
    assert.doesNotMatch(html, /data-action="(edit|library)"|Aucun module/, profile);
  }
});
