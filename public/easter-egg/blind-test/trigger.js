// CO-102 : déclencheur du blind test secret — 10 clics sur « Lecture aléatoire », chacun à moins de 1,5 s du précédent.
// Minuscule et chargé avec le tableau de bord ; le jeu ne l'est qu'au lancement.
// CO-104 : dès le 2e clic, le bouton tremble, de plus en plus fort à l'approche du 10e.
import { createTrigger } from '../boss-eye/trigger.js';

export const BLIND_TRIGGER = { clicks: 10, gapMs: 1500 };

// Force de la secousse (0 → 1) pour un nombre de clics : rien au 1er clic, ni au lancement ; maximale au 9e.
export const shakeLevel = (count, clicks = BLIND_TRIGGER.clicks) => count < 2 || count >= clicks ? 0 : Math.min(1, (count - 1) / (clicks - 2));

// Durée de la secousse (ms) selon sa force.
export const shakeMs = level => Math.round(300 + level * 250);

// Images clés de la secousse : rotation, décalage, grossissement et halo croissent avec la force (0 → 1).
// Même au 2e clic la secousse se voit (amplitude minimale 25 %).
export function shakeFrames(level, calm = false) {
  const k = 0.25 + 0.75 * level, glow = (c, r) => `drop-shadow(0 0 ${(r * k).toFixed(1)}px rgba(${c},${(0.9 * k).toFixed(2)}))`;
  const at = (offset, x, y, deg, sc = 0, filter) => ({ offset, transform: calm ? 'none' : `translate(${(x * k).toFixed(2)}px,${(y * k).toFixed(2)}px) rotate(${(deg * k).toFixed(2)}deg) scale(${(1 + sc * k).toFixed(3)})`, ...(filter ? { filter } : {}) });
  return [
    { offset: 0, transform: 'none', filter: 'drop-shadow(0 0 0 rgba(34,211,107,0))' },
    at(0.12, -2, 0, -6),
    at(0.25, 4, -1, 12, 0.1, glow('34,211,107', 10)),
    at(0.4, -4, 1, -18, 0.16),
    at(0.55, 3, 0, 14, 0.12, glow('167,139,250', 12)),
    at(0.7, -2, 0, -8),
    at(0.85, 1, 0, 3),
    { offset: 1, transform: 'none', filter: 'drop-shadow(0 0 0 rgba(167,139,250,0))' },
  ];
}

// Secoue le bouton avec l'API Web Animations : le tableau de bord se redessine juste après le clic (état « aléatoire »
// optimiste, puis interrogation de Spotify) en réécrivant class et style, ce qui effacerait une classe CSS. Si le bouton
// est carrément remplacé, on suit le nouveau (même widget, même action) et l'animation reprend là où elle en était.
let follow = null;
function shake(element, level) {
  follow?.stop();
  if (!level || typeof element?.animate !== 'function') return;
  const doc = element.ownerDocument, win = doc?.defaultView || globalThis;
  const calm = !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const frames = shakeFrames(level, calm), duration = shakeMs(level);
  const run = (el, elapsed = 0) => {
    const anim = el.animate(frames, { duration, easing: 'cubic-bezier(.36,.07,.19,.97)', composite: 'replace' });
    if (elapsed) anim.currentTime = elapsed;
    return anim;
  };
  const anim = run(element);
  const { act, arg } = element.dataset || {};
  const box = element.closest?.('[data-widget],[data-widget-id]'), id = box?.dataset.widget ?? box?.dataset.widgetId;
  if (!win.MutationObserver || !doc?.body || !id || !act || !arg) { follow = { stop() { anim.cancel(); } }; return; }
  const q = v => win.CSS?.escape ? win.CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&');
  const sel = `:is([data-widget="${q(id)}"],[data-widget-id="${q(id)}"]) [data-act="${q(act)}"][data-arg="${q(arg)}"]`;
  const start = win.performance.now();
  let seen = element, current = anim;
  const observer = new win.MutationObserver(() => {
    const elapsed = win.performance.now() - start;
    if (elapsed >= duration) return me.stop(false);
    if (seen.isConnected) return;
    const next = doc.querySelector(sel);
    if (next) { seen = next; current = run(next, elapsed); }
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  const timer = win.setTimeout(() => me.stop(false), duration + 50);
  const me = follow = { stop(cancel = true) { observer.disconnect(); win.clearTimeout(timer); if (cancel) current.cancel(); if (follow === me) follow = null; } };
}

export function blindTestTrigger({ sources, toast, now = () => performance.now(), load = () => import('./game.js') }) {
  const trigger = createTrigger(BLIND_TRIGGER);
  // Un clic sur « Lecture aléatoire » : le bouton tremble de plus en plus fort, le jeu s'ouvre au 10e.
  return element => {
    const { count, fire } = trigger.click(true, now());
    shake(element, fire ? 0 : shakeLevel(count));
    if (fire) return load().then(m => m.launchBlindTest({ sources })).catch(e => toast('Blind test : ' + e.message));
  };
}
