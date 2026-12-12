// CO-109 : mode édition du « Boss Eye » — panneau de curseurs (look.js) posé sur le jeu, qui tourne derrière en
// écran test : on règle et on voit le résultat à l’image suivante. Ouverture : touche V en jeu, bouton « apparence »
// de la pause, ou « ./boss edit » dans le terminal. Les réglages sont gardés dans le navigateur (localStorage).
// Double-clic sur un curseur : valeur d’origine. Rien ici ne touche à l’équilibrage du jeu.
import { LOOK_PARAMS, LOOK_GROUPS, PRESETS, normalize, diff, clampParam } from './look.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (p, v) => p.type === 'bool' ? (v ? 'oui' : 'non') : (p.step >= 1 ? String(Math.round(v)) : v.toFixed(p.step < 0.5 ? 2 : 1)) + p.unit;

// look : objet modifié en place ; onChange(look, key) à chaque mouvement ; tools : boutons de l’écran test
// [{ id, label, title, pressed?: () => bool, run() }].
export function createLookEditor({ look, onChange = () => {}, tools = [], onClose = () => {} }) {
  const el = document.createElement('section');
  el.className = 'boss-look'; el.hidden = true; el.setAttribute('aria-label', 'Mode édition : apparence du jeu');
  const groups = LOOK_GROUPS.map((g, i) => `<details${i < 2 ? ' open' : ''}><summary>${esc(g)}</summary>${
    LOOK_PARAMS.filter(p => p.group === g).map(p => p.type === 'bool'
      ? `<label><span>${esc(p.label)}</span><input type="checkbox" data-k="${p.key}"></label>`
      : `<label title="${esc(p.label)} — double-clic : valeur d’origine (${fmt(p, p.def)})"><span>${esc(p.label)}</span><output data-o="${p.key}"></output><input type="range" data-k="${p.key}" min="${p.min}" max="${p.max}" step="${p.step}"></label>`).join('')
  }</details>`).join('');
  el.innerHTML = `
    <header><b>MODE ÉDITION</b><button type="button" data-a="min" title="Réduire le panneau" aria-label="Réduire">_</button><button type="button" data-a="close" title="Fermer (V ou Échap)" aria-label="Fermer">×</button></header>
    <div class="bl-test" role="toolbar" aria-label="Écran test">${tools.map(t => `<button type="button" data-t="${t.id}" title="${esc(t.title || t.label)}"${t.pressed ? ' aria-pressed="false"' : ''}>${esc(t.label)}</button>`).join('')}</div>
    <div class="bl-body">${groups}</div>
    <div class="bl-foot">
      <select data-a="preset" aria-label="Préréglage"><option value="">préréglage…</option>${Object.keys(PRESETS).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('')}</select>
      <button type="button" data-a="reset" title="Revenir au rendu d’origine">défaut</button>
      <button type="button" data-a="copy" title="Copier les réglages (JSON)">copier</button>
      <button type="button" data-a="paste" title="Coller des réglages (JSON)">coller</button>
    </div>
    <div class="bl-note">double-clic : valeur d’origine · V : fermer · sauvegarde auto</div>`;
  const inputs = [...el.querySelectorAll('[data-k]')], outputs = Object.fromEntries([...el.querySelectorAll('[data-o]')].map(o => [o.dataset.o, o]));
  const byKey = Object.fromEntries(LOOK_PARAMS.map(p => [p.key, p]));

  function sync() {
    for (const i of inputs) {
      const p = byKey[i.dataset.k], v = look[p.key];
      if (i.type === 'checkbox') i.checked = !!v; else if (document.activeElement !== i || +i.value !== v) i.value = v;
      const o = outputs[p.key]; if (o) { o.textContent = fmt(p, v); o.classList.toggle('is-mod', Math.abs(v - p.def) > 1e-9); }
    }
    for (const t of tools) if (t.pressed) el.querySelector(`[data-t="${t.id}"]`)?.setAttribute('aria-pressed', String(!!t.pressed()));
  }
  function set(key, v) {
    const c = clampParam(key, v); if (c === null) return;
    look[key] = +c.toFixed(4); sync(); onChange(look, key);
  }
  function replace(partial) { Object.assign(look, normalize(partial)); sync(); onChange(look, null); }

  el.addEventListener('input', e => { const k = e.target.dataset?.k; if (k) set(k, e.target.type === 'checkbox' ? e.target.checked : e.target.value); });
  el.addEventListener('dblclick', e => { const k = e.target.dataset?.k; if (k) set(k, byKey[k].def); });
  el.addEventListener('change', e => { if (e.target.dataset?.a === 'preset' && e.target.value) { replace(PRESETS[e.target.value]); e.target.value = ''; } });
  el.addEventListener('click', async e => {
    const t = e.target.closest('[data-t]'), a = e.target.closest('button[data-a]')?.dataset.a;
    if (t) { tools.find(x => x.id === t.dataset.t)?.run(); sync(); return; }
    if (a === 'close') api.close();
    else if (a === 'min') el.classList.toggle('is-min');
    else if (a === 'reset') replace({});
    else if (a === 'copy') {
      const json = JSON.stringify(diff(look));
      try { await navigator.clipboard.writeText(json); flash(e.target, 'copié'); } catch { globalThis.prompt?.('Réglages (JSON) :', json); }
    } else if (a === 'paste') {
      const txt = globalThis.prompt?.('Coller les réglages (JSON) :', '');
      if (!txt) return;
      try { replace(JSON.parse(txt)); flash(e.target, 'ok'); } catch { flash(e.target, 'invalide'); }
    }
  });
  // Le panneau garde la souris pour lui (le jeu ne tire pas en réglant un curseur).
  for (const ev of ['pointerdown', 'pointerup', 'contextmenu', 'wheel']) el.addEventListener(ev, e => e.stopPropagation());
  function flash(btn, text) { const old = btn.textContent; btn.textContent = text; setTimeout(() => { btn.textContent = old; }, 900); }

  const api = {
    el, sync,
    get open() { return !el.hidden; },
    show() { if (!el.hidden) return; el.hidden = false; sync(); },
    close() { if (el.hidden) return; el.hidden = true; onClose(); },
    toggle() { if (el.hidden) api.show(); else api.close(); },
    reset() { replace({}); },
  };
  return api;
}
