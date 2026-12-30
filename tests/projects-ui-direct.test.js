const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { setup } = require('./helpers/direct-setup.js');

// Charge l'onglet Projets (modules du navigateur) dans un contexte isolé, branché sur le vrai service de projets.
function loadUI(api) {
  const listeners = {};
  const c = { location: { href: 'http://localhost/' }, URL, FormData, console, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: f => f(), CSS: { escape: x => x },
    localStorage: { getItem: () => null, setItem() {} }, confirm: () => true, AbortSignal, crypto: { randomUUID: () => 'u' } };
  c.document = { hidden: false, activeElement: null, addEventListener: (n, f) => { listeners[n] = f; }, querySelector: () => null, querySelectorAll: () => [] };
  vm.createContext(c);
  const source = file => fs.readFileSync('public/' + file, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/\bexport (?=function|const)/g, '');
  // Chaque module dans sa propre fonction : task-chat.js et projects.js déclarent tous deux OPEN.
  vm.runInContext('(function () {' + source('core.js') + '\n' + source('task-chat.js') + '\nthis.libs = { esc, icon, read, write, uid, safeUrl, timeoutSignal, chatItems, composerMode, canClose, richText }; }).call(this);', c);
  vm.runInContext('(function (libs) { const { esc, icon, read, write, uid, safeUrl, timeoutSignal, chatItems, composerMode, canClose, richText } = libs;' + ['common', 'deploy', 'chat', 'thread'].map(p => source('projects-' + p + '.js')).join('\n') + source('projects.js').replace('export function createProjectsUI', 'function createProjectsUI') + '\nthis.make = createProjectsUI; }).call(this, this.libs);', c);
  const modal = { open: false, querySelector: () => null, addEventListener() {}, classList: { add() {}, remove() {} }, showModal() {}, close() {} };
  let shown = '';
  const sources = { feedmeFetch: async (route, options) => { const r = await api(route.replace(/^\/api\/projects\//, ''), options.method || 'GET', options.body && JSON.parse(options.body)); return { ok: r.status < 400, status: r.status, json: async () => r.body }; } };
  const ui = c.make({ sources, modal, showModal: (title, sub, html) => { shown = html; }, toast() {}, render() {}, isActive: () => true });
  const click = async (pj, id, extra = {}) => { await listeners.click({ target: { closest: () => ({ dataset: { pj, id, ...extra }, disabled: false }) }, preventDefault() {} }); await new Promise(r => setImmediate(r)); };
  c.listeners = listeners;
  return { ui, shown: () => shown, c, click };
}

test('Projects tab: engine labels, task form and project form show the direct engines without an OpenClaw agent', async t => {
  const { ui: api, project, create } = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { planFirst: true });
  const { ui, shown, click } = loadUI(api);
  ui.html(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  let page = ui.html();
  assert.match(page, /Claude Code/, 'the card names the engine instead of « Manuelle »'); assert.doesNotMatch(page, /Manuelle/); assert.match(page, new RegExp(task.code));
  await click('open-project', p.id); page = ui.html();
  assert.match(page, /pj-card-foot"><span class="pj-who">\d+ \S+ \d+:\d+<\/span>/, 'the board card shows its date, not the engine'); assert.doesNotMatch(page, /pj-av/);
  // CO-153 : en-tête allégé — dépôt à côté du statut ; copie locale, chemin et CLAUDE.md seulement dans la fiche.
  assert.match(page, /pj-status s-[a-z]+">[^<]*<\/span><span class="pj-repo pj-ctx-repo"><a /);
  assert.doesNotMatch(page, /Copie locale prête|CLAUDE\.md généré|Régénérer|pj-ctx-where/);
  // CO-81 : statut en pastille, plus de priorité, Documentation à côté de Déployer.
  assert.match(page, /<span class="pj-tag d-draft"><i><\/i>Non lancé/); assert.doesNotMatch(page, /pj-prio|pj-card-state|attendent? ta validation/);
  assert.match(page, /data-pj="deploy" [^]*?data-pj="docs-github"/);
  // Fiche du projet : moteur (Claude Code choisi, recommandé), modèle (valeur par défaut en indication), secours.
  await click('edit-project', p.id);
  assert.match(shown(), /pj-ctx-where"><a [^]*?<\/div><div class="pj-repo pj-ctx-states">/); assert.match(shown(), /Généré par Cockpit · \d+ caractères">CLAUDE\.md généré</); assert.match(shown(), /Régénérer/);
  assert.match(shown(), /<option value="claude" selected>Claude Code · recommandé<\/option>/); assert.match(shown(), /<option value="openclaw" >OpenClaw<\/option>/);
  assert.match(shown(), /Modèle Claude Code<select name="model">/); assert.match(shown(), /claude-sonnet-5-6[^>]* selected>Sonnet 5.6/); assert.match(shown(), /claude-opus-5-6[^>]*>Opus 5.6/); assert.match(shown(), /claude-fable-5-2[^>]*>Fable 5.2/); assert.doesNotMatch(shown(), /claude-haiku|claude-[a-z]+-5-5/); assert.match(shown(), /Secours automatique<select name="fallback"><option value="">Aucun<\/option>/);
  // Tâche : moteur, modèle, plan d'abord ; le plan coché est restitué.
  await click('new-task'); assert.match(shown(), /Moteur<select name="engine"><option value="">Celui du projet<\/option>/); assert.match(shown(), /Plan d’abord \(lecture seule\)/); assert.doesNotMatch(shown(), /name="planFirst" checked/); assert.match(shown(), /Demander les autorisations/); assert.doesNotMatch(shown(), /name="askPermissions" checked/);
  assert.match(shown(), /<div class="pj-picks"><label>Projet<select[^]*?Moteur<select[^]*?Modèle<select name="model"><option value="">Celui du projet<\/option>[^]*?Effort de réflexion<select name="effort">/, 'project, engine, model and effort on one row');
  assert.doesNotMatch(shown(), /Plus d’options/);
  await click('open-task', task.id); assert.match(shown(), /name="planFirst" checked/); assert.doesNotMatch(shown(), /reçoit les consignes de la tâche/);
  assert.doesNotMatch(shown(), /Tâche manuelle/);
});

test('Projects tab: an OpenClaw task keeps its agent line and manual wording', async t => {
  const { ui: api, project, create } = await setup(t);
  const p = await project('alpha', { engine: 'openclaw' }), task = await create(p.id);
  const { ui, shown, click } = loadUI(api);
  ui.html(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.match(ui.html(), /Manuelle/, 'no agent and OpenClaw engine: still a manual task');
  await click('open-task', task.id); assert.match(ui.html(), /Tâche manuelle : aucun agent ne répond ici/);
  await click('view-set', 'board'); await click('open-task', task.id); assert.match(shown(), /Tâche manuelle : aucun agent ne répond ici/);
});

test('Projects tab: the default view is a chat — tasks as conversations, new task as an empty chat', async t => {
  const { ui: api, project, create } = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { title: 'Corriger le déploiement' });
  const { ui, shown, click } = loadUI(api);
  ui.html(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  let page = ui.html();
  assert.match(page, /class="pj-root is-chat /); assert.match(page, /<h2><button [^>]*data-id="todo" aria-expanded="true"[^>]*><span class="pj-ring r-solid" aria-hidden="true"><\/span>Brouillons<svg[^]*?<span class="pj-side-count">1<\/span><\/button><\/h2>/);
  assert.match(page, new RegExp('data-pj="open-task" data-id="' + task.id + '"[^]*Corriger le déploiement[^]*' + task.code + ' · Non lancé · Claude Code'));
  assert.match(page, /Que doit faire Claude Code sur alpha \?/); assert.match(page, /data-pj-form="new-chat"/); assert.match(page, /Garder en brouillon/); assert.match(page, /<select name="engine">[^]*?<\/select><\/label>\s*<label class="pj-pick-chip pj-pick-model"[^]*?<select name="model"><option value="">[^<]+<\/option>[^]*?<label class="pj-pick-chip pj-pick-effort"[^]*?<select name="effort"><option value="">Effort : /, 'engine, model and effort on the same row'); assert.match(page, /Reprendre un brouillon/);
  await click('open-task', task.id); page = ui.html();
  assert.match(page, /<h1>Corriger le déploiement<\/h1><span class="pj-pill is-draft"><i><\/i>Brouillon<\/span>/); assert.match(page, /aria-current="step"[^>]*>[^]*Brouillon<\/li>/);
  assert.match(page, /class="pj-chat-thread"/); assert.match(page, /data-pj-form="chat"/); assert.match(page, /aria-label="Contexte de la tâche"/); assert.match(page, /<dt>Moteur<\/dt><dd>Claude Code<\/dd>/);
  assert.match(page, /data-pj="close-task"/); assert.doesNotMatch(page, /pj-chatbox-foot[^]*data-pj="close-task"/, 'Clore lives in the header only');
  await click('task-details', task.id); assert.match(shown(), /data-pj-form="edit-task"/);
  await click('chat-new'); assert.match(ui.html(), /data-pj-form="new-chat"/);
});

test('Projects tab: a task can be dragged from one sidebar section to another', async t => {
  const { ui: api, project, create, task: get } = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { title: 'Glisser moi' });
  const { ui, c } = loadUI(api);
  ui.html(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  const page = ui.html();
  assert.match(page, new RegExp('data-pj="open-task" data-id="' + task.id + '" draggable="true" data-pj-task="' + task.id + '"'), 'sidebar items are draggable');
  assert.match(page, /class="pj-side-group is-empty " aria-label="À vous de jouer" data-pj-col="review"/, 'empty sections stay in the page as hidden drop zones');
  assert.doesNotMatch(page, /data-pj-col="deployed"/, '« Déployés » fills itself after a deployment: no manual drop');
  const item = { dataset: { pjTask: task.id }, classList: { add() {} }, closest: () => null };
  const zone = col => ({ dataset: { pjCol: col }, classList: { add() {}, remove() {} } });
  const dt = { setData() {} };
  c.listeners.dragstart({ target: { closest: s => s === '[data-pj-task]' ? item : null }, dataTransfer: dt });
  let accepted = false; c.listeners.dragover({ target: { closest: () => zone('deployed') }, preventDefault() { accepted = true; }, dataTransfer: dt });
  assert.equal(accepted, false, 'hovering « Déployé » does not accept the drop');
  c.listeners.drop({ target: { closest: () => zone('review') }, preventDefault() {}, dataTransfer: dt });
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal((await get(task.id)).status, 'review');
  assert.match(ui.html(), /À vous de jouer<svg[^]*?<span class="pj-side-count">1<\/span>/);
});

test('Projects tab: a task with a work branch offers « Déployer » and « Clore » separately; « Clore » publishes nothing', async t => {
  const { ui: api, project, create, launch, lastDone, task: get } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); assert.ok((await lastDone(task.id)).direct.branch);
  const { ui, click } = loadUI(api);
  ui.html(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  await click('open-task', task.id); const page = ui.html();
  assert.match(page, /pj-menu-item[^>]*data-pj="close-task"[^>]*data-publish="0"[^>]*>[^<]*<svg[^]*?Clore sans déployer/); assert.match(page, /class="button primary" data-pj="deploy-task"[^>]*>[^]*?Déployer<\/button>/);
  assert.doesNotMatch(page, /Clore et déployer/); assert.doesNotMatch(page, /data-pj="rollback-task"/, 'nothing deployed yet: nothing to roll back');
  await click('close-task', task.id, { publish: '0' });
  const closed = await get(task.id);
  assert.equal(closed.status, 'done'); assert.equal(closed.published, undefined);
});

test('CO-161 · one main action per state, groups fold, the open task stays listed, several deployed tasks close at once', async t => {
  const { ui: api, project, create } = await setup(t);
  const p = await project('alpha'), q = await project('beta'), names = ['Ancienne', 'Récente', 'Retouchée'], tasks = [];
  for (const title of names) tasks.push(await create(p.id, { title }));
  const other = await create(q.id, { title: 'Ailleurs' }), ago = d => new Date(Date.now() - d * 864e5).toISOString();
  // État « déployé » simulé à la lecture : la clôture passe par le vrai service.
  const run = (id, at) => ({ id, kind: 'initial', status: 'succeeded', outcome: 'result', result: 'Fait', createdAt: at, endedAt: at, events: [], summary: { branch: 'b', commits: ['abc Fait'], files: ['A\tapp/neuf.js', 'M\tlu.js'], uncommitted: [] } });
  const patch = x => { const i = tasks.findIndex(y => y.id === x.id); if (i < 0 || x.status === 'done') return x; const at = ago(i === 1 ? 1 : 10);
    return { ...x, status: 'deployed', deployedAt: at, direct: { branch: 'cockpit/x', cwd: '/x' }, published: { branch: 'main', commit: 'abcdef1234' }, runs: [run('r1', at), ...(i === 2 ? [run('r2', ago(0))] : [])], deploys: [{ id: 'd', runId: 'r1', status: 'deployed', commit: 'abcdef1234', at }] }; };
  const { ui, shown, click, c } = loadUI(async (route, method, body) => { const r = await api(route, method, body); if (r.body?.tasks) r.body.tasks = r.body.tasks.map(patch); else if (/^tasks\/[^/]+$/.test(route)) r.body = patch(r.body); return r; });
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
  ui.html(); await settle(); ui.enter(); await settle();
  const primary = () => /class="button primary" data-pj="([a-z-]+)"[^>]*>[^]*?<\/svg> ([^<]+)</.exec(ui.html())?.slice(1);
  await click('open-task', tasks[0].id); await settle(); assert.deepEqual([...primary()], ['close-task', 'Ça marche, clore']);
  assert.match(ui.html(), /pj-menu-item is-danger" data-pj="rollback-task"[^]*?Retirer de la production/); assert.doesNotMatch(ui.html(), /Déployé · à vérifier/, 'the group already says it');
  assert.match(ui.html(), /pj-file is-a" title="Ajouté : app\/neuf\.js"><b[^>]*>A<\/b><span>neuf\.js<\/span><small>app<\/small>/);
  await click('open-task', tasks[2].id); await settle(); assert.deepEqual([...primary()], ['deploy-task', 'Redéployer'], 'work done since the deployment');
  // Replié : il ne reste que la tâche ouverte ; ouverte hors du projet choisi, elle passe en tête.
  await click('group-fold', 'deployed'); assert.match(ui.html(), /data-id="deployed" aria-expanded="false"/); assert.doesNotMatch(ui.html(), /pj-side-title">Ancienne/); assert.match(ui.html(), /pj-side-title">Retouchée/);
  await click('group-fold', 'deployed');
  await click('project', p.id); await click('open-task', other.id); assert.match(ui.html(), /aria-label="Tâche ouverte"><h2>Tâche ouverte<\/h2>[^]*?pj-side-title">Ailleurs/);
  // Seule la tâche ancienne et inchangée est cochée d'avance.
  await click('bulk-close'); assert.deepEqual([...shown().matchAll(/value="([^"]+)" checked/g)].map(m => m[1]), [tasks[0].id]); assert.match(shown(), /modifiée depuis son déploiement/); assert.doesNotMatch(shown(), /Ailleurs/);
  c.FormData = class { getAll() { return [tasks[0].id]; } };
  await c.listeners.submit({ target: { closest: () => ({ dataset: { pjForm: 'bulk-close' }, querySelector: () => null }) }, preventDefault() {} }); await settle();
  assert.equal((await api('tasks/' + tasks[0].id, 'GET')).body.status, 'done'); assert.notEqual((await api('tasks/' + tasks[1].id, 'GET')).body.status, 'done');
});

test('native question and permission are actionable in the task composer; the project form has no cost, duration or run limit', async t => {
  const { ui: api, project, create, launch, until, mode } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  mode('native-question'); await launch(task.id); await until(task.id,x=>x.runs.at(-1)?.interactions?.length);
  const {ui, shown, click}=loadUI(api); ui.html(); await new Promise(r=>setImmediate(r)); await new Promise(r=>setImmediate(r));
  // La carte du tableau signale l'attente, pas seulement la conversation.
  assert.match(ui.html(),/pj-dot d-ask[\s\S]*?AL-1 · Question de l’agent · en attente de vous/);
  await click('open-task',task.id);
  // Both board/drawer and conversational views use composerHTML.
  const html=shown() + ui.html();
  assert.match(html,/Claude attend votre réponse/);
  assert.match(html,/data-pj-form="interaction"/); assert.match(html,/name="choice0"/); assert.match(html,/main/); assert.match(html,/Refuser/);
  await click('edit-project',p.id);
  assert.match(shown(),/name="effort"/);
  for(const key of ['timeoutMin','maxRuns','maxBudgetUsd','taskBudgetUsd']) assert.doesNotMatch(shown(),new RegExp('name="'+key+'"'));
});

test('project model picker follows the native catalogue and preserves the project model',async t=>{
 const s=await setup(t),p=await s.project('alpha',{direct:{model:'claude-opus-5-5'}});await s.engine.refreshModels();
 const {ui,shown,click}=loadUI(s.ui);ui.html();await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
 await click('edit-project',p.id);assert.match(shown(),/value="claude-sonnet-5-6"[^>]*>Sonnet 5.6/);assert.match(shown(),/value="claude-opus-5-6" selected>Opus 5.6/);assert.match(shown(),/value="claude-fable-5-2"[^>]*>Fable 5.2/);assert.doesNotMatch(shown(),/claude-haiku|claude-[a-z]+-5-5/);
});
