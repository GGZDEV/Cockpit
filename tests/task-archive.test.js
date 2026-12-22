const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { setup } = require('./helpers/direct-setup.js');

test('a task closed for days is archived, read back in full, and restored before any change', async t => {
  const s = await setup(t), { ui, project, create, launch, lastDone } = s;
  const p = await project('alpha'), old = await create(p.id), fresh = await create(p.id), open = await create(p.id);
  for (const x of [old, fresh, open]) { await launch(x.id); await lastDone(x.id); }
  for (const x of [old, fresh]) assert.equal((await ui('tasks/' + x.id + '/accept', 'POST', { publish: false })).body.status, 'done');
  const full = (await ui('tasks/' + old.id)).body, dir = path.join(s.dir, 'data'), saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'projects.json'), 'utf8')).tasks.find(x => x.id === old.id);
  const service = s.services.at(-1);
  assert.equal(service.archiveTick(), 0, 'rien d’assez ancien');
  // Quatre jours plus tard : les deux tâches closes partent, la tâche à valider reste entière.
  assert.equal(service.archiveTick(Date.now() + 4 * 24 * 3600000), 2);
  assert.ok(saved().archived); assert.equal(saved().runs[0].result, undefined); assert.equal(saved().runs[0].prompt, undefined); assert.ok(saved().runs[0].metrics, 'compteurs conservés');
  assert.ok(fs.existsSync(path.join(dir, 'projects.json.avant-archive')));
  assert.deepEqual((await ui('tasks/' + old.id)).body, full, 'la lecture rend exactement la même tâche');
  assert.ok(saved().archived, 'lire ne sort pas la tâche de l’archive');
  const listed = (await ui('state')).body.tasks.find(x => x.id === old.id); assert.equal(listed.slim, true); assert.equal(listed.runs[0].status, 'succeeded');
  assert.equal((await ui('state?slim=1&full=' + old.id)).body.tasks.find(x => x.id === old.id).runs[0].result, full.runs[0].result);
  assert.ok((await s.task(open.id)).runs[0].result);
  // Après un redémarrage, une modification remet le contenu en place, puis la conversation reprend.
  service.close(); s.services.push(s.make());
  await ui('tasks/' + old.id, 'PATCH', { title: 'Nouveau titre' });
  assert.equal(saved().archived, undefined); assert.equal(saved().runs[0].result, full.runs[0].result);
  await launch(old.id, { kind: 'reprise', note: 'Encore' }); const again = await lastDone(old.id);
  assert.equal(again.runs.length, 2); assert.equal(again.runs[0].result, full.runs[0].result);
  // Suppression : l'archive part avec la tâche.
  assert.equal(fs.readdirSync(path.join(dir, 'archive')).length, 2);
  await ui('tasks/' + fresh.id, 'DELETE'); assert.equal(fs.readdirSync(path.join(dir, 'archive')).length, 1);
});

test('an archive that cannot be written leaves the tasks untouched', async t => {
  const s = await setup(t), p = await s.project('alpha'), a = await s.create(p.id);
  await s.launch(a.id); await s.lastDone(a.id); await s.ui('tasks/' + a.id + '/accept', 'POST', { publish: false });
  fs.writeFileSync(path.join(s.dir, 'data', 'archive'), 'pas un dossier');
  s.services.at(-1).archiveTick(Date.now() + 9 * 24 * 3600000);
  const kept = (await s.ui('tasks/' + a.id)).body; assert.ok(!kept.archived); assert.ok(kept.runs[0].result);
});
