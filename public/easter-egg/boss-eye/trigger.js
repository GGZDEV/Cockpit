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

// Relance par « ./boss » dans le terminal, une fois la phase INFINITE.unlockAt passée.
export const UNLOCK_KEY = 'bossEyeUnlocked';
export function unlocked(store = globalThis.localStorage) { try { return store?.getItem(UNLOCK_KEY) === 'true'; } catch { return false; } }
export function unlock(store = globalThis.localStorage) { try { store?.setItem(UNLOCK_KEY, 'true'); } catch {} }

// CO-106 : record du jeu infini (score et phase atteinte), gardé dans le navigateur.
export const BEST_KEY = 'bossEyeBest';
// CO-110 : `key` permet aux autres jeux cachés (casse-briques) de garder leur propre record.
export function best(store = globalThis.localStorage, key = BEST_KEY) {
  try { const v = JSON.parse(store?.getItem(key) || 'null'); return v && Number.isFinite(v.score) ? v : { score: 0, phase: 0 }; } catch { return { score: 0, phase: 0 }; }
}
// Enregistre la partie si elle bat le record (au score) ; renvoie { best, record } (record : nouveau record ?).
export function saveBest({ score, phase }, store = globalThis.localStorage, key = BEST_KEY) {
  const prev = best(store, key);
  if (score <= prev.score) return { best: prev, record: false };
  const next = { score, phase };
  try { store?.setItem(key, JSON.stringify(next)); } catch {}
  return { best: next, record: true };
}
