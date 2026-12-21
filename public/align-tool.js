// CO-141 · La Règle : outil d'alignement intégré à Cockpit, pour tout régler soi-même au pixel près.
//   - Défauts : l'audit de align-audit.js (bords presque alignés, centres décalés, espacements irréguliers, débordements),
//     dessinés sur la page ; un clic sélectionne l'élément fautif.
//   - Inspecter : survol = boîte, marges, remplissage, taille et repères prolongés sur tout l'écran ; clic = sélection ;
//     avec un élément sélectionné, le survol d'un autre montre les distances entre les deux.
//   - Élément : marges, remplissage, taille, espace, texte, arrondi, alignements, décalage (flèches du clavier, Maj = 8 px),
//     pour cet élément, ses semblables ou partout, sur ce thème et cet écran ou partout. Aperçu immédiat, enregistré dans Cockpit.
//   - Réglages : la liste de tout ce qui a été changé, à retirer ou à copier en CSS.
// Ouverture : Paramètres › Apparence › Règle d'alignement, Alt+Maj+R, ou ?regle dans l'adresse. Rien de la Règle n'est audité.
import { esc } from './core.js';
import { overrides, saveOverrides, previewOverrides, toCss, savedRemotely, safeSelector } from './ui-overrides.js';

const NUMERIC = [
  ['Décalage', [['translate-x', 'X'], ['translate-y', 'Y']]],
  ['Marges', [['margin-top', 'Haut'], ['margin-right', 'Droite'], ['margin-bottom', 'Bas'], ['margin-left', 'Gauche']]],
  ['Remplissage', [['padding-top', 'Haut'], ['padding-right', 'Droite'], ['padding-bottom', 'Bas'], ['padding-left', 'Gauche']]],
  ['Taille', [['width', 'Largeur'], ['height', 'Hauteur'], ['gap', 'Espace'], ['border-radius', 'Arrondi']]],
  ['Texte', [['font-size', 'Taille'], ['line-height', 'Interligne']]]
];
const CHOICES = [
  ['align-items', 'Aligner les enfants', ['', 'flex-start', 'center', 'flex-end', 'baseline', 'stretch']],
  ['justify-content', 'Répartir les enfants', ['', 'flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly']],
  ['align-self', 'S’aligner soi-même', ['', 'auto', 'flex-start', 'center', 'flex-end', 'baseline', 'stretch']],
  ['text-align', 'Texte', ['', 'left', 'center', 'right']]
];
const CHOICE_LABELS = { '': '—', 'flex-start': 'début', center: 'centre', 'flex-end': 'fin', baseline: 'ligne de base', stretch: 'étirer', auto: 'auto', 'space-between': 'entre', 'space-around': 'autour', 'space-evenly': 'égal', left: 'gauche', right: 'droite' };
const THEME_NAMES = { instrument: 'Instrument', feedme: 'Graphite', home: 'Verre' };
const PROFILE_NAMES = { desktop: 'Bureau', tablet: 'Tablette', phone: 'Téléphone', compact: 'Compact' };
const RULE_COLORS = { edge: '#ff2d55', center: '#ff2d55', gap: '#bf5af2', overflow: '#ff9f0a', clip: '#ff9f0a', overlap: '#ff453a', truncate: '#ffd60a' };

let state = null;
const $ = (sel, rootEl = state?.panel) => rootEl?.querySelector(sel);
const own = el => !!el?.closest?.('[data-align-tool]');
const px = v => Math.round(v * 10) / 10;

async function auditEngine() {
  if (globalThis.CockpitAlign) return globalThis.CockpitAlign;
  await new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = new URL('align-audit.js', location.href).href; s.onload = resolve; s.onerror = () => reject(new Error('align-audit.js introuvable')); document.head.append(s); });
  return globalThis.CockpitAlign;
}

export const alignToolOpen = () => !!state;
export function toggleAlignTool() { return state ? closeAlignTool() : openAlignTool(); }

export async function openAlignTool() {
  if (state) return;
  const engine = await auditEngine();
  state = { engine, tab: 'issues', issues: [], selected: null, hover: null, inspect: false, grid: false, outlines: false, marks: true, scopeTheme: true, scopeProfile: true, target: 'similar', timers: [], off: [] };
  const style = document.createElement('style'); style.setAttribute('data-align-tool', ''); style.setAttribute('data-align-ignore', ''); style.textContent = STYLES;
  const layer = document.createElement('div'); layer.className = 'rg-layer'; layer.setAttribute('data-align-tool', ''); layer.setAttribute('data-align-ignore', ''); layer.setAttribute('aria-hidden', 'true');
  const panel = document.createElement('aside'); panel.className = 'rg'; panel.setAttribute('data-align-tool', ''); panel.setAttribute('data-align-ignore', ''); panel.setAttribute('aria-label', 'Règle d’alignement');
  document.head.append(style); document.body.append(layer, panel);
  Object.assign(state, { style, layer, panel });
  renderPanel();
  bind();
  runAudit();
}
export function closeAlignTool() {
  if (!state) return;
  for (const off of state.off) off();
  for (const t of state.timers) clearInterval(t);
  state.style.remove(); state.layer.remove(); state.panel.remove();
  document.documentElement.classList.remove('rg-outlines', 'rg-inspecting');
  state = null;
}

// ----- Audit et repères ------------------------------------------------------------------------------------
function runAudit() {
  if (!state) return;
  const issues = state.engine.audit(document.body);
  state.issues = issues.map(issue => ({ ...issue, offA: offset(issue.elA, issue.rectA), offB: offset(issue.elB, issue.rectB) }));
  if (state.tab === 'issues') renderBody();
  $('.rg-count').textContent = state.issues.length;
  $('.rg-count').classList.toggle('rg-zero', !state.issues.length);
  draw();
}
// Écart entre la boîte mesurée (texte, par exemple) et celle de l'élément : les repères suivent ensuite le défilement.
function offset(el, rect) {
  if (!el || !rect) return null;
  const r = el.getBoundingClientRect(), sx = scrollX, sy = scrollY;
  return { left: rect.left - (r.left + sx), top: rect.top - (r.top + sy), width: rect.width, height: rect.height };
}
function liveRect(el, off) {
  if (!el?.isConnected) return null;
  const r = el.getBoundingClientRect();
  return off ? { left: r.left + off.left, top: r.top + off.top, width: off.width, height: off.height } : { left: r.left, top: r.top, width: r.width, height: r.height };
}
const div = (cls, css, text) => { const d = document.createElement('div'); d.className = cls; if (css) d.style.cssText = css; if (text != null) d.textContent = text; return d; };
const at = r => `left:${r.left}px;top:${r.top}px;width:${Math.max(0, r.width)}px;height:${Math.max(0, r.height)}px`;
function draw() {
  if (!state) return;
  const layer = state.layer, parts = [];
  if (state.marks) for (const [n, issue] of state.issues.entries()) {
    const a = liveRect(issue.elA, issue.offA), b = liveRect(issue.elB, issue.offB), color = RULE_COLORS[issue.rule] || '#ff2d55';
    const hot = state.hot === n;
    if (!a) continue;
    parts.push(div('rg-box' + (hot ? ' rg-hot' : ''), at(a) + `;border-color:${color}`));
    if (b) parts.push(div('rg-box rg-box-b' + (hot ? ' rg-hot' : ''), at(b) + `;border-color:${color}`));
    // Les deux bords fautifs, prolongés l'un vers l'autre.
    if (b && issue.edge) {
      const span = issue.axis === 'x' ? [Math.min(a.top, b.top), Math.max(a.top + a.height, b.top + b.height)] : [Math.min(a.left, b.left), Math.max(a.left + a.width, b.left + b.width)];
      const pos = r => ({ left: r.left, right: r.left + r.width, cx: r.left + r.width / 2, top: r.top, bottom: r.top + r.height, cy: r.top + r.height / 2 })[issue.edge];
      for (const r of [a, b]) parts.push(issue.axis === 'x' ? div('rg-line', `left:${pos(r)}px;top:${span[0]}px;width:1px;height:${span[1] - span[0]}px;background:${color}`) : div('rg-line', `top:${pos(r)}px;left:${span[0]}px;height:1px;width:${span[1] - span[0]}px;background:${color}`));
    }
    parts.push(div('rg-tag', `left:${Math.max(0, Math.min(innerWidth - 72, a.left))}px;top:${Math.max(0, a.top - 16)}px;background:${color}`, `${n + 1} · ${issue.delta} px`));
  }
  const sel = state.selected?.isConnected ? state.selected : null;
  if (sel) parts.push(...boxModel(sel, 'rg-sel'), ...guides(sel.getBoundingClientRect(), 'rg-guide-sel'));
  const hov = state.inspect && state.hover?.isConnected && state.hover !== sel ? state.hover : null;
  if (hov) { parts.push(...boxModel(hov, 'rg-hov'), ...guides(hov.getBoundingClientRect(), 'rg-guide')); if (sel) parts.push(...distances(sel.getBoundingClientRect(), hov.getBoundingClientRect())); }
  layer.replaceChildren(...parts);
  if (state.grid) layer.prepend(div('rg-grid'));
}
// Boîte de l'élément : marges (orange), remplissage (vert), contenu, dimensions.
function boxModel(el, cls) {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el), n = k => parseFloat(cs[k]) || 0;
  const m = { t: n('marginTop'), r: n('marginRight'), b: n('marginBottom'), l: n('marginLeft') }, p = { t: n('paddingTop'), r: n('paddingRight'), b: n('paddingBottom'), l: n('paddingLeft') };
  const bw = { t: n('borderTopWidth'), r: n('borderRightWidth'), b: n('borderBottomWidth'), l: n('borderLeftWidth') };
  const out = [];
  if (m.t || m.r || m.b || m.l) out.push(div('rg-margin', `left:${r.left - m.l}px;top:${r.top - m.t}px;width:${r.width + m.l + m.r}px;height:${r.height + m.t + m.b}px;border-width:${Math.max(0, m.t)}px ${Math.max(0, m.r)}px ${Math.max(0, m.b)}px ${Math.max(0, m.l)}px`));
  if (p.t || p.r || p.b || p.l) out.push(div('rg-padding', `left:${r.left + bw.l}px;top:${r.top + bw.t}px;width:${r.width - bw.l - bw.r}px;height:${r.height - bw.t - bw.b}px;border-width:${p.t}px ${p.r}px ${p.b}px ${p.l}px`));
  out.push(div(cls, at(r)));
  out.push(div('rg-size', `left:${r.left}px;top:${r.top + r.height + 3}px`, `${px(r.width)} × ${px(r.height)}`));
  return out;
}
// Repères : les quatre bords de l'élément prolongés sur toute la fenêtre.
function guides(r, cls) {
  const W = innerWidth, H = innerHeight;
  return [div(cls, `left:${r.left}px;top:0;width:1px;height:${H}px`), div(cls, `left:${r.right - 1}px;top:0;width:1px;height:${H}px`),
    div(cls, `top:${r.top}px;left:0;height:1px;width:${W}px`), div(cls, `top:${r.bottom - 1}px;left:0;height:1px;width:${W}px`)];
}
// Distances entre la sélection et l'élément survolé (comme dans un logiciel de maquette).
function distances(a, b) {
  const out = [];
  const label = (x, y, v) => out.push(div('rg-dist-tag', `left:${x}px;top:${y}px`, px(v)));
  const hLine = (x1, x2, y) => { if (x2 - x1 < 0.5) return; out.push(div('rg-dist', `left:${x1}px;top:${y}px;width:${x2 - x1}px;height:1px`)); label((x1 + x2) / 2, y, x2 - x1); };
  const vLine = (y1, y2, x) => { if (y2 - y1 < 0.5) return; out.push(div('rg-dist', `left:${x}px;top:${y1}px;width:1px;height:${y2 - y1}px`)); label(x, (y1 + y2) / 2, y2 - y1); };
  const midY = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2, midX = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
  const y = Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) ? midY : a.top + a.height / 2;
  const x = Math.min(a.right, b.right) > Math.max(a.left, b.left) ? midX : a.left + a.width / 2;
  if (b.left >= a.right) hLine(a.right, b.left, y); else if (a.left >= b.right) hLine(b.right, a.left, y);
  else { hLine(Math.min(a.left, b.left), Math.max(a.left, b.left), y - 6); hLine(Math.min(a.right, b.right), Math.max(a.right, b.right), y + 6); }
  if (b.top >= a.bottom) vLine(a.bottom, b.top, x); else if (a.top >= b.bottom) vLine(b.bottom, a.top, x);
  else { vLine(Math.min(a.top, b.top), Math.max(a.top, b.top), x - 6); vLine(Math.min(a.bottom, b.bottom), Math.max(a.bottom, b.bottom), x + 6); }
  return out;
}

// ----- Cible, portée, réglage -------------------------------------------------------------------------------
const STATE_CLASS = /^(is-|has-)|^(active|selected|open|on|off|hidden|visible|loading|ready|current|disabled|focus|hover)$/;
const cssId = s => (globalThis.CSS?.escape ? globalThis.CSS.escape(s) : s.replace(/[^\w-]/g, '\\$&'));
const sig = el => { const cls = [...el.classList].filter(c => !STATE_CLASS.test(c) && !/^rg-/.test(c)).slice(0, 2); return el.tagName.toLowerCase() + cls.map(c => '.' + cssId(c)).join(''); };
function uniquePath(el) {
  const parts = [];
  for (let e = el; e && e !== document.body && parts.length < 8; e = e.parentElement) {
    if (e.id && document.querySelectorAll('#' + cssId(e.id)).length === 1) { parts.unshift('#' + cssId(e.id)); break; }
    const same = [...(e.parentElement?.children || [])].filter(c => c.tagName === e.tagName);
    parts.unshift(sig(e) + (same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ''));
    try { if (document.querySelectorAll(parts.join(' > ')).length === 1) break; } catch { /* sélecteur incomplet */ }
  }
  return parts.join(' > ');
}
const count = s => { try { return document.querySelectorAll(s).length; } catch { return 0; } };
function targets(el) {
  const similar = state.engine.selectorOf(el, document.body).replace(/::texte$/, '');
  const list = [['one', 'Cet élément seulement', uniquePath(el)], ['similar', 'Ses semblables', similar], ['everywhere', 'Partout', sig(el)]];
  return list.filter(([, , s], n) => safeSelector(s) && count(s) && list.findIndex(x => x[2] === s) === n).map(([id, label, s]) => ({ id, label, selector: s, n: count(s) }));
}
function currentScope() {
  const t = targets(state.selected), pick = t.find(x => x.id === state.target) || t[0];
  return { selector: pick?.selector || '', theme: state.scopeTheme ? document.body.dataset.theme : undefined, profile: state.scopeProfile ? document.body.dataset.profile : undefined };
}
const sameRule = (r, s) => r.selector === s.selector && (r.theme || undefined) === s.theme && (r.profile || undefined) === s.profile;
function ruleProps() { const s = currentScope(); return overrides().find(r => sameRule(r, s))?.props || {}; }
function translateParts(props) { const [x = '0px', y = '0px'] = String(props.translate || '').split(/\s+/); return { 'translate-x': parseFloat(x) || 0, 'translate-y': parseFloat(y) || 0 }; }
let saveTimer = 0;
function setProps(change) {
  const s = currentScope(); if (!s.selector) return;
  const list = overrides(), i = list.findIndex(r => sameRule(r, s));
  const props = { ...(i >= 0 ? list[i].props : {}) };
  for (const [k, v] of Object.entries(change)) {
    if (k === 'translate-x' || k === 'translate-y') {
      const t = { ...translateParts(props), [k]: v === '' ? 0 : parseFloat(v) || 0 };
      if (!t['translate-x'] && !t['translate-y']) delete props.translate; else props.translate = `${px(t['translate-x'])}px ${px(t['translate-y'])}px`;
    } else if (v === '' || v == null) delete props[k]; else props[k] = v;
  }
  const rule = { selector: s.selector, ...(s.theme ? { theme: s.theme } : {}), ...(s.profile ? { profile: s.profile } : {}), props };
  if (i >= 0) { if (Object.keys(props).length) list[i] = rule; else list.splice(i, 1); } else if (Object.keys(props).length) list.push(rule);
  previewOverrides(list);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => { const error = await saveOverrides(list); status(error ? 'Enregistré sur cet appareil seulement (' + error + ').' : 'Enregistré dans Cockpit, pour tous les appareils.'); }, 450);
  status('Enregistrement…');
  requestAnimationFrame(() => { draw(); refreshMeasures(); });
}
function status(text) { const s = $('.rg-status'); if (s) s.textContent = text; }
// Saisie : nombre seul = px ; vide = réglage retiré.
function normalize(prop, raw) {
  const v = String(raw).trim().replace(',', '.');
  if (!v) return '';
  if (prop.startsWith('translate')) return String(parseFloat(v) || 0);
  if (/^-?\d+(\.\d+)?$/.test(v)) return prop === 'line-height' && parseFloat(v) < 4 ? v : v + 'px';
  return v;
}

// ----- Panneau --------------------------------------------------------------------------------------------
function renderPanel() {
  state.panel.innerHTML = `<header class="rg-head" data-drag><span class="rg-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2m1-5 2 2m1-5 2 2"/></svg>Règle</span><span class="rg-count" title="Défauts relevés">0</span><span class="rg-spacer"></span><button class="rg-icon" data-rg="min" title="Réduire" aria-label="Réduire">–</button><button class="rg-icon" data-rg="close" title="Fermer (Alt+Maj+R)" aria-label="Fermer la Règle">×</button></header>
  <div class="rg-tools" role="group" aria-label="Affichage">${[['inspect', 'Inspecter'], ['marks', 'Repères'], ['grid', 'Grille 8'], ['outlines', 'Contours']].map(([id, label]) => `<button class="rg-toggle" data-rg="${id}" aria-pressed="${!!state[id]}">${label}</button>`).join('')}</div>
  <nav class="rg-tabs" role="tablist">${[['issues', 'Défauts'], ['element', 'Élément'], ['rules', 'Réglages']].map(([id, label]) => `<button role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}</button>`).join('')}</nav>
  <div class="rg-body"></div><footer class="rg-status">${savedRemotely() === false ? 'Serveur injoignable : réglages gardés sur cet appareil.' : 'Les réglages s’appliquent dès la saisie.'}</footer>`;
  renderBody();
}
function renderBody() {
  const body = $('.rg-body'); if (!body) return;
  for (const b of state.panel.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === state.tab));
  for (const b of state.panel.querySelectorAll('.rg-toggle')) b.setAttribute('aria-pressed', String(!!state[b.dataset.rg]));
  if (state.tab === 'issues') body.innerHTML = issuesHTML();
  else if (state.tab === 'element') body.innerHTML = elementHTML();
  else body.innerHTML = rulesHTML();
  refreshMeasures();
}
function issuesHTML() {
  if (!state.issues.length) return '<p class="rg-empty">Aucun défaut sur cette vue. Tout est aligné.</p><button class="rg-btn" data-rg="audit">Analyser de nouveau</button>';
  return `<div class="rg-row-head"><span>${state.issues.length} défaut${state.issues.length > 1 ? 's' : ''} sur cette vue</span><button class="rg-btn" data-rg="audit">Analyser</button></div><ol class="rg-issues">${state.issues.map((i, n) => `<li><button data-issue="${n}"><b style="background:${RULE_COLORS[i.rule]}">${i.delta}</b><span><strong>${n + 1}. ${esc(i.label)}${i.edge ? ' · ' + esc({ left: 'gauche', right: 'droite', top: 'haut', bottom: 'bas', cx: 'centre', cy: 'milieu' }[i.edge]) : ''}${i.count > 1 ? ' ×' + i.count : ''}</strong><code>${esc(i.selA)}</code>${i.selB ? `<code>${esc(i.selB)}</code>` : ''}</span></button></li>`).join('')}</ol>`;
}
function elementHTML() {
  const el = state.selected?.isConnected ? state.selected : null;
  if (!el) return '<p class="rg-empty">Activez <b>Inspecter</b> puis touchez un élément, ou choisissez un défaut.</p>';
  const t = targets(el), props = ruleProps(), tr = translateParts(props), cs = getComputedStyle(el);
  const camel = p => p.replace(/-(\w)/g, (_, c) => c.toUpperCase());
  const field = (prop, label) => {
    const set = prop.startsWith('translate') ? (tr[prop] ? String(tr[prop]) : '') : (props[prop] || '');
    const now = prop.startsWith('translate') ? '0' : String(cs[camel(prop)] || '').replace(/px$/, '');
    return `<label class="rg-field${set ? ' rg-set' : ''}"><span>${label}</span><input data-prop="${prop}" value="${esc(set.replace(/px$/, ''))}" placeholder="${esc(px(parseFloat(now)) || now)}" inputmode="decimal" autocomplete="off" spellcheck="false"></label>`;
  };
  return `<div class="rg-crumb"><button class="rg-icon" data-rg="parent" title="Élément parent" aria-label="Élément parent">↑</button><code title="${esc(uniquePath(el))}">${esc(sig(el))}</code><button class="rg-icon" data-rg="child" title="Premier enfant" aria-label="Premier enfant">↓</button></div>
  <div class="rg-measures"></div>
  <div class="rg-scope"><select data-rg="target" aria-label="Éléments concernés">${t.map(x => `<option value="${x.id}" ${x.id === state.target ? 'selected' : ''}>${esc(x.label)} (${x.n})</option>`).join('')}</select>
  <label><input type="checkbox" data-rg="scope-theme" ${state.scopeTheme ? 'checked' : ''}> Thème ${esc(THEME_NAMES[document.body.dataset.theme] || document.body.dataset.theme || '')} seulement</label>
  <label><input type="checkbox" data-rg="scope-profile" ${state.scopeProfile ? 'checked' : ''}> Écran ${esc(PROFILE_NAMES[document.body.dataset.profile] || document.body.dataset.profile || '')} seulement</label></div>
  ${NUMERIC.map(([group, list]) => `<fieldset class="rg-group"><legend>${group}</legend><div class="rg-fields rg-n${list.length}">${list.map(([p, l]) => field(p, l)).join('')}</div></fieldset>`).join('')}
  <fieldset class="rg-group"><legend>Alignement</legend><div class="rg-fields rg-n2">${CHOICES.map(([p, label, values]) => `<label class="rg-field${props[p] ? ' rg-set' : ''}"><span>${label}</span><select data-prop="${p}">${values.map(v => `<option value="${v}" ${(props[p] || '') === v ? 'selected' : ''}>${CHOICE_LABELS[v] || v}${!v ? ' (' + (CHOICE_LABELS[cs[camel(p)]] || cs[camel(p)]) + ')' : ''}</option>`).join('')}</select></label>`).join('')}</div></fieldset>
  <div class="rg-row-end"><button class="rg-btn" data-rg="reset-rule">Annuler mes réglages ici</button></div>
  <p class="rg-hint">Flèches : décaler de 1 px (Maj : 8 px) · dans un champ, ↑ ↓ changent la valeur · Échap : désélectionner.</p>`;
}
function rulesHTML() {
  const list = overrides();
  if (!list.length) return '<p class="rg-empty">Aucun réglage pour l’instant. Sélectionnez un élément pour en créer.</p>';
  return `<div class="rg-row-head"><span>${list.length} réglage${list.length > 1 ? 's' : ''}</span><span><button class="rg-btn" data-rg="copy-css">Copier le CSS</button> <button class="rg-btn rg-danger" data-rg="clear-all">Tout effacer</button></span></div><ol class="rg-rules">${list.map((r, n) => `<li><div><code>${esc(r.selector)}</code><small>${esc([r.theme ? THEME_NAMES[r.theme] : 'Tous thèmes', r.profile ? PROFILE_NAMES[r.profile] : 'Tous écrans', count(r.selector) + ' élément(s) ici'].join(' · '))}</small><small class="rg-props">${esc(Object.entries(r.props).map(([k, v]) => k + ' ' + v).join(' · '))}</small></div><span><button class="rg-icon" data-rule-edit="${n}" title="Modifier" aria-label="Modifier">✎</button><button class="rg-icon" data-rule-del="${n}" title="Retirer" aria-label="Retirer">×</button></span></li>`).join('')}</ol>`;
}
function refreshMeasures() {
  const box = $('.rg-measures'), el = state?.selected;
  if (!box || !el?.isConnected) return;
  const r = el.getBoundingClientRect(), p = el.parentElement?.getBoundingClientRect();
  const cells = [['x', r.left], ['y', r.top], ['l', r.width], ['h', r.height]];
  if (p) cells.push(['← parent', r.left - p.left], ['parent →', p.right - r.right], ['↑ parent', r.top - p.top], ['parent ↓', p.bottom - r.bottom]);
  box.innerHTML = cells.map(([k, v]) => `<span><small>${k}</small>${px(v)}</span>`).join('');
}
function select(el) {
  if (!el || own(el)) return;
  state.selected = el; state.tab = 'element';
  renderBody(); draw();
}

// ----- Évènements -------------------------------------------------------------------------------------------
function bind() {
  const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); state.off.push(() => target.removeEventListener(type, fn, opts)); };
  const panel = state.panel;
  on(panel, 'click', event => {
    const b = event.target.closest('button'); if (!b) return;
    if (b.dataset.tab) { state.tab = b.dataset.tab; renderBody(); return; }
    if (b.dataset.issue != null) {
      const issue = state.issues[Number(b.dataset.issue)];
      issue?.elA?.scrollIntoView({ block: 'center', behavior: 'instant' });
      state.hot = Number(b.dataset.issue); select(issue?.elA); return;
    }
    if (b.dataset.ruleDel != null) { const list = overrides(); list.splice(Number(b.dataset.ruleDel), 1); saveOverrides(list).then(e => status(e ? 'Retiré sur cet appareil seulement.' : 'Réglage retiré.')); renderBody(); setTimeout(draw, 50); return; }
    if (b.dataset.ruleEdit != null) {
      const r = overrides()[Number(b.dataset.ruleEdit)]; let el = null; try { el = document.querySelector(r.selector); } catch { /* invalide */ }
      if (!el) { status('Aucun élément de ce réglage sur cette vue.'); return; }
      state.scopeTheme = !!r.theme; state.scopeProfile = !!r.profile;
      state.target = targets(el).find(t => t.selector === r.selector)?.id || 'similar';
      el.scrollIntoView({ block: 'center', behavior: 'instant' }); select(el); return;
    }
    switch (b.dataset.rg) {
      case 'close': closeAlignTool(); break;
      case 'min': panel.classList.toggle('rg-min'); break;
      case 'audit': runAudit(); break;
      case 'inspect': state.inspect = !state.inspect; document.documentElement.classList.toggle('rg-inspecting', state.inspect); if (!state.inspect) state.hover = null; renderBody(); draw(); break;
      case 'marks': case 'grid': state[b.dataset.rg] = !state[b.dataset.rg]; renderBody(); draw(); break;
      case 'outlines': state.outlines = !state.outlines; document.documentElement.classList.toggle('rg-outlines', state.outlines); renderBody(); break;
      case 'parent': { const p = state.selected?.parentElement; if (p && p !== document.body && p !== document.documentElement) select(p); break; }
      case 'child': { const c = [...(state.selected?.children || [])].find(e => e.getBoundingClientRect().width > 0); if (c) select(c); break; }
      case 'reset-rule': { const s = currentScope(), list = overrides().filter(r => !sameRule(r, s)); saveOverrides(list).then(e => status(e ? 'Annulé sur cet appareil seulement.' : 'Réglages annulés pour cette cible.')); renderBody(); setTimeout(draw, 50); break; }
      case 'copy-css': { const css = toCss(overrides()); navigator.clipboard?.writeText(css).then(() => status('CSS copié.'), () => { prompt('CSS des réglages', css); }); break; }
      case 'clear-all': if (confirm('Effacer tous les réglages de la Règle, sur tous les appareils ?')) { saveOverrides([]).then(e => status(e ? 'Effacé sur cet appareil seulement.' : 'Tous les réglages sont effacés.')); renderBody(); setTimeout(draw, 50); } break;
    }
  });
  on(panel, 'change', event => {
    const t = event.target;
    if (t.dataset.rg === 'target') { state.target = t.value; renderBody(); return; }
    if (t.dataset.rg === 'scope-theme') { state.scopeTheme = t.checked; renderBody(); return; }
    if (t.dataset.rg === 'scope-profile') { state.scopeProfile = t.checked; renderBody(); return; }
    if (t.dataset.prop && t.tagName === 'SELECT') { setProps({ [t.dataset.prop]: t.value }); t.closest('.rg-field')?.classList.toggle('rg-set', !!t.value); }
  });
  on(panel, 'input', event => {
    const t = event.target; if (!t.dataset.prop || t.tagName !== 'INPUT') return;
    const v = normalize(t.dataset.prop, t.value);
    // Valeur incomplète (« - », « 1. ») : on attend la suite.
    if (v && !/^-?\d+(\.\d+)?(px|%|em|rem)?$|^auto$|^normal$/.test(v)) return;
    setProps({ [t.dataset.prop]: v }); t.closest('.rg-field')?.classList.toggle('rg-set', !!v);
  });
  on(panel, 'keydown', event => {
    const t = event.target;
    if (t.dataset?.prop && t.tagName === 'INPUT' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const step = (event.shiftKey ? 8 : event.altKey ? 0.5 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
      const unit = (t.value.match(/[a-z%]+$/) || [''])[0];
      const base = parseFloat(t.value || t.placeholder) || 0;
      t.value = px(base + step) + (unit && unit !== 'px' ? unit : '');
      t.dispatchEvent(new Event('input', { bubbles: true }));
    }
    event.stopPropagation();
  });
  // Déplacer le panneau par son en-tête.
  on(panel, 'pointerdown', event => {
    if (!event.target.closest('[data-drag]') || event.target.closest('button')) return;
    const r = panel.getBoundingClientRect(), dx = event.clientX - r.left, dy = event.clientY - r.top;
    const move = e => { panel.style.left = Math.max(0, Math.min(innerWidth - 60, e.clientX - dx)) + 'px'; panel.style.top = Math.max(0, Math.min(innerHeight - 40, e.clientY - dy)) + 'px'; panel.style.right = 'auto'; panel.style.bottom = 'auto'; };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  // Inspection : survol et sélection, sans déclencher les actions de Cockpit.
  const pick = event => { const el = document.elementFromPoint(event.clientX, event.clientY); return el && !own(el) && el !== document.documentElement && el !== document.body ? el : null; };
  on(document, 'pointermove', event => { if (!state.inspect) return; const el = pick(event); if (el !== state.hover) { state.hover = el; draw(); } }, { capture: true, passive: true });
  for (const type of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) on(document, type, event => {
    if (!state.inspect || own(event.target)) return;
    event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
    if (type === 'click') { const el = pick(event); if (el) select(el); }
  }, { capture: true });
  on(document, 'keydown', event => {
    if (event.target.closest?.('input,textarea,select,[contenteditable="true"]') && !own(event.target)) return;
    if (event.key === 'Escape') {
      if (state.selected) { state.selected = null; state.tab = 'issues'; renderBody(); draw(); }
      else if (state.inspect) { state.inspect = false; document.documentElement.classList.remove('rg-inspecting'); renderBody(); draw(); }
      event.preventDefault(); event.stopPropagation(); return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (arrows && state.selected?.isConnected && !own(event.target)) {
      event.preventDefault(); event.stopPropagation();
      const step = event.shiftKey ? 8 : 1, tr = translateParts(ruleProps());
      setProps({ 'translate-x': String(tr['translate-x'] + arrows[0] * step), 'translate-y': String(tr['translate-y'] + arrows[1] * step) });
      if (state.tab === 'element') for (const k of ['translate-x', 'translate-y']) { const i = $(`[data-prop="${k}"]`); if (i) i.value = String(px(translateParts(ruleProps())[k]) || ''); }
    }
  }, { capture: true });
  // Les repères suivent le défilement et la mise en page ; l'audit se refait quand la page change.
  let frame = 0;
  const redraw = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); refreshMeasures(); }); };
  on(window, 'scroll', redraw, { capture: true, passive: true });
  on(window, 'resize', redraw, { passive: true });
  let auditTimer = 0;
  const observer = new MutationObserver(records => {
    if (records.every(r => own(r.target) || r.target.id === 'ui-overrides')) return;
    clearTimeout(auditTimer); auditTimer = setTimeout(runAudit, 700);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  state.off.push(() => { observer.disconnect(); clearTimeout(auditTimer); });
}

const STYLES = `
.rg{position:fixed;z-index:2147483600;top:16px;right:16px;width:344px;max-height:calc(100vh - 32px);display:flex;flex-direction:column;box-sizing:border-box;background:#141416;color:#e8e8ea;border:1px solid #2c2c31;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.55);font:12px/16px system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:0;text-transform:none;overflow:hidden}
.rg *{box-sizing:border-box;font:inherit;letter-spacing:inherit;text-transform:none}
.rg-head{display:flex;align-items:center;gap:8px;height:40px;padding:0 8px 0 12px;border-bottom:1px solid #2c2c31;cursor:grab;user-select:none;touch-action:none}
.rg-title{display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px}
.rg-title svg{width:16px;height:16px;fill:none;stroke:#ff4a3d;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.rg-count{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0 6px;border-radius:10px;background:#ff2d55;color:#fff;font-weight:600;font-size:11px}
.rg-count.rg-zero{background:#30d158;color:#06200e}
.rg-spacer{flex:1}
.rg-icon{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:#a1a1a8;font-size:15px;line-height:1;cursor:pointer}
.rg-icon:hover{background:#26262b;color:#fff}
.rg-min .rg-tools,.rg-min .rg-tabs,.rg-min .rg-body,.rg-min .rg-status{display:none}
.rg-min .rg-head{border-bottom:0}
.rg-tools{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:8px}
.rg-toggle{height:28px;padding:0 4px;border:1px solid #2c2c31;border-radius:6px;background:#1c1c20;color:#c7c7cc;cursor:pointer}
.rg-toggle[aria-pressed="true"]{background:#2f6feb;border-color:#2f6feb;color:#fff}
.rg-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:0;margin:0 8px;border-radius:8px;background:#1c1c20;padding:2px}
.rg-tabs button{height:28px;border:0;border-radius:6px;background:transparent;color:#a1a1a8;cursor:pointer}
.rg-tabs button[aria-selected="true"]{background:#2c2c31;color:#fff;font-weight:600}
.rg-body{flex:1;min-height:0;overflow:auto;padding:8px}
.rg-status{padding:8px 12px;border-top:1px solid #2c2c31;color:#8e8e93;font-size:11px;line-height:16px}
.rg-empty{margin:8px 4px 12px;color:#a1a1a8}
.rg-btn{height:28px;padding:0 10px;border:1px solid #3a3a40;border-radius:6px;background:#1c1c20;color:#e8e8ea;cursor:pointer;white-space:nowrap}
.rg-btn:hover{background:#26262b}
.rg-danger{color:#ff6961}
.rg-row-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;margin-bottom:8px;color:#a1a1a8}
.rg-row-end{display:flex;justify-content:flex-end;margin-top:8px}
.rg-issues,.rg-rules{display:grid;gap:4px;margin:0;padding:0;list-style:none}
.rg-issues button{display:grid;grid-template-columns:40px 1fr;align-items:start;gap:8px;width:100%;padding:8px;border:1px solid #2c2c31;border-radius:8px;background:#1a1a1e;color:inherit;text-align:left;cursor:pointer}
.rg-issues button:hover{border-color:#4a4a52}
.rg-issues b{display:flex;align-items:center;justify-content:center;height:20px;border-radius:5px;color:#fff;font-weight:700;font-size:11px}
.rg-issues span{display:grid;gap:2px;min-width:0}
.rg-issues strong{font-weight:600}
.rg code,.rg-rules code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#8e8e93;font:11px/16px ui-monospace,"JetBrains Mono",monospace}
.rg-rules li{display:grid;grid-template-columns:1fr auto;align-items:start;gap:8px;padding:8px;border:1px solid #2c2c31;border-radius:8px;background:#1a1a1e}
.rg-rules li>div{display:grid;gap:2px;min-width:0}
.rg-rules small{color:#8e8e93;font-size:11px}
.rg-rules .rg-props{color:#64d2ff}
.rg-crumb{display:grid;grid-template-columns:24px 1fr 24px;align-items:center;gap:8px;margin-bottom:8px}
.rg-crumb code{color:#64d2ff;text-align:center}
.rg-measures{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-bottom:8px}
.rg-measures span{display:grid;gap:0;height:36px;align-content:center;padding:0 6px;border-radius:6px;background:#1c1c20;font:11px/16px ui-monospace,"JetBrains Mono",monospace;color:#e8e8ea}
.rg-measures small{color:#8e8e93;font:10px/14px system-ui,sans-serif}
.rg-scope{display:grid;gap:6px;margin-bottom:8px}
.rg-scope select,.rg-field select{width:100%;height:28px;padding:0 6px;border:1px solid #3a3a40;border-radius:6px;background:#1c1c20;color:#e8e8ea}
.rg-scope label{display:flex;align-items:center;gap:8px;min-height:20px;color:#c7c7cc}
.rg-scope input{width:14px;height:14px;margin:0;accent-color:#2f6feb}
.rg-group{margin:0 0 8px;padding:0;border:0}
.rg-group legend{padding:0;margin-bottom:4px;color:#8e8e93;font-size:10px;line-height:14px;text-transform:uppercase;letter-spacing:.06em}
.rg-fields{display:grid;gap:4px}
.rg-n2{grid-template-columns:repeat(2,1fr)}.rg-n4{grid-template-columns:repeat(4,1fr)}
.rg-field{display:grid;gap:2px;min-width:0}
.rg-field span{color:#a1a1a8;font-size:10px;line-height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rg-field input{width:100%;height:28px;padding:0 6px;border:1px solid #3a3a40;border-radius:6px;background:#1c1c20;color:#e8e8ea;font:12px/16px ui-monospace,"JetBrains Mono",monospace;text-align:right}
.rg-field input::placeholder{color:#5e5e66}
.rg-field input:focus,.rg-field select:focus,.rg-scope select:focus{outline:0;border-color:#2f6feb}
.rg-set input,.rg-set select{border-color:#2f6feb;background:#16233d}
.rg-hint{margin:8px 0 0;color:#6e6e76;font-size:11px}
.rg-layer{position:fixed;inset:0;z-index:2147483590;pointer-events:none;overflow:hidden}
.rg-layer>div{position:fixed;box-sizing:border-box;pointer-events:none}
.rg-box{border:1px solid #ff2d55}
.rg-box-b{border-style:dashed}
.rg-hot{border-width:2px;box-shadow:0 0 0 9999px rgba(0,0,0,.35)}
.rg-line{opacity:.9}
.rg-tag{height:16px;padding:0 4px;border-radius:3px;color:#fff;font:600 10px/16px ui-monospace,monospace;white-space:nowrap}
.rg-sel{outline:2px solid #2f6feb;outline-offset:-1px}
.rg-hov{outline:1px solid #64d2ff;outline-offset:-1px}
.rg-margin{border-style:solid;border-color:rgba(255,159,10,.28)}
.rg-padding{border-style:solid;border-color:rgba(48,209,88,.28)}
.rg-size{height:16px;padding:0 4px;border-radius:3px;background:#2f6feb;color:#fff;font:600 10px/16px ui-monospace,monospace;white-space:nowrap}
.rg-guide{background:rgba(100,210,255,.55)}
.rg-guide-sel{background:rgba(47,111,235,.7)}
.rg-dist{background:#ff375f}
.rg-dist-tag{height:16px;padding:0 4px;border-radius:3px;background:#ff375f;color:#fff;font:600 10px/16px ui-monospace,monospace;transform:translate(-50%,-50%);white-space:nowrap}
.rg-grid{inset:0;background-image:linear-gradient(rgba(100,210,255,.10) 1px,transparent 1px),linear-gradient(90deg,rgba(100,210,255,.10) 1px,transparent 1px),linear-gradient(rgba(100,210,255,.22) 1px,transparent 1px),linear-gradient(90deg,rgba(100,210,255,.22) 1px,transparent 1px);background-size:8px 8px,8px 8px,32px 32px,32px 32px}
.rg-outlines body *:not([data-align-tool]):not([data-align-tool] *){outline:1px solid rgba(100,210,255,.35)!important;outline-offset:-1px!important}
.rg-inspecting body *:not([data-align-tool]):not([data-align-tool] *){cursor:crosshair!important}
@media (max-width:600px){.rg{top:auto;left:8px!important;right:8px!important;bottom:8px;width:auto;max-height:58vh}}
`;
