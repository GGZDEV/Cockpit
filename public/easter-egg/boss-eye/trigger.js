// CO-100 : déclencheur du « Boss Eye » — 10 clics sur la pupille, chacun à moins de 1,2 s du précédent.
// Pur et minuscule : chargé avec la vue vocale, le jeu lui-même ne l’est qu’au lancement.
import { TRIGGER } from './bossConfig.js';

// Niveau de réaction de l’œil pour un nombre de clics : 0 rien, 1 (4–6) plissé, 2 (7–9) tressaut, 3 lancement.
export const stageFor = n => n >= TRIGGER.clicks ? 3 : n >= 7 ? 2 : n >= 4 ? 1 : 0;

export function createTrigger({ clicks = TRIGGER.clicks, gapMs = TRIGGER.gapMs } = {}) {
  let count = 0, last = -Infinity;
  return {
    // Un clic : sur la pupille ou non, à l’instant t (ms). Renvoie le compte courant (0 après remise à zéro ou lancement).
    click(onPupil, t) {
      if (!onPupil || t - last > gapMs) count = 0;
      if (!onPupil) { last = -Infinity; return { count: 0, stage: 0, fire: false }; }
      count++; last = t;
      const fire = count >= clicks, n = count;
      if (fire) { count = 0; last = -Infinity; }
      return { count: n, stage: stageFor(n), fire };
    },
    reset() { count = 0; last = -Infinity; },
    get count() { return count; },
  };
}

// Relance par « ./boss » dans le terminal après une première victoire.
export const UNLOCK_KEY = 'bossEyeUnlocked';
export function unlocked(store = globalThis.localStorage) { try { return store?.getItem(UNLOCK_KEY) === 'true'; } catch { return false; } }
export function unlock(store = globalThis.localStorage) { try { store?.setItem(UNLOCK_KEY, 'true'); } catch {} }
