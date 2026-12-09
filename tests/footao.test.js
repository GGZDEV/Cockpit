'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFootao, parisTime, createFootao } = require('../footao.cjs');

const PAGE = '<section id="pjr"><h2><a href="x">Aujourd’hui</a> &nbsp;09/12</h2>'
  + '<div class="fin"><time class="">14:00</time><a href="c"><img src="i" class="im cf" alt="match Canal+ Foot foot programme soir"></a><a href="y"><img class="im y" alt="match YouTube foot programme soir"></a> <a href="m" class="rc">Arsenal &#183; Real Madrid <span class="agen">U19</span></a></div>'
  + '<div itemscope><time class="nw" content="2026-12-09T21:00">21:00</time><a href="b"><img class="im b4" alt="match beIN SPORTS MAX 4 foot programme soir"></a> <a itemprop="url" href="m" class="rc"><span itemprop="name">Southampton &#183; Burnley</span><i itemprop="location"><meta itemprop="name" content="TV"></i></a> <span class="ap"><a href="l">Championship</a></span></div>'
  + '<div><time>21:00</time><a href="l"><img class="im l" alt="match L’Equipe foot programme soir"></a> <a href="m" class="rc">Ipswich &#183; Chelsea</a><a href="https://dai.ly/x" class="str">VOIR</a> <span class="ap">&nbsp; &nbsp;&raquo;&nbsp;</span></div></section>'
  + '<aside><ins class="adsbygoogle"></ins></aside><section id="j111226"><h2><a href="d">vendredi 11 décembre</a></h2>'
  + '<div><time title="nuit">02:00</time><span class="h25">*</span><a href="d"><img class="im da" alt="match DAZN foot programme soir"></a> <a href="m" class="rc">Auckland C. &#183; Wellington O.</a> <span class="ap"><a href="z">D1 N.-Zélande</a> Finale</span></div></section>';

test('parisTime converts French wall-clock time, winter and summer', () => {
  assert.equal(parisTime(2026, 12, 9, 21, 0), Date.UTC(2026, 11, 9, 20));
  assert.equal(parisTime(2027, 7, 1, 21, 0), Date.UTC(2027, 6, 1, 19));
});

test('parseFootao reads day, time, match, competition and channels', () => {
  const m = parseFootao(PAGE, Date.UTC(2026, 11, 9, 12));
  assert.equal(m.length, 4);
  assert.deepEqual({ ...m[0] }, { day: '2026-12-09', time: '14:00', start: Date.UTC(2026, 11, 9, 13), title: 'Arsenal · Real Madrid', tag: 'U19', competition: '', channels: ['Canal+ Foot', 'YouTube'], finished: true });
  assert.equal(m[1].title, 'Southampton · Burnley');
  assert.deepEqual(m[1].channels, ['beIN SPORTS MAX 4']);
  assert.equal(m[1].competition, 'Championship');
  assert.equal(m[2].competition, 'Championship', '« » » reprend la compétition précédente');
  assert.equal(m[2].free, 'https://dai.ly/x');
  assert.deepEqual(m[2].channels, ['L’Equipe']);
  // Match de 2 h dans la nuit : rangé le 11, joué le 12 au matin.
  assert.equal(m[3].day, '2026-12-11');
  assert.equal(m[3].start, Date.UTC(2026, 11, 12, 1));
  assert.equal(m[3].competition, 'D1 N.-Zélande Finale');
});

test('createFootao caches the programme and serves the last one when the site fails', async () => {
  let t = 0, calls = 0, ok = true;
  const f = createFootao({ now: () => t, fetchImpl: async () => { calls++; return ok ? { ok: true, text: async () => PAGE } : { ok: false, status: 503 }; } });
  assert.equal((await f.programme()).matches.length, 4);
  await f.programme(); assert.equal(calls, 1);
  t += 2 * 3600e3; ok = false;
  const stale = await f.programme();
  assert.equal(calls, 2); assert.equal(stale.failed, true); assert.equal(stale.matches.length, 4);
  await assert.rejects(createFootao({ fetchImpl: async () => ({ ok: false, status: 500 }) }).programme());
});

test('ESPN scores: crests, score and minute are matched by kick-off time and team names', () => {
  const { readEvents, enrich } = require('../footao.cjs');
  const team = (displayName, id, extra = {}) => ({ displayName, shortDisplayName: displayName, name: displayName, location: displayName, logo: `https://a.espncdn.com/i/teamlogos/soccer/500/${id}.png`, ...extra });
  const events = readEvents({ events: [
    { date: '2026-12-09T20:00Z', status: { displayClock: "45'+4'", type: { state: 'in', shortDetail: 'HT' } }, competitions: [{ competitors: [
      { homeAway: 'home', score: '2', team: team('Arsenal', 359) }, { homeAway: 'away', score: '4', team: team('Real Madrid', 86) }] }] },
    { date: '2026-12-09T19:00Z', status: { displayClock: "90'+3'", type: { state: 'post', shortDetail: 'FT' } }, competitions: [{ competitors: [
      { homeAway: 'home', score: '0', team: team('Rayo Vallecano', 101) }, { homeAway: 'away', score: '5', team: team('Athletic Club', 93) }] }] },
    { date: '2026-12-09T20:00Z', status: { displayClock: "62'", type: { state: 'in', shortDetail: "62'" } }, competitions: [{ competitors: [
      { homeAway: 'home', score: '1', team: team('Shakhtar Donetsk', 493) }, { homeAway: 'away', score: '0', team: team('Lens', 175) }] }] },
  ] });
  const at = (h, title) => ({ title, start: Date.UTC(2026, 11, 9, h), channels: [] });
  const ars = enrich(at(20, 'Arsenal · Real Madrid'), events);
  assert.deepEqual([ars.home.score, ars.away.score, ars.state, ars.clock], ['2', '4', 'in', 'MT']);
  assert.equal(ars.home.logo, 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/359.png&w=64&h=64');
  const rayo = enrich(at(19, 'Rayo V. · Bilbao'), events); // un seul nom reconnu suffit à l'heure exacte
  assert.deepEqual([rayo.home.score, rayo.away.score, rayo.clock], ['0', '5', 'Fin']);
  const swapped = enrich(at(20, 'Lens · Shakhtar D.'), events); // ordre inversé : chaque équipe garde son score
  assert.deepEqual([swapped.home.score, swapped.away.score, swapped.clock], ['0', '1', "62'"]);
  const youth = enrich(at(14, 'Arsenal · Real Madrid'), events); // autre heure : pas de rapprochement
  assert.equal(youth.home.logo, undefined); assert.equal(youth.state, undefined);
  assert.equal(enrich(at(20, 'Multiplex Ligue des Champions'), events).home, undefined);
});
