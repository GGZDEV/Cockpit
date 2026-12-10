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

// Bandeau : libellé, largeur fixe en caractères (rien ne bouge quand les valeurs changent).
export const STRIP = [
  ['session', 'session', 5], ['mode', 'mode', 5], ['regard', 'regard', 9], ['phase', 'état', 8], ['fixation', 'fixation', 5],
  ['pupille', 'pupille', 4], ['paupiere', 'paupière', 4], ['voix', 'voix', 4], ['saccades', 'saccades', 5], ['clignements', 'clignements', 16],
];
const signed = v => (v < 0 ? '-' : '+') + String(Math.min(999, Math.round(Math.abs(v)))).padStart(3, '0');
export function stripValues(m, { sessionMs = 0, mode = 'voix' } = {}) {
  const raw = {
    session: clock(sessionMs), mode,
    regard: `${signed(m.gazePx?.[0] || 0)} ${signed(-(m.gazePx?.[1] || 0))}`,
    phase: m.phase === 'saccade' ? 'saccade' : 'fixation',
    fixation: `${(Math.min(99.9, (m.fixationMs || 0) / 1000)).toFixed(1)}s`,
    pupille: `${Math.round(m.pupilPx || 0)}px`,
    paupiere: `${Math.round(Math.min(1, m.lidPct ?? m.open ?? 0) * 100)}%`,
    voix: `${Math.round((m.amplitude || 0) * 100)}%`,
    saccades: String(m.saccades || 0),
    clignements: `${m.blinks || 0} · dans ${((m.nextBlinkMs || 0) / 1000).toFixed(1)}s`,
  };
  return Object.fromEntries(STRIP.map(([key, , width]) => [key, raw[key].slice(0, width).padStart(width, ' ')]));
}
