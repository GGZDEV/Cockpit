// CO-100 : easter egg « Boss Eye » — réglages centralisés (PV, vitesses, cadences, couleurs, durées).
// Tout l’équilibrage se fait ici. Vitesses en px CSS/s, durées en ms sauf mention contraire.

export const BOSS = {
  hp: 300,
  // Phases : on y reste tant que les PV sont au-dessus de `until`. Seules les `enabledPhases` premières existent pour
  // l’instant : la dernière phase active va jusqu’à 0 PV.
  phases: [
    { id: 1, name: 'Observation', until: 150 },
    { id: 2, name: 'Colère', until: 50 },
    { id: 3, name: 'Fissures', until: 0 },
  ],
  enabledPhases: 1,
  shotDamage: 2,                 // iris ×1, pupille ×2, sclère et paupière 0
  critMul: 2,
  recoilPx: 6,                   // micro-recul de l’œil à chaque impact
  scale: 0.6,                    // taille de l’œil en combat (part de sa taille normale)
  topMargin: 0.2,                // centre de l’œil : 20 % de la hauteur
};

export const PLAYER = {
  lives: 3,
  speed: 360, vspeed: 220,
  zone: 0.25,                    // zone basse jouable (part de la hauteur, au-dessus du bandeau)
  fireRate: 8, shotSpeed: 900,
  dashPx: 120, dashMs: 120, dashIframes: 250, dashCooldown: 1200,
  hitIframes: 1500,
  hitbox: { w: 5, h: 7 },        // le █ central seulement
};

export const TRIGGER = { clicks: 10, gapMs: 1200 };

export const INTRO_MS = 2600;
export const OUTRO_MS = 1400;

// Attaques de la phase 1 : télégraphie 0,5–0,8 s, une attaque à la fois, pause entre deux.
export const ATTACKS = {
  pauseMs: [900, 1500],
  rain: { telegraph: 650, duration: 2400, columns: [3, 5], width: 3, every: 110, speed: [190, 240] },
  laser: { telegraph: 750, duration: 600, warnBlink: 90, band: 9 },
  tears: { telegraph: 550, duration: 1600, every: 180, speed: [140, 260], gravity: 260 },
};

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

export const SCORE = { perDamage: 10, comboWindow: 2000, comboMax: 99 };

export const AUDIO = { quietFrom: 21, quietTo: 8, volume: 0.18 };

export const VICTORY_LINES = ['Bon. Ça va pour cette fois.', 'Tu as eu de la chance.', 'Je te laissais gagner, évidemment.', 'Hm. Je note.', 'On reprend le travail, tu veux bien ?'];
