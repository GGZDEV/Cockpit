'use strict';
// CO-102 : blind test secret — correspondance des réponses (une seule zone de texte) et branchement sur « Lecture aléatoire ».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/blind-test/match.js');
const song = { artist: 'Daft Punk, Pharrell Williams, Nile Rodgers', title: 'Get Lucky (feat. Pharrell Williams) - Radio Edit' };

test('a single input finds artist and title separately or together', async () => {
  const { check } = await mod();
  assert.deepEqual(check('daft punk', song), { artist: true, title: false });
  assert.deepEqual(check('Get lucky', song), { artist: false, title: true });
  assert.deepEqual(check('daft punk get lucky', song), { artist: true, title: true });
  assert.deepEqual(check('pharrell', song), { artist: false, title: false }, 'un prénom seul ne suffit pas');
  assert.deepEqual(check('Pharrell Williams', song), { artist: true, title: false }, 'un artiste invité compte');
  assert.deepEqual(check('', song), { artist: false, title: false });
});

test('accents, articles, punctuation and small typos are forgiven', async () => {
  const { check } = await mod();
  const s = { artist: 'The Beatles', title: 'Hey Jude - Remastered 2015' };
  assert.equal(check('beatles', s).artist, true);
  assert.equal(check('the beatels', s).artist, true, 'une faute');
  assert.equal(check('hey jude', s).title, true);
  assert.equal(check('hey', s).title, false);
  const fr = { artist: 'Édith Piaf', title: 'Non, je ne regrette rien' };
  assert.deepEqual(check('edith piaf non je ne regrette rien', fr), { artist: true, title: true });
  assert.equal(check('ACDC', { artist: 'AC/DC', title: 'Thunderstruck' }).artist, true);
  assert.equal(check('u3', { artist: 'U2', title: 'One' }).artist, false, 'pas de faute sur les noms courts');
});

test('typo tolerance: Levenshtein ≤ 2 on words of 6+ letters, and it can be switched off', async () => {
  const { check, TYPO_TOLERANCE } = await mod();
  assert.equal(TYPO_TOLERANCE, true);
  const s = { artist: 'Daft Punk', title: 'Harder Better Faster Stronger' };
  assert.equal(check('hardr bettr fastre stronger', s).title, true, 'deux fautes par mot long');
  assert.equal(check('daft pank', s).artist, false, 'pas de faute sur les mots de 5 lettres ou moins');
  assert.equal(check('hardr bettr fastre stronger', s, { typos: false }).title, false, 'désactivable');
  assert.equal(check('j’adore Daft Punk !', s).artist, true, 'la saisie contient l’artiste');
});

test('shuffle and Spotify ids', async () => {
  const { shuffle, trackId, playlistId } = await mod();
  const list = [1, 2, 3, 4, 5];
  assert.deepEqual(shuffle(list).sort(), list); assert.deepEqual(list, [1, 2, 3, 4, 5], 'liste d’origine intacte');
  assert.equal(trackId('spotify://abc/spotify:track:4uLU6hMCjMI75M1A2tKUQC'), '4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(playlistId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x'), '37i9dQZF1DXcBWIGoYBM5M');
});

test('the shuffle button of the Spotify player opens the blind test lazily after 10 clicks (Cockpit or HA player)', () => {
  const app = read('public/app.js');
  assert.match(app, /if \(arg === 'shuffle'\) secretBlindTest\(element\);/, 'lecteur Home Assistant');
  assert.match(app, /if \(act === 'media-cmd' && arg === 'shuffle'\) secretBlindTest\(element\); await sources\.cockpitSpotify\.control\(element\)/, 'lecteur Spotify de Cockpit');
  assert.match(app, /blindTestTrigger\(\{ sources/);
  assert.doesNotMatch(app, /blind-test\/game/, 'le jeu n’est pas chargé au démarrage');
});

test('trigger: 10 quick shuffle clicks launch the game once, a pause starts over', async () => {
  const { blindTestTrigger } = await import('../public/easter-egg/blind-test/trigger.js');
  let t = 0, launched = 0;
  const click = blindTestTrigger({ sources: {}, toast: () => {}, now: () => t, load: async () => ({ launchBlindTest: () => launched++ }) });
  for (let i = 0; i < 9; i++) { click(null); t += 1000; }
  t += 600; click(null); assert.equal(launched, 0, 'pause de 1,6 s : on recommence');
  for (let i = 1; i < 10; i++) { t += 1400; await click(null); }
  assert.equal(launched, 1);
});

test('game helpers: playlist filter, start inside the song, device choice', async () => {
  const { filterPlaylists, startAt, pickDevice } = await import('../public/easter-egg/blind-test/game.js');
  const list = [{ title: 'CHILL.' }, { title: 'Soirée années 2000' }, { title: 'Rock FR' }];
  assert.deepEqual(filterPlaylists(list, 'soiree').map(p => p.title), ['Soirée années 2000'], 'sans accents ni casse');
  assert.equal(filterPlaylists(list, '  ').length, 3);
  assert.equal(startAt(60000), 0, 'titre court : depuis le début');
  assert.equal(startAt(200000, () => 0), 40000); assert.equal(startAt(200000, () => 1), 80000);
  const devices = [{ id: 'a', active: false }, { id: 'b', active: true }];
  assert.equal(pickDevice(devices, 'a'), 'a', 'le choix mémorisé'); assert.equal(pickDevice(devices, 'zz'), 'b', 'sinon l’actif'); assert.equal(pickDevice([], 'a'), '');
  const game = read('public/easter-egg/blind-test/game.js');
  assert.doesNotMatch(game, /sources\.action|browseMedia|api\.spotify\.com/, 'ni Home Assistant ni appel direct à Spotify : tout passe par le serveur Cockpit');
  assert.match(game, /player\/play', \{ method: 'POST', body: \{ deviceId: deviceId\(\), uris: \[r\.track\.uri\]/);
});

// ——— CO-104 : store du blind test (logique pure) ———
const store = () => import('../public/easter-egg/blind-test/store.js');
const songs = n => Array.from({ length: n }, (_, i) => ({ id: '', uri: 'u' + i, artist: 'Artiste' + 'abcdefghij'[i], title: 'Chanson ' + 'klmnopqrst'[i] }));
// Faux chrono : tick() avance d'une seconde, on compte les intervalles vivants.
function fakeTimers() {
  const live = new Map(); let id = 0;
  return { live, setInterval: f => { live.set(++id, f); return id; }, clearInterval: i => live.delete(i), tick() { for (const f of [...live.values()]) f(); } };
}

test('store: artist then title are two separate gains, scored with the time left', async () => {
  const { createBlindTest, gain, atStake } = await store();
  const timers = fakeTimers(), tracks = songs(10);
  const g = createBlindTest({ tracks, timers });
  g.begin();
  assert.equal(atStake(g.state.cur.found, 30, 1), 160, '(100 + 30 × 2) × 1');
  for (let i = 0; i < 5; i++) timers.tick();
  const a = g.guess(tracks[0].artist);
  assert.deepEqual(a, { fresh: ['artist'], points: gain(1, 25, 1) }); assert.equal(a.points, 100);
  assert.equal(g.state.phase, 'round');
  assert.equal(atStake(g.state.cur.found, 25, 1), 100, 'il reste le titre en jeu');
  const miss = g.guess('nimporte quoi');
  assert.equal(miss.points, 0); assert.equal(g.state.cur.feedback.text, 'Raté — essaie encore'); assert.equal(g.state.cur.error, true);
  timers.tick();
  const t = g.guess(tracks[0].title);
  assert.equal(t.points, 98, '(50 + 24 × 2)');
  assert.equal(g.state.score, 198);
  assert.equal(g.state.phase, 'reveal', 'les deux trouvés : réponse révélée');
  assert.equal(g.state.history[0].status, 'full');
  assert.equal(timers.live.size, 0, 'chrono arrêté à la révélation');
});

test('store: the multiplier kicks in once 3 perfect rounds are chained, ×2 from 5, and a miss resets it', async () => {
  const { createBlindTest, multiplier } = await store();
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(multiplier), [1, 1, 1, 1.5, 1.5, 2, 2]);
  const timers = fakeTimers(), tracks = songs(10);
  const g = createBlindTest({ tracks, timers });
  const perfect = () => { g.begin(); const r = g.guess(tracks[g.state.index].artist + ' ' + tracks[g.state.index].title); g.next(); return r.points; };
  assert.deepEqual([perfect(), perfect(), perfect()], [160, 160, 160]);
  assert.equal(g.state.streak, 3);
  assert.equal(g.state.cur.mult, 1.5);
  assert.equal(perfect(), 240, '(100 + 60) × 1,5');
  perfect();
  assert.equal(g.state.cur.mult, 2);
  g.begin(); g.guess(tracks[g.state.index].artist); g.skip();
  assert.equal(g.state.history.at(-1).status, 'half'); assert.equal(g.state.streak, 0);
  g.skip(); assert.equal(g.state.cur.mult, 1);
});

test('store: hints cost 20 (never below 0), two at most; time out reveals; skip twice moves on', async () => {
  const { createBlindTest, titleHint, artistHint } = await store();
  assert.equal(titleHint('Get Lucky (feat. Pharrell Williams) - Radio Edit'), 'G__ L____');
  assert.equal(titleHint("Don't Stop Me Now"), "D__'_ S___ M_ N__");
  assert.equal(artistHint('daft Punk, Pharrell Williams'), 'D');
  const timers = fakeTimers(), tracks = songs(10);
  const g = createBlindTest({ tracks, timers });
  assert.equal(g.hint(), null, 'pas d’indice avant que la musique joue');
  g.begin();
  assert.equal(g.hint(), 'C______ k'); assert.equal(g.state.score, 0, 'score minimum 0');
  g.guess(tracks[0].artist);
  assert.equal(g.hint(), 'A'); assert.equal(g.hint(), null, 'deux indices maximum');
  assert.equal(g.state.hintsUsed, 2); assert.equal(g.state.score, 110 - 20, '(50 + 30 × 2) − 20');
  for (let i = 0; i < 30; i++) timers.tick();
  assert.equal(g.state.phase, 'reveal', 'à 0 s la réponse est révélée');
  assert.equal(g.state.cur.result.status, 'half');
  assert.equal(timers.live.size, 0);
  g.skip(); assert.equal(g.state.phase, 'round'); assert.equal(g.state.index, 1);
  g.begin(); g.skip(); assert.equal(g.state.phase, 'reveal', 'premier Passer : révèle'); g.skip(); assert.equal(g.state.index, 2, 'second Passer : manche suivante');
});

test('store: the timer never outlives a round change or the modal', async () => {
  const { createBlindTest } = await store();
  const timers = fakeTimers(), tracks = songs(10);
  const g = createBlindTest({ tracks, timers });
  g.begin(); timers.tick(); assert.equal(timers.live.size, 1);
  g.next(); assert.equal(timers.live.size, 0, 'changement de manche');
  assert.equal(g.state.cur.left, 30);
  g.begin(); g.begin(); assert.equal(timers.live.size, 1, 'un seul chrono');
  g.destroy(); assert.equal(timers.live.size, 0, 'fermeture du modal');
  timers.tick(); assert.equal(g.state.cur.left, 30);
});

test('store: a full 10-round game ends with a summary', async () => {
  const { createBlindTest } = await store();
  const timers = fakeTimers(), tracks = songs(12);
  const g = createBlindTest({ tracks, timers });
  for (let i = 0; i < 10; i++) {
    g.begin(); timers.tick(); timers.tick();
    if (i % 3 === 0) g.guess(tracks[i].artist + ' ' + tracks[i].title);
    else if (i % 3 === 1) g.guess(tracks[i].title);
    else for (let s = 0; s < 30; s++) timers.tick();
    g.next();
  }
  assert.equal(g.state.phase, 'end');
  const s = g.summary();
  assert.equal(s.total, 10); assert.equal(s.rounds.length, 10);
  assert.deepEqual(s.rounds.map(r => r.status).join(','), 'full,half,miss,full,half,miss,full,half,miss,full');
  assert.equal(s.full, 4); assert.equal(s.avgTime, 2); assert.equal(s.bestStreak, 1);
  assert.equal(s.score, s.rounds.reduce((a, r) => a + r.points, 0));
  g.next(); assert.equal(g.state.phase, 'end');
});

test('store: the personal best is kept per playlist in storage (survives a reload)', async () => {
  const { recordResult, readBest, bestKey, verdict } = await store();
  const data = new Map(), storage = { getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)) };
  assert.deepEqual(recordResult(storage, 'A', 500), { previous: 0, best: 500, isRecord: true, delta: 500 });
  assert.deepEqual(recordResult(storage, 'A', 300), { previous: 500, best: 500, isRecord: false, delta: -200 });
  assert.equal(recordResult(storage, 'A', 620).delta, 120);
  assert.equal(readBest(storage, 'A'), 620); assert.equal(readBest(storage, 'B'), 0, 'une clé par playlist');
  assert.equal(data.get(bestKey('A')), '620');
  assert.equal(verdict(1600), 'Oreille absolue'); assert.equal(verdict(600), 'Pas mal'); assert.equal(verdict(100), 'Faut réviser');
});

test('components: accessible markup — real buttons, labelled input and close button, SVG icons, no emoji', async () => {
  const { RoundScreen, ResultsScreen } = await import('../public/easter-egg/blind-test/components.js');
  const { createBlindTest } = await store();
  const timers = fakeTimers(), tracks = songs(10);
  const g = createBlindTest({ tracks, timers });
  const playlist = { id: 'A', title: 'Rock <FR>' };
  g.begin();
  let html = RoundScreen({ state: g.state, playlist });
  assert.match(html, /Mode secret · Rock &lt;FR&gt;/);
  assert.match(html, /<label class="sr-only" for="bt-guess">/);
  assert.match(html, /<button type="button" class="bt-x" data-bt="quit" aria-label="Fermer le blind test">/);
  assert.match(html, /160 pts en jeu/);
  assert.equal((html.match(/class="bt-pip /g) || []).length, 10);
  assert.match(html, /bt-pip is-current/);
  g.skip(); html = RoundScreen({ state: g.state, playlist });
  assert.match(html, /C'était/); assert.match(html, /Manche suivante/); assert.doesNotMatch(html, /bt-eq is-live/, 'égaliseur en pause');
  while (g.state.phase !== 'end') g.skip();
  html = ResultsScreen({ playlist, summary: g.summary(), record: { isRecord: false, previous: 0 } });
  assert.match(html, /Partie terminée · Rock &lt;FR&gt;/); assert.match(html, /Faut réviser/); assert.match(html, /0\/10/);
  const css = read('public/easter-egg/blind-test/blind-test.css');
  assert.match(css, /focus-visible/); assert.match(css, /max-width:639px/);
  for (const f of ['components.js', 'game.js']) assert.doesNotMatch(read('public/easter-egg/blind-test/' + f), /[✓✕✗↻♪]|\p{Extended_Pictographic}/u, f + ' : pas d’emoji');
});

test('trigger: the shuffle button shakes harder and harder up to the 10th click (Web Animations, survives re-renders)', async () => {
  const { blindTestTrigger, shakeLevel } = await import('../public/easter-egg/blind-test/trigger.js');
  const levels = Array.from({ length: 11 }, (_, n) => shakeLevel(n));
  assert.deepEqual(levels.slice(0, 2), [0, 0], 'rien au premier clic');
  for (let n = 2; n < 9; n++) assert.ok(levels[n + 1] > levels[n], 'de plus en plus fort');
  assert.equal(levels[9], 1); assert.equal(levels[10], 0, 'plus de secousse au lancement');
  const anims = [];
  const el = { animate: (frames, opts) => { const a = { frames, opts, cancelled: false, cancel() { this.cancelled = true; } }; anims.push(a); return a; }, dataset: {} };
  let t = 0;
  const click = blindTestTrigger({ sources: {}, toast: () => {}, now: () => t, load: async () => ({ launchBlindTest: () => {} }) });
  for (let i = 1; i <= 10; i++) { await click(el); t += 500; }
  assert.equal(anims.length, 8, 'une secousse du 2e au 9e clic, pas au 1er ni au lancement');
  const peak = a => Math.max(...a.frames.map(f => Math.abs(Number((f.transform.match(/rotate\((-?[\d.]+)deg/) || [0, 0])[1]))));
  for (let i = 1; i < anims.length; i++) {
    assert.ok(peak(anims[i]) > peak(anims[i - 1]), 'chaque secousse est plus forte que la précédente');
    assert.ok(anims[i].opts.duration >= anims[i - 1].opts.duration);
  }
  assert.ok(peak(anims[0]) >= 4, 'visible dès le 2e clic'); assert.equal(peak(anims[7]), 18);
  assert.ok(anims.slice(0, -1).every(a => a.cancelled), 'un nouveau clic remplace la secousse en cours');
  // Le tableau de bord réécrit class et style du bouton à chaque rendu : la secousse ne doit pas en dépendre.
  assert.doesNotMatch(read('public/easter-egg/blind-test/trigger.js'), /classList|setProperty/);
});
