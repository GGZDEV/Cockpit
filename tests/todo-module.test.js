const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const load = () => import('../public/todo.js');
const today = '2026-12-07';
const tasks = [
  { id: 'a', title: 'Sans date', done: false, created: 1 },
  { id: 'b', title: 'En retard', done: false, due: '2026-12-01', created: 2 },
  { id: 'c', title: 'Importante', done: false, important: true, due: '2026-12-20', created: 3 },
  { id: 'd', title: 'Aujourd’hui', done: false, due: today, created: 4 },
  { id: 'e', title: 'Finie', done: true, doneAt: 10, created: 5 },
];

test('cleanTasks keeps valid tasks only and normalises fields', async () => {
  const { cleanTasks } = await load();
  const out = cleanTasks([{ id: 'x', title: '  Bonjour ', due: 'demain', important: 1 }, { id: 'x', title: 'doublon' }, { id: 'bad id!', title: 'non' }, { id: 'y', title: '   ' }, null]);
  assert.deepEqual(out, [{ id: 'x', title: 'Bonjour', done: false, important: true, due: '', created: 0 }]);
  assert.deepEqual(cleanTasks('nope'), []);
});

test('tasks sort important first, then due date, done last', async () => {
  const { sortTasks, filterTasks } = await load();
  assert.deepEqual(sortTasks(tasks).map(t => t.id), ['c', 'b', 'd', 'a', 'e']);
  assert.deepEqual(filterTasks(tasks, 'today', today).map(t => t.id).sort(), ['b', 'c', 'd']);
  assert.deepEqual(filterTasks(tasks, 'done', today).map(t => t.id), ['e']);
  assert.equal(filterTasks(tasks, 'active', today).length, 4);
});

test('add, update, remove and clear tasks without mutating the list', async () => {
  const { addTask, updateTask, removeTask, clearDoneTasks } = await load();
  const added = addTask(tasks, { title: ' Nouvelle ', due: '2026-12-09' }, 'n', 42);
  assert.deepEqual(added.at(-1), { id: 'n', title: 'Nouvelle', done: false, important: false, due: '2026-12-09', created: 42 });
  assert.equal(addTask(tasks, { title: '   ' }, 'z'), tasks);
  const done = updateTask(tasks, 'a', { done: true }, 99).find(t => t.id === 'a');
  assert.equal(done.doneAt, 99);
  assert.equal('doneAt' in updateTask(tasks, 'e', { done: false }).find(t => t.id === 'e'), false);
  assert.equal(removeTask(tasks, 'a').length, 4);
  assert.equal(clearDoneTasks(tasks).some(t => t.done), false);
  assert.equal(tasks.length, 5);
});

test('due labels are relative to today', async () => {
  const { dueLabel } = await load();
  assert.equal(dueLabel(today, today), 'Aujourd’hui');
  assert.equal(dueLabel('2026-12-08', today), 'Demain');
  assert.equal(dueLabel('2026-12-06', today), 'Hier');
  assert.equal(dueLabel('', today), '');
});

test('the view shows counts, late badge, filters and escapes titles', async () => {
  const { tasksView, tasksMeta } = await load();
  const html = tasksView({ widget: { id: 'w1', options: {} }, tasks: [...tasks, { id: 'f', title: '<b>x</b>', done: false }] }, today);
  // CO-163 : le nombre à faire se lit sur le premier filtre, les retards à droite du titre du module.
  assert.match(html, /data-id="active" aria-pressed="true">À faire<span class="chip-count">5/);
  assert.doesNotMatch(html, /<\/strong> à faire/);
  assert.match(tasksMeta(tasks, today), /1 en retard/);
  assert.equal(tasksMeta([], today), '');
  assert.match(html, /data-action="task-filter" data-widget-id="w1" data-id="today" aria-pressed="false">Aujourd’hui<span class="chip-count">3/);
  assert.match(html, /En retard · <\/span>/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(html, /Finie/);
  assert.match(html, /data-form="task"/);
  const doneView = tasksView({ widget: { id: 'w1', options: { filter: 'done' } }, tasks }, today);
  assert.match(doneView, /Finie/);
  assert.match(doneView, /data-action="task-clear">.*Effacer les tâches terminées \(1\)/);
  const empty = tasksView({ widget: { id: 'w1', options: { filter: 'today' } }, tasks: [] }, today);
  assert.match(empty, /Journée dégagée/);
  assert.match(empty, new RegExp(`class="task-when is-set"[^>]*data-morph-keep.*Aujourd’hui</span><input name="due" type="date"[^>]*value="${today}"`));
});

test('the To-do module is registered and wired into the dashboard', async () => {
  const { modules } = await import('../public/modules.js');
  assert.equal(modules.todo.title, 'To-do');
  assert.equal(modules.todo.provider, 'local');
  const app = fs.readFileSync('public/app.js', 'utf8');
  for (const needle of ["case 'task-filter'", "case 'task-star'", "case 'task-delete'", "case 'task-clear'", "el.dataset.action === 'task-check'", "form.dataset.form === 'task'", '({layouts,notes,todos,tasks,', 'sources, query, todos, tasks,'])
    assert.ok(app.includes(needle), needle);
});
