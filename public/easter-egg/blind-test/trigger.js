// CO-102 : déclencheur du blind test secret — 10 clics sur « Lecture aléatoire », chacun à moins de 1,5 s du précédent.
// Minuscule et chargé avec le tableau de bord ; le jeu ne l'est qu'au lancement.
import { createTrigger } from '../boss-eye/trigger.js';

export const REOPEN_KEY = 'mb.blindtest.reopen';
export const BLIND_TRIGGER = { clicks: 10, gapMs: 1500 };

export function blindTestTrigger({ sources, toast, now = () => performance.now(), load = () => import('./game.js') }) {
  const trigger = createTrigger(BLIND_TRIGGER);
  // Un clic sur « Lecture aléatoire » du lecteur `entity` : le bouton tressaille à l'approche, le jeu s'ouvre au 10e.
  return (element, entity) => {
    const { count, fire } = trigger.click(true, now());
    element?.classList?.toggle('bt-tease', count >= 7 && !fire);
    if (fire) return load().then(m => m.launchBlindTest({ sources, entity })).catch(e => toast('Blind test : ' + e.message));
  };
}

// Retour de la connexion Spotify : on rouvre le blind test là où on l'avait laissé (une seule fois).
export function reopenAfterLogin({ sources, toast, store = globalThis.sessionStorage, load = () => import('./game.js') }) {
  let saved = null;
  try { saved = JSON.parse(store?.getItem(REOPEN_KEY) || 'null'); store?.removeItem(REOPEN_KEY); } catch {}
  if (!saved) return null;
  return load().then(m => m.launchBlindTest({ sources, entity: saved.entity || '' })).catch(e => toast('Blind test : ' + e.message));
}
