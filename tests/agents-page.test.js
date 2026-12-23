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

test('mise en forme des réponses : listes imbriquées, cases, citations, code, tableaux, liens en gras', async () => {
  globalThis.location ||= { href: 'http://localhost/' };
  const { richText } = await import('../public/task-chat.js');
  assert.equal(richText('1. a\n2. b\n   - c\n3. d'), '<ol><li>a</li><li>b<ul><li>c</li></ul></li><li>d</li></ol>');
  assert.match(richText('- [x] fait\n- [ ] reste'), /disabled checked> fait<\/li>.*disabled> reste/);
  assert.equal(richText('> **b**\n\n---'), '<blockquote><p><strong>b</strong></p></blockquote><hr>');
  assert.match(richText('**[x](https://a.b)** et *i*, snake_case_x, 2*3*4'), /<strong><a href="https:\/\/a\.b\/"[^>]*>x<\/a><\/strong> et <em>i<\/em>, snake_case_x, 2\*3\*4/);
  assert.match(richText('```bash\n**x** <b>\n```'), /<code data-lang="bash">\*\*x\*\* &lt;b&gt;<\/code>/);
  assert.match(richText('| a \\| b |\n|--:|'), /<th align="right">a \| b<\/th>/);
  assert.doesNotMatch(richText('> <img src=x>\n\n- <script>\n\n\u00000\u0000 [a](javascript:x)'), /<img|<script|href=/);
});
