// CO-102 : déclencheur du blind test secret — 10 clics sur « Lecture aléatoire », chacun à moins de 1,5 s du précédent.
// Minuscule et chargé avec le tableau de bord ; le jeu ne l'est qu'au lancement.
// CO-104 : dès le 2e clic, le bouton tremble, de plus en plus fort à l'approche du 10e.
import { createTrigger } from '../boss-eye/trigger.js';

export const BLIND_TRIGGER = { clicks: 10, gapMs: 1500 };

// Force de la secousse (0 → 1) pour un nombre de clics : rien au 1er clic, ni au lancement ; maximale au 9e.
export const shakeLevel = (count, clicks = BLIND_TRIGGER.clicks) => count < 2 || count >= clicks ? 0 : Math.min(1, (count - 1) / (clicks - 2));

// Relance l'animation sur le bouton. Le widget peut se redessiner juste après le clic (état optimiste, interrogation) :
// on retrouve alors le nouveau bouton (même widget, même action) pour que la secousse se voie quand même.
function shake(element, level) {
  if (!element?.classList) return;
  const apply = el => {
    el.classList.remove('bt-tease');
    if (!level) return el.style?.removeProperty?.('--bt-shake');
    el.style?.setProperty?.('--bt-shake', level.toFixed(3));
    void el.offsetWidth; // redémarre l'animation à chaque clic
    el.classList.add('bt-tease');
  };
  apply(element);
  const doc = element.ownerDocument, widget = element.closest?.('[data-widget-id]')?.dataset.widgetId, { act, arg } = element.dataset || {};
  if (!level || !doc || !widget || !act || !arg) return;
  const sel = `[data-widget-id="${CSS.escape(widget)}"] [data-act="${CSS.escape(act)}"][data-arg="${CSS.escape(arg)}"]`;
  let seen = element;
  for (const ms of [60, 200, 450, 800]) setTimeout(() => {
    if (seen.isConnected) return;
    const next = doc.querySelector(sel);
    if (next) { seen = next; apply(next); }
  }, ms);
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
