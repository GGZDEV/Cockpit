// CO-163 : ce qui s'ouvre par-dessus une page (article, fiche d'un jeu, conversation, fenêtre, navigateur intégré).
// Le geste « retour » du téléphone, ou le bouton Retour du navigateur, ferme la couche du dessus au lieu de quitter Cockpit.
const open = []; // { id, close }, la dernière au-dessus
const web = typeof window !== 'undefined' && typeof history !== 'undefined';
let depth = web ? Number(history.state?.cockpitLayer) || 0 : 0; // entrées d'historique ajoutées ici, encore à remonter

export function openLayer(id, close) {
  const known = open.find(l => l.id === id); if (known) { known.close = close; return; }
  open.push({ id, close });
  while (web && depth < open.length) history.pushState({ ...history.state, cockpitLayer: ++depth }, '');
}
// Fermée à l'écran : son entrée d'historique reste et servira à la couche suivante.
export function closeLayer(id) { const i = open.findIndex(l => l.id === id); if (i >= 0) open.splice(i, 1); }

if (web) window.addEventListener('popstate', event => {
  const next = Number(event.state?.cockpitLayer) || 0, back = next < depth; depth = next;
  // Une couche peut refuser de se fermer (false) : une saisie est en cours. Elle reprend alors sa place.
  if (back) do { const top = open.pop(); if (top?.close() === false) return openLayer(top.id, top.close); } while (open.length > depth);
});

// Texte saisi et pas encore enregistré : seulement ce qui a vraiment été écrit (un mot de passe rempli par le navigateur ne
// compte pas). Un champ qui garde son brouillon (Projets) porte data-pj-draft.
const written = new WeakSet();
if (web) document.addEventListener('beforeinput', e => written.add(e.target), true);
const typed = dialog => [...dialog.querySelectorAll('form :is(input,textarea):not([data-pj-draft])')]
  .some(el => written.has(el) && /^(textarea|text|url|password|email|number|tel)$/.test(el.type) && el.value.trim() && el.value !== el.defaultValue);
export const mayLeave = dialog => !typed(dialog) || confirm('Fermer sans enregistrer votre saisie ?');
// Toucher à côté ferme la fenêtre, à condition d'avoir aussi commencé à côté : une sélection de texte relâchée dehors
// ne la ferme plus. À côté, Échap ou feuille tirée vers le bas (touch-guard.js) : une saisie n'est jamais jetée sans demander.
export function closeOutside(dialog) {
  dialog.addEventListener('cancel', e => { if (e.target === dialog && !mayLeave(dialog)) e.preventDefault(); });
  let started = false;
  const outside = e => { if (e.target !== dialog) return false; const r = dialog.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  dialog.addEventListener('pointerdown', e => { started = outside(e); });
  dialog.addEventListener('click', e => {
    const leave = started && outside(e); started = false;
    if (leave && mayLeave(dialog)) dialog.close();
  });
}
