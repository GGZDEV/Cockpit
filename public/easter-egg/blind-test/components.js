// CO-104 : composants d'affichage du blind test — fonctions pures (état → HTML), sans DOM.
// BlindTestModal (game.js) les assemble et met à jour le DOM par différence (morph), si bien que l'égaliseur, la barre de
// temps et le champ de saisie gardent leur animation, leur transition et le focus d'une seconde à l'autre.
import { ROUND_SECONDS, MAX_HINTS, HINT_COST, atStake, verdict, multiplier } from './store.js';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Icônes SVG au trait (24×24, currentColor).
const PATHS = {
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  hint: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2V16h5v-.2c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z"/>',
  replay: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  skip: '<path d="M5 5l9 7-9 7z"/><path d="M19 5v14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  cross: '<path d="M7 7l10 10M17 7L7 17"/>',
  question: '<path d="M9.2 9a3 3 0 1 1 4.3 2.7c-.9.4-1.5 1.2-1.5 2.1v.4"/><path d="M12 18h.01"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
  list: '<path d="M4 6h11M4 12h11M4 18h7"/><circle cx="18" cy="17" r="2.5"/><path d="M20.5 17V7l-3 1"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8"/>',
};
export const icon = (name, size = 20) => `<svg class="bt-ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

const STATUS_LABEL = { full: 'réussie', half: 'partielle', miss: 'ratée' };
const fmtMult = m => '×' + String(m).replace('.', ',');
const initials = s => String(s || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

export const CloseButton = () => `<button type="button" class="bt-x" data-bt="quit" aria-label="Fermer le blind test">${icon('close')}</button>`;

// 1–2. En-tête (kicker, titre, score, fermer) et barre méta (manches, série).
export function RoundHeader({ state, playlist }) {
  const { index, total, score, streak, history, phase } = state;
  const bars = Array.from({ length: total }, (_, i) => {
    const played = history[i], live = i === index && phase === 'round';
    const cls = played ? 'is-' + played.status : live ? 'is-current' : 'is-next';
    const label = played ? `Manche ${i + 1} ${STATUS_LABEL[played.status]}` : live ? `Manche ${i + 1} en cours` : `Manche ${i + 1} à venir`;
    return `<i class="bt-pip ${cls}" title="${label}"></i>`;
  }).join('');
  const hot = streak >= 3;
  return `<header class="bt-head" data-key="round-head">
      <div class="bt-head-main"><p class="bt-kicker">Mode secret · ${esc(playlist.title)}</p><h1 class="bt-h1">Blind test</h1></div>
      <div class="bt-head-side"><div class="bt-scorebox" aria-live="polite"><b class="bt-num">${score}</b><span>points</span></div>${CloseButton()}</div>
    </header>
    <div class="bt-meta" data-key="round-meta">
      <div class="bt-rounds"><span>Manche <b>${index + 1}</b>/${total}</span><span class="bt-pips" role="img" aria-label="${history.length} manche${history.length > 1 ? 's' : ''} jouée${history.length > 1 ? 's' : ''} sur ${total}">${bars}</span></div>
      <span class="bt-streak${hot ? ' is-hot' : ''}">Série ${fmtMult(streak)} · bonus ${fmtMult(multiplier(streak))}</span>
    </div>`;
}

const EQ_BARS = 12;
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const EQ_COLORS = Array.from({ length: EQ_BARS }, (_, i) => `rgb(${mix([34, 211, 107], [167, 139, 250], i / (EQ_BARS - 1)).join(',')})`);

function Chip(kind, label, found, value, revealed) {
  const state = found ? 'is-ok' : revealed ? 'is-miss' : '';
  return `<span class="bt-chip ${state}" data-key="chip-${kind}">${icon(found ? 'check' : revealed ? 'cross' : 'question', 16)}<span>${label}</span>${found ? `<b>${esc(value)}</b>` : ''}</span>`;
}

// 3. Player : égaliseur, chrono, points en jeu, barre de temps, puces Artiste / Titre et indices.
export function Player({ state }) {
  const r = state.cur, revealed = state.phase !== 'round';
  const left = r.left, urgent = !revealed && r.live && left <= 5;
  const stake = revealed ? 0 : atStake(r.found, left, r.mult);
  const playing = r.live && !revealed;
  return `<section class="bt-player" data-key="player" aria-label="Lecteur">
      <div class="bt-player-top">
        <div class="bt-eq${playing ? ' is-live' : ''}" aria-hidden="true">${EQ_COLORS.map((c, i) => `<i style="--c:${c};--n:${i}"></i>`).join('')}</div>
        <div class="bt-clock${urgent ? ' is-urgent' : ''}">
          <b class="bt-num" role="timer" aria-label="${left} secondes restantes">${left}<small>s</small></b>
          <span>${revealed ? 'manche terminée' : `${stake} pts en jeu`}</span>
        </div>
      </div>
      <div class="bt-progress" aria-hidden="true"><i style="width:${(left / ROUND_SECONDS) * 100}%"></i></div>
      <div class="bt-chips">${Chip('artist', 'Artiste', r.found.artist, r.track.artist, revealed)}${Chip('title', 'Titre', r.found.title, r.track.title, revealed)}</div>
      ${r.hints.length ? `<ul class="bt-hints" aria-label="Indices">${r.hints.map((h, i) => `<li><span>${i === 0 ? 'Titre' : 'Artiste'}</span><b>${esc(i === 0 ? h : `commence par « ${h} »`)}</b></li>`).join('')}</ul>` : ''}
    </section>`;
}

// 4. Saisie : champ (label invisible), Valider, ligne de retour.
export function AnswerInput({ state }) {
  const r = state.cur, on = r.live;
  return `<form class="bt-answer" data-key="answer" data-bt-form="guess" autocomplete="off">
      <div class="bt-answer-row">
        <label class="sr-only" for="bt-guess">Votre réponse : artiste, titre ou les deux</label>
        <input id="bt-guess" name="guess" class="bt-input${r.error ? ' is-error' : ''}" placeholder="Artiste, titre ou les deux" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send"${r.error ? ' aria-invalid="true"' : ''} aria-describedby="bt-feedback"${on ? '' : ' disabled'}>
        <button type="submit" class="bt-btn bt-primary"${on ? '' : ' disabled'}>Valider</button>
      </div>
      <p id="bt-feedback" class="bt-feedback is-${r.feedback.kind}" aria-live="polite">${esc(r.feedback.text)}</p>
    </form>`;
}

// Révélation : pochette, « C'était », titre, artiste · année, gain de la manche et détail des points.
export function RevealCard({ state, liked }) {
  const r = state.cur, t = r.track, res = r.result, b = res.breakdown;
  const art = t.art ? `<img class="bt-art" src="${esc(t.art)}" alt="Pochette de ${esc(t.album || t.title)}">` : `<span class="bt-art bt-art-ph" aria-hidden="true">${esc(initials(t.artist))}</span>`;
  const row = (label, value, cls = '') => `<li class="${cls}"><span>${label}</span><b>${value}</b></li>`;
  const rows = [
    row('Artiste', b.artist ? '+' + b.artist : '—', b.artist ? 'is-ok' : 'is-off'),
    row('Titre', b.title ? '+' + b.title : '—', b.title ? 'is-ok' : 'is-off'),
    row('Rapidité', b.speed ? '+' + b.speed : '—', b.speed ? 'is-ok' : 'is-off'),
    b.hints ? row('Indice' + (r.hints.length > 1 ? 's' : ''), '−' + b.hints, 'is-bad') : '',
    row('Multiplicateur', fmtMult(b.mult), b.mult > 1 ? 'is-hot' : ''),
    row('Total', (res.net > 0 ? '+' : '') + res.net, 'is-total'),
  ].join('');
  const canLike = !!t.id && liked !== undefined;
  return `<section class="bt-reveal is-${res.status}" data-key="reveal-${state.index}" aria-live="polite">
      <div class="bt-reveal-main">
        ${art}
        <div class="bt-reveal-text"><p class="bt-was">C'était</p><p class="bt-r-title">${esc(t.title)}</p><p class="bt-r-artist">${esc([t.artist, t.year].filter(Boolean).join(' · '))}</p></div>
        <p class="bt-r-pts${res.net > 0 ? '' : ' is-zero'}"><b class="bt-num">${res.net > 0 ? '+' : ''}${res.net}</b> cette manche</p>
      </div>
      <ul class="bt-breakdown" aria-label="Détail des points">${rows}</ul>
      ${canLike ? `<button type="button" class="bt-btn bt-secondary bt-like${liked ? ' is-on' : ''}" data-bt="like"${liked ? ' disabled' : ''}>${icon('heart', 18)}<span>${liked ? 'Ajouté à vos titres likés' : 'Ajouter à mes titres likés'}</span></button>` : ''}
    </section>`;
}

// 5. Pied : indice et réécoute à gauche ; Passer → Manche suivante à droite.
export function RoundFooter({ state }) {
  const r = state.cur, revealed = state.phase !== 'round', last = state.index + 1 >= state.total;
  const hintOff = revealed || !r.live || r.hints.length >= MAX_HINTS;
  const right = r.failure
    ? `<button type="button" class="bt-btn bt-secondary" data-bt="retry">${icon('replay', 18)}<span>Réessayer</span></button><button type="button" class="bt-btn bt-outline" data-bt="skip">Passer</button>`
    : revealed
      ? `<button type="button" class="bt-btn bt-primary" data-bt="next"><span>${last ? 'Voir les résultats' : 'Manche suivante'}</span>${icon('arrow', 18)}</button>`
      : `<button type="button" class="bt-btn bt-outline" data-bt="skip">${icon('skip', 18)}<span>Passer</span></button>`;
  return `<footer class="bt-foot" data-key="round-foot">
      <div class="bt-foot-left">
        <button type="button" class="bt-btn bt-secondary" data-bt="hint"${hintOff ? ' disabled' : ''} aria-label="Indice, moins ${HINT_COST} points (${MAX_HINTS - r.hints.length} restant${MAX_HINTS - r.hints.length > 1 ? 's' : ''})">${icon('hint', 18)}<span>Indice −${HINT_COST}</span></button>
        <button type="button" class="bt-btn bt-secondary" data-bt="replay-track"${r.live || revealed ? '' : ' disabled'}>${icon('replay', 18)}<span>Réécouter</span></button>
      </div>
      <div class="bt-foot-right">${right}</div>
    </footer>`;
}

// Écran « En jeu » / révélation.
export const RoundScreen = vm => `<div class="bt-screen bt-round" data-key="round">
    ${RoundHeader(vm)}${Player(vm)}${vm.state.phase === 'round' ? AnswerInput(vm) : RevealCard(vm)}${RoundFooter(vm)}
  </div>`;

const fmtTime = s => s == null ? '—' : (Math.round(s * 10) / 10).toString().replace('.', ',') + ' s';

// Écran de fin de partie.
export function ResultsScreen({ playlist, summary, record, shareNote = '' }) {
  const s = summary;
  const stat = (label, value) => `<div class="bt-stat"><b class="bt-num">${value}</b><span>${label}</span></div>`;
  const rounds = s.rounds.map((h, i) => `<li class="is-${h.status}">
      <i class="bt-dot" role="img" aria-label="Manche ${STATUS_LABEL[h.status]}"></i><span class="bt-n">${i + 1}</span>
      <span class="bt-line" title="${esc(h.track.title)} — ${esc(h.track.artist)}">${esc(h.track.title)} — ${esc(h.track.artist)}</span>
      <b class="bt-num">${h.points > 0 ? '+' : ''}${h.points}</b></li>`).join('');
  return `<div class="bt-screen bt-results" data-key="results">
      <header class="bt-head">
        <div class="bt-head-main"><p class="bt-kicker">Partie terminée · ${esc(playlist.title)}</p><h1 class="bt-h1">${verdict(s.score, s.total)}</h1>
          ${record?.isRecord && record.previous > 0 ? `<p class="bt-record">${icon('trophy', 18)}<span>Nouveau record perso — +${record.delta} pts</span></p>`
            : record?.isRecord ? `<p class="bt-record">${icon('trophy', 18)}<span>Premier record perso sur cette playlist</span></p>`
            : record?.previous ? `<p class="bt-best">Record perso : ${record.previous} pts</p>` : ''}
        </div>
        <div class="bt-head-side">${CloseButton()}</div>
      </header>
      <p class="bt-final"><b class="bt-num">${s.score}</b><span>points</span></p>
      <div class="bt-stats">${stat('Sans-faute', `${s.full}/${s.total}`)}${stat('Temps moyen', fmtTime(s.avgTime))}${stat('Meilleure série', s.bestStreak)}${stat('Indices utilisés', s.hintsUsed)}</div>
      <ol class="bt-recap" aria-label="Détail des manches">${rounds}</ol>
      <p class="bt-share-note" aria-live="polite">${esc(shareNote)}</p>
      <footer class="bt-foot bt-foot-end">
        <button type="button" class="bt-btn bt-secondary" data-bt="change">${icon('list', 18)}<span>Changer de playlist</span></button>
        <button type="button" class="bt-btn bt-secondary" data-bt="share">${icon('share', 18)}<span>Défier quelqu'un</span></button>
        <button type="button" class="bt-btn bt-primary" data-bt="again">${icon('replay', 18)}<span>Rejouer</span></button>
      </footer>
    </div>`;
}

export const shareText = ({ playlist, summary }) =>
  `Blind test « ${playlist.title} » : ${summary.score} points, ${summary.full}/${summary.total} sans-faute. À toi de faire mieux !`;
