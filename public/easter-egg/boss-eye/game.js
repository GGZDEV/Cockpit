// CO-100 : easter egg « Boss Eye » — boss fight caché dans la vue vocale. Chargé à la demande (import dynamique)
// par public/voice/voice.js après 10 clics sur la pupille ; rien de ce fichier n’existe tant que le jeu n’est pas lancé.
// L’œil reste celui de <voice-eye> (shader, atlas, moteur de regard) piloté par eye.control() ; balles, vaisseau et
// textes sont dessinés sur un calque 2D au-dessus, dans la même grille de caractères (JetBrains Mono, cellules 7×12).
// Boucle à pas fixe (60 mises à jour/s) et rendu interpolé à chaque image (fluide à 60, 90 ou 120 Hz), pools d’objets.
// Commandes : ZQSD / flèches (touches physiques : WASD en QWERTY), clic gauche tir, clic droit missile, Espace dash.
// Déroulé (CO-106, jeu infini) : des phases générées à la suite (procgen.js, graine aléatoire), chacune avec son œil
// (couleur, veines, fente, taille…), ses PV et son script d’attaques. CO-108 : cycles de trois phases — deux yeux puis
// un élite (flammes, orage ou couronne, dans une couleur au hasard), chaque œil armé de trois attaques tirées parmi
// cinquante (cinq pour un élite) ; parfois l’œil rare multicolore (score ×4, feu d’artifice). Entre deux yeux : il
// craque, le mur se déchire, ou le suivant déboule d’un bord ; fausse fin après les phases 2, 4, 8, 16…
// On joue jusqu’à la dernière vie, pour le score.
import { BOSS, INFINITE, PALETTES, PLAYER, SHIELDS, SUPER, BONUS, INTRO_MS, OUTRO_MS, ATTACKS, COLORS, RAINBOW, SCORE, RECORD_LINES, CONTROLS, CONTROLS_TOUCH } from './bossConfig.js';
import { zoneAt, damageFor, afterHit, canGo, hudFields, mmss, phaseBonus, bossLabel } from './rules.js';
import { createRun, newSeed, seedLabel, genPhase, rng } from './procgen.js';
import { createPool } from './pool.js';
import { PATTERNS, scriptStep, GLYPHS } from './patterns.js';
import { createSfx, semitones } from './sfx.js';
import { unlock, best, saveBest } from './trigger.js';
import { cssVars, LOOK_KEY } from './look.js';
import { createLookEditor } from './editor.js';
import { createLookSchema, COMMON_CUSTOM } from '../arcade/look.js';

const CW = 7, CH = 12, STEP = 1000 / 60;
const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const FONT = `bold 12px ${MONO}`;
const SHIP = ['^', '/█\\', '/_|_\\'];
// CO-112 : personnalisation du mode édition (groupe « perso ») — vaisseau, tirs, couleur des tirs, volume.
// Mêmes réglages qu’avant sous la même clé (bossEyeLook) : seules les valeurs modifiées sont gardées.
const SHIPS = { classique: SHIP, chasseur: ['A', '<█>', '/\\¯/\\'], œil: ['_', '(◉)', '\\_|_/'], croix: ['┼', '═╬═', '╨ ╨'], fusée: ['△', '[█]', '/"\\'] };
const SHOT_GLYPHS = { barre: '|', point: '•', double: '‖', flèche: '↑', étoile: '*' };
const BOSS_CUSTOM = [
  { key: 'ship', group: 'perso', label: 'vaisseau', type: 'select', options: Object.keys(SHIPS), def: 'classique' },
  { key: 'shot', group: 'perso', label: 'tirs', type: 'select', options: Object.keys(SHOT_GLYPHS), def: 'barre' },
  { key: 'shotColor', group: 'perso', label: 'couleur des tirs', type: 'select', options: ['auto', 'blanc', 'cyan', 'ambre', 'magenta', 'arc-en-ciel'], def: 'auto' },
];
const SHOT_COLORS = { blanc: '#ffffff', cyan: '#3bd5ff', ambre: '#ffa21f', magenta: '#ff3bc8' };
const LOOK_SCHEMA = createLookSchema({ key: LOOK_KEY, extra: BOSS_CUSTOM, common: COMMON_CUSTOM.filter(p => p.key === 'volume') });
const PAUSED = ['█▀█ ▄▀█ █ █ █▀ █▀▀ █▀▄', '█▀▀ █▀█ █▄█ ▄█ ██▄ █▄▀'];
const NOISE = '█▓▒░#@%&$?!<>/\\01';
const RAMP = '.:-=+*#%@';
const CHARGE = '01*+#';
// Rampes de densité : un glyphe se transforme au lieu de disparaître.
const EXPLODE = '@#*+:';   // explosions, du plein au vide
const FADE = 'Oo°·';       // dissipation
const SPARK = '*+·';       // étincelles d’impact
const TRAIL = 'o°·';       // traînées des gros projectiles
const CODES = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = k => 1 - (1 - clamp(k)) ** 3;
const easeInOut = k => (k = clamp(k), k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const span = (k, a, b) => clamp((k - a) / (b - a));
const approach = (v, t, rate, dtMs) => v + (t - v) * (1 - Math.exp(-rate * dtMs / 1000));
const pick = s => s[Math.floor(Math.random() * s.length)];
const between = ([a, b]) => a + (b - a) * Math.random();
const crossed = (st, dt, at) => st - dt < at && st >= at;

export function launchBossEye({ root, eye, term, strip, audio = null, reducedMotion = false, debug = false, edit = false, speak = () => {}, onExit = () => {} }) {
  // ——— DOM : calque de jeu, HUD dans le bandeau, combat log dans le terminal, boutons pause / son / tactile ———
  const el = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
  const coarse = !!globalThis.matchMedia?.('(pointer: coarse)').matches;
  const canvas = el('canvas', 'boss-layer'); canvas.setAttribute('aria-label', 'Combat contre l’œil'); canvas.tabIndex = -1;
  eye.after(canvas);
  const g = canvas.getContext('2d');
  const hud = el('div', 'boss-hud'); strip.append(hud);
  const hudEls = hudFields({ lives: 3, score: 0, combo: 0, shots: 0, hits: 0, ms: 0 }).map(([k]) => {
    const f = el('span', 'boss-f', `<span class="vx-k">${k}</span><span class="vx-v"></span>`); hud.append(f); return f.lastChild;
  });
  const log = el('ol', 'vx-log boss-log'); log.setAttribute('aria-live', 'polite');
  (term.querySelector('.vx-log') || term).after(log);
  // En-tête (CO-105) : mes vies à gauche, la vie de l’œil au centre, score / combo / temps, pause et son à droite.
  const HEART_SVG = '<svg viewBox="0 0 9 8" aria-hidden="true"><path d="M1 0H4V1H5V0H8V1H9V4H8V5H7V6H6V7H5V8H4V7H3V6H2V5H1V4H0V1H1Z"/></svg>';
  const top = el('div', 'boss-top', `
    <div class="bt-me"><div class="bt-hearts">${HEART_SVG.repeat(PLAYER.lives)}<span class="bt-shield" hidden>◆</span><b class="bt-lives"></b></div>
      <div class="bt-super"><span>super</span><i><s></s></i><em></em></div></div>
    <div class="bt-boss"><div class="bt-name"></div><div class="bt-bar"><s class="bt-lag"></s><s class="bt-hp"></s><span class="bt-ticks"></span></div><div class="bt-num"></div></div>
    <div class="bt-side"><div class="bt-score"><b></b><small></small></div><div class="boss-ctl"><button type="button" data-b="pause" aria-label="Pause (Échap)" title="Pause (Échap)"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1h2v8H2zM6 1h2v8H6z"/></svg></button><button type="button" data-b="mute"></button></div></div>`);
  const ctlBar = top.querySelector('.boss-ctl');
  const $ = q => top.querySelector(q);
  const T = { hearts: [...top.querySelectorAll('.bt-hearts svg')], shield: $('.bt-shield'), lives: $('.bt-lives'), superBox: $('.bt-super'), superFill: $('.bt-super s'), superKey: $('.bt-super em'),
    boss: $('.bt-boss'), name: $('.bt-name'), bar: $('.bt-bar'), hp: $('.bt-hp'), lag: $('.bt-lag'), ticks: $('.bt-ticks'), num: $('.bt-num'), score: $('.bt-score b'), sub: $('.bt-score small'), me: $('.bt-me') };
  const pads = el('div', 'boss-pads', '<button type="button" data-p="dash" aria-label="Dash"><span>⇢</span><small>dash</small></button><button type="button" data-p="super" aria-label="Super attaque"><span>★</span><small>super</small></button><button type="button" data-p="missile" aria-label="Missile"><span>✸</span><small>missile</small></button>');
  pads.hidden = !coarse;
  const missilePad = pads.querySelector('[data-p=missile]'), superPad = pads.querySelector('[data-p=super]');
  const menu = el('div', 'boss-menu'); menu.hidden = true;
  root.append(top, pads, menu);
  root.classList.add('boss-on');
  document.activeElement?.blur?.();
  // CO-109 : apparence réglable (mode édition) — variables CSS (filtres, CRT, grain) et réglages lus par le shader
  // (eye.look) et par le rendu ci-dessous ; gardée dans le navigateur, appliquée aussi en jeu normal.
  const vis = LOOK_SCHEMA.load(); vis.burst = 0;
  eye.look = vis;
  const grain = el('div', 'boss-grain'); root.append(grain);
  let crt = false, lookRev = 0, flickering = false;
  function applyVis() {
    crt = !!vis.crt && !reducedMotion;
    root.classList.toggle('boss-crt', crt);
    grain.hidden = !(vis.grain > 0);
    for (const [k, v] of Object.entries(cssVars(vis, { crt }))) root.style.setProperty(k, v);
    lookRev++;
  }
  applyVis();

  // ——— Son : branché sur la sortie analysée de la vue vocale (le visualiseur réagit au jeu) ———
  let ownCtx = null;
  if (!audio) { try { ownCtx = new (globalThis.AudioContext || globalThis.webkitAudioContext)(); } catch {} }
  const actx = audio?.ctx || ownCtx;
  actx?.resume?.().catch(() => {});
  const sfx = createSfx(actx, audio?.output || actx?.destination);
  sfx.setVolume(vis.volume);
  const muteBtn = ctlBar.querySelector('[data-b=mute]');
  const SPEAKER = '<svg viewBox="0 0 12 10" aria-hidden="true"><path d="M0 3h2l3-3v10L2 7H0z"/>', syncMute = () => { muteBtn.innerHTML = SPEAKER + (sfx.muted ? '<path d="M7 3l4 4M11 3L7 7" stroke="currentColor" stroke-width="1.3" fill="none"/></svg>' : '<path d="M7 3.2q1.3 1.8 0 3.6M9 1.6q2.6 3.4 0 6.8" stroke="currentColor" stroke-width="1.1" fill="none"/></svg>'); muteBtn.setAttribute('aria-pressed', String(!sfx.muted)); muteBtn.setAttribute('aria-label', sfx.muted ? 'Activer le son (M)' : 'Couper le son (M)'); };
  syncMute();

  // ——— Monde ———
  let W = 0, H = 0, dpr = 1, fieldBottom = 0, zoneTop = 0, topH = 80, charW = CW, baseScale = 100, dirty = true;
  const bounds = { x0: 0, x1: 0, y0: 0, y1: 0 };
  const home = () => eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  const start = home();
  const ctl = eye.control({ cx: start.cx, cy: start.cy, scale: start.scale, rain: 1, rainA: 1, drop: 0, fade: 1, smile: 0, tint: 0, irr: 0 });
  // Position de l’œil voulue par la logique (vw) et à l’image précédente (pour l’interpolation du rendu).
  const vw = { x: start.cx, y: start.cy, s: start.scale, px: start.cx, py: start.cy, ps: start.scale };
  const boss = { hp: INFINITE.hp, max: INFINITE.hp, x: 0, y: 0, cx: 0, cy: 0, scale: 0, mul: 1, recoil: 0, recoilDir: 0, final: false };
  const motion = { tx: 0, ty: 0, tp: null };
  const player = { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, lean: 0, lives: PLAYER.lives, shield: 0, inv: 0, dashT: 0, dashCd: 0, dvx: 0, dvy: 0, fireCd: 0, missileCd: 0, shown: 0, ghostAt: 0, thrustAt: 0, ready: 0, muzzle: 0 };
  const ghosts = Array.from({ length: 8 }, () => ({ x: 0, y: 0, lean: 0, life: 0 }));
  let ghostI = 0;
  const stats = { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0, kills: 0 };
  // Partie infinie : graine, phase en cours (cur), phase suivante déjà tirée (nxt), début de phase (temps, coups reçus).
  let run = null, cur = null, nxt = null, phaseAt = { ms: 0, taken: 0 }, record = { best: best(), record: false };
  const pal = { ...PALETTES.green }, pal2 = { ...PALETTES.green };   // couleurs de l’œil en cours (balles, repères, rayons) ; pal2 : iris d’un œil bicolore
  let bulletN = 0, fireworks = [];
  const bullets = createPool(800, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, ay: 0, r: 3, ch: '*', gz: false, cancelAt: 0, pull: false }));
  const pickups = createPool(4, () => ({ x: 0, y: 0, vy: 0, hoverY: 0, t: 0, hover: 0 }));
  const shots = createPool(80, () => ({ x: 0, y: 0, px: 0, py: 0, vy: 0 }));
  const missiles = createPool(4, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, tx: 0, ty: 0, t: 0 }));
  const blasts = createPool(6, () => ({ x: 0, y: 0, t: 0, hue: 0 }));
  const walls = createPool(4, () => ({ y: 0, py: 0, speed: 0, base: 0, amp: 0, period: 1, phase: 0, w: 0, t: 0 }));
  const minis = createPool(3, () => ({ x: 0, y: 0, hp: 0, fire: 0, t: 0, flash: 0, blink: 0, nextBlink: 0 }));
  const parts = createPool(600, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, ay: 0, life: 0, max: 1, ch: '.', color: '', ramp: '' }));
  const floats = createPool(32, () => ({ x: 0, y: 0, life: 0, text: '', crit: false, color: '', big: false, pop: 0, still: false }));
  const flashes = createPool(24, () => ({ x: 0, y: 0, life: 0, ch: '#' }));
  // Marques d’impact : touche (✱ + tir écrasé), critique (✹ doré + anneau), ricochet (╳ dévié), paupière (▬).
  const impacts = createPool(40, () => ({ x: 0, y: 0, t: 0, kind: 'hit', dir: 1 }));
  const GOLD = '#ffd23f';
  let barJolt = 0, barFlash = 0;
  function impact(x, y, kind, dir = 1) { impacts.spawn(o => Object.assign(o, { x, y, t: 0, kind, dir })); }
  const laser = { y: 0, until: 0, at: 0 };
  const bonuses = createPool(300, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, t: 0, pull: false }));
  let gridLines = [];                     // quadrillage : { axis, pos, fireAt, until }
  // Super, combo sonore, réactions de l’œil, tension, coup final, tampons d’entrée.
  let superG = 0, beam = null, streak = 0, streakAt = -1e9, dingN = 0, dingAt = -1e9, squintT = 0, critT = 0, hurtRun = [];
  let beatAt = 0, tense = false, rage = false, slowmo = 0, finaleDone = true, dashBuf = -1e9, shotBuf = -1e9, missileBuf = null;
  const sweep = { until: 0, at: 0, from: 0, to: 0, ms: 1 };
  let attacks = [], pauseT = 1200, scriptI = 0, step = null, nextBlink = 0, nextPickup = SHIELDS.firstMs;
  const altCount = {};
  let hpChip = INFINITE.hp, lastHitAt = -1e9, hurtFlash = 0, grazeAt = 0, agg = { f: null, at: -1e9, sum: 0 };
  const keys = { left: false, right: false, up: false, down: false };
  const pad = { x: 0, y: 0, fire: false, prev: [] };   // manette (Gamepad API)
  const mouse = { x: 0, y: 0, in: false, fire: false };
  const touch = { id: null, active: false, ox: 0, oy: 0, tx: 0, ty: 0 };
  let state = 'idle', st = 0, paused = false, clock = 0, acc = 0, last = 0, frame = 0, introShort = false, waiting = false, shake = 0, alpha = 0;
  let frozen = false, invincible = false, spoke = false, exited = false, logHits = { n: 0, dmg: 0, crit: 0, at: 0 };
  const fighting = () => state === 'fight';
  // Couche musicale : 1 au début, 2 dès la phase 4, 3 pour un élite, 4 (drone plus aigu) pour une forme ultime.
  const tier = () => cur?.ultra ? 4 : cur?.elite ? 3 : cur?.n >= 4 ? 2 : 1;

  // Pupille (px CSS) telle qu’elle est dessinée, objets réutilisés.
  const P = { x: 0, y: 0 }, IP = { x: 0, y: 0 };
  function pupil() {
    const d = eye.drawn, sc = boss.scale;
    P.x = boss.cx + (d ? d.gaze[0] : 0) * 0.42 * sc; P.y = boss.cy - (d ? d.gaze[1] : 0) * 0.2 * sc; return P;
  }
  // Interface donnée aux attaques (un seul objet, mis à jour en place).
  const api = {
    W: 0, H: 0, eye: { cx: 0, cy: 0, scale: 0 }, player: { x: 0, y: 0 }, mul: 1, density: 1, mods: {}, alt: false, side: 0, bounds, pupil,
    // Point de l’iris : k ∈ [−1, 1] le place de gauche à droite (régulier, pas au hasard).
    irisPoint(k = 0) { const p = pupil(), r = 0.3 * boss.scale; IP.x = p.x + k * r; IP.y = p.y + (1 - Math.abs(k)) * 0.15 * boss.scale; return IP; },
    // Renvoie la balle (un obus de feu d’artifice s’efface quand il éclate) ; œil bicolore : une balle sur deux à la
    // couleur de l’iris.
    bullet(x, y, vx, vy, ch, ay = 0, r = 3) { return bullets.spawn(b => { b.x = b.px = x; b.y = b.py = y; b.vx = vx; b.vy = vy; b.ay = ay; b.ch = ch; b.r = r; b.gz = false; b.cancelAt = 0; b.c2 = pal.duo && (bulletN++ & 1) === 1; }); },
    laser(y, ms) { laser.y = y; laser.at = clock; laser.until = clock + ms; sfx.play('laser'); shake = Math.max(shake, 0.35); },
    wall(o) { walls.spawn(w => Object.assign(w, o, { py: o.y, t: 0 })); },
    minis(spots) {
      const alive = minis.count();
      spots.slice(0, Math.max(0, spots.length - alive)).forEach(([x, y], i) => {
        minis.spawn(m => Object.assign(m, { x, y, hp: ATTACKS.minis.hp, fire: 900 + i * ATTACKS.minis.fireMs / 2, t: 0, flash: 0, blink: 0, nextBlink: 2000 + i * 900 }));
      });
      sfx.play('teleport');
    },
    sweep(from, to, ms) { Object.assign(sweep, { from, to, ms, at: clock, until: clock + ms }); sfx.play('laser'); },
    zone: { top: 0, bottom: 0 },
    grid(lines, tele, fire) { for (const l of lines) gridLines.push({ ...l, fireAt: clock + tele, until: clock + tele + fire }); sfx.play('grid'); },
  };

  function logLine(text, cls = '') {
    const li = el('li', 'vx-line vx-sys ' + cls); li.textContent = text; log.append(li);
    while (log.children.length > 6) log.firstChild.remove();
  }
  function go(next) {
    if (!canGo(state, next)) return false;
    state = next; st = 0; return true;
  }

  // Mesures : seulement quand la taille change (pas de lecture de mise en page à chaque image).
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(root); ro.observe(strip); ro.observe(top);
  const narrow = () => W < 900;
  function measure() {
    if (!dirty) return; dirty = false;
    const w = root.clientWidth, h = root.clientHeight, d = Math.min(2, globalThis.devicePixelRatio || 1);
    if (w !== W || h !== H || d !== dpr) {
      W = w; H = h; dpr = d; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      g.font = FONT; charW = g.measureText('M').width || CW;
    }
    const rootTop = root.getBoundingClientRect().top, stripTop = strip.getBoundingClientRect().top - rootTop;
    topH = Math.max(0, top.getBoundingClientRect().bottom - rootTop);
    fieldBottom = Math.max(H * 0.6, (stripTop > 0 ? stripTop : H) - 10);
    // Mobile : les gros boutons occupent le coin bas droit, on vole juste au-dessus.
    if (coarse) fieldBottom = Math.max(H * 0.55, fieldBottom - 96);
    else if (root.classList.contains('vx-narrow')) fieldBottom = Math.max(H * 0.55, fieldBottom - 20);
    zoneTop = fieldBottom - H * PLAYER.zone;
    baseScale = Math.min(home().scale * BOSS.scale, W / 2.3, H * 0.23);
    api.W = W; api.H = H; api.zone.top = zoneTop; api.zone.bottom = fieldBottom - CH;
  }
  function frameBounds() {
    const sc = boss.scale = baseScale * boss.mul;
    bounds.x0 = Math.min(W / 2, 1.1 * sc + 8); bounds.x1 = W - bounds.x0;
    // Sous l’en-tête (flammes de la forme finale comprises).
    bounds.y0 = topH + 14 + (boss.final ? 1.05 : 0.75) * sc;
    bounds.y1 = Math.max(bounds.y0, Math.min(H * BOSS.roam, zoneTop - 0.7 * sc - 40));
    api.eye.cx = boss.cx; api.eye.cy = boss.cy; api.eye.scale = sc;
  }

  // ——— Partie ———
  // L’œil d’une phase : couleurs du jeu et réglages du shader (teinte, veines, pluie de fond…).
  const AURAS = { fire: 0, storm: 1, corona: 2 };
  function applyLook(look) {
    Object.assign(pal, { cycle: false }, PALETTES[look.color] || PALETTES.green, { duo: !!look.color2 });
    Object.assign(pal2, { cycle: false }, PALETTES[look.color2] || pal);
    Object.assign(ctl, { tint: look.tint, tintColor: look.rgb || undefined, tintColor2: look.rgb2 || undefined, duo: look.duo || 0, red: look.red || 0, irr: look.irr, rain: look.rain, rainA: look.rainA, drop: 0, slit: look.slit || undefined, fire: look.fire, aura: AURAS[look.aura] || 0, auraColor: look.auraRgb || undefined, rainbow: look.rainbow || 0, reveal: undefined });
  }
  // Entrée dans une phase : nouvel œil, nouveaux PV, script remis au début.
  function enterPhase(p) {
    cur = p; nxt = null;
    // Mobile : un peu moins de PV (on vise moins précisément au doigt).
    const hp = coarse ? Math.max(10, Math.round(p.hp * INFINITE.touchHp / 10) * 10) : p.hp;
    boss.hp = boss.max = hp; hpChip = hp; boss.mul = p.look.scale; boss.final = p.elite; frameBounds();
    boss.x = motion.tx = clamp(boss.x, bounds.x0, bounds.x1); boss.y = motion.ty = clamp(boss.y, bounds.y0, bounds.y1);
    applyLook(p.look);
    attacks = []; scriptI = 0; step = null; nextBlink = clock + 1500;
    for (const k in altCount) delete altCount[k];
    phaseAt = { ms: stats.ms, taken: stats.taken };
    if (p.n > 1) logLine(`[ INFO ] spawn ${p.name.toLowerCase()}.proc — phase ${p.n}${p.ultra ? ' (rare ✦)' : p.elite ? ` (élite ${p.look.aura})` : ''}`, p.elite ? 'vx-warn' : '');
    logLine(`[ INFO ] modules : ${p.picks.join(' · ')}`);
  }
  function reset() {
    run = createRun(newSeed()); record = { best: best(), record: false };
    boss.recoil = 0; boss.x = W / 2; boss.y = H * BOSS.topMargin;
    enterPhase(run.next());
    boss.y = clamp(H * BOSS.topMargin, bounds.y0, bounds.y1);
    boss.cx = boss.x; boss.cy = boss.y; motion.tx = boss.x; motion.ty = boss.y; motion.tp = null;
    Object.assign(player, { vx: 0, vy: 0, lean: 0, lives: PLAYER.lives, shield: 0, inv: 0, dashT: 0, dashCd: 0, fireCd: 0, missileCd: 0, shown: 0, ready: 0, muzzle: 0 });
    Object.assign(stats, { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0, kills: 0, phases: 0 }); phaseAt = { ms: 0, taken: 0 };
    for (const p of [bullets, shots, missiles, blasts, walls, minis, floats, pickups, flashes]) p.clear();
    laser.until = 0; sweep.until = 0; attacks = []; pauseT = 1400; scriptI = 0; step = null;
    nextPickup = SHIELDS.firstMs; hurtFlash = 0; superG = 0; beam = null; gridLines = []; bonuses.clear(); slowmo = 0; finaleDone = true;
    fireworks = []; fakeEnd = null; arrive = null; bulletN = 0;
    if (tense) { tense = false; sfx.tension(false); } rage = false; sfx.tempo(112);
    player.x = player.px = W / 2; player.y = player.py = fieldBottom - CH * 2;
    shocks = [];
    Object.assign(ctl, { smile: 0, red: 0, gaze: undefined, open: undefined, openMul: 1, pupil: undefined, slit: undefined, fade: 1, tint: 0, irr: 0, fire: 0, rainbow: 0, reveal: undefined, glitch: undefined, spin: undefined });
    logLine(`[ INFO ] seed ${seedLabel(run.seed)}`);
  }

  const HURT_MS = 650;
  function hurt() {
    if (invincible || player.inv > 0 || player.dashT > 0 || !fighting()) return;
    if (player.shield > 0) {   // le bouclier encaisse à la place d’une vie
      player.shield--; player.inv = SHIELDS.breakIframes; hurtFlash = HURT_MS * 0.5;
      sfx.play('shieldBreak'); logLine('[ SHLD ] bouclier absorbé');
      for (let i = 0; i < 16; i++) burst(player.x, player.y, i % 2 ? '◇' : '·', i % 2 ? SHIELDS.color : SHIELDS.hi, 200, 600, 60);
      return;
    }
    // CO-108 : un coup reçu = seulement une vignette rouge sur les bords (ni arrêt sur image, ni secousse, ni
    // aberration, ni explosion) ; le vaisseau clignote ensuite pendant son invulnérabilité.
    sfx.duck(0.3, 260); rumble(220, 1, 0.6);
    player.lives--; hurtFlash = HURT_MS; player.inv = PLAYER.hitIframes; stats.taken++; stats.combo = 0;
    sfx.play('hurt'); logLine('[ DMG ] -1 vie', 'vx-warn');
    if (player.lives === 1) logLine('[ CRIT ] player.exe: dernière vie', 'vx-warn');
    if (player.lives <= 0) { go('defeat'); onDefeat(); }
  }
  function burst(x, y, ch, color, speed = 120, life = 600, ay = 200, ramp = '') {
    parts.spawn(p => { const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random()); Object.assign(p, { x, y, px: x, py: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, ay, life, max: life, ch, color, ramp }); });
  }
  function spark(x, y, vx, vy, ay, life, ch, color, ramp = '') { parts.spawn(p => Object.assign(p, { x, y, px: x, py: y, vx, vy, ay, life, max: life, ch, color, ramp })); }
  // Explosion selon la rampe de densité @ → # → * → + → : en expansion radiale (~300 ms).
  function blast(x, y, color, n = 16, speed = 220, life = 320) {
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2, v = speed * (0.75 + 0.25 * ((i * 7) % 4) / 3); spark(x, y, Math.cos(a) * v, Math.sin(a) * v, 0, life, '@', typeof color === 'function' ? color(i) : color, EXPLODE); }
  }
  // Ressenti : arrêt sur image (hit-stop), secousse proportionnelle, flash de l’œil, onde de choc, aberration.
  let stopT = 0, lastCritStop = -1e9, flashT = 0, shocks = [];
  const hitStop = ms => { stopT = Math.max(stopT, ms); };
  const kick = v => { shake = Math.min(1.4, Math.max(shake, v)); };
  function aberr(ms) { if (reducedMotion) return; root.classList.add('boss-aberr'); clearTimeout(aberr.t); aberr.t = setTimeout(() => root.classList.remove('boss-aberr'), ms); }
  function shockwave(x, y) {
    if (reducedMotion) return;
    shocks.push({ x, y, at: clock }); if (shocks.length > 6) shocks.shift();
    ctl.shockX = x; ctl.shockY = y; ctl.shockAt = globalThis.performance?.now() ?? 0;
  }
  // Forme ultime : les tirs ennemis défilent dans l’arc-en-ciel (lent, pour rester lisibles).
  const bossColor = (bright = true) => pal.cycle ? RAINBOW[Math.floor(clock / 140) % RAINBOW.length] : bright ? pal.hi : pal.c;

  // Dégâts sur l’œil (tirs et missiles) ; enchaîne les changements d’état.
  function damage(dmg, crit, x, y, fromShot) {
    boss.hp = Math.max(0, boss.hp - dmg); lastHitAt = clock;
    barJolt = Math.max(barJolt, crit ? 6 : 2.5); if (crit) barFlash = 90;
    if (fromShot) stats.hits++;
    // CO-108 : toucher l’œil reste léger — l’œil seul réagit (petit éclat, recul, plisse), sans secouer l’écran ni
    // le figer ; seul le missile secoue un peu.
    flashT = 34; if (!fromShot) kick(0.3);
    // Étincelles au point d’impact, renvoyées à l’opposé du tir (vers le bas).
    for (let i = 0, n = crit ? 6 : 3; i < n; i++) spark(x, y, (i - (n - 1) / 2) * 70, 90 + 50 * (i % 2), 160, 260, '*', crit ? COLORS.white : bossColor(), SPARK);
    if (crit && !fromShot && clock - lastCritStop > 350) { lastCritStop = clock; hitStop(60); }
    if (crit) stats.crits++;
    stats.combo = Math.min(SCORE.comboMax, stats.combo + 1); stats.comboT = SCORE.comboWindow;
    stats.score += dmg * SCORE.perDamage * Math.max(1, stats.combo);
    // Un seul chiffre de dégâts qui s’additionne tant qu’on touche (moins de bruit à l’écran).
    if (agg.f?.on && clock - agg.at < 600) { agg.sum += dmg; agg.f.text = '-' + Math.round(agg.sum); agg.f.life = 800; agg.f.crit ||= crit; agg.f.pop = 1; }
    else { agg.sum = dmg; agg.f = floats.spawn(f => Object.assign(f, { color: '', big: false, x: x, y: y - 12, life: 800, text: '-' + dmg, crit, pop: 1, still: true })); }
    agg.at = clock;
    const p = pupil();
    if (crit) flashes.spawn(f => Object.assign(f, { x: p.x, y: p.y, life: 70, ch: '@' }));
    boss.recoil = BOSS.recoilPx * (fromShot ? 0.6 : 3); boss.recoilDir = Math.sign(x - p.x) || 1;
    // Combo sonore : chaque coup consécutif monte d’un demi-ton (remise à zéro après 1 s sans toucher).
    streak = clock - streakAt > 1000 ? 0 : Math.min(streak + 1, 24); streakAt = clock;
    sfx.play(crit ? 'crit' : 'hit', semitones(streak));
    // L’œil réagit : il plisse à chaque coup, la pupille se serre sur un critique, il détourne le regard après une série.
    squintT = 140; if (crit) critT = 160;
    hurtRun = hurtRun.filter(t => clock - t < 1200); hurtRun.push(clock);
    if (hurtRun.length >= 10 && !attacks.some(a => a.mode === 'tele')) { hurtRun = []; eye.gaze.look(boss.cx > W / 2 ? -0.9 : 0.9, 0.5, 450); squintT = 500; }
    if (crit) addSuper(fromShot ? SUPER.crit : SUPER.missileCrit);
    logHits.n++; logHits.dmg += dmg; logHits.crit += crit ? 1 : 0;
    if (fighting() && boss.hp <= 0) { nxt ||= run.next(); advance(afterHit(state, boss.hp, { entry: nxt.entry })); }
  }
  function advance(next) {
    if (next === state) return;
    const from = cur;
    if (!go(next)) return;
    shiftLook = from?.look;
    phaseClear(from);
    if (next === 'shift') onShift(from); else if (next === 'rebirth') onRebirth(); else if (next === 'ascend') onAscend(from);
    if (from?.ultra && next !== 'shift') launchFireworks();   // sinon au coup final de l’élite (finale)
  }
  const bossHidden = () => motion.tp && motion.tp.mode !== 'in';

  // Tir arrivé dans l’amande : zone touchée selon la colonne, la pupille et la paupière.
  function strike(s, px) {
    if (bossHidden()) return false;
    const d = eye.drawn || { gaze: [0, 0], pupil: 0.4, open: 1, closure: 0 };
    const zone = motion.tp ? 'lid' : zoneAt(px, d);
    if (zone === 'miss') return false;
    const sc = boss.scale, p = pupil();
    const R = zone === 'pupil' ? (0.24 + 0.44 * d.pupil) * 0.4 * sc : 0.4 * sc, dx = s.x - p.x;
    const y = zone === 'pupil' || zone === 'iris' ? p.y + Math.sqrt(Math.max(0, R * R - dx * dx)) : s.y;
    const dmg = damageFor(zone, { invulnerable: !fighting() });
    if (dmg > 0) { impact(s.x, y, zone === 'pupil' ? 'crit' : 'hit'); damage(dmg, zone === 'pupil', s.x, y, true); }
    else if (zone === 'sclera') {
      // Ricochet : le tir rebondit, dévié vers l’extérieur, en tournoyant.
      const dir = Math.sign(s.x - p.x) || 1;
      impact(s.x, s.y, 'tink', dir);
      spark(s.x, s.y, dir * 260, 140, 500, 420, '|', COLORS.hi, '|/-\\·');
      for (let i = 0; i < 2; i++) spark(s.x, s.y, dir * (80 + i * 60), 60 + i * 50, 300, 300, '+', COLORS.mid, '+·');
      sfx.play('ricochet');
    } else {
      impact(s.x, s.y, 'clank');
      spark(s.x, s.y, 0, 40, 0, 250, '·', COLORS.dim);
      sfx.play('absorb');
    }
    return true;
  }

  // ——— Joueur : inertie courte, inclinaison, traînée, dash, tirs, missile ———
  function movePlayer(dt) {
    player.px = player.x; player.py = player.y;
    const max = PLAYER.speed, ix = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), iy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    let tvx = 0, tvy = 0, steering = false;
    if (touch.active) {
      tvx = clamp((touch.tx - player.x) * 14, -max * 1.3, max * 1.3); tvy = clamp((touch.ty - player.y) * 14, -max * 1.3, max * 1.3); steering = true;
    } else if (pad.x || pad.y) {
      const n = Math.max(1, Math.hypot(pad.x, pad.y)); tvx = pad.x / n * max; tvy = pad.y / n * max; steering = true;
    } else if (ix || iy) {
      const n = Math.hypot(ix, iy); tvx = ix / n * max; tvy = iy / n * max; steering = true;
    }
    const rate = steering ? PLAYER.accel : PLAYER.decel;
    player.vx = approach(player.vx, tvx, rate, dt); player.vy = approach(player.vy, tvy, rate, dt);
    let mx = player.vx * dt / 1000, my = player.vy * dt / 1000;
    if (player.dashT > 0) { const k = Math.min(dt, player.dashT) / PLAYER.dashMs; mx += player.dvx * PLAYER.dashPx * k; my += player.dvy * PLAYER.dashPx * k; }
    player.dashT = Math.max(0, player.dashT - dt); player.dashCd = Math.max(0, player.dashCd - dt);
    player.inv = Math.max(0, player.inv - dt); player.ready = Math.max(0, player.ready - dt); player.muzzle = Math.max(0, player.muzzle - dt);
    if (player.missileCd > 0 && player.missileCd - dt <= 0 && player.shown >= 1) {   // missile rechargé : le vaisseau clignote
      player.ready = 650; sfx.play('ready');
      floats.spawn(f => Object.assign(f, { color: '', big: false, x: player.x, y: player.y - 34, life: 700, text: 'MISSILE PRÊT', crit: false }));
    }
    player.missileCd = Math.max(0, player.missileCd - dt);
    const nx = clamp(player.x + mx, 18, W - 18), ny = clamp(player.y + my, topH + 18, fieldBottom - CH * 1.5);   // vol libre sur tout l’écran
    if (nx !== player.x + mx) player.vx = 0;
    if (ny !== player.y + my) player.vy = 0;
    player.x = nx; player.y = ny;
    player.lean = approach(player.lean, clamp(player.vx / max, -1, 1), 14, dt);
    // Traînée : images fantômes quand on va vite ou qu’on dashe ; réacteur qui crache selon la poussée.
    const speed = Math.hypot(player.vx, player.vy);
    if ((player.dashT > 0 || speed > max * 0.55) && clock - player.ghostAt > (player.dashT > 0 ? 16 : 45)) {
      player.ghostAt = clock; const gh = ghosts[ghostI++ % ghosts.length];
      gh.x = player.x; gh.y = player.y; gh.lean = player.lean; gh.life = player.dashT > 0 ? 260 : 160;
    }
    if (player.shown >= 1 && clock - player.thrustAt > 45) {
      player.thrustAt = clock;
      const up = Math.max(0, -player.vy / max);
      spark(player.x, player.y + CH * 2.1, -player.vx * 0.15, 100 + 160 * up, 0, 160 + 200 * up, up > 0.3 ? '¦' : '·', up > 0.3 ? COLORS.hi : COLORS.mid);
    }
    for (const gh of ghosts) if (gh.life > 0) gh.life -= dt;
    // Squash & stretch : étiré dans le sens du mouvement, écrasé au changement de direction.
    const sx = Math.sign(Math.round(player.vx / 40));
    if (sx && player.lastDir && sx !== player.lastDir) player.squash = 110;
    if (sx) player.lastDir = sx;
    player.squash = Math.max(0, (player.squash || 0) - dt);
    if (clock - dashBuf < 100 && player.dashCd <= 0) { dashBuf = -1e9; dash(); }
    if (missileBuf && clock - missileBuf.at < 100 && player.missileCd <= 0) { const m = missileBuf; missileBuf = null; fireMissile(m.x, m.y); }
    api.player.x = player.x; api.player.y = player.y;
    // Tir : clic gauche maintenu (ou doigt posé).
    player.fireCd -= dt;
    // Tampon d’entrée : un clic arrivé jusqu’à 100 ms trop tôt part quand même.
    if ((mouse.fire || touch.active || pad.fire || clock - shotBuf < 100) && player.fireCd <= 0 && player.shown >= 1) {
      shotBuf = -1e9;
      player.fireCd = 1000 / PLAYER.fireRate; if (fighting()) stats.shots++;
      shots.spawn(s => { s.x = s.px = player.x; s.y = s.py = player.y - CH * 1.4; s.vy = -PLAYER.shotSpeed; }); sfx.play('shoot', 0.95 + Math.random() * 0.1); player.muzzle = 17;
    }
  }
  function dash() {
    if (player.dashCd > 0) { dashBuf = clock; return; }
    if (player.shown < 1 || !(fighting() || waiting)) return;
    let dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), dy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (!dx && !dy) { const sp = Math.hypot(player.vx, player.vy); if (sp > 30) { dx = player.vx / sp; dy = player.vy / sp; } else dy = -1; }
    const n = Math.hypot(dx, dy); player.dvx = dx / n; player.dvy = dy / n;
    player.dashT = PLAYER.dashMs; player.dashCd = PLAYER.dashCooldown; player.inv = Math.max(player.inv, PLAYER.dashIframes);
    sfx.play('dash'); shake = Math.max(shake, 0.15); rumble(80, 0.2, 0.5);
  }
  function fireMissile(tx, ty) {
    if (player.shown < 1 || !(fighting() || waiting)) return;
    if (player.missileCd > 0) { if (player.missileCd < 100) missileBuf = { x: tx, y: ty, at: clock }; else sfx.play('absorb'); return; }
    if (tx == null) { const p = pupil(); tx = p.x; ty = p.y; }   // tactile : visée automatique sur la pupille
    ty = Math.min(ty, player.y - 60);
    player.missileCd = PLAYER.missile.cooldown;
    missiles.spawn(m => Object.assign(m, { x: player.x, y: player.y - CH * 1.5, px: player.x, py: player.y - CH * 1.5, vx: player.vx * 0.3, vy: -260, tx, ty, t: 0 }));
    sfx.play('missile');
  }
  function explode(x, y) {
    const R = PLAYER.missile.radius;
    blasts.spawn(b => Object.assign(b, { x, y, t: 0, hue: Math.floor(Math.random() * RAINBOW.length) }));
    sfx.play('boom'); kick(0.6); sfx.duck(0.3, 200); rumble(160, 0.7, 0.4);
    blast(x, y, i => RAINBOW[i % RAINBOW.length], 24, 300, 340);
    for (let i = 0; i < 24; i++) burst(x, y, '@', RAINBOW[(i * 3) % RAINBOW.length], 360, 650, 60, EXPLODE);
    // Le souffle efface les balles ennemies proches.
    bullets.each(b => { if (Math.hypot(b.x - x, b.y - y) < R) { b.on = false; spark(b.x, b.y, (b.x - x) * 3, (b.y - y) * 3, 0, 260, '.', COLORS.mid); } });
    minis.each(m => { if (Math.hypot(m.x - x, m.y - y) < R + 30) hitMini(m, PLAYER.missile.damage); });
    // L’œil : pupille dans le souffle → critique ; iris → normal ; fermé, caché ou en transition → rien.
    const d = eye.drawn;
    if (!d || !fighting() || motion.tp || (d.closure || 0) > 0.5) return;
    const p = pupil(), dist = Math.hypot(x - p.x, y - p.y), sc = boss.scale, pr = (0.24 + 0.44 * d.pupil) * 0.4 * sc;
    if (dist < pr + R * 0.35) { impact(p.x, p.y, 'crit'); damage(PLAYER.missile.damage * BOSS.critMul, true, x, y, false); }
    else if (dist < 0.4 * sc + R * 0.5) { impact(x, y, 'hit'); damage(PLAYER.missile.damage, false, x, y, false); }
  }
  // ——— Manette : vibration et commandes (stick/croix, A tir, B dash, X missile, Y super, Start pause) ———
  function rumble(ms, strong = 0.5, weak = 0.5) {
    try { for (const gp of navigator.getGamepads?.() || []) gp?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak }); } catch {}
    try { if (coarse && strong >= 0.6) navigator.vibrate?.(Math.min(ms, 120)); } catch {}
  }
  function pollPad() {
    const gp = [...(navigator.getGamepads?.() || [])].find(Boolean);
    if (!gp) { pad.x = pad.y = 0; pad.fire = false; return; }
    const b = i => !!gp.buttons[i]?.pressed, edge = i => b(i) && !pad.prev[i];
    const dz = v => Math.abs(v) < 0.2 ? 0 : v;
    pad.x = dz(gp.axes[0] || 0) + (b(15) ? 1 : 0) - (b(14) ? 1 : 0);
    pad.y = dz(gp.axes[1] || 0) + (b(13) ? 1 : 0) - (b(12) ? 1 : 0);
    pad.fire = b(0) || b(7);
    if (waiting && (edge(0) || edge(9))) begin();
    if (edge(1)) dash();
    if (edge(2)) fireMissile();
    if (edge(3)) activateSuper();
    if (edge(9)) setPaused(!paused);
    pad.prev = gp.buttons.map(x => x.pressed);
  }

  // ——— Super attaque : jauge (frôlements, critiques) → arrêt 200 ms, balles changées en bonus aspirés, gros rayon ———
  function addSuper(n) {
    if (!fighting()) return;
    const before = superG; superG = Math.min(SUPER.max, superG + n);
    if (before < SUPER.max && superG >= SUPER.max) { sfx.play('superReady'); floats.spawn(f => Object.assign(f, { color: COLORS.white, big: true, x: player.x, y: player.y - 46, life: 1000, text: coarse ? 'SUPER ★' : 'SUPER [E]', crit: true, pop: 1, still: false })); }
  }
  function activateSuper() {
    if (superG < SUPER.max || !fighting() || beam) return;
    superG = 0; hitStop(SUPER.freezeMs); kick(0.8); aberr(260); sfx.play('super'); sfx.duck(0.5, 400); rumble(300, 0.8, 0.8);
    cancelWave(player.x, player.y, 6000, true);
    beam = { at: clock, tick: 0 };
    logLine('[ SUPER ] overflow.exe', 'vx-ok');
  }
  function updateSuper(dt) {
    if (!beam) return;
    const t = clock - beam.at;
    if (t > SUPER.beamMs) { beam = null; return; }
    beam.tick -= dt;
    if (beam.tick <= 0) {
      beam.tick = SUPER.beamTick;
      const d = eye.drawn;
      if (!motion.tp && fighting() && !(d && d.closure > 0.5)) { const p = pupil(); damage(SUPER.beamDamage, false, p.x, p.y + 0.3 * boss.scale, false); }
      kick(0.25);
    }
  }
  // ——— Annulation de balles : onde depuis un point, chaque balle explose quand l’onde la touche et devient un bonus ———
  function cancelWave(x, y, speed = 1400, pull = false) {
    bullets.each(b => { b.cancelAt = clock + Math.hypot(b.x - x, b.y - y) / speed * 1000; b.pull = pull; });
    if (!pull) shockwave(x, y);
  }
  function popBullet(b) {
    b.on = false;
    blast(b.x, b.y, bossColor(), 6, 120, 220);
    bonuses.spawn(o => Object.assign(o, { x: b.x, y: b.y, px: b.x, py: b.y, vx: (Math.random() - 0.5) * 60, vy: -40 - Math.random() * 40, t: 0, pull: b.pull }));
  }
  function updateBonuses(dt) {
    const s = dt / 1000;
    bonuses.each(o => {
      o.px = o.x; o.py = o.y; o.t += dt;
      const dx = player.x - o.x, dy = player.y - o.y, d = Math.hypot(dx, dy) || 1;
      if (o.pull || d < BONUS.magnet) {   // aimantation, accélération progressive
        const a = BONUS.accel * (1 + o.t / 400);
        o.vx += dx / d * a * s; o.vy += dy / d * a * s;
        const v = Math.hypot(o.vx, o.vy); if (v > BONUS.maxSpeed) { o.vx *= BONUS.maxSpeed / v; o.vy *= BONUS.maxSpeed / v; }
      } else { o.vx *= 0.96; o.vy = o.vy * 0.96 + 30 * s; }
      o.x += o.vx * s; o.y += o.vy * s;
      if (d < 18 && player.shown >= 1) {
        o.on = false; stats.score += BONUS.score;
        dingN = clock - dingAt > 600 ? 0 : Math.min(dingN + 1, 18); dingAt = clock;
        sfx.play('ding', semitones(dingN));
        return;
      }
      if (o.t > BONUS.life || o.y > H + 20) o.on = false;
    });
  }

  function hitMini(m, dmg) {
    if (m.t < 300) return;
    m.hp -= dmg; m.flash = 120;
    if (m.hp <= 0) {
      m.on = false; stats.kills++; stats.score += SCORE.miniEye; sfx.play('kill'); logLine('[ KILL ] mini-eye.proc');
      blast(m.x, m.y, i => i % 3 ? pal.c : COLORS.white, 18, 240, 340); kick(0.4);
      if (Math.random() < SHIELDS.dropFromMini) dropShield(m.x, m.y);
    }
  }

  // ——— L’œil : script (il se place, puis attaque), dérive, téléportation ———
  function moveTo(at) {
    const mv = cur.cfg.move, b = bounds;
    const x = at === 'left' ? lerp(b.x0, b.x1, 0.15) : at === 'right' ? lerp(b.x0, b.x1, 0.85) : at === 'player' ? clamp(player.x, b.x0, b.x1) : W / 2;
    const y = cur.n === 1 ? lerp(b.y0, b.y1, 0.2) : lerp(b.y0, b.y1, at === 'center' ? 0.15 : 0.4);
    api.side = at === 'left' ? -1 : at === 'right' ? 1 : 0;
    if (Math.abs(x - boss.x) > mv.teleportFrom * W) startTeleport(x, y);
    else { motion.tx = x; motion.ty = y; }
  }
  function roam(dt) {
    if (motion.tp) { teleportStep(dt); return; }
    const mv = cur.cfg.move;
    boss.x = approach(boss.x, motion.tx, mv.rate, dt); boss.y = approach(boss.y, motion.ty, mv.rate, dt);
  }
  // Téléportation : l’œil se ferme en glitchant, disparaît, un repère clignote à l’arrivée, il se rouvre.
  function startTeleport(x, y) {
    motion.tp = { mode: 'out', t: 0, x, y };
    sfx.play('teleport'); logLine('[ WARN ] agent.eye: relocating…', 'vx-warn');
  }
  function teleportStep(dt) {
    const tp = motion.tp, T = BOSS.teleport; tp.t += dt;
    if (tp.mode === 'out') {
      const k = tp.t / T.outMs; ctl.openMul = 1 - k; ctl.glitch = 1; ctl.fade = 1 - 0.7 * k;
      if (k >= 1) {
        for (let i = 0; i < 18; i++) burst(boss.cx + (i / 17 - 0.5) * boss.scale * 1.6, boss.cy, '0', pal.c, 80, 700, 160, FADE);
        tp.mode = 'hide'; tp.t = 0; ctl.fade = 0; boss.x = motion.tx = tp.x; boss.y = motion.ty = tp.y;
        vw.px = vw.x = boss.x; vw.py = vw.y = boss.y;   // pas de glissade visible pendant le saut
      }
    } else if (tp.mode === 'hide') {
      if (tp.t >= T.hideMs) { tp.mode = 'in'; tp.t = 0; sfx.play('teleport'); }
    } else {
      const k = tp.t / T.inMs; ctl.fade = k; ctl.openMul = k; ctl.glitch = 1 - k;
      if (k >= 1) { motion.tp = null; ctl.fade = 1; ctl.openMul = 1; ctl.glitch = undefined; }
    }
  }
  function startAttack(name, lead) {
    const cfg = cur.cfg, p = PATTERNS[name];
    altCount[name] = (altCount[name] || 0) + 1; api.alt = altCount[name] % 2 === 0;
    const a = { name, mode: 'tele', t: 0, s: {}, tele: Math.max(500, p.telegraph * cfg.tele) };
    p.setup(api, a.s); attacks.push(a);
    if (lead) { const [lx, ly] = a.s.look || [0, -1]; eye.gaze.look(lx, ly, a.tele + 150); }
    logLine(`[ WARN ] ${p.warn}`, 'vx-warn'); if (lead) sfx.play('warn');
  }
  function schedule(dt) {
    const cfg = cur.cfg;
    api.mul = cfg.speed; api.mods = cur.mods; api.density = cfg.density;
    if (!attacks.length) {
      if (!step) { step = scriptStep(cur.script, scriptI++); moveTo(step.at); }
      pauseT -= dt;
      const arrived = !motion.tp && Math.hypot(boss.x - motion.tx, boss.y - motion.ty) < 16;
      // Plafond : l’œil attend que l’écran se vide un peu avant d’attaquer (jamais de mur de balles inévitable).
      if (pauseT <= 0 && arrived && bullets.count() <= cfg.maxBullets) {
        if (step.do.some(n => PATTERNS[n].solo)) { cancelWave(boss.cx, boss.cy, 1400); walls.clear(); minis.each(m => hitMini(m, 99)); }   // quadrillage : seul à l’écran
        step.do.forEach((name, i) => { if (name !== 'minis' || minis.count() < 2) startAttack(name, i === 0); });
        step = null;
      }
      return;
    }
    for (const a of attacks) {
      const p = PATTERNS[a.name]; a.t += dt;
      if (a.mode === 'tele') { if (a.t >= a.tele) { a.mode = 'fire'; a.t = 0; } }
      else { p.spawn(a.t, api, a.s); if (a.t >= p.duration) a.mode = 'done'; }
    }
    attacks = attacks.filter(a => a.mode !== 'done');
    if (!attacks.length) pauseT = cfg.pause;
  }
  // Attitude de l’œil selon l’attaque en cours (annonce puis tir) : on reconnaît l’attaque à sa « tête ».
  function eyeFx(dt) {
    if (motion.tp) return;
    const lead = attacks[0], fx = lead ? (lead.mode === 'tele' ? PATTERNS[lead.name].eye.tele : PATTERNS[lead.name].eye.fire) || {} : {};
    const look = cur.look;
    ctl.openMul = approach(ctl.openMul ?? 1, fx.openMul ?? 1, 12, dt);
    ctl.pupil = fx.pupil ?? look.pupil ?? undefined;
    ctl.slit = Math.max(look.slit, fx.slit ?? 0) || undefined;
    ctl.spin = fx.spin ? fx.spin * (lead.s.spin || 1) : look.spin || undefined;
    ctl.glitch = fx.glitch ?? (look.glitch || undefined);
    // Réactions aux coups : plisse, pupille serrée sur un critique ; forme finale : l’œil brûle.
    squintT = Math.max(0, squintT - dt); critT = Math.max(0, critT - dt);
    if (squintT > 0) ctl.openMul *= 1 - 0.18 * Math.min(1, squintT / 140);
    if (critT > 0) ctl.pupil = 0.04;
    ctl.fire = look.fire ? look.fire / 1.3 * (fx.fire ?? (attacks.some(a => a.name === 'shards') ? 1.35 : 1)) * (0.92 + 0.08 * Math.sin(clock / 90)) : 0;
    ctl.rainbow = look.rainbow || 0;
    boss.jitter = reducedMotion ? 0 : fx.shake || 0;
    // Colère (premier élite, look.pulse) : il bat comme un cœur — double battement qui le gonfle et le fait trembler,
    // veines qui gonflent au même rythme, et un glitch bref de temps en temps.
    const pulse = look.pulse || 0, t = clock % 900, beat = pulse * (Math.exp(-t / 90) + 0.6 * (t > 220 ? Math.exp(-(t - 220) / 90) : 0));
    boss.grow = 1 + 0.05 * beat;
    if (pulse) {
      ctl.irr = look.irr * (0.75 + 0.25 * Math.min(1, beat));
      if (!reducedMotion) boss.jitter = Math.max(boss.jitter, 2.5 * beat);
      if (clock % 2600 < 140) ctl.glitch = Math.max(ctl.glitch || 0, 0.5);
    }
  }

  function hazards(dt) {
    const s = dt / 1000, hw = PLAYER.hitbox.w / 2, hh = PLAYER.hitbox.h / 2;
    if (clock < laser.until && Math.abs(player.y - laser.y) < (ATTACKS.laser.band + PLAYER.hitbox.h) / 2) hurt();
    // Laser balayant : distance du vaisseau au rayon issu de la pupille.
    if (clock < sweep.until) {
      const a = lerp(sweep.from, sweep.to, easeInOut((clock - sweep.at) / sweep.ms)), o = pupil();
      const dx = player.x - o.x, dy = player.y - o.y;
      if (dx * Math.cos(a) + dy * Math.sin(a) > 0 && Math.abs(dx * Math.sin(a) - dy * Math.cos(a)) < 7 + hh) hurt();
    }
    walls.each(w => {
      w.py = w.y; w.y += w.speed * s; w.t += dt;
      if (w.y > H + 20) { w.on = false; return; }
      if (Math.abs(player.y - w.y) < CH / 2 + hh && Math.abs(player.x - wallGap(w)) >= w.w / 2 - hw) hurt();
    });
    minis.each(m => {
      m.t += dt; m.flash = Math.max(0, m.flash - dt); m.fire -= dt; m.blink = Math.max(0, m.blink - dt); m.nextBlink -= dt;
      if (m.nextBlink <= 0) { m.blink = 160; m.nextBlink = 2600; }
      if (m.fire <= 0 && m.t > 300 && !gridLines.length) {
        m.fire = ATTACKS.minis.fireMs / api.mul;
        const a = Math.atan2(player.y - m.y, player.x - m.x), v = ATTACKS.minis.speed * api.mul;
        api.bullet(m.x, m.y + 6, Math.cos(a) * v, Math.sin(a) * v, GLYPHS.mini, 0, 3);
      }
    });
    const bh = PLAYER.hitbox;
    bullets.each(b => {
      const dx = Math.abs(b.x - player.x), dy = Math.abs(b.y - player.y);
      if (b.cancelAt) return;
      if (dx < bh.w / 2 + b.r && dy < bh.h / 2 + b.r) { b.on = false; hurt(); return; }
      // Frôlement : une balle qui passe tout près sans toucher rapporte des points (et des étincelles).
      if (!b.gz && dx < 16 && dy < 16 && player.shown >= 1) {
        b.gz = true; stats.score += 10; addSuper(SUPER.graze);
        spark((b.x + player.x) / 2, (b.y + player.y) / 2, (b.x - player.x) * 5, (b.y - player.y) * 5, 0, 260, '✦', COLORS.white, '✦+·');
        if (clock - grazeAt > 70) { grazeAt = clock; sfx.play('graze'); }
      }
    });
    // Quadrillage : chaque trait touche pendant sa courte fenêtre de tir.
    gridLines = gridLines.filter(l => l.until > clock);
    for (const l of gridLines) if (clock >= l.fireAt && (l.axis === 'h' ? Math.abs(player.y - l.pos) < (ATTACKS.grid.band + PLAYER.hitbox.h) / 2 : Math.abs(player.x - l.pos) < (ATTACKS.grid.band + PLAYER.hitbox.w) / 2)) hurt();
    updatePickups(dt);
  }
  const wallGap = w => w.base + w.amp * Math.sin(w.phase + Math.PI * 2 * w.t / w.period);
  // ——— Boucliers ———
  function dropShield(x, y) {
    pickups.spawn(p => Object.assign(p, { x: clamp(x, 30, W - 30), y, vy: SHIELDS.fall, hoverY: lerp(zoneTop + 30, fieldBottom - 60, 0.5), t: 0, hover: 0 }));
  }
  function updatePickups(dt) {
    const s = dt / 1000;
    nextPickup -= dt;
    if (nextPickup <= 0 && fighting() && !gridLines.length) { nextPickup = between(SHIELDS.everyMs); dropShield(W * (0.2 + 0.6 * ((scriptI * 0.37) % 1)), bounds.y1 + boss.scale * 0.6); }
    pickups.each(p => {
      p.t += dt;
      const dx = player.x - p.x, dy = player.y - p.y, d = Math.hypot(dx, dy);
      if (d < SHIELDS.magnet && player.shown >= 1) { p.x += dx / d * 420 * s; p.y += dy / d * 420 * s; }
      else if (p.y < p.hoverY) p.y += p.vy * s;
      else { p.hover += dt; p.y = p.hoverY + Math.sin(p.t / 260) * 4; }
      if (p.hover > SHIELDS.hoverMs) { p.on = false; burst(p.x, p.y, '·', SHIELDS.color, 60, 400, 0); return; }
      if (d < 22 && player.shown >= 1) {
        p.on = false;
        if (player.shield < SHIELDS.max) { player.shield++; logLine(`[ SHLD ] bouclier ${player.shield}/${SHIELDS.max}`); }
        else stats.score += 300;
        sfx.play('pickup');
        floats.spawn(f => Object.assign(f, { big: false, x: player.x, y: player.y - 30, life: 800, text: player.shield >= SHIELDS.max ? '+bouclier (max)' : '+bouclier', crit: false, color: SHIELDS.hi }));
        for (let i = 0; i < 14; i++) burst(player.x, player.y, i % 2 ? '◇' : '·', i % 2 ? SHIELDS.color : SHIELDS.hi, 160, 500, 0);
      }
    });
  }

  function fight(dt) {
    stats.ms += dt;
    movePlayer(dt);
    stats.comboT -= dt; if (stats.comboT <= 0) stats.combo = 0;
    if (logHits.n && clock - logHits.at > 600) {
      logLine(`[ HIT ] ${logHits.crit ? 'crit ' : ''}-${logHits.dmg}${logHits.n > 1 ? ` (x${logHits.n})` : ''}`);
      logHits = { n: 0, dmg: 0, crit: 0, at: clock };
    }
    roam(dt);
    // Regard : il suit le vaisseau, sauf pendant qu’il fixe la zone d’une attaque.
    if (!attacks.some(a => a.mode === 'tele')) eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -clamp((player.y - boss.cy) / (H * 0.55), 0.4, 1));
    schedule(dt);
    eyeFx(dt);
    // Élite et phases avancées : il cligne plus souvent (fenêtres d’invulnérabilité… et de punition).
    if (cur.cfg.blinkEvery && clock >= nextBlink) { eye.gaze.blink(); nextBlink = clock + between(cur.cfg.blinkEvery); }
    // Tension : dernière vie → battement de cœur sourd (synchro avec les bords), musique étouffée.
    if ((player.lives === 1) !== tense) { tense = player.lives === 1; sfx.tension(tense); }
    if (tense && clock >= beatAt) { beatAt = clock + 900; sfx.heartbeat(); }
    // Œil à moins de 10 % : la musique accélère, il pleure du rouge.
    const low = boss.hp <= boss.max * 0.1;
    if (low !== rage) { rage = low; sfx.tempo(rage ? 146 : cur.ultra ? 124 : 112); }
    if (rage && frameNo % 7 === 0) { const side = frameNo % 14 ? -1 : 1; spark(boss.cx + side * 0.85 * boss.scale, boss.cy + 0.08 * boss.scale, side * 6, 30, 260, 900, 'o', bossColor(false), 'o°·'); }
    updateSuper(dt);
    hazards(dt);
  }

  let frameNo = 0;
  function moveProjectiles(dt) {
    const s = dt / 1000; frameNo++;
    shots.each(o => {
      o.px = o.x; o.py = o.y; o.y += o.vy * s;
      if (o.y < -20) { o.on = false; return; }
      let used = false;
      minis.each(m => { if (!used && Math.abs(o.x - m.x) < 50 && Math.abs(o.y - m.y) < 26) { used = true; hitMini(m, BOSS.shotDamage); } });
      if (used) { o.on = false; return; }
      const px = (o.x - boss.cx) / boss.scale, py = (boss.cy - o.y) / boss.scale;
      if (Math.hypot(px / 1.02, (py - 0.08) / 0.56) < 1 && strike(o, px)) o.on = false;
    });
    missiles.each(m => {
      m.t += dt; m.px = m.x; m.py = m.y;
      const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy) || 1, v = Math.min(PLAYER.missile.speed, 260 + m.t * 1.6);
      m.vx = approach(m.vx, dx / d * v, 9, dt); m.vy = approach(m.vy, dy / d * v, 9, dt);
      m.x += m.vx * s; m.y += m.vy * s;
      spark(m.x, m.y + 6, 0, 20, 0, 300, '▒', COLORS.mid, '▒░:·');
      const px = (m.x - boss.cx) / boss.scale, py = (boss.cy - m.y) / boss.scale;
      let hit = d < 14 || m.t > 2600 || m.y < -10 || (!bossHidden() && Math.hypot(px / 1.02, (py - 0.08) / 0.56) < 0.9);
      minis.each(mi => { if (Math.abs(m.x - mi.x) < 50 && Math.abs(m.y - mi.y) < 26) hit = true; });
      if (hit) { m.on = false; explode(m.x, m.y); }
    });
    blasts.each(b => { b.t += dt; if (b.t > 520) b.on = false; });
    bullets.each(b => {
      if (b.cancelAt && clock >= b.cancelAt) { popBullet(b); return; }
      b.px = b.x; b.py = b.y;
      if (b.ch === GLYPHS.tear && (frameNo + b.r * 7) % 3 === 0) spark(b.x, b.y, 0, 0, 0, 280, 'o', bossColor(false), TRAIL);   // traînée des larmes
      b.vy += b.ay * s; b.x += b.vx * s; b.y += b.vy * s;
      if (b.y > H + 20 || b.x < -30 || b.x > W + 30 || b.y < -40) b.on = false;
    });
  }

  // ——— Séquences ———
  function intro(dt) {
    const T = introShort ? 1400 : INTRO_MS, h = home(), k = st;
    if (!introShort) {
      ctl.rain = k < 250 ? 1 : 0;                                     // la pluie s’arrête net…
      const fall = span(k, 250, 1050); ctl.drop = fall * fall * 1.4;   // … puis chaque colonne tombe d’un coup
      ctl.rainA = 1 - span(k, 850, 1100);
      ctl.openMul = lerp(1, 1.22, easeOut(span(k, 0, 500)));          // l’œil s’ouvre grand, pupille en fente
      ctl.slit = easeOut(span(k, 150, 700)); ctl.pupil = lerp(0.4, 0.05, span(k, 0, 500));
      const m = easeOut(span(k, 600, 1600));                          // il monte en rétrécissant
      vw.x = lerp(h.cx, boss.cx, m); vw.y = lerp(h.cy, boss.cy, m); vw.s = lerp(h.scale, boss.scale, m);
      if (crossed(st, dt, 650)) { logLine('[ WARN ] agent.eye: privilege escalation', 'vx-warn'); sfx.play('start'); }
    } else { ctl.rainA = 0; ctl.drop = 0; vw.x = boss.cx; vw.y = boss.cy; vw.s = boss.scale; }
    player.shown = span(k, T - (introShort ? 900 : 800), T - 100);
    if (st >= T && !waiting) {
      ctl.slit = undefined; ctl.pupil = undefined; ctl.openMul = 1;
      if (introShort) begin(); else waiting = true;   // premier combat : écran des commandes, on essaie le vaisseau
    }
    if (waiting) { movePlayer(dt); eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1); }
  }
  function begin() {
    if (state !== 'intro') return;
    waiting = false; go('fight'); applyLook(cur.look); sfx.drone(tier()); pauseT = 700;
  }
  // ——— Fin de phase : bonus, record de phase, déblocage de « ./boss », +1 vie pour un élite abattu ———
  function phaseClear(p) {
    if (!p) return;
    const bonus = phaseBonus({ n: p.n, ms: stats.ms - phaseAt.ms, hp: boss.max, taken: stats.taken - phaseAt.taken, elite: p.elite, ultra: p.ultra });
    stats.score += bonus.total; stats.phases = p.n;
    logLine(`[ OK ] phase ${p.n} terminée : +${bonus.total}${bonus.noHit ? ' (sans dégât)' : ''}`, 'vx-ok');
    floats.spawn(f => Object.assign(f, { color: COLORS.white, big: true, x: W / 2, y: H * 0.42, life: 1600, text: `PHASE ${p.n} ✓  +${bonus.total}${p.ultra ? '  RARE ×' + INFINITE.bonus.rareMul : ''}`, crit: true, pop: 1, still: false }));
    if (p.elite && player.lives < PLAYER.lives) { player.lives++; logLine('[ OK ] +1 vie', 'vx-ok'); }
    if (p.n >= INFINITE.unlockAt) unlock();
  }
  // ——— Transition entre deux phases ———
  // shift(dt) est appelé à chaque pas pendant la transition ; `shiftFrom` est l’œil qui vient de tomber, `nxt` le
  // suivant (tiré d’avance) ; enterPhase(nxt) fait le changement d’œil (couleurs, taille, PV) à swapAt.
  // CO-108 : l’arrivée dépend de nxt.entry — crack : l’œil se ferme, tremble, craque, se rouvre changé ; tear : l’ancien
  // se dissout, puis le mur de chiffres se déchire sur le nouveau ; left / right / top / bottom : le nouveau déboule à
  // toute vitesse depuis ce bord, dépasse un peu, et l’impact secoue l’écran. Après un élite : ralenti et explosion
  // (finale) d’abord ; après l’œil rare, feu d’artifice multicolore.
  const DASH = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const easeOutBack = k => { const c = 1.9; k = clamp(k) - 1; return 1 + (c + 1) * k ** 3 + c * k ** 2; };
  let shiftFrom = null, shiftLook = null, shiftKind = 'crack', arrive = null, roarLvl = 1;
  const shiftMs = () => shiftKind === 'roar' ? INFINITE.roarMs[roarLvl - 1] : shiftKind === 'tear' ? INFINITE.tearMs : INFINITE.shiftMs;
  function onShift(from) {
    shiftFrom = from; nxt ||= run.next();
    shiftKind = DASH[nxt.entry] || nxt.entry === 'tear' || nxt.entry === 'roar' ? nxt.entry : 'crack';
    roarLvl = nxt.n >= 3 ? 2 : 1;
    cancelWave(boss.cx, boss.cy, 1100); clearHazards(true);
    ctl.pupil = undefined; ctl.spin = undefined;
    sfx.drone(0);
    if (from.elite) eliteDown();
    else if (shiftKind === 'roar') logLine(`[ WARN ] ${from.name.toLowerCase()}.proc : ${roarLvl > 1 ? 'colère maximale' : 'il s’énerve'}`, 'vx-warn');
    else { sfx.play('rage'); logLine(`[ WARN ] ${from.name.toLowerCase()}.proc terminated — next process spawning`, 'vx-warn'); }
  }
  // CO-108 : transitions scriptées du premier cycle (vert → vert/rouge → rouge) — l’œil ne part pas : il se crispe,
  // rugit (son, onde de choc en anneaux autour de lui, écran qui tremble), et change de couleur sur place. La seconde
  // fois (vers l’élite), tout est plus fort et il devient vraiment rouge.
  function roar(dt) {
    const k = st, R = roarLvl, T = shiftMs(), cry = 450, swapAt = 1100, end = 1700 + 500 * R;
    if (k < cry) { ctl.open = lerp(1, 0.5, easeOut(span(k, 0, 320))); ctl.pupil = 0.04; boss.jitter = reducedMotion ? 0 : 3 * R * span(k, 0, cry); }
    else if (k < end) {
      ctl.open = lerp(1.4, 1.15, span(k, cry, end)) * (1 + 0.05 * Math.sin(clock / 30)); ctl.pupil = 0.04; ctl.slit = 1;
      ctl.glitch = k < 900 ? 0.4 * R : undefined;
      kick((0.45 + 0.4 * R) * (1 - span(k, end - 600, end)));
      boss.jitter = reducedMotion ? 0 : (6 + 6 * R) * (1 - span(k, end - 600, end));
    } else { ctl.open = undefined; ctl.pupil = undefined; ctl.glitch = undefined; boss.jitter = 0; }
    if (crossed(k, dt, cry)) {   // le rugissement
      sfx.play('rage'); sfx.play('massive'); if (R > 1) { sfx.play('crack'); sfx.play('lose'); }
      hitStop(50 * R); aberr(450 * R); rumble(450 * R, 1, 1);
      logLine(R > 1 ? '>> ASSEZ.' : '>> grrr…', 'vx-warn');
    }
    for (let i = 0; i < 1 + 2 * R; i++) if (crossed(k, dt, cry + i * 230)) shockwave(boss.cx, boss.cy);   // ondes autour de lui
    if (crossed(k, dt, swapAt)) {
      const x = boss.x, y = boss.y;
      enterPhase(nxt || run.next());
      boss.x = motion.tx = clamp(x, bounds.x0, bounds.x1); boss.y = motion.ty = clamp(y, bounds.y0, bounds.y1);
    }
    if (k >= swapAt) {   // la couleur monte
      const m = easeOut(span(k, swapAt, swapAt + 600 + 300 * R)), L = cur.look;
      ctl.red = (L.red || 0) * m; ctl.tint = L.tint * m; ctl.irr = Math.max(L.irr * m, 0.85 * (1 - span(k, end, T)));
      ctl.fire = L.fire * easeOut(span(k, swapAt + 300, swapAt + 1300));
    }
    if (st >= T) {
      ctl.open = undefined; ctl.pupil = undefined; ctl.glitch = undefined; boss.jitter = 0; applyLook(cur.look);
      go('fight'); sfx.drone(tier()); pauseT = 700;
    }
  }
  function shift(dt) {
    movePlayer(dt);
    if (!finaleDone) return;   // ralenti du coup fatal à l’élite
    if (shiftKind === 'roar') { roar(dt); return; }
    const k = st, T = shiftMs(), after = shiftFrom?.elite, kind = shiftKind, dash = DASH[kind], swapAt = 1150, e = k - swapAt;
    // Sortie de l’œil abattu.
    if (k < swapAt) {
      if (after) ctl.fade = 1 - span(k, 0, 600);
      else if (kind === 'crack') { ctl.open = 1 - easeOut(span(k, 0, 260)); boss.jitter = reducedMotion ? 0 : 8 * span(k, 150, 400); }
      else { ctl.open = 1 - easeOut(span(k, 0, 420)); ctl.fade = 1 - span(k, 350, 950); boss.jitter = reducedMotion ? 0 : 4 * span(k, 0, 300); }
      ctl.glitch = k > swapAt - 50 || (!after && kind !== 'crack' && k > 250) ? 0.8 : undefined;
    }
    if (crossed(st, dt, swapAt)) {
      enterPhase(nxt || run.next());
      arrive = { x: boss.x, y: boss.y, sx: boss.x, sy: boss.y };
      if (dash) {
        // Départ hors de l’écran, du côté annoncé.
        const r = boss.scale * 1.5;
        arrive.sx = dash[0] < 0 ? -r : dash[0] > 0 ? W + r : boss.x; arrive.sy = dash[1] < 0 ? -r : dash[1] > 0 ? H + r : boss.y;
        boss.x = arrive.sx; boss.y = arrive.sy; vw.px = vw.x = boss.x; vw.py = vw.y = boss.y;
        Object.assign(ctl, { fade: 1, open: 1.1, glitch: undefined }); boss.jitter = 0;
        sfx.play('teleport'); logLine(`[ WARN ] incoming process — ${({ left: 'gauche', right: 'droite', top: 'haut', bottom: 'bas' })[kind]}`, 'vx-warn');
      } else if (kind === 'tear') {
        Object.assign(ctl, { reveal: 0, fade: 1, open: 0, glitch: undefined }); boss.jitter = 0;
        sfx.play('warn'); aberr(400); logLine('[ ERR ] wall integrity compromised', 'vx-warn');
      } else {
        ctl.open = 0;
        kick(1); sfx.play('crack'); shockwave(boss.cx, boss.cy); hitStop(90);
        aberr(650);
      }
    }
    // Arrivée du nouvel œil.
    if (e >= 0) {
      if (dash) {
        const u = span(e, 0, 420);
        boss.x = lerp(arrive.sx, arrive.x, easeOutBack(u)); boss.y = lerp(arrive.sy, arrive.y, easeOutBack(u));
        ctl.open = e < 420 ? 1.1 : e < 1000 ? lerp(1.3, 1, span(e, 420, 1000)) : undefined;
        // Traînée : des traits de vitesse dans la couleur du nouvel œil.
        if (u < 1) for (let i = 0; i < 4; i++) {
          const o = (i - 1.5) * boss.scale * 0.35;
          spark(boss.x + (dash[1] ? o : 0) - dash[0] * boss.scale, boss.y + (dash[0] ? o * 0.6 : 0) - dash[1] * boss.scale * 0.6, -dash[0] * 120, -dash[1] * 120, 0, 320, dash[0] ? '═' : '║', i % 2 ? pal.hi : pal.c, dash[0] ? '═=-·' : '║|:·');
        }
        if (crossed(e, dt, 420)) { kick(1.3); hitStop(110); shockwave(boss.cx, boss.cy); sfx.play('crack'); aberr(500); rumble(260, 0.9, 0.6); }
        boss.jitter = reducedMotion || e < 420 ? 0 : 6 * (1 - span(e, 420, 1000));
      } else if (kind === 'tear') {
        ctl.reveal = easeInOut(span(e, 100, 1300));
        ctl.open = e < 800 ? 0 : easeOut(span(e, 800, 1300)) * 1.2;
        ctl.glitch = e < 300 || (e > 1000 && e < 1250) ? 0.8 : undefined;
        boss.jitter = reducedMotion ? 0 : 5 * span(e, 100, 600) * (1 - span(e, 1000, 1500));
        if (crossed(e, dt, 150)) { sfx.play('crack'); kick(0.8); }
        if (crossed(e, dt, 1100)) { shockwave(boss.cx, boss.cy); kick(1.2); hitStop(90); sfx.play('rage'); }
      } else {
        if (after) ctl.fade = easeOut(span(e, 0, 550));
        ctl.open = e < 400 ? easeOut(span(e, 0, 350)) * 1.15 : undefined;
        ctl.glitch = e < 350 ? 0.8 : undefined;
        boss.jitter = reducedMotion ? 0 : 3 * (1 - span(k, swapAt, T));
      }
    }
    if (st >= T) {
      if (arrive) { boss.x = motion.tx = arrive.x; boss.y = motion.ty = arrive.y; }
      ctl.open = undefined; ctl.glitch = undefined; ctl.fade = 1; ctl.reveal = undefined; boss.jitter = 0;
      go('fight'); sfx.drone(tier()); pauseT = 700;
    }
  }
  // Fausse mort : tout ressemble à une victoire… puis segfault, et l’œil revient en forme finale (phase cachée).
  function onRebirth() {
    const d = eye.drawn;
    ctl.gaze = d ? d.gaze.slice() : [0, -0.5]; eye.gaze.track(null);
    cancelWave(boss.cx, boss.cy, 1100); clearHazards(true); sfx.drone(0); sfx.play('win'); hpChip = 0; kick(1.2); hitStop(160);
    logLine(`[ OK ] process ${cur.name.toLowerCase()}.proc terminated (exit code 0)`, 'vx-ok');
  }
  function rebirth(dt) {
    const k = st, T = BOSS.rebirthMs;
    movePlayer(dt);
    if (k < 1600) {                                                    // comme une vraie victoire
      ctl.pupil = lerp(0.4, 1, easeOut(span(k, 0, 400))); ctl.fade = 1 - span(k, 400, 1600);
      ctl.tint = 1 - span(k, 300, 1400); ctl.irr = 0.85 * (1 - span(k, 300, 1400));
      ctl.rainA = 0.12 * (1 - span(k, 0, 600));
      if (k > 400) { const p = pupil(); for (let i = 0; i < 4; i++) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 0.4 * boss.scale; spark(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * 0.9, (Math.random() - 0.5) * 20, Math.random() * 30, 320, 1600, pick(RAMP), i % 3 ? COLORS.g : COLORS.hi); } }
    } else if (k < 3000) {                                             // calme trompeur : la pluie verte revient
      ctl.fade = 0; ctl.tint = 0; ctl.irr = 0; ctl.rain = 1; ctl.rainA = 0.5 * span(k, 1600, 2600);
      if (crossed(st, dt, 2100)) logLine('ggz@agent:~$ _');
      if (crossed(st, dt, 2650)) { logLine('[ ERR ] segfault in agent.eye — core dumped', 'vx-warn'); sfx.play('warn'); }
    } else {
      if (crossed(st, dt, 3000)) {                                    // il revient
        sfx.play('crack'); sfx.play('rage'); kick(1.3); logLine('>> ...pas encore.', 'vx-warn');
        aberr(900);
        enterPhase(nxt || run.next());
        boss.x = motion.tx = W / 2; boss.y = motion.ty = lerp(bounds.y0, bounds.y1, 0.25);
        vw.px = vw.x = boss.x; vw.py = vw.y = boss.y;
        ctl.gaze = undefined; ctl.rain = 0; ctl.rainA = 0; shockwave(boss.x, boss.y);
      }
      // Il revient déjà en feu : les flammes montent avec lui (pas de veines qui battent, glitch bref).
      ctl.fade = easeOut(span(k, 3000, 4200)); ctl.glitch = k < 3400 ? 1 - span(k, 3000, 3400) : undefined;
      ctl.irr = cur.look.irr; ctl.tint = cur.look.tint; ctl.tintColor = cur.look.rgb || undefined; ctl.fire = cur.look.fire * easeOut(span(k, 3000, 4000));
      boss.grow = lerp(0.3, 1, easeOut(span(k, 3000, 4400)));
      ctl.open = easeOut(span(k, 3300, 4400)) * 1.3; ctl.slit = 1; ctl.pupil = 0.05;
      ctl.rainA = cur.look.rainA * span(k, 3200, 4200); ctl.rain = cur.look.rain * span(k, 3600, 4800);
      boss.jitter = reducedMotion ? 0 : 6 * (1 - span(k, 3000, 4600));
      boss.hp = Math.round(boss.max * easeOut(span(k, 3600, 5200))); hpChip = boss.hp;
    }
    if (st >= T) {
      boss.hp = boss.max; hpChip = boss.hp; boss.grow = 1; boss.jitter = 0;
      ctl.open = undefined; ctl.glitch = undefined; ctl.pupil = undefined; applyLook(cur.look);
      go('fight'); sfx.drone(tier()); pauseT = 600; scriptI = 0; step = null; nextBlink = clock + 1500;
    }
  }
  // Fausse fin (CO-105 ; CO-108 : après les phases 2, 4, 8, 16…) — tout s’arrête, l’en-tête disparaît, le vaisseau
  // s’efface, un vrai écran de fin s’affiche (score, « merci d’avoir joué », retour au terminal dans 3… 2… 1…)… puis le
  // compte à rebours déraille, la pluie se fige, le mur de chiffres se redéchire et l’œil suivant arrive (+1 vie).
  let fakeEnd = null;
  function onAscend(from) {
    const d = eye.drawn;
    ctl.gaze = d ? d.gaze.slice() : [0, -0.5]; eye.gaze.track(null);
    cancelWave(boss.cx, boss.cy, 1100); clearHazards(true); sfx.drone(0); sfx.play('win'); hpChip = 0; kick(1.2); hitStop(160);
    fakeEnd = { n: from.n, score: stats.score, ms: stats.ms };
    if (from.elite) {   // l’élite explose d’abord, comme une vraie fin
      shockwave(boss.cx, boss.cy); rumble(500, 1, 1); sfx.play('massive');
      for (let r = 0; r < 3; r++) blast(boss.cx, boss.cy, i => [COLORS.white, pal.hi, pal.c][(i + r) % 3], 28, 260 + r * 160, 420 + r * 120);
    }
    logLine(`[ OK ] process ${from.name.toLowerCase()}.proc terminated (exit code 0)`, 'vx-ok');
    logLine('[ OK ] agent.eye : session terminée', 'vx-ok');
  }
  function ascend(dt) {
    const F = BOSS.fakeEndMs, k = st - F, T = BOSS.ascendMs;
    movePlayer(dt);
    if (st < F) {                                                      // fausse fin : l’œil s’éteint, « terminé »
      ctl.fade = 1 - span(st, 200, 1200); ctl.pupil = lerp(0.4, 1, easeOut(span(st, 0, 400)));
      ctl.rain = lerp(ctl.rain ?? 1, 0.4, 0.05); ctl.fire = 0; ctl.tint = (shiftLook?.tint || 0) * (1 - span(st, 0, 900));
      player.shown = 1 - span(st, 300, 900);
      if (crossed(st, dt, F - 500)) { sfx.play('warn'); aberr(300); }
      return;
    }
    if (crossed(st, dt, F)) {
      sfx.play('warn'); kick(0.6); aberr(400);
      logLine('[ ERR ] kernel panic: agent.eye refuse de mourir', 'vx-warn');
      enterPhase(nxt || run.next());
      Object.assign(ctl, { reveal: 0, fade: 1, tint: 0, irr: 0, fire: 0, rainbow: 0, pupil: undefined, gaze: undefined, slit: 1, open: undefined, openMul: 1 });
      boss.x = motion.tx = W / 2; boss.y = motion.ty = lerp(bounds.y0, bounds.y1, 0.25); motion.tp = null;
      vw.px = vw.x = boss.x; vw.py = vw.y = boss.y; vw.ps = vw.s = boss.scale;
      boss.hp = 0; hpChip = 0;
      if (player.lives < PLAYER.lives) {   // un cadeau, pour la route
        player.lives++;
        floats.spawn(f => Object.assign(f, { big: true, x: player.x, y: player.y - 40, life: 1400, text: '+1 vie', crit: false, color: COLORS.hi, pop: 1, still: false }));
      }
    }
    player.shown = span(k, 1800, 2600);
    ctl.rain = lerp(ctl.rain ?? 1, k < 900 ? 0 : cur.look.rain * span(k, 2600, 3600), 0.12);   // le temps se fige… puis repart
    ctl.rainA = k < 2600 ? 1 : lerp(1, cur.look.rainA, span(k, 2600, 3600));
    ctl.glitch = k < 500 ? 0.7 : k > 900 && k < 1300 ? 0.9 : undefined;
    ctl.reveal = easeInOut(span(k, 900, 2700));                    // la déchirure se rouvre
    ctl.tint = cur.look.tint * span(k, 1500, 3000); ctl.irr = cur.look.irr * span(k, 1500, 3000);
    ctl.fire = cur.look.fire * easeOut(span(k, 1500, 3000)); ctl.rainbow = (cur.look.rainbow || 0) * easeOut(span(k, 1500, 3200));
    ctl.open = easeOut(span(k, 1600, 2900)) * 1.3; ctl.slit = 1; ctl.pupil = 0.05;
    boss.jitter = reducedMotion ? 0 : 7 * span(k, 900, 1400) * (1 - span(k, 2700, 4200));
    boss.grow = lerp(0.55, 1, easeOut(span(k, 1200, 3400)));
    boss.hp = Math.round(boss.max * easeOut(span(k, 3000, 4800))); hpChip = boss.hp;
    eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1);
    if (crossed(k, dt, 900)) { sfx.play('crack'); logLine('>> tu as vraiment cru que c’était fini ?', 'vx-warn'); }
    if (crossed(k, dt, 1700)) { sfx.play('rage'); kick(1); aberr(700); }
    if (crossed(k, dt, 2700)) { shockwave(boss.cx, boss.cy); hitStop(90); kick(1.3); sfx.play('massive'); }
    if (k >= T) {
      boss.hp = hpChip = boss.max; boss.jitter = 0; boss.grow = 1; player.shown = 1; fakeEnd = null;
      ctl.open = undefined; ctl.glitch = undefined; ctl.pupil = undefined; applyLook(cur.look);
      go('fight'); sfx.drone(tier()); sfx.tempo(cur.ultra ? 124 : 112); pauseT = 700; scriptI = 0; step = null; nextBlink = clock + 1500;
    }
  }
  // L’écran de fin factice : comme un vrai, jusqu’au compte à rebours qui déraille.
  function drawFakeEnd() {
    if (state !== 'ascend' || !fakeEnd || st < 500 || st > BOSS.fakeEndMs + 700) return;
    const F = BOSS.fakeEndMs, broken = st > F - 500, k0 = 500;
    const count = broken ? ['0', '-1', 'ERR', '¿?'][Math.min(3, Math.floor((st - F + 500) / 160))] : String(Math.max(1, 3 - Math.floor((st - 1500) / 500)));
    const rows = [
      '┌─ agent.eye :: TERMINÉ ───────────┐',
      '│                                  │',
      '│   ▀█▀ █▀▀ █▀█ █▀▄▀█ █ █▄ █ █▀▀   │',
      '│    █  ██▄ █▀▄ █ ▀ █ █ █ ▀█ ██▄   │',
      '│                                  │',
      `│ phases         ${String(fakeEnd.n).padStart(17)} │`,
      `│ temps          ${mmss(fakeEnd.ms).padStart(17)} │`,
      `│ score          ${String(fakeEnd.score).padStart(6, '0').padStart(17)} │`,
      '│                                  │',
      '│ merci d’avoir joué ♥             │',
      `│ retour au terminal dans ${count.padEnd(9)}│`,
      '└──────────────────────────────────┘',
    ];
    const left = W / 2 - 18 * charW, y0 = H * 0.5 - rows.length * 8;
    const glitchOut = st > F ? span(st, F, F + 700) : 0;
    g.globalAlpha = 1 - glitchOut;
    g.fillStyle = 'rgba(0,0,0,.88)'; g.fillRect(left - 10, y0 - 14, 36 * charW + 20, rows.length * 16 + 12);
    rows.forEach((r, i) => {
      const dx = broken && !reducedMotion ? (Math.sin(clock / 23 + i * 1.7) > 0.6 ? 6 : 0) : 0;
      typed(r, left + dx, y0 + i * 16, span(st, k0 + i * 60, k0 + 260 + i * 60), i === 2 || i === 3 ? COLORS.white : i === 10 && broken ? COLORS.redHi : COLORS.hi, 'left');
    });
    g.globalAlpha = 1;
  }
  function clearHazards(keepBullets = false) {
    if (!keepBullets) bullets.clear();
    gridLines = []; beam = null; walls.clear(); missiles.clear(); pickups.clear(); laser.until = 0; sweep.until = 0; attacks = []; step = null;
    minis.each(m => { m.on = false; for (let i = 0; i < 10; i++) burst(m.x, m.y, '@%#*'[i % 4], pal.hi, 150, 600); });
    motion.tp = null; ctl.fade = 1; ctl.openMul = 1; ctl.glitch = undefined; ctl.spin = undefined; boss.jitter = 0;
  }
  // Élite abattu : ralenti ×0,2 pendant 1 s, zoom sur l’œil, silence total… puis explosion et son massif (finale),
  // et la transition reprend (shift).
  function eliteDown() {
    const d = eye.drawn;
    ctl.gaze = d ? d.gaze.slice() : [0, -0.5]; eye.gaze.track(null);
    ctl.slit = undefined; ctl.pupil = 0.04;
    sfx.silence(1000);
    slowmo = reducedMotion ? 0 : 1000; finaleDone = false;
    if (!reducedMotion) { root.style.setProperty('--zx', boss.cx + 'px'); root.style.setProperty('--zy', boss.cy + 'px'); root.classList.add('boss-zoom'); }
    else finale();
  }
  function finale() {
    if (finaleDone) return; finaleDone = true; st = 0;
    root.classList.remove('boss-zoom'); ctl.gaze = undefined;
    kick(1.4); aberr(600); hitStop(140); shockwave(boss.cx, boss.cy); rumble(600, 1, 1);
    sfx.play('massive'); sfx.play('win');
    for (let r = 0; r < 3; r++) blast(boss.cx, boss.cy, i => [COLORS.white, pal.hi, COLORS.g][(i + r) % 3], 28, 260 + r * 160, 420 + r * 120);
    // L’iris se désagrège : averse de chiffres depuis la pupille.
    const p = pupil();
    for (let i = 0; i < 60; i++) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 0.4 * boss.scale; spark(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * 0.9, (Math.random() - 0.5) * 60, Math.random() * 40, 320, 1800, pick('0123456789'), Math.random() < 0.3 ? COLORS.hi : COLORS.g); }
    Object.assign(ctl, { fire: 0, rain: 3.2, rainA: 1, drop: 0 });
    logLine(shiftFrom?.ultra ? '[ OK ] œil rare abattu ✦ score ×' + INFINITE.bonus.rareMul : '[ OK ] élite abattu — no core dump. really.', 'vx-ok');
    if (shiftFrom?.ultra) launchFireworks();
  }
  // Œil rare abattu : feu d’artifice multicolore sur tout l’écran.
  function launchFireworks() {
    for (let i = 0; i < 16; i++) fireworks.push({ at: clock + 150 + i * 150 + (i % 3) * 40, x: W * (0.12 + 0.76 * ((i * 0.618) % 1)), y: lerp(topH + 40, zoneTop + 40, (i * 0.382) % 1), hue: i });
  }
  function updateFireworks() {
    if (!fireworks.length) return;
    fireworks = fireworks.filter(f => {
      if (clock < f.at) return true;
      blast(f.x, f.y, i => RAINBOW[(i + f.hue) % RAINBOW.length], 22, 200 + (f.hue % 3) * 40, 520);
      for (let i = 0; i < 18; i++) burst(f.x, f.y, i % 3 ? '✦' : '*', RAINBOW[(i + f.hue * 2) % RAINBOW.length], 230, 1100, 90, '✦*+·');
      sfx.play(f.hue % 2 ? 'boom' : 'kill'); kick(0.3);
      return false;
    });
  }
  function onDefeat() {
    clearHazards(); sfx.drone(0); sfx.play('lose');
    stats.phases = cur.n;
    record = saveBest({ score: stats.score, phase: cur.n });
    if (record.record) logLine(`[ OK ] nouveau record : ${stats.score}`, 'vx-ok');
    for (let i = 0; i < 30; i++) burst(player.x, player.y, '/\\_|^█'[i % 6], COLORS.g, 220, 1200);
    logLine('>> tu croyais vraiment ?', 'vx-warn');
  }
  function defeat() {
    // Il te regarde fixement et sourit (la paupière basse remonte).
    vw.x = boss.x; vw.y = boss.y;
    ctl.gaze = [clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1]; ctl.pupil = 0.18;
    ctl.smile = easeOut(span(st, 200, 1100)); ctl.openMul = lerp(1, 0.85, ctl.smile);
    if (crossed(st, STEP, 700)) logLine('[ FAIL ] player.exe not responding', 'vx-warn');
    if (st >= 1800 && menu.hidden) showMenu('defeat');
  }
  let outroFrom = null;
  function outro() {
    if (st <= STEP) {
      outroFrom = { cx: vw.x, cy: vw.y, scale: vw.s, smile: ctl.smile || 0, tint: ctl.tint || 0, irr: ctl.irr || 0 };
      root.classList.remove('boss-on', 'boss-aberr', 'boss-zoom', 'boss-crt'); hud.remove(); log.remove(); top.remove(); pads.remove(); hideMenu();
      clearHazards(); shots.clear(); sfx.drone(0); waiting = false;
      ctl.gaze = undefined; ctl.pupil = undefined; ctl.slit = undefined; ctl.openMul = 1; ctl.drop = 0; ctl.rain = 1;
      ctl.fire = 0; ctl.red = 0; ctl.spin = undefined; ctl.glitch = undefined; ctl.rainbow = 0; ctl.reveal = undefined;
    }
    const h = home(), k = st / OUTRO_MS, m = easeOut(k);
    vw.x = lerp(outroFrom.cx, h.cx, m); vw.y = lerp(outroFrom.cy, h.cy, m); vw.s = lerp(outroFrom.scale, h.scale, m);
    ctl.fade = lerp(ctl.fade ?? 1, 1, 0.1); ctl.smile = outroFrom.smile * (1 - m);
    ctl.tint = outroFrom.tint * (1 - m); ctl.irr = outroFrom.irr * (1 - m);
    // Record battu : l’agent le commente (vexé) une fois revenu.
    if (record.record && st > 500 && !spoke) { spoke = true; try { speak(pick(RECORD_LINES)); } catch {} }
    ctl.rainA = span(k, 0.3, 1);
    if (k >= 1) exit();
  }

  function update(dt) {
    clock += dt; st += dt;
    measure();
    vw.px = vw.x; vw.py = vw.y; vw.ps = vw.s;
    frameBounds();
    boss.recoil *= 0.82;
    // Petit balancement permanent : l’œil ne reste jamais figé.
    const sway = state === 'outro' ? 0 : Math.sin(clock / 1400) * W * cur.cfg.move.sway;
    boss.cx = boss.x + boss.recoil * boss.recoilDir + sway; boss.cy = boss.y - boss.recoil * 0.6 + Math.sin(clock / 900) * 3;
    if (fighting() || state === 'shift' || state === 'rebirth' || state === 'ascend' || (state === 'intro' && waiting)) {
      const j = boss.jitter || 0;
      vw.x = boss.cx + (j ? Math.sin(clock * 0.9) * j : 0); vw.y = boss.cy + (j ? Math.cos(clock * 1.3) * j * 0.6 : 0); vw.s = boss.scale * (boss.grow ?? 1);
    }
    if (state === 'intro') intro(dt);
    else if (fighting()) fight(dt);
    else if (state === 'shift') shift(dt);
    else if (state === 'rebirth') rebirth(dt);
    else if (state === 'ascend') ascend(dt);
    else if (state === 'defeat') defeat(dt);
    else if (state === 'outro') { outro(); if (exited) return; }
    moveProjectiles(dt); updateFireworks();
    if (state !== 'outro') updateBonuses(dt); else bonuses.clear();
    const s = dt / 1000;
    parts.each(p => { p.life -= dt; if (p.life <= 0 || p.y > H + 20) { p.on = false; return; } p.px = p.x; p.py = p.y; p.vy += p.ay * s; p.x += p.vx * s; p.y += p.vy * s; });
    floats.each(f => { f.life -= dt; f.pop = Math.max(0, f.pop - dt / 160); if (!f.still || f !== agg.f || clock - agg.at > 600) f.y -= 30 * s; if (f.life <= 0) f.on = false; });
    flashes.each(f => { f.life -= dt; if (f.life <= 0) f.on = false; });
    impacts.each(o => { o.t += dt; if (o.t > 240) o.on = false; });
    barJolt *= Math.exp(-dt / 70); barFlash = Math.max(0, barFlash - dt);
    shake = Math.max(0, shake - dt / 350);
    hurtFlash = Math.max(0, hurtFlash - dt);
    flashT = Math.max(0, flashT - dt); ctl.flash = flashT > 0 ? 0.35 : 0;   // éclat discret de l’œil touché
    if (state !== 'rebirth') { if (clock - lastHitAt > 400) hpChip = Math.max(boss.hp, hpChip - boss.max * 0.6 * dt / 1000); else hpChip = Math.max(hpChip, boss.hp); }
  }

  // ——— Rendu (interpolé entre deux pas de logique) ———
  const ix = o => o.px + (o.x - o.px) * alpha, iy = o => o.py + (o.y - o.py) * alpha;
  function text(str, x, y, color, align = 'center') { g.textAlign = align; g.fillStyle = color; g.fillText(str, x, y); }
  // Texte qui s’écrit caractère par caractère, avec des glitchs pendant l’écriture seulement.
  // Panneaux en cadre (fin de partie, fausse fin, commandes) : un caractère par cellule de la grille, pour que les
  // bords restent alignés même quand un glyphe (★, ─, ♥…) vient d’une police de secours plus large ou plus étroite.
  function cells(str, x, y, color) {
    g.textAlign = 'center'; g.fillStyle = color;
    let i = 0; for (const ch of str) { if (ch !== ' ') g.fillText(ch, x + (i + 0.5) * charW, y); i++; }
  }
  function typed(str, x, y, k, color, align = 'center') {
    const draw = (t) => align === 'left' ? cells(t, x, y, color) : text(t, x, y, color, align);
    if (k >= 1) { draw(str); return; }
    const chars = [...str], n = Math.floor(chars.length * clamp(k)); let out = '';
    for (let i = 0; i < chars.length; i++) out += i < n ? chars[i] : i < n + 3 && k > 0 ? NOISE[(i * 7 + Math.floor(clock / 50)) % NOISE.length] : ' ';
    draw(out);
  }
  function drawShip(x, y, lean, color, alpha = 1, thrust = true) {
    g.save(); g.globalAlpha = alpha; g.translate(x, y); g.rotate(lean * 0.22);
    // Squash & stretch : étiré dans le sens du mouvement, écrasé au changement de direction.
    const sq = (player.squash || 0) / 110, vy = clamp(Math.abs(player.vy) / PLAYER.speed), vx = clamp(Math.abs(player.vx) / PLAYER.speed);
    g.scale((1 - 0.14 * Math.abs(lean)) * (1 + 0.08 * vx - 0.04 * vy) * (1 + 0.22 * sq), (1 + 0.1 * vy - 0.03 * vx) * (1 - 0.2 * sq));
    const k = player.shown;
    (SHIPS[vis.ship] || SHIP).forEach((row, i) => {
      const r = clamp(k * 3 - i);
      if (r <= 0) return;
      const shown = r >= 1 ? row : [...row].map((c, j) => ((j * 0.37 + i * 0.2) % 1 < r ? c : '01'[(j + Math.floor(clock / 60)) % 2])).join('');
      text(shown, 0, (i - 1) * CH, color || (i === 1 ? COLORS.hi : COLORS.g));
    });
    if (thrust && k >= 1) {
      const up = clamp(-player.vy / PLAYER.speed, -1, 1), f = Math.floor(clock / 70) % 3;
      text(up > 0.3 ? '‖║‖'[f] : up < -0.3 ? '·' : "'\"`"[f], 0, CH * 2 - 2, up > 0.3 ? COLORS.white : COLORS.hi);
      if (up > 0.3) text(f ? '¦' : ':', 0, CH * 3 - 4, COLORS.mid);
    }
    g.restore();
  }
  // Mini-œil : 15×7 caractères, rendu comme le grand (sclère ombrée, iris en anneaux, pupille noire qui suit le vaisseau).
  const MINI_RAMP = '.:-=+', IRIS_RAMP = '@%#*';
  function drawMini(m) {
    const appear = clamp(m.t / 300), cols = 15, rows = 7, rh = 8, hx = 52, hy = 26;
    const blink = m.blink > 0 ? Math.sin(Math.PI * m.blink / 160) : 0, open = appear * (1 - blink);
    const gx = clamp((player.x - m.x) / 320, -1, 1), gy = clamp((player.y - m.y) / 320, -1, 1), charging = m.fire < 350 && m.t > 300;
    const pr = charging ? 3 : 7;
    for (let j = 0; j < rows; j++) {
      const v = (j - (rows - 1) / 2) / ((rows - 1) / 2);
      for (let i = 0; i < cols; i++) {
        const u = (i - (cols - 1) / 2) / ((cols - 1) / 2), half = Math.pow(Math.max(0, 1 - u * u), 0.8) * open;
        const x = m.x + (i - (cols - 1) / 2) * charW, y = m.y + (j - (rows - 1) / 2) * rh;
        if (Math.abs(v) > half + 0.001) { if (Math.abs(v) - half < 0.55 && Math.abs(u) < 0.92) text(v < 0 ? '_' : '-', x, y, pal.dim); continue; }
        const px = (u - gx * 0.32) * hx, py = (v - gy * 0.35) * hy, r = Math.hypot(px, py);
        if (r < pr) continue;
        if (r < 17) text(IRIS_RAMP[Math.min(3, Math.floor((r - pr) / (17 - pr) * 4))], x, y, m.flash > 0 || charging ? COLORS.white : pal.hi);
        else text(MINI_RAMP[Math.min(4, Math.floor((1 - Math.abs(u)) * 5 * (1 - 0.4 * Math.abs(v))))], x, y, m.flash > 0 ? COLORS.white : pal.c);
      }
    }
    const hp = Math.max(0, m.hp) / ATTACKS.minis.hp;
    text('▬'.repeat(Math.ceil(hp * 5)).padEnd(5, '·'), m.x, m.y + 34, pal.dim);
  }
  function controlsPanel(cy, title = 'commandes') {
    const rows = coarse ? CONTROLS_TOUCH : CONTROLS, inner = Math.max(...rows.map(([, v]) => v.length)) + 14, w = inner + 2;
    const lines = [`┌─ ${title} ${'─'.repeat(inner - title.length - 3)}┐`, ...rows.map(([k, v]) => `│ ${k.padEnd(12)} ${v.padEnd(inner - 14)}│`), `└${'─'.repeat(inner)}┘`];
    const left = W / 2 - (w * charW) / 2;
    g.fillStyle = 'rgba(0,0,0,.82)'; g.fillRect(left - 8, cy - 12, w * charW + 16, lines.length * 16 + 8);
    lines.forEach((l, i) => cells(l, left, cy + i * 16, i === 0 || i === lines.length - 1 ? COLORS.mid : COLORS.hi));
    return cy + lines.length * 16;
  }
  // En-tête (DOM) : écrit seulement ce qui change. Vies + bouclier + super à gauche, vie de l’œil au centre
  // (barre à deux couches : la partie perdue reste blanche 400 ms puis se vide), score / combo / temps à droite.
  const shown = {};
  const put = (k, v, fn) => { if (shown[k] !== v) { shown[k] = v; fn(v); } };
  function drawTop() {
    const on = state !== 'outro' && state !== 'idle';
    put('on', on, v => { T.boss.hidden = !v; T.me.hidden = !v; });
    // Fausse fin : plus d’en-tête ni de bandeau, comme une vraie fin de partie.
    put('fakeEnd', state === 'ascend' && st < BOSS.fakeEndMs + 1500, v => { top.style.visibility = hud.style.visibility = v ? 'hidden' : ''; });
    if (!on) return;
    const k = state === 'intro' ? span(st, introShort ? 0 : 1600, introShort ? 400 : 2200) : state === 'shift' && finaleDone ? span(st, 1150, shiftMs()) : 1;
    const finalBar = boss.final && (state !== 'rebirth' || st >= 3000);
    const kk = finalBar && state === 'rebirth' ? span(st, 3000, 3800) : k;
    put('name', bossLabel(cur, narrow()), v => { T.name.textContent = v; });
    put('color', pal.c, v => T.boss.style.setProperty('--bt-c', v));
    const ultraBar = !!cur.ultra && (state !== 'ascend' || st >= BOSS.fakeEndMs + 900);
    put('final', finalBar && !ultraBar, v => T.boss.classList.toggle('is-final', v));
    put('ultra', ultraBar, v => T.boss.classList.toggle('is-ultra', v));
    put('flash', barFlash > 0, v => T.boss.classList.toggle('is-flash', v));
    put('hp', (kk * boss.hp / boss.max).toFixed(3), v => { T.hp.style.transform = `scaleX(${v})`; });
    put('lag', (kk * Math.max(boss.hp, hpChip) / boss.max).toFixed(3), v => { T.lag.style.transform = `scaleX(${v})`; });
    put('jolt', reducedMotion ? 0 : Math.round(Math.sin(clock * 1.3) * barJolt), v => { T.bar.style.translate = v ? `${v}px 0` : ''; });   // la barre tressaute à chaque coup
    put('ticks', boss.max, v => { T.ticks.innerHTML = Array.from({ length: Math.max(0, Math.round(v / 100) - 1) }, (_, i) => `<i style="left:${(100 * (i + 1) * 100 / v).toFixed(2)}%"></i>`).join(''); });
    put('num', `${Math.max(0, Math.ceil(boss.hp * kk))} / ${boss.max}`, v => { T.num.textContent = v; });
    const lastLife = player.lives === 1 && fighting();
    put('lives', player.lives, v => { T.hearts.forEach((h, i) => h.classList.toggle('is-empty', i >= v)); T.lives.textContent = `${Math.max(0, v)}/${PLAYER.lives}`; });
    put('last', lastLife, v => T.me.classList.toggle('is-last', v));
    put('shield', player.shield, v => { T.shield.hidden = !v; });
    const sup = fighting() || state === 'shift' || state === 'ascend', ready = superG >= SUPER.max;
    put('super', sup, v => { T.superBox.hidden = !v; });
    put('superF', (superG / SUPER.max).toFixed(2), v => { T.superFill.style.transform = `scaleX(${v})`; });
    put('ready', ready, v => { T.superBox.classList.toggle('is-ready', v); T.superKey.textContent = v ? (coarse ? '★' : '[E]') : ''; });
  }
  // Repères d’une attaque annoncée : on voit où ça va tomber avant que ça tombe.
  function drawTelegraph(a) {
    const s = a.s, k = clamp(a.t / a.tele), p = pupil(), sc = boss.scale, col = bossColor(), dim = bossColor(false);
    const blink = Math.floor(clock / ATTACKS.laser.warnBlink) % 2 === 0;
    // Caractères qui convergent vers la pupille (charge).
    for (let i = 0; i < 10; i++) {
      const an = i / 10 * Math.PI * 2 + clock / 300, r = (1 - k) * 0.7 * sc + 6;
      text(CHARGE[i % CHARGE.length], p.x + Math.cos(an) * r, p.y + Math.sin(an) * r * 0.6, i % 2 ? col : dim);
    }
    g.globalAlpha = 0.25 + 0.45 * k;
    if (s.lanes) for (const x of s.lanes) { for (let y = s.y0 + 14; y < fieldBottom; y += 18) text('┆', x, y, dim); text('▼', x, s.y0 + 2, col); }
    if (s.paths) { g.globalAlpha = 0.5 + 0.4 * k; for (const pts of s.paths) for (let i = 1; i < pts.length; i += 2) text(i % 4 === 1 ? '•' : '·', pts[i][0], pts[i][1], col); g.globalAlpha = 0.25 + 0.45 * k; }
    if (s.spots) for (const [x, y] of s.spots) { const r = 24 + 6 * Math.sin(clock / 120); text('(', x - r, y, col); text(')', x + r, y, col); text('◦', x, y, col); }
    if (s.arc) {
      const R = Math.min(W, H) * 0.32, [a0, a1] = s.arc, n = 18;
      for (let i = 0; i <= n; i++) { const an = lerp(a0, a1, i / n); text(i === n ? '◆' : '·', p.x + Math.cos(an) * R, p.y + Math.sin(an) * R, i === n ? col : dim); }
      for (let d = 30; d < Math.max(W, H); d += 14) text('·', p.x + Math.cos(a0) * d, p.y + Math.sin(a0) * d, col);
    }
    if (a.name === 'spiral') {
      const arms = s.arms || 3;
      for (let j = 0; j < arms; j++) { const an = Math.PI / 2 + j * Math.PI * 2 / arms + s.dir * clock * 0.004; for (let d = 0.6 * sc; d < 0.6 * sc + 90; d += 14) text('·', p.x + Math.cos(an) * d, p.y + Math.sin(an) * d, col); }
    }
    g.globalAlpha = 1;
    if (s.line != null && blink) {
      g.globalAlpha = 0.8;
      if (a.name === 'wall') {
        // Aperçu du mur : la ligne, la brèche entre crochets, et le sens où elle va glisser.
        const gx = s.gap.x, half = s.gap.w / 2;
        text('= '.repeat(Math.ceil(W / (charW * 2))), 0, s.line, dim, 'left');
        g.fillStyle = '#000'; g.fillRect(gx - half, s.line - 7, half * 2, 14);
        text('[', gx - half, s.line, COLORS.white); text(']', gx + half, s.line, COLORS.white); text(s.gap.dir > 0 ? '→' : '←', gx, s.line, COLORS.white);
      } else {
        text('- '.repeat(Math.ceil(W / (charW * 2))), 0, s.line, col, 'left');
        text('▶', 6, s.line, COLORS.white, 'left'); text('◀', W - 6, s.line, COLORS.white, 'right');
      }
      g.globalAlpha = 1;
    }
    if (s.marks) for (const m of s.marks) text(m.ch, m.x, m.y, col);
    // CO-108 : rayons (directions des tirs), rangées traversées depuis un bord, colonnes visées.
    g.globalAlpha = 0.35 + 0.5 * k;
    if (s.rays) for (const [x, y, an, len] of s.rays) for (let d = 16; d <= len; d += 12) text(d + 12 > len ? '•' : '·', x + Math.cos(an) * d, y + Math.sin(an) * d, d + 12 > len ? col : dim);
    if (s.rows && blink) for (const r of s.rows) {
      text('- '.repeat(Math.ceil(W / (charW * 2))), 0, r.y, dim, 'left');
      if (r.dir >= 0) text('▶', 6, r.y, COLORS.white, 'left');
      if (r.dir <= 0) text('◀', W - 6, r.y, COLORS.white, 'right');
    }
    if (s.cols) for (const x of s.cols) { text('▼', x, bounds.y1 + 10, col); if (blink) for (let y = bounds.y1 + 28; y < fieldBottom; y += 18) text('┆', x, y, dim); }
    g.globalAlpha = 1;
  }
  // Sprites des balles ennemies (pré-rendus une fois par glyphe et couleur ; refaits si la densité de pixels change).
  const sprites = new Map();
  let spriteDpr = 0;
  let spriteRev = 0;
  const bulletPx = n => Math.round(n * vis.bulletSize * 2) / 2;   // taille des balles (mode édition, visuel seul)
  const spritesFresh = () => { if (spriteDpr !== dpr || spriteRev !== lookRev) { sprites.clear(); spriteDpr = dpr; spriteRev = lookRev; } };
  function glyphSprite(ch, color, size) {
    spritesFresh();
    const key = ch + color + size;
    let sp = sprites.get(key);
    if (sp) return sp;
    const R = Math.ceil(size * 0.95 + 4 * Math.max(0, vis.glow - 1)), c = document.createElement('canvas');
    c.width = c.height = Math.ceil(R * 2 * dpr);
    const x = c.getContext('2d'); x.scale(dpr, dpr);
    x.font = `bold ${size}px ${MONO}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    x.lineWidth = 4; x.strokeStyle = '#000'; x.strokeText(ch, R, R + 1);
    x.shadowColor = color; x.shadowBlur = 7 * vis.glow; x.fillStyle = color; x.fillText(ch, R, R + 1);
    x.shadowBlur = 0; x.globalAlpha = vis.core; x.fillStyle = '#fff'; x.fillText(ch, R, R + 1);   // cœur plus clair : toujours plus lumineux que le décor
    sp = { c, R }; sprites.set(key, sp); return sp;
  }
  function haloSprite() {
    spritesFresh();
    let sp = sprites.get('halo');
    if (sp) return sp;
    const R = 22, c = document.createElement('canvas');
    c.width = c.height = Math.ceil(R * 2 * dpr);
    const x = c.getContext('2d'); x.scale(dpr, dpr);
    const grd = x.createRadialGradient(R, R, 0, R, R, R);
    grd.addColorStop(0, `rgba(0,0,0,${Math.min(1, 0.75 * vis.shade)})`); grd.addColorStop(0.35, `rgba(0,0,0,${Math.min(1, 0.5 * vis.shade)})`); grd.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = grd; x.fillRect(0, 0, R * 2, R * 2);
    sp = { c, R }; sprites.set('halo', sp); return sp;
  }
  // Effet CRT (sauf mouvement réduit) : réglé dans le mode édition (applyVis).
  function render() {
    // Secousse douce (bruit continu, pas de saut aléatoire d’une image à l’autre).
    const amp = reducedMotion ? 0 : 5 * shake * vis.shake;
    const sx = amp * (Math.sin(clock * 0.071) + 0.6 * Math.sin(clock * 0.193 + 1)) / 1.6, sy = amp * (Math.cos(clock * 0.083) + 0.6 * Math.sin(clock * 0.151 + 2)) / 1.6;
    if (crt && vis.persist > 0) {
      // Rémanence du phosphore : l’image précédente s’estompe (~100 ms par défaut) au lieu d’être effacée.
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out';
      g.fillStyle = `rgba(0,0,0,${(1 - vis.persist).toFixed(3)})`; g.fillRect(0, 0, canvas.width, canvas.height); g.globalCompositeOperation = 'source-over';
      g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr);
    } else { g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr); g.clearRect(-20, -20, W + 40, H + 40); }
    g.font = FONT; g.textBaseline = 'middle';
    // L’œil suit la position interpolée (il est dessiné par son propre composant).
    ctl.cx = lerp(vw.px, vw.x, alpha); ctl.cy = lerp(vw.py, vw.y, alpha); ctl.scale = lerp(vw.ps, vw.s, alpha);
    const fight = fighting();
    drawTop();
    // Quadrillage : traits annoncés en pointillés qui clignotent, puis rayon plein le temps du tir.
    for (const l of gridLines) {
      const live = clock >= l.fireAt, blinkOn = Math.floor(clock / 90) % 2 === 0;
      if (!live && !blinkOn) continue;
      g.globalAlpha = live ? 1 : 0.45 + 0.4 * clamp(1 - (l.fireAt - clock) / ATTACKS.grid.telegraph);
      if (live) { g.shadowColor = pal.c; g.shadowBlur = 12 * vis.glow; }
      if (l.axis === 'h') text((live ? '═' : '- ').repeat(Math.ceil(W / charW / (live ? 1 : 2)) + 1), 0, l.pos, live ? (Math.floor(clock / 40) % 3 ? pal.hi : COLORS.white) : pal.c, 'left');
      else for (let y = bounds.y1 + 20; y < fieldBottom + 6; y += live ? CH : CH * 1.6) text(live ? '║' : '¦', l.pos, y, live ? (Math.floor(clock / 40) % 3 ? pal.hi : COLORS.white) : pal.c);
      g.shadowBlur = 0; g.globalAlpha = 1;
    }
    // Onde de choc (changement de phase, retour d’un élite, mort) : anneau qui s’élargit, en plus de la
    // déformation de la grille faite par le shader de l’œil.
    shocks = shocks.filter(sh => clock - sh.at < 1200);
    for (const shock of shocks) {
      const k = (clock - shock.at) / 1200, r = k * 900, n = Math.max(24, Math.floor(r / 9));
      g.globalAlpha = 0.6 * (1 - k);
      for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; text(k < 0.3 ? '▓' : k < 0.6 ? '▒' : '░', shock.x + Math.cos(a) * r, shock.y + Math.sin(a) * r, pal.hi); }
      g.globalAlpha = 1;
    }
    // Téléportation : repère d’arrivée qui clignote.
    if (motion.tp && motion.tp.mode !== 'out' && Math.floor(clock / 70) % 2) {
      const r = boss.scale; text('[', motion.tp.x - r, motion.tp.y, pal.hi); text(']', motion.tp.x + r, motion.tp.y, pal.hi); text('+', motion.tp.x, motion.tp.y, bossColor());
    }
    if (fight) for (const a of attacks) if (a.mode === 'tele') drawTelegraph(a);
    // Laser horizontal, laser balayant
    g.shadowColor = pal.c;
    if (clock < laser.until) {
      const k = (clock - laser.at) / ATTACKS.laser.duration;
      g.shadowBlur = 14 * vis.glow;
      text('═'.repeat(Math.ceil(W / charW) + 2), W / 2, laser.y, k < 0.15 || Math.floor(clock / 40) % 3 === 0 ? COLORS.white : bossColor());
      g.shadowBlur = 0;
    }
    if (clock < sweep.until) {
      const a = lerp(sweep.from, sweep.to, easeInOut((clock - sweep.at) / sweep.ms)), o = pupil();
      g.shadowBlur = 10 * vis.glow;
      for (let d = 20, i = 0; d < W + H; d += 8, i++) text((i + Math.floor(clock / 50)) % 9 ? '█' : '▓', o.x + Math.cos(a) * d, o.y + Math.sin(a) * d, (i + Math.floor(clock / 60)) % 4 ? bossColor() : COLORS.white);
      g.shadowBlur = 0;
    }
    minis.each(drawMini);
    // Murs de code
    walls.each(w => {
      let line = ''; const cols = Math.ceil(W / charW), tick = Math.floor(clock / 90), gx = wallGap(w), y = iy(w);
      for (let i = 0; i < cols; i++) line += Math.abs((i + 0.5) * charW - gx) < w.w / 2 ? ' ' : '█▓#0'[(i * 7 + tick) % 4];
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, y - 11, gx - w.w / 2, 22); g.fillRect(gx + w.w / 2, y - 11, W, 22);
      g.shadowColor = bossColor(false); g.shadowBlur = 6 * vis.glow; text(line, 0, y, bossColor(), 'left'); g.shadowBlur = 0;
      text('[', gx - w.w / 2, y, COLORS.white); text(']', gx + w.w / 2, y, COLORS.white);
    });
    // Balles ennemies : d’abord un halo sombre (~3 caractères) qui atténue la pluie autour, puis le glyphe dense,
    // couleur pleine de la phase, lueur et contour noir — sprites pré-rendus, donc rapides. Floues pendant la pause.
    if (paused && !reducedMotion) g.filter = 'blur(2px)';
    const halo = haloSprite(), bcol = bossColor(false), bcol2 = pal2.c, hr = halo.R * Math.max(1, vis.bulletSize);
    if (vis.shade > 0) bullets.each(b => { g.drawImage(halo.c, ix(b) - hr, iy(b) - hr, hr * 2, hr * 2); });
    bullets.each(b => { const sp = glyphSprite(b.ch, b.c2 ? bcol2 : bcol, bulletPx(b.ch === GLYPHS.tear ? 19 : 15)); g.drawImage(sp.c, ix(b) - sp.R, iy(b) - sp.R, sp.R * 2, sp.R * 2); });
    g.filter = 'none';
    // Boucliers à ramasser : losange bleu lumineux, halo qui pulse, clignote avant de disparaître.
    pickups.each(p => {
      if (p.hover > SHIELDS.hoverMs - 1500 && Math.floor(clock / 90) % 2) return;
      const pulse = 0.5 + 0.5 * Math.sin(clock / 160);
      g.shadowColor = SHIELDS.color; g.shadowBlur = 14 * vis.glow;
      g.font = `bold 22px ${MONO}`; text('◆', p.x, p.y, SHIELDS.hi);
      g.font = FONT; g.shadowBlur = 0; g.globalAlpha = 0.5 + 0.4 * pulse;
      for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + clock / 500; text('·', p.x + Math.cos(a) * (16 + 3 * pulse), p.y + Math.sin(a) * (16 + 3 * pulse), SHIELDS.color); }
      g.globalAlpha = 1; text('S', p.x, p.y + 1, '#002233');
    });
    // Bonus (balles annulées) : losanges verts aspirés vers le vaisseau.
    bonuses.each(o => { const sp = glyphSprite('◆', BONUS.color, 13); g.drawImage(sp.c, ix(o) - sp.R, iy(o) - sp.R, sp.R * 2, sp.R * 2); });
    // Super : gros rayon du vaisseau vers la pupille.
    if (beam) {
      const p = pupil(), x0 = ix(player), y0 = iy(player) - CH * 1.6, k = (clock - beam.at) / SUPER.beamMs, n = Math.max(1, Math.floor((y0 - p.y) / 9));
      g.shadowColor = COLORS.g; g.shadowBlur = 16 * vis.glow; g.font = `bold 16px ${MONO}`;
      for (let i = 0; i <= n; i++) {
        const t = i / n, x = lerp(x0, p.x, t), y = lerp(y0, p.y, t), w = (1 - k * 0.6) * (1 + 0.3 * Math.sin(clock / 30 + i));
        text('█', x, y, (i + Math.floor(clock / 40)) % 3 ? COLORS.g : COLORS.white);
        if (w > 0.8) { text('▓', x - 9, y, COLORS.mid); text('▓', x + 9, y, COLORS.mid); }
      }
      g.font = FONT; g.shadowBlur = 0;
    }
    const shotCh = SHOT_GLYPHS[vis.shot] || '|', rainbowShots = vis.shotColor === 'arc-en-ciel';
    g.fillStyle = SHOT_COLORS[vis.shotColor] || COLORS.hi; shots.each(s => { if (rainbowShots) g.fillStyle = RAINBOW[Math.floor(s.y / 24) % RAINBOW.length]; g.fillText(shotCh, ix(s), iy(s)); });
    missiles.each(m => { g.save(); g.translate(ix(m), iy(m)); g.rotate(Math.atan2(m.vy, m.vx) + Math.PI / 2); text('▲', 0, 0, COLORS.white); g.restore(); });
    // Explosion du missile : flash blanc, puis trois anneaux multicolores qui tournent en s’élargissant.
    blasts.each(b => {
      const k = b.t / 520, R = PLAYER.missile.radius;
      if (b.t < 70) { g.globalAlpha = 1 - b.t / 70; g.fillStyle = '#fff'; g.beginPath(); g.arc(b.x, b.y, R * 0.55, 0, Math.PI * 2); g.fill(); }
      g.font = `bold 16px ${MONO}`;
      for (let ring = 0; ring < 3; ring++) {
        const kr = clamp(k * 1.5 - ring * 0.18), r = R * easeOut(kr) * (1 - ring * 0.22), n = 14 + ring * 4;
        if (kr <= 0) continue;
        g.globalAlpha = 1 - kr;
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2 + b.t / (300 + ring * 120) * (ring % 2 ? -1 : 1);
          text(EXPLODE[Math.min(4, Math.floor(kr * 5))], b.x + Math.cos(a) * r, b.y + Math.sin(a) * r * 0.8, RAINBOW[(i + ring * 2 + b.hue + Math.floor(b.t / 50)) % RAINBOW.length]);
        }
      }
      g.font = FONT; g.globalAlpha = 1;
    });
    parts.each(p => {
      const ch = p.ramp ? p.ramp[Math.min(p.ramp.length - 1, Math.floor((1 - p.life / p.max) * p.ramp.length))] : p.ch;
      g.globalAlpha = p.ramp ? clamp(0.35 + p.life / p.max) : clamp(p.life / p.max * 1.5); g.fillStyle = p.color; g.fillText(ch, ix(p), iy(p));
    });
    g.globalAlpha = 1;
    flashes.each(f => text(f.ch, f.x, f.y, COLORS.white));
    impacts.each(o => {
      const k = o.t / (o.kind === 'crit' ? 240 : 140);
      if (k >= 1) return;
      g.globalAlpha = 1 - k;
      if (o.kind === 'hit') {
        g.font = `bold ${Math.round(17 - 6 * k)}px ${MONO}`; text('✱', o.x, o.y, k < 0.3 ? COLORS.white : bossColor());
        if (o.t < 70) { g.font = FONT; text('═', o.x - 8, o.y + 3, COLORS.white); text('═', o.x + 8, o.y + 3, COLORS.white); }   // le tir s’écrase
      } else if (o.kind === 'crit') {
        g.shadowColor = GOLD; g.shadowBlur = 12 * vis.glow;
        g.font = `bold ${Math.round(22 - 8 * k)}px ${MONO}`; text('✹', o.x, o.y, k < 0.25 ? COLORS.white : GOLD);
        g.font = `bold 10px ${MONO}`;
        const r = 6 + 26 * easeOut(k);
        for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + k; text('◆', o.x + Math.cos(a) * r, o.y + Math.sin(a) * r * 0.8, GOLD); }
        g.shadowBlur = 0;
      } else if (o.kind === 'tink') { g.font = FONT; text('╳', o.x, o.y, COLORS.hi); }
      else { g.font = FONT; text('▬', o.x, o.y, COLORS.mid); }
      g.font = FONT; g.globalAlpha = 1;
    });
    floats.each(f => {
      g.globalAlpha = clamp(f.life / 400);
      const size = (f.big ? 15 : 12) * (1 + 0.45 * f.pop);   // petit « pop » à chaque ajout
      if (size !== 12) g.font = `bold ${size.toFixed(1)}px ${MONO}`;
      text(f.text, f.x, f.y, f.color || (f.crit ? COLORS.white : COLORS.hi));
      if (size !== 12) g.font = FONT;
    });
    g.globalAlpha = 1;
    // Vaisseau : fantômes, puis vaisseau incliné ; clignote quand il est invulnérable après un coup.
    const alive = state !== 'defeat' && state !== 'outro';
    if (alive && player.shown > 0) {
      const px = ix(player), py = iy(player);
      for (const gh of ghosts) if (gh.life > 0) drawShip(gh.x, gh.y, gh.lean, COLORS.dim, clamp(gh.life / 260) * 0.6, false);
      if (!(player.inv > 0 && player.dashT <= 0 && Math.floor(clock / 80) % 2)) {
        // Missile rechargé : le vaisseau clignote en couleurs ; ensuite un éclat discret toutes les 2,5 s.
        const glint = player.missileCd <= 0 && clock % 2500 < 110;
        const col = player.dashT > 0 ? COLORS.white : player.ready > 0 ? (Math.floor(player.ready / 70) % 2 ? RAINBOW[Math.floor(clock / 50) % RAINBOW.length] : COLORS.white) : glint ? RAINBOW[Math.floor(clock / 30) % RAINBOW.length] : null;
        drawShip(px, py, player.lean, col);
        if (player.muzzle > 0) { g.shadowColor = COLORS.hi; g.shadowBlur = 10 * vis.glow; g.font = `bold 15px ${MONO}`; text('*', px, py - CH * 1.7, COLORS.white); g.font = FONT; g.shadowBlur = 0; }
      }
      // Bouclier : un ou deux anneaux bleus qui tournent autour du vaisseau.
      for (let ring = 0; ring < player.shield; ring++) {
        const r = 21 + ring * 7, n = 12;
        g.globalAlpha = 0.55 + 0.25 * Math.sin(clock / 150 + ring);
        for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + clock / (ring ? -420 : 380); text(ring ? '·' : '∙', px + Math.cos(a) * r, py + 2 + Math.sin(a) * r * 0.85, ring ? SHIELDS.hi : SHIELDS.color); }
        g.globalAlpha = 1;
      }
    }
    // Réticule du missile (souris)
    if (mouse.in && !coarse && (fight || waiting)) {
      const ready = player.missileCd <= 0;
      text(ready ? '[+]' : ' + ', mouse.x, mouse.y, ready ? COLORS.hi : COLORS.dim);
    }
    // Coup reçu (et seulement là) : vignette rouge sur les bords, qui s’efface.
    const edge = easeOut(hurtFlash / HURT_MS);
    if (edge > 0 && state !== 'outro') {
      const grd = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.72);
      grd.addColorStop(0, 'rgba(255,40,40,0)'); grd.addColorStop(0.6, `rgba(255,40,40,${(0.18 * edge).toFixed(3)})`); grd.addColorStop(1, `rgba(255,40,40,${(0.6 * edge).toFixed(3)})`);
      g.fillStyle = grd; g.fillRect(0, 0, W, H);
    }
    // Textes au centre : intro, fausse mort, commandes, pause, score.
    if (state === 'intro' && !introShort && !waiting) {
      const y = H * 0.48;
      typed('> PROCESS agent.eye HAS BECOME HOSTILE', W / 2, y, span(st, 700, 1700), COLORS.hi);
      typed('> SURVIVE.', W / 2, y + 22, span(st, 1800, 2200), COLORS.white);
    } else if (state === 'intro' && introShort) typed('> SURVIVE.', W / 2, H * 0.5, span(st, 100, 600), COLORS.white);
    if (state === 'rebirth') {
      if (st > 500 && st < 3000) typed('> process agent.eye terminated', W / 2, H * 0.5, span(st, 500, 1400), COLORS.hi);
      else if (st >= 3000 && st < 4800) typed(`> process ${cur.name.toLowerCase()}.proc RESTARTED // ÉLITE`, W / 2, H * 0.5, span(st, 3000, 3500), pal.hi);
    }
    drawFakeEnd();   // fausse fin
    if (waiting && !testCard) {
      const end = controlsPanel(Math.max(bounds.y1 + boss.scale * 0.8, H * 0.32));
      if (Math.floor(clock / 450) % 2 === 0) text(coarse ? '[ touche l’écran pour combattre ]' : '[ Entrée ] ou [ clic ] : combattre', W / 2, end + 14, COLORS.white);
    }
    if (paused) {
      PAUSED.forEach((row, i) => text(row, W / 2, H * 0.3 + i * CH, COLORS.hi));
      controlsPanel(H * 0.3 + 44);
    }
    if (state === 'defeat' && st > 600) drawReport();
    if (testCard) drawTestCard();
    if (debug) drawDebug();
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  // CO-109 : mire de l’écran test (mode édition) — palettes, dégradé de gris, balles, rampes de glyphes, rayon,
  // vaisseau et textes, pour juger d’un coup d’œil contraste, lueur, couleurs et netteté.
  function drawTestCard() {
    const x0 = 18, w = Math.max(200, Math.min(W - 36 - (W > 760 ? 330 : 0), 440));
    let y = Math.max(topH + 22, 72);
    g.fillStyle = 'rgba(0,0,0,.8)'; g.fillRect(x0 - 10, y - 16, w + 20, 296);
    text('MIRE · BOSS EYE', x0, y, COLORS.white, 'left'); text(`${cur?.look?.color || 'green'}${cur?.elite ? ' · élite' : ''}`, x0 + w, y, pal.hi, 'right'); y += 18;
    const names = Object.keys(PALETTES).filter(k => k !== 'rainbow'), cw = w / names.length;
    names.forEach((n, i) => { const p = PALETTES[n], x = x0 + i * cw; g.fillStyle = p.dim; g.fillRect(x, y - 6, cw - 3, 8); g.fillStyle = p.c; g.fillRect(x, y + 2, cw - 3, 8); g.fillStyle = p.hi; g.fillRect(x, y + 10, cw - 3, 8); });
    y += 32;
    for (let i = 0; i < 16; i++) { const v = Math.round(i / 15 * 255); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x0 + i * w / 16, y - 7, w / 16 - 1, 14); }
    y += 28;
    [...'●O0✦◉■#◆'].forEach((ch, i) => { const sp = glyphSprite(ch, i === 7 ? BONUS.color : i % 2 && pal.duo ? pal2.c : bossColor(false), bulletPx(ch === GLYPHS.tear ? 19 : 15)); g.drawImage(sp.c, x0 + 12 + i * (w - 24) / 7 - sp.R, y - sp.R, sp.R * 2, sp.R * 2); });
    y += 30;
    for (const [label, str, col] of [['œil', RAMP, pal.c], ['explosion', EXPLODE, RAINBOW[1]], ['traînées', FADE + ' ' + TRAIL + ' ' + SPARK, pal.hi], ['bruit', NOISE, COLORS.mid]]) {
      text(label, x0, y, COLORS.dim, 'left'); text([...str].join(' '), x0 + 92, y, col, 'left'); y += 16;
    }
    y += 6; g.shadowColor = pal.c; g.shadowBlur = 14 * vis.glow; text('═'.repeat(Math.floor(w / charW)), x0, y, bossColor(), 'left'); g.shadowBlur = 0;
    y += 30;
    (SHIPS[vis.ship] || SHIP).forEach((row, i) => text(row, x0 + 22, y + (i - 1) * CH, i === 1 ? COLORS.hi : COLORS.g));
    text('> PROCESS agent.eye HAS BECOME HOSTILE', x0 + 60, y - 8, COLORS.hi, 'left');
    g.font = `bold 15px ${MONO}`; text('-42  ✹ 84  +1 vie', x0 + 60, y + 12, COLORS.white, 'left'); g.font = FONT;
  }
  // Écran de fin : phase atteinte, score, record (et graine de la partie).
  function drawReport() {
    const accuracy = stats.shots ? stats.hits / stats.shots : 0, k0 = 600;
    const rec = record.record ? '★ NOUVEAU' : String(record.best.score).padStart(6, '0') + ` (ph. ${record.best.phase})`;
    const rows = [
      '┌─ agent.eye :: GAME OVER ─────────┐',
      `│ phase atteinte ${String(cur.n).padStart(17)} │`,
      `│ temps          ${mmss(stats.ms).padStart(17)} │`,
      `│ précision      ${(Math.round(accuracy * 100) + '%').padStart(17)} │`,
      `│ critiques      ${String(stats.crits).padStart(17)} │`,
      `│ mini-yeux      ${String(stats.kills).padStart(17)} │`,
      `│ score          ${String(stats.score).padStart(6, '0').padStart(17)} │`,
      `│ record         ${rec.padStart(17)} │`,
      `│ graine         ${seedLabel(run.seed).padStart(17)} │`,
      '└──────────────────────────────────┘',
    ];
    const left = W / 2 - 18 * charW, y0 = H * 0.58 - rows.length * 16 - 20;
    g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(left - 10, y0 - 14, 36 * charW + 20, rows.length * 16 + 12);
    rows.forEach((r, i) => typed(r, left, y0 + i * 16, span(st, k0 + i * 80, k0 + 300 + i * 80), i === 6 || (i === 7 && record.record) ? COLORS.white : i === 0 ? COLORS.redHi : COLORS.hi, 'left'));
  }
  function drawDebug() {
    g.strokeStyle = '#ff00ff'; g.lineWidth = 1;
    g.strokeRect(player.x - PLAYER.hitbox.w / 2, player.y - PLAYER.hitbox.h / 2, PLAYER.hitbox.w, PLAYER.hitbox.h);
    const d = eye.drawn; if (d) {
      const sc = boss.scale, p = pupil();
      g.beginPath(); g.ellipse(boss.cx, boss.cy - 0.08 * sc, 1.02 * sc, 0.56 * sc, 0, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ffff00'; g.beginPath(); g.arc(p.x, p.y, 0.4 * sc, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ff0000'; g.beginPath(); g.arc(p.x, p.y, (0.24 + 0.44 * d.pupil) * 0.4 * sc, 0, Math.PI * 2); g.stroke();
    }
    g.strokeStyle = '#00ffff'; g.strokeRect(bounds.x0, bounds.y0, bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    text(`debug ${state} phase=${cur.n}${cur.ultra ? ' ultime' : cur.elite ? ' élite' : ''} d=${cur.d} hp=${boss.hp}/${boss.max} balles=${bullets.count()} ${invincible ? 'INVINCIBLE' : ''} [1/K] achever [2] élite ensuite [3] œil rare ensuite [4] transition suivante [O] game over [I] invincible [B] bouclier [X] explosion [F] figer [G] super`, 8, H - 70, '#ff00ff', 'left');
    text(`${cur.picks.join(', ')} :: ${cur.script.map(s => s.do.join('+')).join(' · ')}`, 8, H - 54, '#ff00ff', 'left');
  }
  let hudAt = 0;
  function drawHud() {
    if (clock - hudAt < 100) return; hudAt = clock;
    const v = hudFields({ ...stats, lives: player.lives, shield: player.shield, ms: stats.ms, dash: player.dashCd, missile: player.missileCd, super: superG / SUPER.max });
    v.forEach(([, val], i) => { if (hudEls[i].textContent !== val) hudEls[i].textContent = val; });
    put('score', String(stats.score).padStart(6, '0').replace(/(\d{3})$/, ' $1'), t => { T.score.textContent = t; });
    put('sub', `combo ×${stats.combo} · ${mmss(stats.ms)}`, t => { T.sub.textContent = t; });
    if (coarse) {   // bouton missile : anneau de recharge
      missilePad.style.setProperty('--cd', (player.missileCd / PLAYER.missile.cooldown).toFixed(3));
      missilePad.classList.toggle('is-ready', player.missileCd <= 0);
      superPad.style.setProperty('--cd', (1 - superG / SUPER.max).toFixed(3)); superPad.classList.toggle('is-ready', superG >= SUPER.max);
    }
  }

  // ——— Menus (pause, défaite) : boutons réels, pour le tactile et le clavier ———
  function showMenu(kind) {
    menu.innerHTML = kind === 'pause'
      ? '<button type="button" data-m="resume">[Échap] reprendre</button><button type="button" data-m="look">[V] apparence</button><button type="button" data-m="quit">[Q] quitter</button>'
      : '<button type="button" data-m="retry">[R] réessayer</button><button type="button" data-m="quit">[Échap] quitter</button>';
    menu.hidden = false; menu.dataset.kind = kind;
  }
  function hideMenu() { menu.hidden = true; menu.innerHTML = ''; }
  function releaseInputs() { for (const k in keys) keys[k] = false; mouse.fire = false; touch.active = false; }
  function setPaused(p) {
    if (paused === p || !['intro', 'fight', 'shift', 'rebirth', 'ascend'].includes(state)) return;
    paused = p; if (p) { showMenu('pause'); sfx.drone(0); releaseInputs(); } else { hideMenu(); if (fighting()) sfx.drone(tier()); last = 0; }
  }
  function quit() { paused = false; hideMenu(); go('outro'); }
  function retry() { hideMenu(); reset(); introShort = true; go('intro'); logLine('[ INFO ] respawn player.exe'); }
  // Debug (?bossdebug) : 1 ou K achèvent l’œil (phase suivante), 2 force un élite pour la suivante, 3 l’œil rare,
  // 4 achève l’œil en passant par la transition suivante (crack, tear, left, right, top, bottom, rebirth, fakeEnd).
  function skipPhase(kind = '') {
    if (!fighting()) return;
    nxt ||= run.next();
    if (kind === 'elite' || kind === 'ultra') {
      if (!(kind === 'ultra' ? nxt.ultra : nxt.elite && !nxt.ultra)) nxt = genPhase(nxt.n, rng(run.seed ^ nxt.n), { elite: true, ultra: kind === 'ultra', prevColor: cur.look.color, prevAura: cur.look.aura });
    } else if (kind === 'entry') {   // fait défiler les arrivées (transitions) une à une
      const all = [...INFINITE.entries, 'roar', 'rebirth', 'fakeEnd'];
      skipPhase.i = ((skipPhase.i ?? -1) + 1) % all.length; nxt = { ...nxt, entry: all[skipPhase.i] };
    }
    boss.hp = 0; advance(afterHit(state, 0, { entry: nxt.entry }));
  }
  menu.addEventListener('click', e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'resume') setPaused(false); else if (m === 'look') openEditor(); else if (m === 'quit') quit(); else if (m === 'retry') retry();
  });
  ctlBar.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b;
    if (b === 'pause') setPaused(!paused); else if (b === 'mute') { sfx.setMuted(!sfx.muted); syncMute(); }
  });
  pads.addEventListener('pointerdown', e => {
    const p = e.target.closest('[data-p]')?.dataset.p; if (!p) return;
    e.preventDefault(); e.stopPropagation();
    if (waiting) begin();
    if (p === 'dash') dash(); else if (p === 'super') activateSuper(); else fireMissile();
  });

  // ——— CO-109 : mode édition (V, bouton « apparence » de la pause, « ./boss edit ») : curseurs + écran test ———
  let testCard = false, invBefore = false, saveT = 0, burstUntil = 0, burstAmp = 0;
  const tools = [
    { id: 'card', label: 'mire', title: 'Mire : palettes, dégradé, balles, glyphes', pressed: () => testCard, run() { testCard = !testCard; } },
    { id: 'freeze', label: 'figer', title: 'Figer l’action', pressed: () => frozen, run() { frozen = !frozen; } },
    { id: 'inv', label: 'invincible', title: 'Invincible (activé tant que le panneau est ouvert)', pressed: () => invincible, run() { invincible = !invincible; } },
    { id: 'hit', label: 'coup', title: 'Simuler un coup reçu (sans perdre de vie)', run() { hitStop(120); aberr(170); kick(0.9); hurtFlash = 450; sfx.play('hurt'); blast(player.x, player.y, COLORS.hi, 14, 200, 340); } },
    { id: 'boom', label: 'explosion', title: 'Explosion du missile', run() { explode(W * (0.3 + 0.4 * Math.random()), lerp(zoneTop, fieldBottom, 0.35)); } },
    { id: 'wave', label: 'onde', title: 'Onde de choc depuis l’œil', run() { shockwave(boss.cx, boss.cy); kick(0.6); } },
    { id: 'glitch', label: 'glitch', title: 'Glitch de 0,45 s', run() { burstUntil = performance.now() + 450; burstAmp = 1; aberr(450); } },
    { id: 'salvo', label: 'salve', title: 'Anneau de balles depuis la pupille', run() { const p = pupil(); for (let i = 0; i < 28; i++) { const a = i / 28 * Math.PI * 2; api.bullet(p.x, p.y, Math.cos(a) * 130, Math.sin(a) * 130 + 30, i % 2 ? GLYPHS.standard : GLYPHS.fast); } } },
    { id: 'next', label: 'œil suivant', title: 'Achever l’œil : phase suivante', run() { skipPhase(); } },
    { id: 'elite', label: 'élite', title: 'Passer à un élite', run() { skipPhase('elite'); } },
    { id: 'rare', label: 'œil rare', title: 'Passer à l’œil rare multicolore', run() { skipPhase('ultra'); } },
  ];
  const editor = createLookEditor({
    look: vis, tools, schema: LOOK_SCHEMA,
    onChange() { applyVis(); sfx.setVolume(vis.volume); clearTimeout(saveT); saveT = setTimeout(() => LOOK_SCHEMA.save(vis), 300); },
    onClose() { invincible = invBefore; testCard = false; releaseInputs(); },
  });
  root.append(editor.el);
  function openEditor() {
    if (paused) setPaused(false);
    if (!editor.open) { invBefore = invincible; invincible = true; editor.show(); }
  }
  // Glitchs aléatoires et scintillement : en temps réel, à chaque image (même figé ou en pause, pour les régler).
  function lookFrame(t, dt) {
    if (reducedMotion) { vis.burst = 0; return; }
    if (vis.bursts > 0 && t > burstUntil + 80 && Math.random() < vis.bursts * dt / 1000) {
      burstUntil = t + 60 + Math.random() * 180; burstAmp = 0.35 + 0.6 * Math.random();
      if (vis.hitRgb > 0) aberr(burstUntil - t);
    }
    vis.burst = t < burstUntil ? burstAmp : 0;
    if (vis.flicker > 0) {
      const f = 1 - vis.flicker * (0.07 * Math.random() + (Math.random() < 0.03 ? 0.3 : 0)), v = cssVars(vis, { crt, flicker: f });
      root.style.setProperty('--bl-eye', v['--bl-eye']); root.style.setProperty('--bl-layer', v['--bl-layer']); flickering = true;
    } else if (flickering) { flickering = false; applyVis(); }
  }

  // ——— Entrées ———
  function onKey(e) {
    if (exited) return;
    const k = e.key.toLowerCase(), down = e.type === 'keydown';
    // Mode édition : Échap ou V le ferment ; dans le panneau, les touches restent aux curseurs.
    if (down && editor.open && (k === 'escape' || (k === 'v' && !e.repeat))) { e.preventDefault(); e.stopImmediatePropagation(); editor.close(); return; }
    if (down && e.target?.closest?.('.boss-look')) return;
    // Le jeu garde toutes les touches pour lui (Échap ne ferme plus la vue, Espace n’écrit pas dans le terminal).
    if (k === 'tab' || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.('.boss-menu, .boss-ctl') && (k === 'enter' || k === ' ') && down) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const dir = CODES[e.code];
    if (!down) { if (dir) keys[dir] = false; return; }
    if (k === 'escape') {
      if (state === 'defeat') quit(); else if (state !== 'outro') setPaused(!paused);
      return;
    }
    if (k === 'v' && !e.repeat && state !== 'outro') { openEditor(); return; }
    if (paused) { if (k === 'q' || k === 'x') quit(); return; }
    if (dir) keys[dir] = true;
    if (e.repeat) return;
    if (waiting && k === 'enter') { begin(); return; }
    if (e.code === 'Space') { dash(); return; }
    if (k === 'm') { sfx.setMuted(!sfx.muted); syncMute(); return; }
    if (e.code === 'KeyE') { activateSuper(); return; }
    if (state === 'defeat' && k === 'r' && !menu.hidden) { retry(); return; }
    if (debug) {
      if (k === 'i') invincible = !invincible;
      if (k === 'f') frozen = !frozen;   // figer l’action (captures, réglages)
      if (k === 'b') player.shield = Math.min(SHIELDS.max, player.shield + 1);
      if (k === 'g') addSuper(SUPER.max);
      if (k === 'x' && mouse.in) explode(mouse.x, mouse.y);
      if (k === '1' || k === 'k') skipPhase();   // achever l’œil (tester les fins de phase)
      if (k === '2') skipPhase('elite');
      if (k === '3') skipPhase('ultra');
      if (k === '4') skipPhase('entry');
      if (k === 'o' && fighting()) { invincible = false; player.inv = 0; player.dashT = 0; player.shield = 0; player.lives = 1; hurt(); }   // fin de partie (écran de score)
    }
  }
  const rel = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function onPointerDown(e) {
    const [x, y] = rel(e);
    if (paused) return;
    if (e.pointerType === 'mouse') {
      mouse.x = x; mouse.y = y; mouse.in = true;
      if (waiting && e.button === 0) { begin(); return; }
      if (e.button === 0) { mouse.fire = true; try { canvas.setPointerCapture(e.pointerId); } catch {} }
      if (e.button === 2) fireMissile(x, y);
    } else {
      if (waiting) begin();
      touch.id = e.pointerId; touch.active = true; touch.ox = player.x - x; touch.oy = player.y - y; touch.tx = player.x; touch.ty = player.y;
      try { canvas.setPointerCapture(e.pointerId); } catch {}
    }
  }
  function onPointerMove(e) {
    const [x, y] = rel(e);
    if (e.pointerType === 'mouse') { mouse.x = x; mouse.y = y; mouse.in = true; mouse.fire = mouse.fire && (e.buttons & 1) === 1; }
    else if (touch.active && e.pointerId === touch.id) { touch.tx = x + touch.ox; touch.ty = y + touch.oy; }
  }
  function onPointerUp(e) {
    if (e.pointerType === 'mouse') { if (e.button === 0 || e.type === 'pointercancel') mouse.fire = false; }
    else if (e.pointerId === touch.id) touch.active = false;
  }
  const onContext = e => e.preventDefault();
  const onLeave = () => { mouse.in = false; };
  const onHidden = () => { if (document.hidden) setPaused(true); };
  const onBlur = () => releaseInputs();
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  globalThis.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown); canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp); canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('contextmenu', onContext);
  root.addEventListener('contextmenu', onContext);
  document.addEventListener('visibilitychange', onHidden);

  // ——— Boucle : logique à pas fixe (60/s), rendu interpolé à chaque image de l’écran ———
  function loop(t) {
    if (exited) return;
    frame = requestAnimationFrame(loop);
    const dt = Math.min(100, last ? t - last : STEP); last = t;
    if (!paused) pollPad();
    lookFrame(t, dt);
    if (stopT > 0 && !paused) { stopT -= dt; render(); drawHud(); return; }   // arrêt sur image : rien ne bouge
    let scale = 1;
    if (slowmo > 0 && !paused) { slowmo -= dt; scale = 0.2; if (slowmo <= 0) finale(); }   // ralenti du coup final
    if (!paused && !frozen) {
      acc += dt * scale * vis.speed;
      let n = 0;
      while (acc >= STEP && !exited && n++ < 5) { update(STEP); acc -= STEP; }
      if (n >= 5) acc = 0;   // onglet ralenti : on ne rattrape pas indéfiniment (pas de spirale de la mort)
    }
    if (exited) return;
    alpha = paused ? 1 : clamp(acc / STEP);
    render(); drawHud();
  }

  function exit() {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame); ro.disconnect();
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    globalThis.removeEventListener('blur', onBlur);
    root.removeEventListener('contextmenu', onContext);
    document.removeEventListener('visibilitychange', onHidden);
    canvas.remove(); hud.remove(); log.remove(); top.remove(); pads.remove(); menu.remove(); editor.el.remove(); grain.remove();
    clearTimeout(saveT); LOOK_SCHEMA.save(vis);
    for (const k of Object.keys(cssVars(vis))) root.style.removeProperty(k);
    root.classList.remove('boss-on', 'boss-aberr', 'boss-zoom', 'boss-crt');
    eye.control(null); sfx.stop();
    if (ownCtx) setTimeout(() => ownCtx.close().catch(() => {}), 1600);
    try { onExit({ score: stats.score, phase: cur.n, record: record.record }); } catch {}
  }

  if (debug) globalThis.__bossEye = { get phase() { return cur; }, get seed() { return run.seed; }, get state() { return state; }, get clock() { return clock; }, get waiting() { return waiting; }, get bullets() { return bullets.count(); }, setNext(fn) { nxt = fn(nxt || run.next()); } };   // ?bossdebug : inspection (setNext : retoucher l’œil suivant)
  measure(); reset(); go('intro');
  logLine('[ INFO ] agent.eye: anomalie détectée', 'vx-warn');
  if (edit) openEditor();
  frame = requestAnimationFrame(loop);
  return { stop: () => { if (state !== 'outro') { paused = false; state = 'fight'; go('outro'); } }, get state() { return state; } };
}
