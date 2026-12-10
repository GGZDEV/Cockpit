// CO-97 : mise en forme de la vue vocale (étiquettes, terminal, bandeau de télémétrie) — fonctions pures, testables.

export const PROMPT = 'ggz@agent:~$';
export const TERM_TITLE = 'ggz@agent: ~ — zsh — 80×24';
export const TMUX = '[agent] 0:voix* 1:logs 2:outils';

// Libellé d’état sous l’œil (majuscules espacées par la feuille de style).
export const LABELS = { connecting: 'CONNEXION', listening: 'ÉCOUTE', thinking: 'RÉFLÉCHIT', speaking: 'PARLE', muted: 'MICRO COUPÉ', text: 'ÉCRIT', ended: 'TERMINÉ', error: 'ERREUR', idle: 'VEILLE' };
// État de la session vocale → attitude de l’œil.
export const EYE_STATE = { connecting: 'connecting', listening: 'listening', muted: 'listening', text: 'listening', thinking: 'thinking', speaking: 'speaking', ended: 'ended', error: 'error' };

const two = n => String(Math.floor(n)).padStart(2, '0');
export const clock = ms => `${two(Math.max(0, ms) / 60000)}:${two((Math.max(0, ms) / 1000) % 60)}`;
export const hhmm = date => `${two(date.getHours())}:${two(date.getMinutes())}`;

// « Last login: Thu Dec 10 13:57:02 on ttys002 », comme un vrai terminal.
export function lastLogin(date) {
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()];
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.getMonth()];
  return `Last login: ${day} ${month} ${String(date.getDate()).padStart(2, ' ')} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())} on ttys002`;
}

// Appel d’outil en une ligne : nom puis valeurs des arguments.
export function toolLine(name, args) {
  const values = [];
  const walk = v => { if (v == null || v === '') return; if (Array.isArray(v)) v.forEach(walk); else if (typeof v === 'object') Object.values(v).forEach(walk); else values.push(String(v)); };
  walk(args);
  const text = [name, ...values].join(' ');
  return text.length > 64 ? text.slice(0, 63) + '…' : text;
}
export const toolStatus = (ok, ms) => ok == null ? '[ .. ]' : `${ok ? '[ OK ]' : '[FAIL]'} ${Math.round(ms)}ms`;

// Bandeau : clé, libellé, largeur fixe en caractères (rien ne bouge quand les valeurs changent), priorité
// (0 = toujours affiché ; les priorités hautes disparaissent d’abord quand l’écran est trop étroit).
export const STRIP = [
  ['session', 'session', 5, 0], ['mode', 'mode', 5, 1], ['humeur', 'humeur', 10, 0], ['phase', 'état', 8, 1],
  ['regard', 'regard', 9, 2], ['fixation', 'fix', 5, 3], ['pupille', 'pupille', 4, 1], ['paupiere', 'paupière', 4, 2],
  ['voix', 'voix', 4, 0], ['pouls', 'pouls', 6, 1], ['saccades', 'saccades', 5, 3], ['clignements', 'clign.', 10, 2],
  ['mur', 'mur', 4, 4], ['entropie', 'entropie', 4, 5], ['sync', 'sync', 5, 5], ['latence', 'outil', 5, 4],
  ['messages', 'msg', 3, 6], ['clics', 'touché', 3, 6], ['fps', 'fps', 2, 7], ['pid', 'pid', 5, 8], ['mem', 'mem', 10, 9],
];
const signed = v => (v < 0 ? '-' : '+') + String(Math.min(999, Math.round(Math.abs(v)))).padStart(3, '0');
// Bruit lisse et déterministe (mêmes entrées, mêmes valeurs : testable).
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const wobble = (t, period, seed = 0) => { const i = Math.floor(t / period), f = t / period - i, k = f * f * (3 - 2 * f); return hash(i + seed) * (1 - k) + hash(i + 1 + seed) * k; };

// Humeur affichée selon ce que fait l’œil.
export function mood(m) {
  if (m.irritation > 0.2) return 'agacé';
  if (m.slit > 0.2) return 'prédateur';
  if (m.startle > 0.2) return 'surpris';
  if (m.glitch > 0.3) return 'instable';
  if (m.mode === 'connecting' || (m.reveal ?? 1) < 0.5) return 'enfoui';
  return { thinking: 'pensif', speaking: 'bavard', idle: 'somnole', error: 'contrarié', ended: 'absent' }[m.mode] || (m.phase === 'saccade' ? 'aux aguets' : 'méfiant');
}
// Pouls de l’œil : calme ~62 bpm, s’emballe quand on le touche ou l’agace.
export const pulse = (m, now = 0) => Math.round(60 + 6 * wobble(now, 2300, 3) + (m.mode === 'speaking' ? 12 : 0) + 45 * (m.irritation || 0) + 35 * (m.startle || 0) + 20 * (m.slit || 0));

export function stripValues(m, { sessionMs = 0, mode = 'voix', now = 0, fps = 30, pokes = 0, toolMs = null, messages = 0, pid = 4271 } = {}) {
  const raw = {
    session: clock(sessionMs), mode, humeur: mood(m),
    regard: `${signed(m.gazePx?.[0] || 0)} ${signed(-(m.gazePx?.[1] || 0))}`,
    phase: m.phase === 'saccade' ? 'saccade' : 'fixation',
    fixation: `${(Math.min(99.9, (m.fixationMs || 0) / 1000)).toFixed(1)}s`,
    pupille: `${Math.round(m.pupilPx || 0)}px`,
    paupiere: `${Math.round(Math.min(1, m.lidPct ?? m.open ?? 0) * 100)}%`,
    voix: `${Math.round((m.amplitude || 0) * 100)}%`,
    pouls: `${pulse(m, now)}bpm`,
    saccades: String(m.saccades || 0),
    clignements: `${m.blinks || 0} · ${((m.nextBlinkMs || 0) / 1000).toFixed(1)}s`,
    mur: `${Math.round((1 - (m.reveal ?? 1)) * 100)}%`,
    entropie: Math.min(0.99, 0.4 + 0.5 * wobble(now, 1700, 11) + 0.1 * (m.glitch || 0)).toFixed(2),
    sync: `${(97 + 3 * wobble(now, 900, 23) - 30 * (m.glitch || 0)).toFixed(1)}%`,
    latence: toolMs == null ? '—' : `${Math.round(toolMs)}ms`,
    messages: String(messages), clics: String(pokes), fps: String(Math.round(fps)), pid: String(pid),
    mem: '0x7ffe' + Math.floor(wobble(now, 400, 41) * 0xffff).toString(16).padStart(4, '0'),
  };
  return Object.fromEntries(STRIP.map(([key, , width]) => [key, raw[key].slice(0, width).padStart(width, ' ')]));
}

// Glitch du bandeau : une partie des caractères devient du bruit, la longueur ne change pas.
const NOISE = '█▓▒░#@%&$?!<>/\\01';
export function corrupt(text, random = Math.random, rate = 0.45) {
  return [...text].map(c => c !== ' ' && random() < rate ? NOISE[Math.floor(random() * NOISE.length)] : c).join('');
}
