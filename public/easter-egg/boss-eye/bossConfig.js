// CO-100 : easter egg « Boss Eye » — réglages centralisés (PV, vitesses, cadences, couleurs, durées).
// Tout l’équilibrage se fait ici. Vitesses en px CSS/s, durées en ms sauf mention contraire.

export const BOSS = {
  hp: 300,
  // Phase 1 de 300 à 150 PV, phase 2 de 150 à 0. Puis l’œil fait le mort… et revient en forme finale (phase cachée)
  // avec ses propres PV.
  phases: [
    { id: 1, name: 'Observation', until: 150 },
    { id: 2, name: 'Colère', until: 0 },
  ],
  finalForm: true,
  finalHp: 100,
  finalScale: 1.2,               // la forme finale est plus grosse
  // CO-105 : après la forme finale, fausse fin (« terminé »)… puis le mur se redéchire : forme ultime, flammes multicolores.
  ultraForm: true,
  ultraHp: 120,
  ultraScale: 1.25,
  ascendMs: 5400,
  rebirthMs: 5600,               // fausse mort → renaissance
  shotDamage: 1,                 // iris ×1, pupille ×2, sclère et paupière 0 (≈1–2 min de combat)
  critMul: 2,
  recoilPx: 6,                   // micro-recul de l’œil à chaque impact
  scale: 0.7,                    // taille de l’œil en combat (part de sa taille normale)
  topMargin: 0.2,                // centre de l’œil au départ : 20 % de la hauteur
  roam: 0.42,                    // l’œil se déplace dans le haut de l’écran (part de la hauteur)
  transitionMs: 2000,
  teleport: { outMs: 260, hideMs: 420, inMs: 300 },
};

// Réglages propres à chaque phase : vitesse des projectiles, durée de télégraphie, pause fixe entre deux attaques
// (rythme régulier, lisible), densité (cadence des salves), plafond de projectiles à l’écran, déplacements de l’œil
// (vitesse de dérive, téléportation au-delà d’une distance) et clignements forcés. Les attaques suivent un script
// (patterns.js, SCRIPTS) : l’œil se place, puis attaque.
// CO-105 : difficulté en paliers réguliers — chaque phase ajoute ~10 % de vitesse, ~6 % de cadence de tir
// (cadence = every / (speed × density)), 5 % d’annonce en moins, ~200 ms de pause en moins et 12 balles de plafond.
export const PHASES = {
  1: { speed: 1, tele: 1, density: 1, pause: 1200, maxBullets: 60, move: { rate: 2.2, teleportFrom: Infinity, sway: 0.025 } },
  2: { speed: 1.1, tele: 0.95, density: 0.97, pause: 1000, maxBullets: 72, move: { rate: 2.6, teleportFrom: 0.3, sway: 0.03 } },
  3: { speed: 1.2, tele: 0.9, density: 0.94, pause: 800, maxBullets: 84, blinkEvery: [1400, 2200], move: { rate: 3, teleportFrom: 0.24, sway: 0.04 } },
  4: { speed: 1.3, tele: 0.85, density: 0.92, pause: 620, maxBullets: 96, blinkEvery: [1300, 2000], move: { rate: 3.4, teleportFrom: 0.2, sway: 0.045 } },
};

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

// Attaques (vitesses de base, multipliées par PHASES[n].speed). Télégraphie 0,5–0,8 s. Tout est régulier :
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

export const VICTORY_LINES = ['Bon. Ça va pour cette fois.', 'Tu as eu de la chance.', 'Je te laissais gagner, évidemment.', 'Hm. Je note.', 'On reprend le travail, tu veux bien ?'];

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
