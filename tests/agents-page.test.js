// CO-150 : la page Agents affiche directement la messagerie, sans module.
const { test } = require('node:test');
const assert = require('node:assert/strict');

globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window ||= globalThis;
globalThis.addEventListener ||= () => {};
globalThis.HD ||= { Auth: { servedByHA: () => false } };
globalThis.document ||= { documentElement: {}, addEventListener() {}, querySelector: () => null };

test('page Agents : messagerie en pleine page, gardée tant que les données sont là', async () => {
  const { agentsPageHTML } = await import('../public/feedme-components.js');
  const html = agentsPageHTML({ data: { agents: { connections: [] } }, errors: { agents: 'coupure' } });
  assert.match(html, /^<iframe id="agents-page"/);
  assert.match(html, /widget=agents&amp;id=page-agents&amp;page=1/);
  assert.doesNotMatch(html, /data-widget/);
  assert.match(agentsPageHTML({ data: {}, errors: {} }), /Chargement/);
  const off = agentsPageHTML({ data: {}, errors: { agents: '<hors ligne>' } });
  assert.match(off, /&lt;hors ligne&gt;/); assert.match(off, /data-action="settings" data-id="assistant"/);
});

test('page Agents : ni modules ni personnalisation, dans les trois dispositions', async () => {
  const { shell } = await import('../public/shell.js');
  const pages = { overview: ['Bureau', '', 'grid'], agents: ['Agents', '', 'chat'] }, profiles = { tablet: ['Grand écran', 'monitor'], phone: ['Téléphone', 'phone'], compact: ['Compact', 'panel'] };
  const draw = (profile, page) => shell({ profile, page, pages, profiles, sources: { data: {}, status: {}, errors: {}, states: () => [] }, unreadCount: 0, editing: false, rooms: [], list: [], widgetHTML: () => '', pageHTML: '<i id="contenu"></i>' });
  for (const profile of Object.keys(profiles)) {
    const html = draw(profile, 'agents');
    assert.match(html, /agents-panel"><i id="contenu">/, profile);
    assert.doesNotMatch(html, /data-action="(edit|library)"|Aucun module/, profile);
  }
  assert.match(draw('tablet', 'overview'), /data-action="edit"/);
});
