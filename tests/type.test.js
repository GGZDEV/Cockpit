'use strict';
// CO-112 : « TYPE://EYE » — jeu de frappe de l’arcade cachée (règles pures + intégration).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/type/rules.js');
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

test('accents pliés : é → e, ç → c, œ → o, majuscules et l33t acceptés', async () => {
  const { canon, firstKey, toLeet } = await mod();
  assert.equal(canon('é'), 'e'); assert.equal(canon('Ç'), 'c'); assert.equal(canon('à'), 'a'); assert.equal(canon('ê'), 'e');
  assert.equal(canon('œ'), 'o'); assert.equal(canon('Œ'), 'o'); assert.equal(canon('3'), 'e'); assert.equal(canon('0'), 'o');
  assert.equal(firstKey('écran'), 'e'); assert.equal(firstKey('œil'), 'o');
  assert.equal(toLeet('test'), '7357');
});

test('matchKey : bonne lettre, faute, et le « e » de oe toléré juste après un œ', async () => {
  const { matchKey } = await mod();
  assert.equal(matchKey('rétine', 1, 'e'), 'hit');
  assert.equal(matchKey('rétine', 1, 'é'), 'hit', 'taper l’accent marche aussi');
  assert.equal(matchKey('rétine', 1, 'x'), 'miss');
  assert.equal(matchKey('nœud', 1, 'o'), 'hit');
  assert.equal(matchKey('nœud', 2, 'e', true), 'skip', '« noeud » au long');
  assert.equal(matchKey('nœud', 2, 'u', true), 'hit', '« nud » au court');
  assert.equal(matchKey('nœud', 2, 'e', false), 'miss', 'pas de tolérance hors ligature');
  assert.equal(matchKey('je te vois', 2, ' '), 'hit', 'espaces des phrases');
  assert.equal(matchKey('bug', 3, 'x'), 'miss', 'au-delà du mot');
});

test('lockTarget : le mot libre le plus bas qui commence par la lettre', async () => {
  const { lockTarget } = await mod();
  const words = [{ text: 'écran', y: 50, pos: 0 }, { text: 'espion', y: 120, pos: 0 }, { text: 'eye', y: 300, pos: 2 }, { text: 'iris', y: 400, pos: 0 }];
  assert.equal(lockTarget(words, 'e').text, 'espion', 'le plus bas, pas celui déjà entamé');
  assert.equal(lockTarget(words, 'é').text, 'espion');
  assert.equal(lockTarget(words, 'i').text, 'iris');
  assert.equal(lockTarget(words, 'z'), null);
});

test('score : longueur × 10 × multiplicateur, blindé ×2, phrase doublée d’une traite', async () => {
  const { wordPoints, phrasePoints, nextMult, TYPE } = await mod();
  assert.equal(wordPoints('rétine', 3), 180);
  assert.equal(wordPoints('œil', 1), 30, 'œ compte pour une lettre');
  assert.equal(wordPoints('code', 2, 'armored'), 160);
  assert.equal(phrasePoints('je te vois', 1, false), 80 + TYPE.score.bossFlat, 'espaces non comptés');
  assert.equal(phrasePoints('je te vois', 2, true), (160 + TYPE.score.bossFlat) * 2);
  let m = 1; for (let i = 0; i < 20; i++) m = nextMult(m, true);
  assert.equal(m, TYPE.maxMult, 'plafonné');
  assert.equal(nextMult(5, false), 1, 'une faute remet à ×1');
});

test('précision et mots/minute', async () => {
  const { accuracy, wpm } = await mod();
  assert.equal(accuracy(0, 0), 1); assert.equal(accuracy(9, 1), 0.9);
  assert.equal(wpm(300, 60000), 60, '5 frappes = 1 mot'); assert.equal(wpm(10, 0), 0);
});

test('vagues : plus de mots, chute plus rapide, phrase du boss toutes les 4 vagues', async () => {
  const { waveSize, fallSeconds, spawnDelay, bossWave, TYPE } = await mod();
  assert.ok(waveSize(5) > waveSize(1)); assert.equal(waveSize(99), TYPE.wave.max);
  assert.ok(fallSeconds(8) < fallSeconds(1)); assert.ok(fallSeconds(200) >= TYPE.fallSec[1] - 1e-9);
  assert.ok(spawnDelay(8) < spawnDelay(1));
  assert.deepEqual([1, 2, 3, 4, 5, 8].map(bossWave), [false, false, false, true, false, true]);
});

test('mots : paliers de longueur selon la vague, genres spéciaux seulement après la 1re vague', async () => {
  const { pickWord, pickKind, tierWeights, WORDS, PHRASES, pickPhrase } = await mod();
  assert.equal(tierWeights(1)[2], 0); assert.equal(tierWeights(1)[3], 0);
  assert.ok(tierWeights(12)[3] > 0 && tierWeights(12)[0] < tierWeights(1)[0]);
  for (let i = 0; i < 50; i++) assert.ok(WORDS[0].concat(WORDS[1]).includes(pickWord(1)), 'vague 1 : mots courts');
  assert.equal(pickWord(1, seq(0, 0), new Set(['o'])), 'iris', 'évite les initiales déjà à l’écran');
  for (let i = 0; i < 50; i++) assert.equal(pickKind(1), 'normal');
  assert.equal(pickKind(5, () => 0), 'bonus');
  assert.ok(WORDS.flat().every(w => /^[a-zà-ÿœæ]+$/.test(w)), 'mots d’un seul bloc, en minuscules');
  assert.ok(PHRASES.every(p => /^[a-zà-ÿœ ]+$/.test(p)), 'phrases : lettres et espaces');
  assert.ok(pickPhrase(Math.random, 12).length <= 12, 'phrase qui tient à l’écran');
});

test('pickColumn : alignée sur la grille, dans l’écran, sans chevaucher', async () => {
  const { pickColumn } = await mod();
  for (let i = 0; i < 100; i++) {
    const x = pickColumn(20, 400, 63, 7, [{ x: 140, w: 70 }]);
    assert.equal(x % 7, 0); assert.ok(x >= 20 && x + 63 <= 400);
    assert.ok(x + 63 + 7 <= 140 || x >= 140 + 70 + 7, 'colonne libre');
  }
  assert.equal(pickColumn(0, 30, 63, 7, []) % 7, 0, 'trop étroit : reste sur la grille');
});

test('intégration : ./type chargé à la demande, moteur commun, saisie texte, aucun réseau', () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /import\('\.\.\/easter-egg\/type\/game\.js'\)/);
  const game = read('public/easter-egg/type/game.js');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(/);
  assert.match(game, /textInput: true/);
  assert.match(game, /typed\(text\)/);
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
});
