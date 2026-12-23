const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');

test('CO-155 : l’adresse saisie est complétée, et tout ce qui n’est pas une page web est refusé', async () => {
  const { bookmarkUrl } = await import('../public/bookmark.js');
  for (const [typed, url] of [['https://exemple.fr/a?b=1#c', 'https://exemple.fr/a?b=1#c'], [' exemple.fr ', 'https://exemple.fr/'], ['exemple.fr:8443/x', 'https://exemple.fr:8443/x'],
    ['192.168.1.236:3000', 'http://192.168.1.236:3000/'], ['localhost:8080/x', 'http://localhost:8080/x'], ['nas.local', 'http://nas.local/'], ['http://exemple.fr', 'http://exemple.fr/']]) assert.equal(bookmarkUrl(typed), url, typed);
  for (const bad of ['', null, undefined, 'javascript:alert(1)', 'data:text/html,x', 'ftp://exemple.fr', 'file:///etc/passwd', 'mailto:a@b.fr', '/projets', '//exemple.fr', 'deux mots', 'https://', 'https://e.fr/' + 'a'.repeat(2000)]) assert.equal(bookmarkUrl(bad), '', String(bad));
});

test('CO-155 : la tuile est un lien sûr, ou propose de choisir un site', async () => {
  const { bookmarkView, failedIcons } = await import('../public/bookmark.js');
  const view = (options, title = '') => bookmarkView({ widget: { id: 'b1', title, options } });
  for (const options of [undefined, {}, { url: 'javascript:alert(1)' }]) assert.match(view(options), /<button[^>]*data-action="configure" data-id="b1"/);
  const html = view({ url: 'https://www.exemple.fr/"><script>' }, '<b>Mon site');
  assert.match(html, /<a class="bm-mod" href="https:\/\/www\.exemple\.fr\/[^"<>]*" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /bm-title">&lt;b&gt;Mon site</); assert.match(html, /bm-host">exemple\.fr</);
  assert.doesNotMatch(html, /<script>|<b>Mon/);
  assert.match(view({ url: 'https://exemple.fr' }), /bm-title">exemple\.fr<\/strong><\/span>/, 'sans titre : le site, une seule fois');
  failedIcons.add('https://exemple.fr');
  assert.match(view({ url: 'https://exemple.fr' }), /bm-icon" aria-hidden="true">E</);
});

test('CO-155 : bibliothèque, réglages et enregistrement', () => {
  assert.match(read('modules.js'), /\n {2}bookmark: meta\('Marque-page', 'Quotidien'/);
  assert.match(read('native-renderers.js'), /bookmark: 'Marque-page'/);
  assert.match(read('module-settings.js'), /widget\.type === 'bookmark' \? `<label class="field"><span>Adresse du site<\/span><input type="text" name="url"/);
  assert.match(read('app.js'), /if \(w\.type === 'bookmark'\) w\.options\.url = site;/);
});
