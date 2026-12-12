// CO-100 / CO-106 : easter egg « Boss Eye » (jeu infini) — réglages centralisés (PV, vitesses, cadences, couleurs, durées).
// Tout l’équilibrage se fait ici. Vitesses en px CSS/s, durées en ms sauf mention contraire.

export const BOSS = {
  shotDamage: 1,                 // iris ×1, pupille ×2, sclère et paupière 0
  // CO-105 : forme ultime — flammes multicolores ; CO-108 : c’est l’œil rare multicolore (un élite sur ~INFINITE.elite.rare),
  // PV × ultraHp. Fausse fin (ascend) après les deux premiers élites : écran « terminé » pendant fakeEndMs, puis le mur
  // se redéchire et l’œil suivant arrive.
  ultraScale: 1.25,
  ultraHp: 1.25,
  fakeEndMs: 3000,
  ascendMs: 5400,
  critMul: 2,
  recoilPx: 6,                   // micro-recul de l’œil à chaque impact
  scale: 0.7,                    // taille de l’œil en combat (part de sa taille normale)
  topMargin: 0.2,                // centre de l’œil au départ : 20 % de la hauteur
  roam: 0.42,                    // l’œil se déplace dans le haut de l’écran (part de la hauteur)
  rebirthMs: 5600,               // fausse mort → renaissance (arrivée d’un œil élite)
  teleport: { outMs: 260, hideMs: 420, inMs: 300 },
};

// CO-106 : jeu infini — chaque phase est générée (procgen.js) à partir d’une graine aléatoire. La difficulté monte
// puis plafonne (d = 1 − e^(−(n−1)/curve), de 0 vers 1) : chaque réglage [from, to] va de la phase 1 au plafond.
// PV : hp × (1 + grow × (n − 1)), plafonnés à hp × hpCap ; × touchHp sur écran tactile.
// CO-108 : cycles de trois phases — deux yeux, puis un élite (fausse mort ou entrée fracassante, +1 vie quand on
// l’abat). Le premier cycle est toujours vert, vert/rouge, puis l’élite rouge en feu ; ensuite couleurs et attaques
// sont tirées au hasard, sans lien entre elles. Chaque œil reçoit `picks` attaques de la bibliothèque (patterns.js),
// un élite `elitePicks` ; une attaque de niveau 2 ou 3 n’est tirable qu’à partir de la phase `tiers[t]` (un cycle
// plus tôt pour un élite). Un élite sur ~`elite.rare` est l’œil rare multicolore (score × bonus.rareMul,
// feu d’artifice quand il tombe). Premier cycle scripté : l’œil s’énerve sur place (rugissement, ondes de choc, écran
// qui tremble) pour passer au vert/rouge, puis plus fort encore pour devenir rouge. Fausse fin (« terminé, merci
// d’avoir joué ») après le premier et le deuxième élite seulement (fakeEnds).
export const INFINITE = {
  curve: 10,
  hp: 150, grow: 0.08, hpCap: 3.2, eliteHp: 1.4, touchHp: 0.75,
  // CO-105 : paliers réguliers (~10 % de vitesse, ~6 % de cadence, 5 % d’annonce et ~200 ms de pause en moins,
  // 12 balles de plafond en plus par phase) : bornes reprises ici, atteintes progressivement par la courbe.
  speed: [1, 1.32], tele: [1, 0.84], density: [1, 0.9], pause: [1200, 580], maxBullets: [60, 96],
  move: { rate: [2.2, 3.4], teleportFrom: [0.3, 0.2], sway: [0.025, 0.045] },
  blinkFrom: 0.5, blinkEvery: [1400, 2400],
  steps: [5, 10],                // longueur du script d’une phase (il tourne en boucle le temps de la phase)
  combo: { from: 4, chance: [0.15, 0.4] },
  cycle: 3, picks: 3, elitePicks: 5,
  tiers: { 2: 3, 3: 7 },
  // Poids d’une attaque selon son niveau, de la phase 1 au plafond : les dures deviennent de plus en plus fréquentes.
  tierWeight: { 1: [3, 0.6], 2: [2, 2], 3: [0.6, 2.6] },
  duo: 0.3,                      // part des yeux bicolores (iris d’une autre couleur) après le premier cycle
  elite: { scale: 1.2, rare: 0.15, rareFrom: 6 },
  auras: ['fire', 'storm', 'corona'],   // designs d’élite : flammes, éclairs, couronne de pointes (shader de l’œil)
  // Arrivée d’un nouvel œil : l’ancien se referme et craque, le mur se déchire, ou il déboule d’un bord de l’écran.
  entries: ['crack', 'tear', 'left', 'right', 'top', 'bottom'],
  eliteRebirth: 0.5,             // part des élites qui arrivent par la fausse mort (sinon : déchirure ou entrée en trombe)
  shiftMs: 2000, tearMs: 2700, roarMs: [2700, 3300],   // roarMs : vers le vert/rouge, puis vers l’élite rouge
  fakeEnds: 2,   // transition entre deux phases (shift() dans game.js)
  unlockAt: 3,                   // « ./boss » débloqué une fois la phase 3 passée
  // Bonus de fin de phase n : n × clear, + n × noHit sans vie perdue, + speed par seconde d’avance sur hp × parMsPerHp ;
  // × eliteMul pour un élite, × rareMul pour l’œil rare multicolore.
  bonus: { clear: 1000, noHit: 500, speed: 100, parMsPerHp: 300, eliteMul: 2, rareMul: 4 },
};

// Yeux générés : couleur (palette), veines, pupille en fente, glitch, rotation de l’iris, taille, pluie de fond.
// La phase 1 est toujours l’œil vert d’origine. rgb : teinte envoyée au shader.
export const PALETTES = {
  green: { c: '#3dff8f', hi: '#9dffc4', dim: '#1f7a45', rgb: [0.239, 1, 0.561] },
  red: { c: '#ff3b3b', hi: '#ff8080', dim: '#7a1f1f', rgb: [1, 0.231, 0.231] },
  amber: { c: '#ffa21f', hi: '#ffd08a', dim: '#7a4a0c', rgb: [1, 0.635, 0.122] },
  cyan: { c: '#3bd5ff', hi: '#9be9ff', dim: '#17607a', rgb: [0.231, 0.835, 1] },
  magenta: { c: '#ff3bc8', hi: '#ff8fe0', dim: '#7a1c60', rgb: [1, 0.231, 0.784] },
  violet: { c: '#a56bff', hi: '#d2b5ff', dim: '#4a2d7a', rgb: [0.647, 0.42, 1] },
  ice: { c: '#d8f6ff', hi: '#ffffff', dim: '#5e7f8a', rgb: [0.847, 0.965, 1] },
  blue: { c: '#4d7bff', hi: '#a5bcff', dim: '#22387a', rgb: [0.302, 0.482, 1] },
  lime: { c: '#c6ff3b', hi: '#e4ff9d', dim: '#5c7a1c', rgb: [0.776, 1, 0.231] },
  gold: { c: '#ffd23f', hi: '#ffe89a', dim: '#7a6420', rgb: [1, 0.824, 0.247] },
  teal: { c: '#2bffd5', hi: '#9dfff0', dim: '#147a66', rgb: [0.169, 1, 0.835] },
  rose: { c: '#ff6b8f', hi: '#ffb3c5', dim: '#7a3343', rgb: [1, 0.42, 0.561] },
  rainbow: { c: '#ffffff', hi: '#ffffff', dim: '#8a8a8a', rgb: null, cycle: true },   // œil rare : les tirs défilent dans RAINBOW
};
export const EYE_NAMES = ['ARGUS', 'VIGIL', 'OCULUS', 'HORUS', 'PANOPTES', 'SENTINEL', 'WARDEN', 'NYX', 'IRIS', 'LYNX', 'ORACLE', 'SPECTRE', 'HALO', 'MONITOR', 'WATCHER', 'GAZER'];

// Boucliers bleus à ramasser : ils tombent régulièrement (et parfois d’un mini-œil détruit), absorbent un coup chacun.
export const SHIELDS = { max: 1, everyMs: [38000, 48000], firstMs: 28000, fall: 90, hoverMs: 6000, magnet: 60, dropFromMini: 0.2, breakIframes: 900, color: '#4db8ff', hi: '#a8dcff' };

// Super attaque (touche E / bouton ★) : jauge remplie par les frôlements et les critiques.
export const SUPER = { max: 100, graze: 5, crit: 2, missileCrit: 8, freezeMs: 200, beamMs: 1000, beamTick: 80, beamDamage: 2 };

// Bonus (balles annulées au changement de phase et par la super) : aimantés vers le vaisseau.
export const BONUS = { magnet: 80, accel: 1600, maxSpeed: 900, score: 50, life: 6000, color: '#3dff8f' };

export const PLAYER = {
  lives: 3,
  speed: 470,                    // vitesse max (px/s), les deux axes
  accel: 25, decel: 25,          // réactivité : ~40 ms pour atteindre la vitesse visée ou s’arrêter (nerveux sans être rigide)
  zone: 0.42,                    // bas de l’écran visé par les attaques (le vaisseau vole partout, sous l’en-tête)
  fireRate: 9, shotSpeed: 980,
  dashPx: 140, dashMs: 110, dashIframes: 260, dashCooldown: 900,
  hitIframes: 1500,
  hitbox: { w: 5, h: 7 },        // le █ central seulement
  missile: { cooldown: 4000, speed: 760, radius: 72, damage: 10 },
};

export const TRIGGER = { clicks: 10, gapMs: 1200 };

export const INTRO_MS = 2600;
export const OUTRO_MS = 1400;

// Attaques (vitesses de base, multipliées par la vitesse de la phase générée). Télégraphie 0,5–0,8 s. Tout est régulier :
// couloirs fixes, éventails, rotations constantes, qui alternent d’une fois sur l’autre.
export const ATTACKS = {
  rain: { telegraph: 750, duration: 2200, width: 3, every: 120, speed: 210 },
  laser: { telegraph: 800, duration: 600, warnBlink: 110, band: 9 },
  tears: { telegraph: 700, duration: 1500, drops: 6, waveMs: 700, spread: [50, 300], lift: 120, gravity: 260 },
  spiral: { telegraph: 700, duration: 2000, every: 120, arms: 3, speed: 135, turn: 0.0028 },
  wall: { telegraph: 750, duration: 500, speed: 70, gap: 8, amp: 0.28, period: 3600 },
  minis: { telegraph: 700, duration: 500, hp: 6, fireMs: 1800, speed: 150 },
  sweep: { telegraph: 800, duration: 2600, arc: [160, 20] },
  shards: { telegraph: 650, duration: 1600, every: 170, speed: 110, gravity: 200 },
  // Quadrillage (forme finale) : des traits horizontaux qui se multiplient, puis des verticaux, jusqu’à une grille ;
  // seul à l’écran (toutes les balles sont annulées avant). Chaque vague s’annonce, tire, et reste en repère.
  grid: { telegraph: 800, duration: 9300, wave: 1300, waveFinal: 1150, waveUltra: 1050, fire: 420, band: 9 },
};

// Explosions du missile : multicolores.
export const RAINBOW = ['#ff3b3b', '#ff9f3b', '#ffe83b', '#3dff8f', '#3bd5ff', '#6b7bff', '#c13bff', '#ff3bc8'];

export const COLORS = {
  g: '#3dff8f', hi: '#9dffc4', mid: '#4fae78', dim: '#1f7a45',
  red: '#ff3b3b', redHi: '#ff8080', redDim: '#7a1f1f', white: '#ffffff', bg: '#000',
};

// Rang final : précision minimale et dégâts reçus maximaux.
export const RANKS = [
  { rank: 'S', accuracy: 0.5, hits: 0 },
  { rank: 'A', accuracy: 0.35, hits: 1 },
  { rank: 'B', accuracy: 0, hits: 2 },
  { rank: 'C', accuracy: 0, hits: Infinity },
];

export const SCORE = { perDamage: 10, comboWindow: 2000, comboMax: 99, miniEye: 500 };

export const AUDIO = { quietFrom: 21, quietTo: 8, volume: 0.18 };

// Dites par l’agent (vexé) quand on a battu son record puis qu’on quitte.
export const RECORD_LINES = ['Nouveau record. Ne t’habitue pas.', 'Tu as eu de la chance.', 'Hm. Je note.', 'Je te laissais gagner, évidemment.', 'On reprend le travail, tu veux bien ?'];

// Écran des commandes, affiché avant le premier combat et en pause.
export const CONTROLS = [
  ['Z Q S D', 'se déplacer (flèches aussi)'],
  ['clic gauche', 'tirer (maintenir)'],
  ['clic droit', 'missile vers le curseur'],
  ['Espace', 'dash (invulnérable)'],
  ['E', 'super (jauge pleine)'],
  ['◆ bleu', 'bouclier : encaisse un coup'],
  ['Échap', 'pause          M  son'],
];
export const CONTROLS_TOUCH = [
  ['glisser', 'se déplacer, tir auto'],
  ['bouton ⇢', 'dash'],
  ['bouton ✸', 'missile'],
  ['bouton ★', 'super (jauge pleine)'],
  ['◆ bleu', 'bouclier : encaisse un coup'],
];
