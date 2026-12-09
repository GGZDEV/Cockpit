const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../public/tv-smooth.js');

test('démarrage : attend la réserve cible avant de lancer la lecture', async () => {
  const { createSmoother } = await load();
  const sm = createSmoother({ now: 0 });
  assert.equal(sm.tick({ t: 0, ranges: [], paused: false, held: false }, 0).type, 'hold');
  const a = sm.tick({ t: 0, ranges: [[0, 1]], paused: true, held: true }, 500);
  assert.equal(a.type, 'hold'); assert.ok(a.progress > 0.3 && a.progress < 0.5);
  assert.equal(sm.tick({ t: 0, ranges: [[0, 2.6]], paused: true, held: true }, 1000).type, 'resume');
});

test('panne : recharge une réserve plus grande, puis la réduit après une longue période calme', async () => {
  const { createSmoother, SMOOTH } = await load();
  const sm = createSmoother({ now: 0 });
  sm.tick({ t: 0, ranges: [[0, 3]], paused: true, held: true }, 0);
  sm.tick({ t: 2.9, ranges: [[0, 3]], paused: false, held: false }, 3000);
  const a = sm.tick({ t: 2.95, ranges: [[0, 3]], paused: false, held: false }, 3600);
  assert.equal(a.type, 'none'); // a encore bougé
  const b = sm.tick({ t: 2.95, ranges: [[0, 3]], paused: false, held: false }, 4200);
  assert.equal(b.type, 'hold'); assert.equal(b.grow, SMOOTH.base + SMOOTH.step);
  assert.equal(sm.tick({ t: 2.95, ranges: [[0, 6]], paused: true, held: true }, 5000).type, 'hold');
  assert.equal(sm.tick({ t: 2.95, ranges: [[0, 7]], paused: true, held: true }, 6000).type, 'resume');
  let t = 2.95, last;
  for (let at = 6250; at < 6000 + SMOOTH.relaxAfter + 1000; at += 250) { t += 0.25; last = sm.tick({ t, ranges: [[0, t + 4]], paused: false, held: false }, at); if (last.type === 'shrink') break; }
  assert.equal(last.type, 'shrink'); assert.equal(last.target, SMOOTH.base + SMOOTH.step - SMOOTH.relax);
});

test('la réserve mémorisée est bornée et la pause de l’utilisateur est respectée', async () => {
  const { createSmoother, SMOOTH } = await load();
  assert.equal(createSmoother({ target: 99 }).state.target, SMOOTH.max);
  assert.equal(createSmoother({ target: 'x' }).state.target, SMOOTH.base);
  assert.equal(createSmoother().tick({ t: 1, ranges: [[0, 9]], paused: true, held: false }, 10).type, 'idle');
});

test('mpegts : enjambe un trou, débloque un décodeur figé, accélère doucement si trop de retard', async () => {
  const { createSmoother, SMOOTH } = await load();
  const sm = createSmoother({ now: 0 });
  sm.tick({ t: 0, ranges: [[0, 3]], paused: true, held: true }, 0);
  assert.deepEqual(sm.tick({ t: 3.2, ranges: [[0, 3], [4, 8]], paused: false, held: false }, 250), { type: 'seek', to: 4.05 });
  sm.tick({ t: 4.05, ranges: [[4, 8]], paused: false, held: false }, 500);
  const stuck = sm.tick({ t: 4.05, ranges: [[4, 8]], paused: false, held: false }, 2100);
  assert.equal(stuck.type, 'seek'); assert.ok(Math.abs(stuck.to - 4.15) < 1e-9);
  assert.deepEqual(sm.tick({ t: 5, ranges: [[4, 20]], paused: false, held: false }, 2350), { type: 'rate', value: SMOOTH.rate });
  assert.deepEqual(sm.tick({ t: 17, ranges: [[4, 20]], paused: false, held: false }, 2600), { type: 'rate', value: 1 });
});

test('hls.js : laisse le lecteur gérer trous et retard', async () => {
  const { createSmoother } = await load();
  const sm = createSmoother({ engine: 'hls', now: 0 });
  sm.tick({ t: 0, ranges: [[0, 3]], paused: true, held: true }, 0);
  assert.equal(sm.tick({ t: 3.2, ranges: [[0, 3], [4, 8]], paused: false, held: false }, 250).type, 'none');
  assert.equal(sm.tick({ t: 5, ranges: [[4, 40]], paused: false, held: false }, 500).type, 'none');
});
