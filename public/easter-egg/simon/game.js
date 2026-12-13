// CO-112 : « HYPNOSE » — arcade cachée de la vue vocale (« ./hypnose »). Simon contre l’œil : au centre, il regarde une
// à une des zones qui l’entourent (▲ ► ▼ ◄, puis les diagonales) ; chacune s’illumine et chante sa note. On répète
// (flèches / ZQSD, clic ou toucher). Chaque manche ajoute un élément et la lecture accélère ; l’œil triche (fausse piste
// en rouge, inversion, miroir, silence) et l’annonce. Trois erreurs et l’on sombre ; la pupille s’hypnotise (spirale).
import { launchArcadeGame, COLORS, clamp } from '../arcade/kit.js';
import { SIMON, ZONES, TRICKS, zoneForCode, zonesFor, zoneCount, stepMs, inputTimeout, seqLength, nextZone, trickFor, expected, playback, check, noteFreq, multFor, elementPoints, roundBonus, SCALES } from './rules.js';

const GLYPHS = {
  'flèches': { up: '▲', right: '►', down: '▼', left: '◄', ul: '◤', ur: '◥', dl: '◣', dr: '◢' },
  yeux: { up: '◉', right: '◎', down: '⊙', left: '●', ul: '○', ur: '◍', dl: '◐', dr: '◑' },
  runes: { up: 'ᚠ', right: 'ᚢ', down: 'ᚦ', left: 'ᚨ', ul: 'ᚱ', ur: 'ᚲ', dl: 'ᚷ', dr: 'ᚹ' },
  chiffres: { up: '8', right: '6', down: '2', left: '4', ul: '7', ur: '9', dl: '1', dr: '3' },
};
const COLOR = { up: '#3dff8f', right: '#3bd5ff', down: '#ffd23f', left: '#ff3bc8', ul: '#a56bff', ur: '#ff8a3b', dl: '#4d7bff', dr: '#c6ff3b' };
const HINT = { up: '↑ Z', right: '→ D', down: '↓ S', left: '← Q', ul: 'A 7', ur: 'E 9', dl: 'W 1', dr: 'C 3' };
const DECOY = '#ff3b3b';

export const SIMON_DEF = {
  id: 'simon', title: 'HYPNOSE', tag: 'hypnose', palette: 'violet', lives: SIMON.lives,
  intro: '[ WARN ] regarde ce que l’œil regarde — puis répète',
  controls: [['↑ → ↓ ←', 'zones (ou Z Q S D, pavé numérique)'], ['A E W C', 'diagonales (7 9 1 3)'], ['clic', 'sur une zone'], ['rouge', 'fausse piste : à ignorer'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['toucher', 'une zone'], ['rouge', 'fausse piste : à ignorer'], ['triche', 'lis l’annonce de l’œil']],
  custom: [
    { key: 'glyphs', group: 'perso', label: 'glyphes des zones', type: 'select', options: Object.keys(GLYPHS), def: 'flèches' },
    { key: 'scale', group: 'perso', label: 'gamme', type: 'select', options: Object.keys(SCALES), def: 'majeure' },
    { key: 'spiral', group: 'perso', label: 'intensité de la spirale', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
    { key: 'light', group: 'perso', label: 'durée d’illumination', min: 0.5, max: 2, step: 0.05, def: 1, unit: '×' },
  ],
  presets: { 'transe': { accent: 'magenta', glyphs: 'yeux', scale: 'pentatonique', spiral: 2, light: 1.3, glow: 1.8 } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  let round = 1, seq = [], trick = null, lastTrick = null, steps = [], exp = [], idx = 0, phase = 'wait', phaseT = 0;
  let perfect = true, streak = 0, streakMax = 0, gazeAt = null, forced = null, spinT = 0, hurt = 0;
  const lit = {};   // zone → { t, color } : illumination en cours
  const pos = {};   // zone → { x, y } centre du cadre
  const st = { ok: 0, perfect: 0, tricks: 0, longest: 0, react: 0, reactN: 0 };

  function reset() {
    round = 1; seq = []; trick = null; lastTrick = null; streak = 0; streakMax = 0; forced = null; hurt = 0;
    Object.assign(st, { ok: 0, perfect: 0, tricks: 0, longest: 0, react: 0, reactN: 0 });
    for (const k in lit) delete lit[k];
    while (seq.length < seqLength(1)) seq.push(nextZone(1, seq, api.rand));
    phase = 'wait'; phaseT = 0; resize();
  }
  // Nouvelle manche : un élément de plus, une triche éventuelle (annoncée).
  function startRound(replay = false) {
    if (!replay) {
      while (seq.length < seqLength(round)) seq.push(nextZone(round, seq, api.rand));
      trick = forced || trickFor(round, api.rand, lastTrick); forced = null; if (trick) lastTrick = trick;
      steps = playback(seq, trick, round, api.rand);
      if (round === SIMON.sixFrom || round === SIMON.eightFrom) api.log(`[ WARN ] ${zoneCount(round)} zones désormais`, 'vx-warn');
      sfx.drone(round >= SIMON.eightFrom ? 3 : round >= SIMON.sixFrom ? 2 : 1);
    }
    exp = expected(seq, trick); idx = 0;
    if (!replay) perfect = true;
    phase = trick ? 'announce' : 'show'; phaseT = 0;
    if (trick) { api.log(`[ WARN ] l’œil triche : ${TRICKS[trick].label.toLowerCase()} — ${TRICKS[trick].hint}`, 'vx-warn'); sfx.play('warn'); ctl.red = 0.5; }
    api.setPalette(trick ? 'magenta' : round >= SIMON.eightFrom ? 'cyan' : 'violet');
  }
  // Cadre d’une zone : 13 colonnes × 7 lignes (9 × 5 sur téléphone).
  let BOX = 13, ROWS = 7;
  function resize() {
    [BOX, ROWS] = api.coarse || area.w < 520 ? [9, 5] : [13, 7];
    const bw = BOX * api.charW, bh = ROWS * api.CH, cx = area.cx, cy = area.cy;
    const rx = Math.max(bw * 1.4, area.w / 2 - bw / 2 - 4), ry = Math.max(bh * 1.4, area.h / 2 - bh / 2 - api.CH * 1.5);
    for (const z of ZONES) {
      const diag = z.id.length === 2, a = z.a * Math.PI / 180;
      pos[z.id] = { x: cx + Math.sign(Math.round(Math.cos(a) * 10)) * rx * (diag ? 0.8 : 1), y: cy - Math.sign(Math.round(Math.sin(a) * 10)) * ry * (diag ? 0.66 : 1) };
    }
  }
  const eyeS = () => clamp(Math.min(area.w, area.h) * 0.17, 40, 110);
  const zone = id => ZONES.find(z => z.id === id);
  function light(id, color, ms, note = true, decoy = false) {
    lit[id] = { t: ms, max: ms, color };
    if (note) decoy ? sfx.note(noteFreq(id, vis.scale) * 1.414, ms / 1000, 'sawtooth', 0.12) : sfx.note(noteFreq(id, vis.scale), Math.min(0.5, ms / 1000), 'triangle', 0.22);
  }
  const lookAt = id => { const a = zone(id).a * Math.PI / 180; gazeAt = [Math.cos(a) * 0.95, Math.sin(a) * 0.95]; };

  // ——— Réponses ———
  function press(id) {
    if (!zonesFor(round).includes(id)) return;
    if (phase !== 'input') { if (phase === 'show' || phase === 'announce') light(id, pal.dim, 120, false); return; }
    const r = check(exp, idx, id), p = pos[id], reaction = phaseT;
    if (r === 'wrong') { fail(id); return; }
    light(id, COLOR[id], 260); lookAt(id);
    streak++; streakMax = Math.max(streakMax, streak); st.ok++; st.react += reaction; st.reactN++;
    const pts = elementPoints(reaction, streak); api.score += pts;
    api.burstN(8, p.x, p.y, GLYPHS[vis.glyphs]?.[id] || '*', COLOR[id], 150, 500, 0);
    api.float(p.x, p.y - ROWS * api.CH * 0.7, multFor(streak) > 1 ? `+${pts} ×${multFor(streak)}` : `+${pts}`, COLORS.white);
    idx++; phaseT = 0;
    if (r === 'done') win();
  }
  function fail(id, why = 'mauvaise zone') {
    const p = pos[id] || { x: area.cx, y: area.cy };
    if (id) light(id, DECOY, 500, false);
    sfx.sweep(300, 70, 0.35, 'sawtooth', 0.22); sfx.play('hurt'); api.kick(0.7); api.blast(p.x, p.y, DECOY, 14, 160, 360);
    streak = 0; perfect = false; ctl.red = 1; hurt = 900;
    if (!api.invincible) api.lives -= 1;
    const want = exp[idx];
    api.log(`[ DMG ] ${why} — attendu ${GLYPHS['flèches'][want]} · ${api.lives} vie${api.lives > 1 ? 's' : ''}`, 'vx-warn');
    if (api.lives <= 0) { api.gameOver(`>> hypnotisé à la manche ${round}. dors, maintenant.`); return; }
    api.float(area.cx, area.cy + eyeS() * 0.6, 'ENCORE.', DECOY, true);
    phase = 'fail'; phaseT = 0;
  }
  function win() {
    st.longest = Math.max(st.longest, seq.length);
    if (perfect) st.perfect++;
    if (trick) st.tricks++;
    const b = roundBonus(round, perfect, trick); api.score += b;
    api.float(area.cx, area.cy + eyeS() * 0.7, `MANCHE ${round}${perfect ? ' PARFAITE' : ''} +${b}`, COLORS.white, true);
    api.log(`[ OK ] manche ${round} — ${seq.length} éléments${trick ? ` (${TRICKS[trick].label.toLowerCase()} déjouée)` : ''}`, 'vx-ok');
    sfx.play(perfect ? 'win' : 'ding'); api.shockwave(api.eyePos.x, api.eyePos.y); hurt = 500;
    phase = 'good'; phaseT = 0;
  }

  // ——— Pas de logique ———
  function update(dt) {
    phaseT += dt; hurt = Math.max(0, hurt - dt);
    for (const k in lit) if ((lit[k].t -= dt) <= 0) delete lit[k];
    const step = stepMs(round);
    if (phase === 'wait' && phaseT > 1300) startRound();
    else if (phase === 'announce' && phaseT > 1600) { phase = 'show'; phaseT = 0; }
    else if (phase === 'show') {
      // Chaque élément : le regard part vers la zone, puis elle s’illumine et chante.
      const i = Math.floor(phaseT / step), lead = step * 0.22;
      if (i >= steps.length) { if (phaseT > steps.length * step + 200) { phase = 'input'; phaseT = 0; gazeAt = null; sfx.note(880, 0.05, 'sine', 0.08); } }
      else {
        const s = steps[i], within = phaseT - i * step;
        lookAt(s.zone);
        if (within >= lead && within - dt < lead) {
          const ms = Math.min(step * 0.95, step * 0.68 * (vis.light ?? 1));
          if (s.light) light(s.zone, s.decoy ? DECOY : COLOR[s.zone], ms, true, s.decoy); else sfx.note(noteFreq(s.zone, vis.scale), ms / 1000, 'triangle', 0.22);
          ctl.pupil = 0.9;
        }
      }
    } else if (phase === 'input' && phaseT > inputTimeout(round)) fail(null, 'trop lent');
    else if (phase === 'fail' && phaseT > 1300) startRound(true);
    else if (phase === 'good' && phaseT > 1100) { round++; startRound(); }
    // L’œil : il regarde, se dilate à chaque note, s’hypnotise (spirale) au fil des manches, rougit quand on se trompe.
    spinT = clamp(round / 12) * (vis.spiral ?? 1);
    ctl.spin = Math.min(1.5, spinT + (phase === 'show' ? 0.15 : 0));
    ctl.gaze = gazeAt || [Math.sin(api.clock / 900) * 0.25 * spinT, Math.cos(api.clock / 700) * 0.2 * spinT];
    const base = 0.25 + 0.45 * clamp(round / 15);
    ctl.pupil = (ctl.pupil ?? base) + (base - (ctl.pupil ?? base)) * 0.06;
    ctl.red = Math.max(phase === 'announce' ? 0.5 : 0, (ctl.red || 0) * 0.95);
    ctl.openMul = hurt > 0 && phase === 'good' ? 0.5 + 0.5 * Math.abs(Math.cos(hurt / 100)) : 1;
    ctl.smile = phase === 'fail' ? 0.8 : 0;
    ctl.irr = clamp((round - 1) * 0.06);
  }

  // ——— Rendu ———
  function drawSpiral() {
    const k = spinT; if (k <= 0) return;
    const r0 = eyeS() * 0.75, r1 = Math.min(area.w, area.h) * 0.5, arms = 3, t = api.clock / 1800;
    g.globalAlpha = api.fade * Math.min(0.55, 0.32 * k);
    for (let a = 0; a < arms; a++) for (let i = 0; i < 26; i++) {
      const th = i * 0.32 + a * Math.PI * 2 / arms + t * (1 + k), r = r0 * Math.exp(i * 0.065);
      if (r > r1) break;
      api.text(i % 3 ? '·' : '∘', area.cx + Math.cos(th) * r * 1.25, area.cy + Math.sin(th) * r, pal.c);
    }
    g.globalAlpha = api.fade;
  }
  function drawZone(id) {
    const p = pos[id], L = lit[id], c = COLOR[id], cw = api.charW, bw = BOX * cw, bh = ROWS * api.CH;
    const on = L ? clamp(L.t / Math.min(L.max, 160)) : 0, col = L ? L.color : c;
    const x0 = p.x - bw / 2, y0 = p.y - bh / 2 + api.CH / 2;
    g.fillStyle = 'rgba(0,0,0,.7)'; g.fillRect(x0 - 2, y0 - api.CH / 2 - 2, bw + 4, bh + 4);
    if (L) { g.globalAlpha = api.fade * 0.35 * on; g.fillStyle = col; g.fillRect(x0, y0 - api.CH / 2, bw, bh); g.globalAlpha = api.fade; api.glow(col, 16 * on); }
    const frame = L ? col : c, dimF = L ? 1 : 0.45;
    g.globalAlpha = api.fade * dimF;
    api.cells('┌' + '─'.repeat(BOX - 2) + '┐', x0, y0, frame);
    for (let r = 1; r < ROWS - 1; r++) { api.cells('│', x0, y0 + r * api.CH, frame); api.cells('│', x0 + (BOX - 1) * cw, y0 + r * api.CH, frame); }
    api.cells('└' + '─'.repeat(BOX - 2) + '┘', x0, y0 + (ROWS - 1) * api.CH, frame);
    g.globalAlpha = api.fade * (L ? 1 : 0.75); g.font = `bold ${Math.round(40 * (vis.textSize || 1) * (BOX > 9 ? 1.4 : 1))}px "JetBrains Mono", ui-monospace, monospace`;
    api.text((GLYPHS[vis.glyphs] || GLYPHS['flèches'])[id], p.x, p.y + api.CH * 0.1, L ? COLORS.white : c);
    g.font = api.FONT; api.noGlow(); g.globalAlpha = api.fade;
    if (!api.coarse) api.text(HINT[id], p.x, p.y + bh / 2 + api.CH * 0.6, pal.dim);
  }
  function render() {
    g.globalAlpha = api.fade;
    drawSpiral();
    for (const id of zonesFor(round)) drawZone(id);
    const y = area.cy + eyeS() * 0.75;
    if (api.state === 'play') {
      if (phase === 'announce') { api.title(`L’ŒIL TRICHE : ${TRICKS[trick].label}`, area.cy - eyeS() * 0.8, DECOY); api.text(TRICKS[trick].hint, area.cx, y, COLORS.white); }
      else if (phase === 'show') api.text(`l’œil montre · ${Math.min(steps.length, Math.floor(phaseT / stepMs(round)) + 1)}/${steps.length}`, area.cx, y, pal.dim);
      else if (phase === 'input') { api.glow(pal.c, 8); api.text(`à toi · ${idx}/${exp.length}${trick ? ' · ' + TRICKS[trick].label.toLowerCase() : ''}`, area.cx, y, COLORS.white); api.noGlow(); }
      else if (phase === 'wait') api.title('HYPNOSE', area.cy - eyeS() * 0.8, pal.hi);
    }
    g.globalAlpha = 1;
  }

  return {
    reset, update, render, resize,
    eye: () => ({ x: area.cx, y: area.cy, s: eyeS() }),
    level: () => round,
    top: () => {
      const bar = phase === 'input' ? 1 - phaseT / inputTimeout(round) : phase === 'show' ? 1 - phaseT / (steps.length * stepMs(round)) : 1;
      return { name: `MANCHE ${round} · ${trick ? TRICKS[trick].label : 'HYPNOSE'}`, short: `M${round}`, bar: clamp(bar), color: trick ? DECOY : undefined, num: `${seq.length} éléments · ${zoneCount(round)} zones`, power: `série ${streak} · ×${multFor(streak)}`, sub: phase === 'input' ? 'à toi' : 'regarde' };
    },
    report: () => [['manche atteinte', String(round)], ['plus longue séquence', String(st.longest)], ['éléments justes', String(st.ok)], ['manches parfaites', String(st.perfect)], ['triches déjouées', String(st.tricks)], ['meilleure série', String(streakMax)], ['réaction moyenne', st.reactN ? `${Math.round(st.react / st.reactN)} ms` : '—']],
    key(e, k, down, code) { if (down && !e.repeat) { const id = zoneForCode(code); if (id) press(id); } },
    pointer(type, x, y, e) {
      if (type !== 'down' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const bw = BOX * api.charW, bh = ROWS * api.CH;
      let best = null, bd = Infinity;
      for (const id of zonesFor(round)) { const p = pos[id], d = Math.hypot((x - p.x) / bw, (y - p.y) / bh); if (d < bd) { bd = d; best = id; } }
      if (best && bd < (api.coarse ? 1.1 : 0.75)) press(best);
    },
    // Débogage (__arcade.game.inspect()) : réponse attendue et phase.
    inspect: () => ({ round, phase, trick, expected: exp, idx, at: pos[exp[idx]], steps: steps.map(s => s.zone + (s.decoy ? '!' : '') + (s.light ? '' : '~')) }),
    tools: [
      { id: 'next', label: 'manche +3', title: 'Sauter trois manches', run() { round += 3; startRound(); } },
      { id: 'trick', label: 'triche', title: 'Forcer une triche à la prochaine manche', run() { const t = Object.keys(TRICKS); forced = t[(t.indexOf(forced) + 1) % t.length]; api.log(`[ INFO ] prochaine triche : ${TRICKS[forced].label.toLowerCase()}`); } },
      { id: 'replay', label: 'rejouer', title: 'Rejouer la séquence', run() { startRound(true); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(SIMON_DEF, opts); }
