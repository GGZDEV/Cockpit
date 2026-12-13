// CO-112 : « TYPE://EYE » — arcade cachée de la vue vocale (« ./type »). Façon Typing of the Dead dans la pluie de
// chiffres : l’œil fait tomber des mots (du haut ou de sa pupille) le long des colonnes de la pluie. Taper la 1re lettre
// verrouille le mot le plus bas qui commence par elle ; on le finit (Retour arrière : déverrouille), il éclate en lettres.
// Multiplicateur +1 par mot sans faute (×8 max), une faute le remet à ×1. Mots corrompus (brouillés tant qu’on ne les a
// pas verrouillés), blindés (deux passes), « sudo » / « kill » (efface l’écran), phrase du boss toutes les 4 vagues.
// L’œil cligne : les mots s’effacent ~0,6 s, seule leur 1re lettre reste. Un mot au sol fissure la rétine (−1 vie).
import { launchArcadeGame, COLORS, clamp } from '../arcade/kit.js';
import { TYPE, waveSize, fallSeconds, spawnDelay, bossWave, bossFallSeconds, blinkDelay, pickWord, pickKind, pickPhrase, BONUS_WORDS, firstKey, isLigature, toLeet, matchKey, lockTarget, nextMult, wordPoints, phrasePoints, waveBonus, accuracy, wpm, pickColumn } from './rules.js';

const LOCK = { or: '#ffd23f', blanc: '#ffffff', cyan: '#3bd5ff', magenta: '#ff3bc8', rouge: '#ff5a5a' };
const SCRAMBLE = '█▓▒░#@%&$?!<>/\\01';
const CELL = 7;   // grille de la pluie de <voice-eye> (px CSS)
const C = { corrupt: '#ff8fe0', armored: '#a9c4dc', bonus: '#ffd23f', boss: COLORS.redHi };

export const TYPE_DEF = {
  id: 'type', title: 'TYPE://EYE', tag: 'type', palette: 'green', lives: TYPE.lives, textInput: true,
  intro: '[ WARN ] l’œil dicte — tape les mots avant qu’ils touchent la rétine',
  controls: [['lettres', '1re lettre : verrouille le mot le plus bas'], ['⌫', 'déverrouiller'], ['sans faute', 'multiplicateur +1 (×8)'], ['sudo · kill', 'efface l’écran'], ['é ç œ', 'tape e, c, o (le « e » de oe est toléré)'], ['Échap', 'pause (V apparence, M son : en pause)']],
  controlsTouch: [['toucher', 'sort le clavier'], ['lettres', 'verrouille le mot le plus bas'], ['⌫', 'déverrouiller'], ['sudo · kill', 'efface l’écran']],
  custom: [
    { key: 'caseStyle', group: 'perso', label: 'casse des mots', type: 'select', options: ['minuscules', 'MAJUSCULES', 'l33t'], def: 'minuscules' },
    { key: 'fall', group: 'perso', label: 'style de chute', type: 'select', options: ['droite', 'ondulante', 'glitch'], def: 'droite' },
    { key: 'keySound', group: 'perso', label: 'son des touches', type: 'select', options: ['mécanique', '8 bits', 'muet'], def: 'mécanique' },
    { key: 'lockColor', group: 'perso', label: 'mot verrouillé', type: 'select', options: Object.keys(LOCK), def: 'or' },
  ],
  presets: { 'hacker': { accent: 'green', caseStyle: 'l33t', fall: 'glitch', keySound: '8 bits', lockColor: 'cyan', glow: 1.6 } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  let words = [], lock = null, afterLig = false, wave = 1, toSpawn = 0, nextSpawn = 0, phase = 'wave', phaseT = 0, bossDue = false;
  let mult = 1, multMax = 1, streak = 0, streakMax = 0, blinkIn = 0, blinkT = 0, smile = 0, hurt = 0, floor = 0, cracks = [];
  const st = { hits: 0, misses: 0, words: 0, cleared: 0, boss: 0, bossSeen: 0, typingMs: 0 };

  function reset() {
    words = []; lock = null; afterLig = false; wave = 1; mult = 1; multMax = 1; streak = 0; streakMax = 0; cracks = []; smile = 0; hurt = 0;
    Object.assign(st, { hits: 0, misses: 0, words: 0, cleared: 0, boss: 0, bossSeen: 0, typingMs: 0 });
    resize(); startWave();
  }
  function startWave() {
    toSpawn = waveSize(wave); nextSpawn = 1200; phase = 'wave'; phaseT = 0; bossDue = bossWave(wave);
    if (bossDue) toSpawn = Math.ceil(toSpawn / 2);
    blinkIn = wave >= TYPE.blink.from ? blinkDelay(wave, api.rand) : Infinity;
    ctl.irr = clamp((wave - 1) * 0.1);
    api.setPalette(bossDue ? 'red' : wave >= 6 ? 'cyan' : 'green');
    api.log(`[ INFO ] vague ${wave} — ${toSpawn} mots${bossDue ? ' + phrase de l’œil' : ''}`, wave > 1 ? 'vx-warn' : '');
  }
  function resize() {
    floor = area.bottom - api.CH * 1.4;
    // Téléphone : le clavier à l’écran mange le bas — le sol remonte au-dessus de la partie visible.
    const vv = globalThis.visualViewport;
    if (api.coarse && vv) floor = Math.min(floor, vv.offsetTop + vv.height - api.root.getBoundingClientRect().top - 70);
    floor = Math.max(area.top + area.h * 0.45, floor);
  }
  globalThis.visualViewport?.addEventListener('resize', resize);
  const eyeX = () => area.cx + Math.sin(api.clock / 2600) * area.w * 0.12;
  const eyeY = () => area.top + Math.max(34, area.h * 0.1);
  const eyeS = () => clamp(area.h * 0.15, 34, 80);
  const pupil = () => api.eye.pupilDisc?.() || { x: eyeX(), y: eyeY(), r: 8 };

  // ——— Mots ——— (police plus grande que la grille : un mot doit se lire d’un coup d’œil)
  let WF = '', wcw = 9, wfFor = '';
  function wordFont() {
    const px = Math.round((api.coarse ? 15 : 17) * (vis.textSize || 1));
    if (wfFor !== px) { wfFor = px; WF = `bold ${px}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`; g.save(); g.font = WF; wcw = g.measureText('M').width || px * 0.6; g.restore(); }
    return WF;
  }
  const width = w => [...w.text].length * wcw;
  function spawnWord(text = null, kind = null) {
    kind = kind || pickKind(wave, api.rand);
    const used = new Set(words.filter(w => w.pos === 0).map(w => firstKey(w.text)));
    text = text || (kind === 'bonus' ? api.pick(BONUS_WORDS) : pickWord(wave, api.rand, used));
    wordFont();
    const fromEye = api.rand() < 0.35, p = pupil(), w0 = [...text].length * wcw;
    const taken = words.filter(w => w.y < area.top + area.h * 0.3).map(w => ({ x: w.x, w: width(w) }));
    const x = fromEye ? clamp(Math.round((p.x - w0 / 2) / CELL) * CELL, area.left, area.right - w0) : pickColumn(area.left + 4, area.right - 4, w0, CELL, taken, api.rand);
    const y = fromEye ? p.y : area.top + api.CH;
    const sec = fallSeconds(wave) * (kind === 'armored' ? 1.2 : kind === 'bonus' ? 0.8 : 1) * (0.9 + 0.2 * api.rand());
    words.push({ text, kind, x, y, px: x, py: y, speed: (floor - y) / sec, pos: 0, armor: kind === 'armored' ? 2 : 1, clean: true, shake: 0, flash: 0, seed: Math.random() * 1000, boss: false });
    if (fromEye) api.burstN(5, p.x, p.y, '01', pal.hi, 70, 400, 0);
  }
  function spawnBoss() {
    wordFont();
    const text = pickPhrase(api.rand, Math.floor(area.w / wcw) - 4), p = pupil(), w0 = text.length * wcw;
    const x = clamp(Math.round((area.cx - w0 / 2) / CELL) * CELL, area.left, area.right - w0);
    words.push({ text, kind: 'boss', x, y: p.y + 20, px: x, py: p.y + 20, speed: (floor - p.y) / bossFallSeconds(wave), pos: 0, armor: 1, clean: true, shake: 0, flash: 0, seed: 0, boss: true });
    st.bossSeen++; bossDue = false;
    api.shockwave(p.x, p.y); api.kick(0.5); sfx.play('rage'); ctl.red = 0.8;
    api.log(`[ WARN ] l’œil parle : « ${text} »`, 'vx-warn');
  }

  // ——— Frappe ———
  function keySound(i) {
    if (vis.keySound === 'mécanique') { sfx.noise(0.025, 0.25, 2200 + Math.random() * 1800); sfx.note(110 + Math.random() * 30, 0.025, 'square', 0.05); }
    else if (vis.keySound === '8 bits') sfx.note(392 * 2 ** (Math.min(i, 24) / 12), 0.05, 'square', 0.09);
  }
  const letterX = (w, i) => w.x + (i + 0.5) * wcw;
  function miss(w, ch) {
    st.misses++; mult = 1; streak = 0; ctl.red = 0.6;
    sfx.sweep(240, 90, 0.14, 'sawtooth', 0.16);
    if (w) { w.clean = false; w.shake = 260; api.float(letterX(w, w.pos), w.y - api.CH, '✗', COLORS.redHi); }
    else { const p = pupil(); api.float(p.x, p.y + 34, `✗ ${ch}`, COLORS.redHi); }
    api.kick(0.15);
  }
  function typeChar(ch) {
    if (phase !== 'wave' && !words.length) return;
    if (!lock) {
      if (ch === ' ') return;
      const w = lockTarget(words, ch);
      if (!w) { miss(null, ch); return; }
      lock = w; w.pos = 1; afterLig = isLigature([...w.text][0]); st.hits++; keySound(0);
      api.spark(letterX(w, 0), w.y, 0, -60, 0, 260, '▪', LOCK[vis.lockColor] || LOCK.or);
      if (w.pos >= [...w.text].length) complete(w);
      return;
    }
    const w = lock, r = matchKey(w.text, w.pos, ch, afterLig);
    if (r === 'skip') { afterLig = false; return; }
    if (r === 'miss') { miss(w, ch); return; }
    const c = [...w.text][w.pos];
    afterLig = isLigature(c); st.hits++; keySound(w.pos);
    if (c !== ' ') api.spark(letterX(w, w.pos), w.y, (Math.random() - 0.5) * 60, -80, 200, 300, '·', COLORS.white);
    if (++w.pos >= [...w.text].length) complete(w);
  }
  function explode(w, color) {
    [...w.text].forEach((c, i) => { if (c !== ' ') api.burstN(2, letterX(w, i), w.y, c, i % 2 ? color : COLORS.white, 170, 750, 300); });
  }
  function complete(w) {
    lock = null; afterLig = false;
    if (w.armor > 1) {   // blindé : la coque saute, deuxième passe
      w.armor--; w.pos = 0; w.y = Math.max(area.top + api.CH, w.y - api.CH * 2); w.flash = 300;
      api.burstN(10, w.x + width(w) / 2, w.y, '[]▣', C.armored, 160, 500, 200); sfx.play('shieldBreak');
      api.float(w.x + width(w) / 2, w.y - api.CH, 'BLINDAGE −1', C.armored); return;
    }
    words.splice(words.indexOf(w), 1);
    const cx = w.x + width(w) / 2;
    if (w.boss) {
      const pts = phrasePoints(w.text, mult, w.clean); api.score += pts; st.boss++;
      explode(w, C.boss); api.blast(cx, w.y, COLORS.redHi, 28, 300, 520);
      const p = pupil(); api.shockwave(p.x, p.y); api.flash(140); api.kick(1); sfx.play('massive'); hurt = 1400;
      api.float(cx, w.y - 20, `${w.clean ? 'D’UNE TRAITE ' : ''}+${pts}`, COLORS.white, true);
      api.log(`[ OK ] phrase de l’œil tapée${w.clean ? ' d’une traite' : ''} — +${pts}`, 'vx-ok');
    } else {
      const pts = wordPoints(w.text, mult, w.kind); api.score += pts; st.words++;
      explode(w, w.kind === 'corrupt' ? C.corrupt : w.kind === 'bonus' ? C.bonus : pal.hi);
      api.float(cx, w.y - api.CH, mult > 1 ? `+${pts} ×${mult}` : `+${pts}`, mult >= 4 ? COLORS.white : pal.hi, mult >= 6);
      sfx.play('hit', 0.8 + 0.1 * mult);
      if (w.kind === 'bonus') wipe(w.text);
    }
    if (w.clean) { streak++; streakMax = Math.max(streakMax, streak); const m = mult; mult = nextMult(mult, true); multMax = Math.max(multMax, mult); if (mult > m && mult % 2 === 0) { sfx.play('pickup', 0.8 + mult / 8); api.log(`[ OK ] multiplicateur ×${mult}`, 'vx-ok'); } }
  }
  // sudo / kill : tous les mots à l’écran sautent (sauf la phrase du boss).
  function wipe(cmd) {
    let n = 0;
    for (const w of words.filter(x => !x.boss)) { explode(w, C.bonus); api.score += [...w.text].length * TYPE.score.kill; n++; }
    words = words.filter(x => x.boss); if (lock && !lock.boss) lock = null;
    st.cleared += n; api.flash(120); api.kick(0.7); sfx.play('super'); hurt = 600;
    const p = pupil(); api.shockwave(p.x, p.y);
    api.float(area.cx, area.cy, `${cmd.toUpperCase()} · ${n} mots effacés`, C.bonus, true);
    api.log(`[ OK ] # ${cmd} — ${n} processus tués`, 'vx-ok');
  }
  function hitFloor(w) {
    words.splice(words.indexOf(w), 1);
    if (lock === w) { lock = null; afterLig = false; }
    const cx = clamp(w.x + width(w) / 2, area.left, area.right);
    cracks.push({ x: cx, t: 0, n: 3 + Math.floor(Math.random() * 3) });
    api.blast(cx, floor, COLORS.redHi, 16, 180, 380); api.kick(0.7); sfx.play('crack'); sfx.play('hurt'); smile = 1600; streak = 0; mult = 1;
    if (api.invincible) return;
    api.lives -= 1;
    api.log(`[ DMG ] « ${w.text} » a touché la rétine — ${api.lives} vie${api.lives > 1 ? 's' : ''}`, 'vx-warn');
    if (api.lives <= 0) { api.blast(area.cx, floor, COLORS.red, 40, 320, 900); api.gameOver('>> rétine fissurée. l’œil a eu le dernier mot.'); }
  }

  // ——— Pas de logique ———
  function update(dt) {
    const s = dt / 1000;
    if (api.coarse) resize();
    phaseT += dt; smile = Math.max(0, smile - dt); hurt = Math.max(0, hurt - dt);
    if (words.length) st.typingMs += dt;
    if (phase === 'wave') {
      nextSpawn -= dt;
      if (bossDue && phaseT > 1800) spawnBoss();
      if (toSpawn > 0 && nextSpawn <= 0) { spawnWord(); toSpawn--; nextSpawn = spawnDelay(wave) * (0.7 + 0.6 * api.rand()); }
      if (!toSpawn && !bossDue && !words.length) endWave();
    } else if (phaseT > 2600) { wave++; startWave(); }
    // Clignement : l’œil se plisse, se ferme ~0,6 s — les mots s’effacent.
    if (blinkT > 0) blinkT -= dt; else if ((blinkIn -= dt) <= 0 && phase === 'wave') { blinkT = TYPE.blink.ms + 250; blinkIn = blinkDelay(wave, api.rand); sfx.sweep(300, 120, 0.12, 'sine', 0.08); }
    for (const w of words) { w.px = w.x; w.py = w.y; w.y += w.speed * s; w.shake = Math.max(0, w.shake - dt); w.flash = Math.max(0, w.flash - dt); }
    for (const w of words.filter(x => x.y >= floor)) if (api.state === 'play') hitFloor(w);
    for (const c of cracks) c.t += dt;
    // L’œil : il suit le mot verrouillé (ou le plus bas), sourit quand un mot passe, souffre quand on le bat.
    const tg = lock || words.reduce((a, w) => (!a || w.y > a.y ? w : a), null);
    ctl.gaze = tg ? [clamp((tg.x + width(tg) / 2 - eyeX()) / (area.w * 0.5), -1, 1), -clamp((tg.y - eyeY()) / (area.h * 0.5), 0, 1)] : undefined;
    const closing = blinkT > TYPE.blink.ms ? 0.45 : blinkT > 0 ? 0.03 : 1;
    ctl.openMul = hurt > 0 ? 0.35 + 0.3 * Math.abs(Math.sin(hurt / 90)) : Math.min(closing, (ctl.openMul ?? 1) + (1 - (ctl.openMul ?? 1)) * 0.08);
    ctl.smile = smile > 0 ? clamp(smile / 600) : 0;
    ctl.red = Math.max(hurt > 0 ? 0.6 : 0, (ctl.red || 0) * 0.94);
    ctl.pupil = 0.35 + 0.05 * mult + 0.05 * Math.sin(api.clock / 500);
    ctl.glitch = words.some(w => w.kind === 'corrupt' && w.pos === 0) ? 0.12 : undefined;
  }
  function endWave() {
    phase = 'clear'; phaseT = 0;
    const b = waveBonus(wave, api.lives); api.score += b; sfx.play('win');
    api.float(area.cx, area.cy, `VAGUE ${wave} · +${b}`, COLORS.white, true);
    api.log(`[ OK ] vague ${wave} tapée — bonus ${b}`, 'vx-ok');
  }

  // ——— Rendu ———
  const shown = c => (vis.caseStyle === 'MAJUSCULES' ? c.toUpperCase() : vis.caseStyle === 'l33t' ? toLeet(c) : c);
  function drawWord(w) {
    const n = [...w.text].length, cw = wcw, locked = lock === w, lc = LOCK[vis.lockColor] || LOCK.or;
    const blind = blinkT > 0 && blinkT <= TYPE.blink.ms;
    let x = api.ix(w), y = api.iy(w);
    if (vis.fall === 'ondulante' && !w.boss) x += Math.sin(api.clock / 650 + w.seed) * cw * 2;
    if (vis.fall === 'glitch') { y = Math.round(y / api.CH) * api.CH; if ((Math.floor(api.clock / 120) + w.seed) % 23 < 1) x += cw * (w.seed % 2 ? 1 : -1); }
    if (w.shake > 0) x += Math.sin(w.shake / 18) * 4 * (w.shake / 260);
    const base = w.boss ? C.boss : C[w.kind] || pal.hi;
    const h = wfFor * 1.35;
    g.fillStyle = w.boss ? 'rgba(40,0,0,.82)' : 'rgba(0,0,0,.78)'; g.fillRect(x - 4, y - h / 2, n * cw + 8, h);
    if (locked || w.boss || w.flash > 0) { g.strokeStyle = locked ? lc : w.flash > 0 ? COLORS.white : C.boss; g.lineWidth = 1; g.strokeRect(x - 4.5, y - h / 2 - 0.5, n * cw + 9, h + 1); }
    g.font = WF;
    if (w.kind === 'armored') api.text(w.armor > 1 ? '▣▣' : '▣', x - cw * 2, y, C.armored);
    if (w.kind === 'bonus') api.text('#', x - cw * 1.2, y, C.bonus);
    if (w.boss) { g.font = api.FONT; api.text('◉ ŒIL >', x, y - h, C.boss, 'left'); g.font = WF; }
    if (locked) { api.glow(lc, 10); api.text('▸', x - cw * 1.1, y, lc); }
    [...w.text].forEach((c, i) => {
      if (c === ' ') return;
      const done = i < w.pos;
      if (blind && !done && i > 0) return;
      let ch = shown(c), col = done ? COLORS.white : locked ? lc : i === 0 ? COLORS.white : base;
      if (w.kind === 'corrupt' && !locked && w.pos === 0 && i > 0) { ch = SCRAMBLE[(Math.floor(api.clock / 90) + i * 7 + Math.floor(w.seed)) % SCRAMBLE.length]; col = C.corrupt; }
            api.text(ch, x + (i + 0.5) * cw, y, col);
    });
    api.noGlow(); g.font = api.FONT;
  }
  function render() {
    g.globalAlpha = api.fade;
    // La rétine : une ligne qui se fissure à chaque mot tombé.
    const lost = TYPE.lives - api.lives, n = Math.ceil(area.w / api.charW);
    api.text('═'.repeat(n), area.left, floor + api.CH * 0.6, lost >= 2 ? COLORS.red : pal.c, 'left');
    api.text('rétine', area.left, floor + api.CH * 1.5, pal.dim, 'left');
    for (const c of cracks) {
      const col = c.t < 600 && Math.floor(c.t / 80) % 2 ? COLORS.white : COLORS.redHi;
      for (let k = 0; k < c.n; k++) api.text(k % 2 ? '╲' : '╱', c.x + (k - c.n / 2) * api.charW * 0.9, floor + api.CH * 0.6 + (k % 2 ? 4 : -4), col);
    }
    wordFont();
    if (api.state === 'over') g.globalAlpha = api.fade * Math.max(0.2, 1 - api.st / 900);
    for (const w of words) drawWord(w);
    if (blinkT > 0 && blinkT <= TYPE.blink.ms) { g.globalAlpha = api.fade * 0.8; api.text('— clignement —', area.cx, area.top + api.CH, pal.dim); }
    g.globalAlpha = api.fade;
    if (phase === 'clear' && api.state === 'play') api.title(`VAGUE ${wave + 1}${bossWave(wave + 1) ? ' · L’ŒIL PARLE' : ''}`, area.cy + 40, pal.hi);
    if (wave === 1 && phaseT < 3500 && st.hits === 0 && api.state === 'play') { api.title('TYPE://EYE', area.cy - 20, pal.hi); api.text('tape la 1re lettre d’un mot', area.cx, area.cy + 14, pal.hi); }
    const field = api.root.querySelector('.ar-type');
    if (field && !field.hidden && document.activeElement !== field && api.state === 'play') { api.glow(pal.c, 8); api.text('▸ touche l’écran pour sortir le clavier', area.cx, floor - api.CH * 2, COLORS.white); api.noGlow(); }
    g.globalAlpha = 1;
  }

  return {
    reset, update, render, resize,
    eye: () => ({ x: eyeX(), y: eyeY(), s: eyeS() }),
    level: () => wave,
    top: () => {
      const total = waveSize(wave), left = toSpawn + words.length;
      return { name: `VAGUE ${wave} · ${blinkT > 0 ? 'CLIGNE' : words.some(w => w.boss) ? 'L’ŒIL PARLE' : 'DICTÉE'}`, short: `V${wave}`, bar: clamp(left / (bossWave(wave) ? Math.ceil(total / 2) + 1 : total)), num: `${left} mots · ${Math.round(accuracy(st.hits, st.misses) * 100)} %`, power: `×${mult} ${'▮'.repeat(mult)}${'▯'.repeat(TYPE.maxMult - mult)}`, sub: `${wpm(st.hits, st.typingMs)} mots/min` };
    },
    report: () => [['vague atteinte', String(wave)], ['mots tapés', String(st.words)], ['mots effacés (sudo)', String(st.cleared)], ['phrases de l’œil', `${st.boss}/${st.bossSeen}`], ['précision', `${Math.round(accuracy(st.hits, st.misses) * 1000) / 10} %`], ['mots/minute', String(wpm(st.hits, st.typingMs))], ['multiplicateur max', '×' + multMax], ['série sans faute', String(streakMax)]],
    key(e, k, down) {
      if (!down || e.repeat || e.altKey) return;
      if (k === 'backspace' || k === 'delete') { if (lock) { lock.pos = 0; lock = null; afterLig = false; sfx.note(180, 0.06, 'triangle', 0.1); } return; }
      if ([...k].length === 1) typeChar(k);
    },
    typed(text) { for (const ch of text) typeChar(ch); },
    // Débogage (__arcade.game.inspect()) : mots à l’écran, du plus bas au plus haut.
    inspect: () => ({ words: [...words].sort((a, b) => b.y - a.y).map(w => ({ text: w.text, kind: w.kind, pos: w.pos })), lock: lock?.text || null, mult, phase }),
    stop() { globalThis.visualViewport?.removeEventListener('resize', resize); },
    tools: [
      { id: 'rain', label: 'pluie', title: 'Lâcher 8 mots', run() { for (let i = 0; i < 8; i++) spawnWord(); } },
      { id: 'boss', label: 'phrase', title: 'L’œil crache sa phrase', run() { spawnBoss(); } },
      { id: 'blink', label: 'cligne', title: 'Clignement', run() { blinkT = TYPE.blink.ms + 250; } },
      { id: 'next', label: 'vague +1', title: 'Passer à la vague suivante', run() { words = []; lock = null; toSpawn = 0; wave++; startWave(); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(TYPE_DEF, opts); }
