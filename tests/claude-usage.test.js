const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createUsage, parse, parseHeaders, parisToIso } = require('../claude-usage.cjs');
const { setup } = require('./helpers/direct-setup.js');

const SAMPLE = { five_hour: { utilization: 9, resets_at: '2026-12-07T23:00:00.05+00:00' }, seven_day: { utilization: 48, utilization_precise: 47.7, resets_at: '2026-12-11T04:00:00+00:00' },
  limits: [{ kind: 'session', group: 'session', percent: 9, percent_precise: 8.1, severity: 'normal', resets_at: '2026-12-07T23:00:00.05+00:00' }, { kind: 'weekly_all', group: 'weekly', percent: 48, severity: 'normal', resets_at: '2026-12-11T04:00:00+00:00' }] };

test('quota windows: session then week, from limits or from the older fields', () => {
  assert.deepEqual(parse(SAMPLE).map(w => [w.id, w.percent, w.resetsAt]), [['session', 8.1, '2026-12-07T23:00:00.050Z'], ['weekly', 48, '2026-12-11T04:00:00.000Z']]);
  const old = parse({ seven_day: SAMPLE.seven_day, five_hour: { utilization: 95, resets_at: null } });
  assert.deepEqual(old.map(w => [w.id, w.percent, w.resetsAt, w.severity]), [['session', 95, null, 'critical'], ['weekly', 47.7, '2026-12-11T04:00:00.000Z', 'normal']]);
  assert.deepEqual(parse({}), []);
});

test('Paris wall-clock time to UTC, winter and summer', () => {
  assert.equal(parisToIso('2026-12-07T23:30'), '2026-12-07T22:30:00.000Z');
  assert.equal(parisToIso('2026-07-14T08:00'), '2026-07-14T06:00:00.000Z');
  assert.equal(parisToIso('bientôt'), null);
});

test('usage is read with the local Claude Code token, cached, and kept when the service fails', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.credentials.json');
  let clock = Date.parse('2026-12-07T18:00:00Z'), calls = [], status = 200, retryAfter = '';
  const fetchImpl = async (url, options) => { calls.push({ url, auth: options.headers.Authorization }); return { status, ok: status === 200, headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}), json: async () => SAMPLE }; };
  const cacheFile = path.join(dir, 'usage.json'), usage = createUsage({ fetchImpl, file, env: {}, clock: () => clock, cacheFile });
  assert.match((await usage.read()).error, /pas connecté/);
  fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', subscriptionType: 'pro', expiresAt: clock + 3600000 } }));
  const first = await usage.read({ force: true });
  assert.equal(first.plan, 'Pro'); assert.equal(first.windows.length, 2); assert.equal(first.timeZone, 'Europe/Paris');
  assert.deepEqual(calls, [{ url: 'https://api.anthropic.com/api/oauth/usage', auth: 'Bearer tok' }]);
  await usage.read(); assert.equal(calls.length, 1, 'cached for a minute');
  assert.deepEqual(await usage.resetOf('weekly'), { at: '2026-12-11T04:00:00.000Z' });
  await usage.read({ force: true }); assert.equal(calls.length, 1, 'a forced reading waits 30 s');
  status = 500; clock += 301000;
  const stale = await usage.read(); assert.equal(stale.stale, true); assert.equal(stale.windows.length, 2); assert.match(stale.error, /500/);
  // 429 : le retry-after d'Anthropic est respecté, la dernière valeur reste affichée.
  status = 429; clock += 61000; retryAfter = '600';
  assert.match((await usage.read({ force: true })).error, /10 min/); const n = calls.length;
  clock += 300000; await usage.read({ force: true }); assert.equal(calls.length, n, 'no call before retry-after');
  // Redémarrage : la dernière lecture réussie est relue sur disque.
  const again = createUsage({ fetchImpl, file, env: {}, clock: () => clock, cacheFile }); assert.equal((await again.read()).windows.length, 2);
  clock += 7200000; assert.match((await usage.read({ force: true })).error, /expiré/);
});

// CO-107 : jeton « setup-token » (user:inference seulement) → l'API de quota répond 403, les taux sont lus dans les en-têtes.
const HEADERS = { 'anthropic-ratelimit-unified-5h-utilization': '0.36', 'anthropic-ratelimit-unified-5h-reset': '1797081600', 'anthropic-ratelimit-unified-5h-status': 'allowed',
  'anthropic-ratelimit-unified-7d-utilization': '0.27', 'anthropic-ratelimit-unified-7d-reset': '1797566400', 'anthropic-ratelimit-unified-7d-status': 'allowed_warning' };

test('quota windows from the rate-limit headers of a message', () => {
  const h = new Headers(HEADERS);
  assert.deepEqual(parseHeaders(n => h.get(n)), [
    { id: 'session', label: 'Session (5 h)', percent: 36, resetsAt: '2026-12-12T13:20:00.000Z', severity: 'normal' },
    { id: 'weekly', label: 'Semaine', percent: 27, resetsAt: '2026-12-18T04:00:00.000Z', severity: 'warning' }]);
  assert.deepEqual(parseHeaders(() => null), []);
});

test('usage falls back to the long-lived CLAUDE_CODE_OAUTH_TOKEN and to the message headers', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.credentials.json'), calls = [];
  // Fichier vidé par Claude Code à la fin de la connexion : jeton vide.
  fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: '', expiresAt: 0, subscriptionType: 'pro' } }));
  let clock = Date.parse('2026-12-12T10:00:00Z'), usageStatus = 403;
  const fetchImpl = async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization, model: options.body && JSON.parse(options.body).model });
    if (url.endsWith('/usage')) return { status: usageStatus, ok: false, headers: new Headers(), json: async () => ({}) };
    return { status: 200, ok: true, headers: new Headers(HEADERS), json: async () => ({}) };
  };
  const usage = createUsage({ fetchImpl, file, env: { CLAUDE_CODE_OAUTH_TOKEN: 'long' }, probeModel: 'haiku', clock: () => clock });
  const value = await usage.read();
  assert.equal(value.error, undefined); assert.equal(value.plan, 'Pro');
  assert.deepEqual(value.windows.map(w => [w.id, w.percent]), [['session', 36], ['weekly', 27]]);
  assert.deepEqual(calls, [{ url: 'https://api.anthropic.com/v1/messages', auth: 'Bearer long', model: 'haiku' }]);
  // Le bouton « Relire » relit bien après 30 s.
  clock += 31000; await usage.read({ force: true }); assert.equal(calls.length, 2);
  // Jeton du fichier sans droit user:profile : un seul essai de l'API de quota, puis les en-têtes.
  fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: clock + 86400000 } }));
  clock += 31000; assert.equal((await usage.read({ force: true })).windows.length, 2);
  assert.deepEqual(calls.slice(2).map(c => [new URL(c.url).pathname, c.auth]), [['/api/oauth/usage', 'Bearer tok'], ['/v1/messages', 'Bearer tok']]);
  clock += 31000; await usage.read({ force: true }); assert.equal(calls.at(-1).url, 'https://api.anthropic.com/v1/messages'); assert.equal(calls.length, 5);
});

test('a task can be scheduled at the quota reset or at a Paris time, then Cockpit launches it', async t => {
  let reset = new Date(Date.now() + 3600000).toISOString();
  const usage = { read: async () => ({ windows: [] }), resetOf: async id => id === 'session' ? { at: reset } : { at: null, error: 'Date de reset inconnue.' } };
  const { ui, project, create, lastDone, calls, services } = await setup(t, { usage });
  const p = await project('alpha'), task = await create(p.id);
  assert.equal((await ui('tasks/' + task.id + '/schedule', 'POST', { mode: 'never' })).status, 400);
  assert.equal((await ui('tasks/' + task.id + '/schedule', 'POST', { mode: 'weekly' })).status, 409);
  assert.equal((await ui('tasks/' + task.id + '/schedule', 'POST', { mode: 'time', at: '2020-01-01T08:00' })).status, 400, 'past times are refused');
  const planned = (await ui('tasks/' + task.id + '/schedule', 'POST', { mode: 'session' })).body;
  assert.equal(planned.schedule.at, new Date(Date.parse(reset) + 120000).toISOString(), 'two minutes after the reset');
  assert.equal((await ui('tasks/' + task.id + '/schedule', 'DELETE')).body.schedule, undefined);
  const local = new Date(Date.now() + 2 * 86400000).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 16).replace(' ', 'T');
  const timed = (await ui('tasks/' + task.id + '/schedule', 'POST', { mode: 'time', at: local })).body;
  assert.equal(new Date(timed.schedule.at).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).slice(0, 16).replace(' ', 'T'), local);
  // Échéance atteinte : la tâche part comme avec « Lancer ».
  services[0].snapshot().tasks.find(x => x.id === task.id).schedule.at = new Date(Date.now() - 1000).toISOString();
  await services[0].scheduleTick();
  const done = await lastDone(task.id);
  assert.equal(done.schedule, undefined); assert.equal(done.scheduleResult.ok, true); assert.equal(calls().length, 1);
  assert.match(done.runs[0].launchKey, /^schedule-/);
  // Cockpit arrêté bien au-delà de l'heure : rien n'est lancé, l'utilisateur est prévenu.
  const other = await create(p.id); await ui('tasks/' + other.id + '/schedule', 'POST', { mode: 'session' });
  services[0].snapshot().tasks.find(x => x.id === other.id).schedule.at = new Date(Date.now() - 7 * 3600000).toISOString();
  await services[0].scheduleTick();
  const missed = (await ui('state')).body.tasks.find(x => x.id === other.id);
  assert.equal(missed.scheduleResult.ok, false); assert.match(missed.scheduleResult.message, /manqué/); assert.equal(calls().length, 1);
});
