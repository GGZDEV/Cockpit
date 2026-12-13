// CO-112 : moteur commun des jeux de l’arcade cachée (vue vocale). Même base que le « Boss Eye » et le casse-briques :
// l’œil de <voice-eye> piloté par eye.control(), calque 2D de caractères par-dessus (JetBrains Mono), boucle à pas fixe
// (60/s) et rendu interpolé, pools d’objets, sons synthétisés, en-tête et journal de combat, menus pause / fin, record.
// Chaque jeu décrit seulement ses règles et son dessin (def.create(api) → game) ; le moteur s’occupe du reste, dont le
// mode édition propre au jeu (touche V, « ./<jeu> edit », bouton de la pause) : réglages d’apparence + personnalisation,
// gardés sous une clé par jeu.
//
// def : { id, title, tag, palette, lives, maxLives, controls, controlsTouch, custom, presets, pads, textInput,
//         eyeTint (false : le jeu gère la teinte de l’œil), create(api) }
// game : { reset(), update(dt), render(), eye() → { x, y, s }, top() → { name, bar, num, power, sub }, report() → [[k, v]],
//          level(), key(e, k, down, code) → bool, pointer(type, x, y, e), pad(id, down), typed(text), tools, look(vis), stop() }
import { PALETTES, COLORS, RAINBOW, RECORD_LINES } from '../boss-eye/bossConfig.js';
import { createPool } from '../boss-eye/pool.js';
import { createSfx, semitones } from '../boss-eye/sfx.js';
import { cssVars } from '../boss-eye/look.js';
import { createLookEditor } from '../boss-eye/editor.js';
import { mmss } from '../boss-eye/rules.js';
import { createLookSchema, lookKey, accentPalette } from './look.js';
import { best, saveBest, markPlayed, newlyRevealed, dailySeed, dailyBest, saveDaily, rng } from './registry.js';

export { PALETTES, COLORS, RAINBOW, semitones, createPool, mmss };
const STEP = 1000 / 60, MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const INTRO_MS = 1100, OUTRO_MS = 1100, EXPLODE = '@#*+:', NOISE = '█▓▒░#@%&$?!<>/\\01';
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, k) => a + (b - a) * k;
export const easeOut = k => 1 - (1 - clamp(k)) ** 3;
export const span = (k, a, b) => clamp((k - a) / (b - a));
export const approach = (v, t, rate, dtMs) => v + (t - v) * (1 - Math.exp(-rate * dtMs / 1000));
const HEART_SVG = '<svg viewBox="0 0 9 8" aria-hidden="true"><path d="M1 0H4V1H5V0H8V1H9V4H8V5H7V6H6V7H5V8H4V7H3V6H2V5H1V4H0V1H1Z"/></svg>';
const SPEAKER = '<svg viewBox="0 0 12 10" aria-hidden="true"><path d="M0 3h2l3-3v10L2 7H0z"/>';

export function launchArcadeGame(def, { root, eye, term, strip, audio = null, reducedMotion = false, debug = false, speak = () => {}, onExit = () => {}, edit = false, daily = false }) {
  const el = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
  const coarse = !!globalThis.matchMedia?.('(pointer: coarse)').matches;
  const maxLives = def.maxLives ?? Math.max(def.lives || 0, 5);
  const canvas = el('canvas', 'boss-layer ar-layer'); canvas.setAttribute('aria-label', def.title); canvas.tabIndex = -1;
  if (def.cursor) canvas.style.cursor = def.cursor;
  eye.after(canvas);
  const g = canvas.getContext('2d');
  const log = el('ol', 'vx-log boss-log'); log.setAttribute('aria-live', 'polite');
  (term.querySelector('.vx-log') || term).after(log);
  const top = el('div', 'boss-top bk-top ar-top', `
    <div class="bt-me"><div class="bt-hearts"${def.lives ? '' : ' hidden'}>${HEART_SVG.repeat(maxLives)}<b class="bt-lives"></b></div><div class="bk-power"></div></div>
    <div class="bt-boss"><div class="bt-name"></div><div class="bt-bar"><s class="bt-lag"></s><s class="bt-hp"></s></div><div class="bt-num"></div></div>
    <div class="bt-side"><div class="bt-score"><b></b><small></small></div><div class="boss-ctl"><button type="button" data-b="pause" aria-label="Pause (Échap)" title="Pause (Échap)"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1h2v8H2zM6 1h2v8H6z"/></svg></button><button type="button" data-b="mute"></button></div></div>`);
  const $ = q => top.querySelector(q), ctlBar = $('.boss-ctl');
  const T = { hearts: [...top.querySelectorAll('.bt-hearts svg')], lives: $('.bt-lives'), power: $('.bk-power'), me: $('.bt-me'), boss: $('.bt-boss'), name: $('.bt-name'), bar: $('.bt-bar'), hp: $('.bt-hp'), lag: $('.bt-lag'), num: $('.bt-num'), score: $('.bt-score b'), sub: $('.bt-score small') };
  const menu = el('div', 'boss-menu'); menu.hidden = true;
  // Boutons tactiles propres au jeu (def.pads : [{ id, label, title }]).
  const pads = el('div', 'ar-pads', (def.pads || []).map(p => `<button type="button" data-p="${p.id}" aria-label="${p.title || p.label}">${p.label}</button>`).join(''));
  pads.hidden = !coarse || !def.pads?.length;
  // Saisie (jeu de frappe) : vrai champ, pour le clavier du téléphone.
  const field = def.textInput ? el('input', 'ar-type') : null;
  if (field) { Object.assign(field, { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'none' }); field.setAttribute('autocorrect', 'off'); field.setAttribute('aria-label', 'Saisie'); field.hidden = !coarse; }
  root.append(top, menu, pads, ...(field ? [field] : []));
  root.classList.add('boss-on', 'ar-on');
  document.activeElement?.blur?.();

  // ——— Réglages du jeu (mode édition) ———
  const schema = createLookSchema({ key: lookKey(def.id), extra: def.custom || [], presets: def.presets || {} });
  const vis = schema.load(); vis.burst = 0;
  eye.look = vis;
  let crt = false, flickering = false;
  function applyVis() {
    crt = !!vis.crt && !reducedMotion;
    root.classList.toggle('boss-crt', crt);
    for (const [k, v] of Object.entries(cssVars(vis, { crt }))) root.style.setProperty(k, v);
    sfx.setVolume(vis.volume);
    dirty = true;
  }

  // ——— Son ———
  let ownCtx = null;
  if (!audio) { try { ownCtx = new (globalThis.AudioContext || globalThis.webkitAudioContext)(); } catch {} }
  const actx = audio?.ctx || ownCtx;
  actx?.resume?.().catch(() => {});
  const sfx = createSfx(actx, audio?.output || actx?.destination);
  const muteBtn = ctlBar.querySelector('[data-b=mute]');
  const syncMute = () => { muteBtn.innerHTML = SPEAKER + (sfx.muted ? '<path d="M7 3l4 4M11 3L7 7" stroke="currentColor" stroke-width="1.3" fill="none"/></svg>' : '<path d="M7 3.2q1.3 1.8 0 3.6M9 1.6q2.6 3.4 0 6.8" stroke="currentColor" stroke-width="1.1" fill="none"/></svg>'); muteBtn.setAttribute('aria-pressed', String(!sfx.muted)); muteBtn.setAttribute('aria-label', sfx.muted ? 'Activer le son (M)' : 'Couper le son (M)'); };
  syncMute();

  // ——— Monde ———
  let W = 0, H = 0, dpr = 1, CH = 12, charW = 7, FONT = '', BIG = '', HUGE = '', SMALL = '', topH = 80, fieldBottom = 0, dirty = true, fontScale = 0;
  const area = { left: 0, right: 0, top: 0, bottom: 0, w: 0, h: 0, cx: 0, cy: 0 };
  const home = () => eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  // Départ : là où l’œil est dessiné (sa place normale, ou la pose du hub quand on en vient).
  const drawn = eye.drawn, start = drawn && Number.isFinite(drawn.cx) ? { cx: drawn.cx, cy: drawn.cy, scale: drawn.scale } : home();
  const ctl = eye.control({ cx: start.cx, cy: start.cy, scale: start.scale, rain: 1, rainA: 1, drop: 0, fade: 1, smile: 0, tint: 0, irr: 0 });
  const ev = { x: start.cx, y: start.cy, s: start.scale, px: start.cx, py: start.cy, ps: start.scale };
  let basePal = def.palette || 'green';
  const pal = { ...PALETTES[basePal] };
  const parts = createPool(600, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, ay: 0, life: 0, max: 1, ch: '.', color: '', ramp: '' }));
  const floats = createPool(32, () => ({ x: 0, y: 0, life: 0, max: 1, text: '', color: '', big: false }));
  const keys = {};
  const pointer = { x: 0, y: 0, on: false, down: false, at: -1e9 };
  let state = 'intro', st = 0, paused = false, frozen = false, clock = 0, acc = 0, last = 0, frame = 0, alpha = 0, shake = 0, flashT = 0;
  let exited = false, spoke = false, invincible = false, score = 0, lives = def.lives || 0, ms = 0;
  let record = { record: false, best: best(def.id) }, dayRecord = null, seed = 0, rand = Math.random;
  let editor = null, invBefore = false, saveT = 0, burstUntil = 0, burstAmp = 0;

  function logLine(text, cls = '') {
    const li = el('li', 'vx-line vx-sys ' + cls); li.textContent = text; log.append(li);
    while (log.children.length > 6) log.firstChild.remove();
  }

  // ——— Mesures ———
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(root); ro.observe(strip); ro.observe(top);
  function measure() {
    if (!dirty) return; dirty = false;
    const w = root.clientWidth, h = root.clientHeight, d = Math.min(2, globalThis.devicePixelRatio || 1);
    const fs = vis.textSize || 1;
    if (w !== W || h !== H || d !== dpr || fs !== fontScale) {
      W = w; H = h; dpr = d; fontScale = fs; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      CH = Math.round(12 * fs); FONT = `bold ${CH}px ${MONO}`; BIG = `bold ${Math.round(22 * fs)}px ${MONO}`; HUGE = `bold ${Math.round(40 * fs)}px ${MONO}`; SMALL = `${Math.round(10 * fs)}px ${MONO}`;
      g.font = FONT; charW = g.measureText('M').width || 7;
    }
    const rootTop = root.getBoundingClientRect().top, stripTop = strip.getBoundingClientRect().top - rootTop;
    topH = Math.max(0, top.getBoundingClientRect().bottom - rootTop);
    fieldBottom = Math.max(H * 0.6, (stripTop > 0 ? stripTop : H) - 10);
    if (coarse) fieldBottom = Math.max(H * 0.6, fieldBottom - (field && !field.hidden ? 84 : 40));
    Object.assign(area, { left: 12, right: W - 12, top: topH + 8, bottom: fieldBottom });
    // Sur grand écran, le journal (en bas à droite) reste hors du terrain : colonne centrée, marges symétriques
    // (def.fullWidth : le jeu prend toute la largeur et évite lui-même le journal).
    const tr = term.getBoundingClientRect();
    if (!def.fullWidth && tr.width > 0 && tr.height > 0 && W >= 900) {
      const maxW = Math.max(def.minWidth || 560, W - 2 * (tr.width + 28));
      if (W - 24 > maxW) { area.left = Math.round((W - maxW) / 2); area.right = area.left + maxW; }
    }
    area.w = area.right - area.left; area.h = area.bottom - area.top; area.cx = (area.left + area.right) / 2; area.cy = (area.top + area.bottom) / 2;
    game?.resize?.();
  }

  // ——— Effets ———
  const pCount = n => Math.max(0, Math.round(n * (vis.particles ?? 1)));
  function spark(x, y, vx, vy, ay, life, ch, color, ramp = '') {
    if ((vis.particles ?? 1) < 1 && Math.random() > vis.particles) return;
    parts.spawn(p => Object.assign(p, { x, y, px: x, py: y, vx, vy, ay, life, max: life, ch, color, ramp }));
  }
  function burst(x, y, ch, color, speed = 140, life = 600, ay = 260, ramp = '') {
    const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
    spark(x, y, Math.cos(a) * v, Math.sin(a) * v, ay, life, ch, color, ramp);
  }
  function burstN(n, x, y, ch, color, speed, life, ay, ramp) { for (let i = 0, m = pCount(n); i < m; i++) burst(x, y, typeof ch === 'string' && ch.length > 1 ? ch[i % ch.length] : ch, typeof color === 'function' ? color(i) : color, speed, life, ay, ramp); }
  function blast(x, y, color, n = 16, speed = 220, life = 320) {
    const m = Math.max(4, pCount(n));
    for (let i = 0; i < m; i++) { const a = i / m * Math.PI * 2; spark(x, y, Math.cos(a) * speed, Math.sin(a) * speed, 0, life, '@', typeof color === 'function' ? color(i) : color, EXPLODE); }
  }
  function float(x, y, text, color, big = false) { floats.spawn(f => Object.assign(f, { x, y, text, color, big, life: big ? 1400 : 800, max: big ? 1400 : 800 })); }
  const kick = v => { shake = Math.min(1.5, Math.max(shake, v)); };
  function shockwave(x, y) { if (reducedMotion) return; ctl.shockX = x; ctl.shockY = y; ctl.shockAt = globalThis.performance?.now() ?? 0; }
  const flash = (ms = 90) => { flashT = Math.max(flashT, ms); };

  // ——— Dessin ———
  function text(str, x, y, color, align = 'center') { g.textAlign = align; g.fillStyle = color; g.fillText(str, x, y); }
  function cells(str, x, y, color) { g.textAlign = 'center'; g.fillStyle = color; let i = 0; for (const ch of str) { if (ch !== ' ') g.fillText(ch, x + (i + 0.5) * charW, y); i++; } }
  function typed(str, x, y, k, color) {
    if (k >= 1) { cells(str, x, y, color); return; }
    const chars = [...str], n = Math.floor(chars.length * clamp(k)); let out = '';
    for (let i = 0; i < chars.length; i++) out += i < n ? chars[i] : i < n + 3 && k > 0 ? NOISE[(i * 7 + Math.floor(clock / 50)) % NOISE.length] : ' ';
    cells(out, x, y, color);
  }
  function panel(rows, cy, title, color = pal.hi) {
    const inner = Math.max(title.length + 4, ...rows.map(([k, v]) => Math.max(14, k.length) + 1 + v.length)) + 2, w = inner + 2;
    const kw = Math.max(14, ...rows.map(([k]) => k.length));
    const lines = [`┌─ ${title} ${'─'.repeat(Math.max(0, inner - title.length - 3))}┐`, ...rows.map(([k, v]) => `│ ${k.padEnd(kw)} ${v.padEnd(inner - kw - 2)}│`), `└${'─'.repeat(inner)}┘`];
    const lh = CH * 1.35, left = W / 2 - (w * charW) / 2;
    g.fillStyle = 'rgba(0,0,0,.82)'; g.fillRect(left - 8, cy - lh, w * charW + 16, lines.length * lh + 8);
    lines.forEach((l, i) => cells(l, left, cy + i * lh, i === 0 || i === lines.length - 1 ? pal.dim : color));
  }
  // Grand titre au centre (avec lueur).
  function title(str, y, color = pal.hi, size = 'big') { g.font = size === 'huge' ? HUGE : BIG; g.shadowColor = color; g.shadowBlur = 12 * vis.glow; text(str, W / 2, y, color); g.shadowBlur = 0; g.font = FONT; }
  const glow = (color, k = 8) => { g.shadowColor = color; g.shadowBlur = k * vis.glow; };
  const noGlow = () => { g.shadowBlur = 0; };
  const ix = o => o.px + (o.x - o.px) * alpha, iy = o => o.py + (o.y - o.py) * alpha;

  // ——— Partie ———
  function effectivePal() {
    const p = vis.accent && vis.accent !== 'auto' ? accentPalette(vis.accent, basePal, clock) : PALETTES[basePal] || PALETTES.green;
    if (pal.c !== p.c) Object.assign(pal, p);
    if (def.eyeTint !== false) { const green = p === PALETTES.green; ctl.tint = green ? 0 : 1; ctl.tintColor = green ? undefined : p.rgb || undefined; }
  }
  function newRun() {
    seed = daily ? dailySeed(def.id) : Math.floor(Math.random() * 0xffffffff);
    rand = daily ? rng(seed) : Math.random;
    score = 0; lives = def.lives || 0; ms = 0; spoke = false;
    record = { record: false, best: best(def.id) }; dayRecord = null;
    parts.clear(); floats.clear();
    Object.assign(ctl, { gaze: undefined, pupil: undefined, openMul: 1, smile: 0, red: 0, glitch: undefined, spin: undefined, fire: 0, rainbow: 0, irr: 0 });
    markPlayed(def.id);
    game.reset();
  }
  function gameOver(message = '>> fin de partie.') {
    if (state !== 'play') return;
    state = 'over'; st = 0;
    sfx.drone(0); sfx.play('lose');
    const level = game.level?.() ?? 0;
    record = saveBest(def.id, { score, level });
    if (daily) dayRecord = saveDaily(def.id, score);
    if (record.record) logLine(`[ OK ] nouveau record : ${score}`, 'vx-ok');
    logLine(message, 'vx-warn');
    for (const g2 of newlyRevealed()) logLine(`[ UNLOCK ] ${g2.cmds[0]} — ${g2.title}`, 'vx-ok');
  }
  function retry() { hideMenu(); newRun(); state = 'play'; st = 0; logLine(`[ INFO ] respawn ${def.tag || def.id}.exe`); }
  function quit() { paused = false; hideMenu(); editor?.close(); state = 'outro'; st = 0; }
  let outroFrom = null;
  function outro() {
    if (st <= STEP) {
      outroFrom = { cx: ev.x, cy: ev.y, scale: ev.s, tint: ctl.tint || 0, irr: ctl.irr || 0, smile: ctl.smile || 0 };
      root.classList.remove('boss-on', 'boss-crt', 'ar-on'); log.remove(); top.remove(); pads.remove(); field?.remove(); hideMenu();
      sfx.drone(0); eye.gaze.track(null); game.stop?.();
      Object.assign(ctl, { gaze: undefined, pupil: undefined, openMul: 1, red: 0, spin: undefined, fire: 0, rainbow: 0 });
    }
    const h = home(), k = st / OUTRO_MS, m = easeOut(k);
    ev.x = lerp(outroFrom.cx, h.cx, m); ev.y = lerp(outroFrom.cy, h.cy, m); ev.s = lerp(outroFrom.scale, h.scale, m);
    ctl.tint = outroFrom.tint * (1 - m); ctl.irr = outroFrom.irr * (1 - m); ctl.smile = outroFrom.smile * (1 - m);
    if (record.record && st > 500 && !spoke) { spoke = true; try { speak(RECORD_LINES[Math.floor(Math.random() * RECORD_LINES.length)]); } catch {} }
    if (k >= 1) exit();
  }
  function eyePose() {
    const p = game.eye?.() || { x: area.cx, y: area.top + 60, s: 60 };
    return { x: p.x, y: p.y, s: p.s * (vis.eyeSize ?? 1) };
  }

  // ——— Pas de logique ———
  function update(dt) {
    clock += dt; st += dt;
    measure();
    ev.px = ev.x; ev.py = ev.y; ev.ps = ev.s;
    if (state === 'outro') { outro(); if (exited) return; }
    else {
      effectivePal();
      const p = eyePose();
      if (state === 'intro') {
        const k = easeOut(st / INTRO_MS);
        ev.x = lerp(start.cx, p.x, k); ev.y = lerp(start.cy, p.y, k); ev.s = lerp(start.scale, p.s, k);
        if (st >= INTRO_MS) { state = 'play'; st = 0; sfx.play('start'); game.begin?.(); }
      } else { ev.x = p.x; ev.y = p.y; ev.s = p.s; }
    }
    if (state === 'play') { ms += dt; game.update(dt); }
    else if (state === 'over') { game.over?.(dt); if (st >= 1400 && menu.hidden) showMenu('end'); }
    const s = dt / 1000;
    parts.each(p => { p.life -= dt; if (p.life <= 0 || p.y > H + 20) { p.on = false; return; } p.px = p.x; p.py = p.y; p.vy += p.ay * s; p.x += p.vx * s; p.y += p.vy * s; });
    floats.each(f => { f.life -= dt; f.y -= 28 * s; if (f.life <= 0) f.on = false; });
    shake = Math.max(0, shake - dt / 350);
    flashT = Math.max(0, flashT - dt); ctl.flash = flashT > 0 ? 0.35 : 0;
  }

  // ——— En-tête (DOM) : n’écrit que ce qui change ———
  const shown = {};
  const put = (k, v, fn) => { if (shown[k] !== v) { shown[k] = v; fn(v); } };
  function drawTop() {
    if (state === 'outro') return;
    const t = game.top?.() || {};
    const narrow = root.classList.contains('vx-narrow');
    put('name', (narrow && t.short) || t.name || def.title, v => { T.name.textContent = v; });
    put('color', t.color || pal.c, v => T.boss.style.setProperty('--bt-c', v));
    put('flash', !!t.flash, v => T.boss.classList.toggle('is-flash', v));
    put('hasBar', t.bar != null, v => { T.bar.hidden = !v; });
    if (t.bar != null) {
      put('hp', clamp(t.bar).toFixed(3), v => { T.hp.style.transform = `scaleX(${v})`; });
      put('lag', clamp(t.lag ?? t.bar).toFixed(3), v => { T.lag.style.transform = `scaleX(${v})`; });
    }
    put('num', t.num || '', v => { T.num.textContent = v; });
    if (def.lives) {
      put('lives', lives, v => { T.hearts.forEach((h, i) => { h.classList.toggle('is-empty', i >= v); h.style.display = i < Math.max(def.lives, v) ? '' : 'none'; }); T.lives.textContent = String(Math.max(0, v)); });
      put('last', lives === 1 && state === 'play', v => T.me.classList.toggle('is-last', v));
    }
    put('power', (daily ? 'défi du jour · ' : '') + (t.power || ''), v => { T.power.textContent = v; });
    put('score', String(score).padStart(6, '0').replace(/(\d{3})$/, ' $1'), v => { T.score.textContent = v; });
    put('sub', t.sub ?? mmss(ms), v => { T.sub.textContent = v; });
  }
  function drawReport() {
    const lv = record.best.level ? ` (niv. ${record.best.level})` : '';
    const rec = record.record ? '★ NOUVEAU' : String(record.best.score).padStart(6, '0') + lv;
    const rows = [...(game.report?.() || []), ['temps', mmss(ms)], ['score', String(score).padStart(6, '0')], ['record', rec]];
    if (daily) rows.push(['défi du jour', dayRecord?.record ? '★ ' + score : String(dailyBest(def.id))]);
    const vw = Math.max(17, ...rows.map(([, v]) => [...String(v)].length)), kw = Math.max(15, ...rows.map(([k]) => k.length));
    const inner = kw + vw + 3, head = `${def.tag || def.id} :: GAME OVER`;
    const lines = [`┌─ ${head} ${'─'.repeat(Math.max(1, inner - head.length - 3))}┐`, ...rows.map(([k, v]) => `│ ${k.padEnd(kw)} ${String(v).padStart(vw)} │`), `└${'─'.repeat(inner)}┘`];
    const lh = CH * 1.35, w = (inner + 2) * charW, left = W / 2 - w / 2, y0 = Math.max(area.top + 30, H * 0.58 - lines.length * lh - 20);
    g.fillStyle = 'rgba(0,0,0,.86)'; g.fillRect(left - 10, y0 - lh, w + 20, lines.length * lh + 12);
    const hiRow = lines.length - (daily ? 4 : 3);
    lines.forEach((r, i) => typed(r, left, y0 + i * lh, span(st, 400 + i * 70, 700 + i * 70), i === 0 ? COLORS.redHi : i === hiRow || (i === hiRow + 1 && record.record) ? COLORS.white : pal.hi));
  }
  function render() {
    const amp = reducedMotion ? 0 : 5 * shake * vis.shake;
    const sx = amp * (Math.sin(clock * 0.071) + 0.6 * Math.sin(clock * 0.193 + 1)) / 1.6, sy = amp * (Math.cos(clock * 0.083) + 0.6 * Math.sin(clock * 0.151 + 2)) / 1.6;
    if (crt && vis.persist > 0) {
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out';
      g.fillStyle = `rgba(0,0,0,${(1 - vis.persist).toFixed(3)})`; g.fillRect(0, 0, canvas.width, canvas.height); g.globalCompositeOperation = 'source-over';
      g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr);
    } else { g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr); g.clearRect(-20, -20, W + 40, H + 40); }
    g.font = FONT; g.textBaseline = 'middle'; g.globalAlpha = 1; g.shadowBlur = 0;
    ctl.cx = lerp(ev.px, ev.x, alpha); ctl.cy = lerp(ev.py, ev.y, alpha); ctl.scale = lerp(ev.ps, ev.s, alpha);
    drawTop();
    api.fade = state === 'intro' ? easeOut(st / INTRO_MS) : state === 'outro' ? 1 - clamp(st / 400) : 1;
    if (api.fade > 0) { g.save(); game.render(); g.restore(); g.font = FONT; g.globalAlpha = 1; g.shadowBlur = 0; g.textBaseline = 'middle'; }
    parts.each(p => {
      const k = p.life / p.max, ch = p.ramp ? p.ramp[Math.min(p.ramp.length - 1, Math.floor((1 - k) * p.ramp.length))] : p.ch;
      g.globalAlpha = clamp(k * 1.4); text(ch, ix(p), iy(p), p.color);
    });
    g.globalAlpha = 1;
    floats.each(f => {
      g.globalAlpha = clamp(f.life / 300); if (f.big) g.font = BIG;
      text(f.text, f.x, f.y, f.color); g.font = FONT;
    });
    g.globalAlpha = 1;
    if (state === 'play' && game.overlay) game.overlay();
    if (state === 'over') drawReport();
    if (paused) {
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(-20, -20, W + 40, H + 40);
      title('PAUSE', H * 0.32);
      panel(coarse && def.controlsTouch ? def.controlsTouch : def.controls || [], H * 0.32 + 40, 'commandes');
    }
    if (debug) text(`${def.id} · ${state} · ${parts.count()} part.${invincible ? ' · INV' : ''}`, 8, H - 40, '#ff00ff', 'left');
  }

  // ——— Menus ———
  function showMenu(kind) {
    menu.innerHTML = kind === 'pause'
      ? '<button type="button" data-m="resume">[Échap] reprendre</button><button type="button" data-m="look">[V] apparence</button><button type="button" data-m="quit">[Q] quitter</button>'
      : '<button type="button" data-m="retry">[R] rejouer</button><button type="button" data-m="look">[V] apparence</button><button type="button" data-m="quit">[Échap] quitter</button>';
    menu.hidden = false; menu.dataset.kind = kind;
  }
  function hideMenu() { menu.hidden = true; menu.innerHTML = ''; }
  function releaseInputs() { for (const k in keys) keys[k] = false; pointer.down = false; game?.release?.(); }
  function setPaused(p) {
    if (paused === p || !['intro', 'play'].includes(state)) return;
    paused = p;
    if (p) { showMenu('pause'); sfx.drone(0); releaseInputs(); game.pause?.(true); } else { hideMenu(); last = 0; game.pause?.(false); }
  }
  menu.addEventListener('click', e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'resume') setPaused(false); else if (m === 'quit') quit(); else if (m === 'retry') retry(); else if (m === 'look') openEditor();
  });
  ctlBar.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b;
    if (b === 'pause') setPaused(!paused); else if (b === 'mute') { sfx.setMuted(!sfx.muted); syncMute(); }
  });

  // ——— Mode édition du jeu ———
  function openEditor() {
    if (paused) setPaused(false);
    if (!editor.open) { invBefore = invincible; invincible = true; editor.show(); }
  }
  function lookFrame(t, dt) {
    if (reducedMotion) { vis.burst = 0; return; }
    if (vis.bursts > 0 && t > burstUntil + 80 && Math.random() < vis.bursts * dt / 1000) { burstUntil = t + 60 + Math.random() * 180; burstAmp = 0.35 + 0.6 * Math.random(); }
    vis.burst = t < burstUntil ? burstAmp : 0;
    if (vis.flicker > 0) {
      const f = 1 - vis.flicker * (0.07 * Math.random() + (Math.random() < 0.03 ? 0.3 : 0)), v = cssVars(vis, { crt, flicker: f });
      root.style.setProperty('--bl-eye', v['--bl-eye']); root.style.setProperty('--bl-layer', v['--bl-layer']); flickering = true;
    } else if (flickering) { flickering = false; applyVis(); }
  }

  // ——— Entrées ———
  function onKey(e) {
    if (exited) return;
    const k = (e.key || '').toLowerCase(), down = e.type === 'keydown';
    if (k === 'tab' || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.('.boss-look')) { if (down && (k === 'escape' || (k === 'v' && e.target.tagName !== 'INPUT'))) { e.preventDefault(); e.stopImmediatePropagation(); editor.close(); } else e.stopPropagation(); return; }
    if (e.target?.closest?.('.boss-menu, .boss-ctl') && (k === 'enter' || k === ' ') && down) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const act = def.keys?.[e.code];
    if (!down) { if (act) keys[act] = false; game.key?.(e, k, false, e.code); return; }
    if (k === 'escape') { if (editor.open) editor.close(); else if (state === 'over') quit(); else if (state !== 'outro') setPaused(!paused); return; }
    // Jeu de frappe : toutes les lettres vont au jeu (V, M, Q, R compris) tant qu’on joue.
    const typing = def.textInput && state === 'play' && !paused;
    if (!typing && k === 'v' && !e.repeat) { if (editor.open) editor.close(); else openEditor(); return; }
    if (paused) { if (k === 'q' || k === 'x') quit(); return; }
    if (state === 'over') { if (k === 'r' && !menu.hidden) retry(); return; }
    if (act) keys[act] = true;
    if (!typing && k === 'm' && !e.repeat) { sfx.setMuted(!sfx.muted); syncMute(); return; }
    if (state !== 'play') return;
    if (debug && !typing && k === 'i' && !e.repeat) { invincible = !invincible; return; }
    game.key?.(e, k, true, e.code);
  }
  const rel = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function onPointer(e) {
    if (exited || paused) return;
    const type = e.type === 'pointerdown' ? 'down' : e.type === 'pointerup' || e.type === 'pointercancel' ? 'up' : 'move';
    [pointer.x, pointer.y] = rel(e); pointer.on = true; pointer.at = clock;
    if (type === 'down') { pointer.down = true; try { canvas.setPointerCapture(e.pointerId); } catch {} if (field && coarse && state === 'play') field.focus(); }
    if (type === 'up') pointer.down = false;
    if (state === 'play') game.pointer?.(type, pointer.x, pointer.y, e);
  }
  pads.addEventListener('pointerdown', e => { const p = e.target.closest('[data-p]'); if (!p || state !== 'play' || paused) return; e.preventDefault(); p.classList.add('is-on'); game.pad?.(p.dataset.p, true); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) pads.addEventListener(t, e => { const p = e.target.closest('[data-p]'); if (!p) return; p.classList.remove('is-on'); if (state === 'play') game.pad?.(p.dataset.p, false); });
  if (field) {
    field.addEventListener('input', () => { const v = field.value; field.value = ''; if (v && state === 'play' && !paused) game.typed?.(v); });
    field.addEventListener('keydown', e => { if (e.key === 'Backspace' && state === 'play') { e.preventDefault(); game.key?.(e, 'backspace', true, 'Backspace'); } });
  }
  const onContext = e => e.preventDefault();
  const onHidden = () => { if (document.hidden) setPaused(true); };
  const onBlur = () => releaseInputs();
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  globalThis.addEventListener('blur', onBlur);
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) canvas.addEventListener(t, onPointer);
  canvas.addEventListener('contextmenu', onContext); root.addEventListener('contextmenu', onContext);
  document.addEventListener('visibilitychange', onHidden);

  // ——— Boucle ———
  function loop(t) {
    if (exited) return;
    frame = requestAnimationFrame(loop);
    const dt = Math.min(100, last ? t - last : STEP); last = t;
    lookFrame(t, dt);
    if (!paused && !frozen) {
      acc += dt * vis.speed * (api.timeScale ?? 1);
      let n = 0;
      while (acc >= STEP && !exited && n++ < 5) { update(STEP); acc -= STEP; }
      if (n >= 5) acc = 0;
    } else measure();
    if (exited) return;
    alpha = paused || frozen ? 1 : clamp(acc / STEP);
    render();
  }
  function exit() {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame); ro.disconnect(); clearTimeout(saveT); schema.save(vis);
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    globalThis.removeEventListener('blur', onBlur);
    root.removeEventListener('contextmenu', onContext);
    document.removeEventListener('visibilitychange', onHidden);
    canvas.remove(); log.remove(); top.remove(); menu.remove(); pads.remove(); field?.remove(); editor.el.remove();
    for (const k of Object.keys(cssVars(vis))) root.style.removeProperty(k);
    root.classList.remove('boss-on', 'boss-crt', 'ar-on');
    eye.gaze.track(null); eye.control(null); sfx.stop();
    if (ownCtx) setTimeout(() => ownCtx.close().catch(() => {}), 1600);
    try { onExit({ score, level: game.level?.() ?? 0, record: record.record }); } catch {}
  }

  // ——— API passée au jeu ———
  const api = {
    def, g, canvas, root, eye, ctl, sfx, vis, pal, keys, pointer, area, coarse, reducedMotion, debug, daily,
    get W() { return W; }, get H() { return H; }, get CH() { return CH; }, get charW() { return charW; },
    get FONT() { return FONT; }, get BIG() { return BIG; }, get HUGE() { return HUGE; }, get SMALL() { return SMALL; },
    get clock() { return clock; }, get alpha() { return alpha; }, get state() { return state; }, get st() { return st; },
    get rand() { return rand; }, get seed() { return seed; }, get eyePos() { return { x: ev.x, y: ev.y, s: ev.s }; },
    get drawnEye() { return { x: ctl.cx, y: ctl.cy, s: ctl.scale }; },
    get score() { return score; }, set score(v) { score = Math.max(0, Math.round(v)); },
    get lives() { return lives; }, set lives(v) { lives = clamp(v, 0, maxLives); },
    get invincible() { return invincible; }, set invincible(v) { invincible = !!v; },
    get best() { return record.best; }, get ms() { return ms; },
    fade: 1, timeScale: 1,
    setPalette(name) { basePal = PALETTES[name] ? name : 'green'; effectivePal(); },
    text, cells, typed, panel, title, glow, noGlow, ix, iy,
    spark, burst, burstN, blast, float, kick, shockwave, flash, pCount,
    log: logLine, gameOver, measure: () => { dirty = true; },
    pick: s => s[Math.floor(rand() * s.length)],
    between: ([a, b]) => a + (b - a) * rand(),
  };
  const game = def.create(api);

  // Outils de l’écran test : communs + ceux du jeu.
  const tools = [
    { id: 'freeze', label: 'figer', title: 'Figer l’action', pressed: () => frozen, run() { frozen = !frozen; } },
    { id: 'inv', label: 'invincible', title: 'Invincible (activé tant que le panneau est ouvert)', pressed: () => invincible, run() { invincible = !invincible; } },
    { id: 'boom', label: 'explosion', title: 'Explosion au centre', run() { blast(area.cx, area.cy, i => RAINBOW[i % RAINBOW.length], 24, 260, 420); kick(0.8); sfx.play('boom'); } },
    { id: 'wave', label: 'onde', title: 'Onde de choc depuis l’œil', run() { shockwave(ev.x, ev.y); kick(0.6); } },
    { id: 'glitch', label: 'glitch', title: 'Glitch de 0,45 s', run() { burstUntil = performance.now() + 450; burstAmp = 1; } },
    ...(game.tools || []),
  ];
  editor = createLookEditor({
    look: vis, tools, schema, title: `ÉDITION · ${def.title}`, open: ['perso', 'image'],
    onChange(_, key) { applyVis(); if (key === null || def.custom?.some(p => p.key === key)) game.look?.(vis, key); clearTimeout(saveT); saveT = setTimeout(() => schema.save(vis), 300); },
    onClose() { invincible = invBefore; frozen = false; releaseInputs(); },
  });
  root.append(editor.el);

  // Débogage (?<jeu>debug) : état, et avance du temps de jeu pas à pas (tests sans écran, où l’image est lente).
  if (debug) globalThis.__arcade = { api, game, get state() { return state; }, advance(msTotal) { for (let t = 0; t < msTotal && !exited; t += STEP) update(STEP); if (!exited) render(); return state; } };
  applyVis();
  measure(); newRun();
  logLine(`[ INFO ] ${def.tag || def.id}.exe — chargé${daily ? ' (défi du jour)' : ''}`, 'vx-warn');
  if (def.intro) logLine(def.intro);
  if (edit) openEditor();
  frame = requestAnimationFrame(loop);
  return { stop: () => { if (state !== 'outro') quit(); }, get state() { return state; } };
}
