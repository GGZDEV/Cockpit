// CO-111 : sur un écran tactile, Cockpit se comporte comme une application, pas comme une page web.
// Plus de zoom : ni pincement (Safari iOS ignore user-scalable=no : ses événements « gesture » sont annulés ;
// les navigateurs Android suivent la balise viewport), ni double toucher (touch-action:manipulation, voir phone.css),
// ni agrandissement automatique au focus d'un champ (maximum-scale=1). Les cartes, Excalidraw et les jeux gèrent
// eux-mêmes leurs gestes : un pincement reste transmis à leurs gestionnaires, seul le zoom de la page est bloqué.
// Syntaxe volontairement ancienne : chargé avant l'application, comme boot-guard.js.
(function () {
  // Exception : une capture agrandie (visionneuse des pièces jointes) se zoome au pincement pour en lire les détails.
  var zoomable = function (e) { return !!(e.target && e.target.closest && e.target.closest('.pj-lightbox')); };
  var stop = function (e) { if (!zoomable(e)) e.preventDefault(); };
  var options = { passive: false };
  try {
    document.addEventListener('gesturestart', stop, options);
    document.addEventListener('gesturechange', stop, options);
    document.addEventListener('gestureend', stop, options);
    // Pincement à deux doigts sur la page (navigateurs qui ignorent la balise viewport) : seul le zoom est annulé.
    document.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length > 1 && e.cancelable && !zoomable(e)) e.preventDefault(); }, options);
  } catch (e) { /* navigateur sans événements tactiles */ }

  // Disposition Téléphone : les fenêtres sont des feuilles posées en bas de l'écran (phone.css). On les referme en les
  // tirant vers le bas par leur en-tête, comme sur iOS ; relâchée avant le seuil, la feuille reprend sa place.
  var drag = null;
  // Prise : l'en-tête de la feuille, ou sa bande haute (poignée) quand le toucher vise la feuille elle-même.
  function sheetOf(target, y) {
    if (!document.body || document.body.getAttribute('data-profile') !== 'phone' || !target || !target.closest) return null;
    var sheet = target.closest('dialog[open]') || target.closest('.ast');
    if (!sheet || sheet.classList.contains('settings-dialog') || sheet.classList.contains('pj-lightbox')) return null;
    if (target.closest('button, a, input, select, textarea, label')) return null;
    var grip = target.closest('.dialog-heading, .ast-top') || (sheet.getBoundingClientRect && y - sheet.getBoundingClientRect().top < 56);
    return grip ? sheet : null;
  }
  document.addEventListener('touchstart', function (e) {
    var sheet = e.touches.length === 1 && sheetOf(e.target, e.touches[0].clientY);
    drag = sheet ? { sheet: sheet, y: e.touches[0].clientY, dy: 0 } : null;
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!drag) return;
    drag.dy = Math.max(0, e.touches[0].clientY - drag.y);
    drag.sheet.style.transition = 'none';
    drag.sheet.style.transform = 'translateY(' + drag.dy + 'px)';
  }, { passive: true });
  function release() {
    if (!drag) return;
    var sheet = drag.sheet, gone = drag.dy > 90;
    drag = null;
    // Même question qu'avec Échap si une saisie n'est pas enregistrée (layers.js) : refusée, la feuille reprend sa place.
    if (gone && sheet.dispatchEvent && !sheet.dispatchEvent(new Event('cancel', { cancelable: true }))) gone = false;
    sheet.style.transition = 'transform .2s ease';
    sheet.style.transform = gone ? 'translateY(100%)' : '';
    setTimeout(function () {
      sheet.style.transition = ''; sheet.style.transform = '';
      if (gone && sheet.open) sheet.close();
      else if (gone && !sheet.close) sheet.dispatchEvent(new Event('sheet-close')); // assistant (voice/chat.js)
    }, 200);
  }
  document.addEventListener('touchend', release, { passive: true });
  document.addEventListener('touchcancel', release, { passive: true });

  // Clavier ouvert (un champ de saisie a le focus) : body.kb-open. Sur téléphone, le dock et le bouton de l'assistant
  // s'effacent (phone.css) : sur Android ils restaient collés au-dessus du clavier et mangeaient la place de la saisie.
  var typing = function (el) {
    if (!el || !el.matches) return false;
    if (el.isContentEditable) return true;
    return el.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="image"])') && !el.readOnly && !el.disabled;
  };
  // Dans un cadre (page Agents), c'est l'application autour qui efface son dock ; un cadre retiré en pleine saisie le rend.
  var outer = document, framed = false;
  try { framed = window.parent !== window; if (framed) outer = window.parent.document; } catch (e) { /* hors navigateur */ }
  var keyboard = function (on) { if (outer.body) outer.body.classList[on ? 'add' : 'remove']('kb-open'); };
  document.addEventListener('focusin', function (e) { if (typing(e.target)) keyboard(true); });
  document.addEventListener('focusout', function () {
    setTimeout(function () { if (!typing(document.activeElement)) keyboard(false); }, 60);
  });
  if (framed) window.addEventListener('pagehide', function () { keyboard(false); });
})();
