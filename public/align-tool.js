// CO-141 · La Règle : outil d'alignement intégré à Cockpit, pour tout régler soi-même au pixel près.
//   - Défauts : l'audit de align-audit.js (bords presque alignés, centres décalés, espacements irréguliers, débordements),
//     dessinés sur la page ; un clic sélectionne l'élément fautif.
//   - Déplacer (actif à l'ouverture) : on attrape un élément dans la page et on le pose où on veut ; il s'aimante aux bords
//     et aux axes de ses voisins et de son conteneur (guides roses), à la grille de 8 px si elle est affichée ; Alt = sans
//     aimant. Poignées aux coins et aux côtés pour la taille. Double-clic : descendre dans l'élément. Ctrl+Z / Ctrl+Maj+Z.
//     Au survol : boîte, marges, remplissage, taille, repères prolongés, distances à l'élément sélectionné.
//   - Élément : marges, remplissage, taille, espace, texte, arrondi, alignements, décalage (flèches du clavier, Maj = 8 px),
//     pour cet élément, ses semblables ou partout, sur ce thème et cet écran ou partout. Aperçu immédiat, enregistré dans Cockpit.
//   - Réglages : la liste de tout ce qui a été changé, à retirer ou à copier en CSS.
// Ouverture : Paramètres › Apparence › Règle d'alignement, Alt+Maj+R, ou ?regle dans l'adresse. Rien de la Règle n'est audité.
import { esc } from './core.js';
import { overrides, saveOverrides, previewOverrides, toCss, savedRemotely, safeSelector, liveProps, precise } from './ui-overrides.js';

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
const PROFILE_NAMES = { desktop: 'Grand écran', tablet: 'Grand écran', phone: 'Téléphone', compact: 'Compact' };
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

export function toggleAlignTool() { return state ? closeAlignTool() : openAlignTool(); }

export async function openAlignTool() {
  if (state) return;
  const engine = await auditEngine();
  state = { engine, tab: 'issues', issues: [], selected: null, hover: null, inspect: true, grid: false, outlines: false, marks: true, scopeProfile: true, target: 'one', timers: [], off: [], undo: [], redo: [], drag: null };
  const style = document.createElement('style'); style.setAttribute('data-align-tool', ''); style.setAttribute('data-align-ignore', ''); style.textContent = STYLES;
  const layer = document.createElement('div'); layer.className = 'rg-layer'; layer.setAttribute('data-align-tool', ''); layer.setAttribute('data-align-ignore', ''); layer.setAttribute('aria-hidden', 'true');
  const panel = document.createElement('aside'); panel.className = 'rg'; panel.setAttribute('data-align-tool', ''); panel.setAttribute('data-align-ignore', ''); panel.setAttribute('aria-label', 'Règle d’alignement');
  document.head.append(style); document.body.append(layer, panel);
  Object.assign(state, { style, layer, panel });
  document.documentElement.classList.add('rg-inspecting');
  renderPanel();
  bind();
  runAudit();
}
function closeAlignTool() {
  if (!state) return;
  for (const off of state.off) off();
  for (const t of state.timers) clearInterval(t);
  mark(null);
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
  if (state.marks && !state.drag?.live) for (const [n, issue] of state.issues.entries()) {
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
  if (sel) parts.push(...boxModel(sel, 'rg-sel'), ...(state.drag ? [] : guides(sel.getBoundingClientRect(), 'rg-guide-sel')), ...(state.inspect ? handles(sel.getBoundingClientRect()) : []));
  if (state.drag) parts.push(...dragMarks());
  const hov = state.inspect && !state.drag && state.hover?.isConnected && state.hover !== sel ? state.hover : null;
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
    // Unique ici ne suffit pas : sans classe ni identifiant, le chemin viserait un autre élément sur une autre page.
    try { const path = parts.join(' > '); if (precise(path) && document.querySelectorAll(path).length === 1) break; } catch { /* sélecteur incomplet */ }
  }
  return parts.join(' > ');
}
const count = s => { try { return document.querySelectorAll(s).length; } catch { return 0; } };
function targets(el) {
  const similar = state.engine.selectorOf(el, document.body).replace(/::texte$/, '');
  const list = [['one', 'Cet élément seulement', uniquePath(el)], ['similar', 'Ses semblables', similar], ['everywhere', 'Partout', sig(el)]];
  return list.filter(([, , s], n) => safeSelector(s) && precise(s) && count(s) && list.findIndex(x => x[2] === s) === n).map(([id, label, s]) => ({ id, label, selector: s, n: count(s) }));
}
function currentScope() {
  const t = targets(state.selected), pick = t.find(x => x.id === state.target) || t[0];
  return { selector: pick?.selector || '', theme: document.body.dataset.theme, profile: state.scopeProfile ? document.body.dataset.profile : undefined };
}
const sameRule = (r, s) => r.selector === s.selector && (!r.theme || r.theme === s.theme) && (r.profile || undefined) === s.profile;
function ruleProps() { const s = currentScope(); return overrides().find(r => sameRule(r, s))?.props || {}; }
function translateParts(props) { const [x = '0px', y = '0px'] = String(props.translate || '').split(/\s+/); return { 'translate-x': parseFloat(x) || 0, 'translate-y': parseFloat(y) || 0 }; }
const GRID_NOTE = 'Place, taille et marges d’un module suivent la grille : utilisez Personnaliser.';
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
  // Un module garde la place et la taille que lui donne la grille (CO-160) : rien à enregistrer, on dit où les changer.
  const refused = Object.keys(liveProps(s.selector, props)).length < Object.keys(props).length;
  if (refused) { status(GRID_NOTE); requestAnimationFrame(() => { draw(); refreshMeasures(); }); return false; }
  remember();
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
  <div class="rg-tools" role="group" aria-label="Affichage">${[['inspect', 'Déplacer'], ['marks', 'Repères'], ['grid', 'Grille 8'], ['outlines', 'Contours']].map(([id, label]) => `<button class="rg-toggle" data-rg="${id}" aria-pressed="${!!state[id]}">${label}</button>`).join('')}</div>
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
  if (!el) return '<p class="rg-empty">Attrapez un élément dans la page et posez-le où vous voulez : il s’aimante aux bords et aux axes de ses voisins. Les poignées changent sa taille ; double-clic pour descendre dans l’élément.</p>';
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
  <label><input type="checkbox" data-rg="scope-profile" ${state.scopeProfile ? 'checked' : ''}> Écran ${esc(PROFILE_NAMES[document.body.dataset.profile] || document.body.dataset.profile || '')} seulement</label></div>
  ${NUMERIC.map(([group, list]) => `<fieldset class="rg-group"><legend>${group}</legend><div class="rg-fields rg-n${list.length}">${list.map(([p, l]) => field(p, l)).join('')}</div></fieldset>`).join('')}
  <fieldset class="rg-group"><legend>Alignement</legend><div class="rg-fields rg-n2">${CHOICES.map(([p, label, values]) => `<label class="rg-field${props[p] ? ' rg-set' : ''}"><span>${label}</span><select data-prop="${p}">${values.map(v => `<option value="${v}" ${(props[p] || '') === v ? 'selected' : ''}>${CHOICE_LABELS[v] || v}${!v ? ' (' + (CHOICE_LABELS[cs[camel(p)]] || cs[camel(p)]) + ')' : ''}</option>`).join('')}</select></label>`).join('')}</div></fieldset>
  <div class="rg-row-end"><button class="rg-btn" data-rg="reset-rule">Annuler mes réglages ici</button></div>
  <p class="rg-hint">Glisser : déplacer (Alt : sans aimant) · poignées : taille · flèches : 1 px (Maj : 8 px) · Ctrl+Z : annuler · double-clic : élément intérieur · Échap : désélectionner.</p>`;
}
function rulesHTML() {
  const list = overrides();
  if (!list.length) return '<p class="rg-empty">Aucun réglage pour l’instant. Sélectionnez un élément pour en créer.</p>';
  return `<div class="rg-row-head"><span>${list.length} réglage${list.length > 1 ? 's' : ''}</span><span><button class="rg-btn" data-rg="copy-css">Copier le CSS</button> <button class="rg-btn rg-danger" data-rg="clear-all">Tout effacer</button></span></div><ol class="rg-rules">${list.map((r, n) => `<li><div><code>${esc(r.selector)}</code><small>${esc([r.profile ? PROFILE_NAMES[r.profile] : 'Tous écrans', count(r.selector) + ' élément(s) ici'].join(' · '))}</small><small class="rg-props">${esc(Object.entries(r.props).map(([k, v]) => k + ' ' + v).join(' · '))}</small></div><span><button class="rg-icon" data-rule-edit="${n}" title="Modifier" aria-label="Modifier">✎</button><button class="rg-icon" data-rule-del="${n}" title="Retirer" aria-label="Retirer">×</button></span></li>`).join('')}</ol>`;
}
function refreshMeasures() {
  const box = $('.rg-measures'), el = state?.selected;
  if (!box || !el?.isConnected) return;
  const r = el.getBoundingClientRect(), p = el.parentElement?.getBoundingClientRect();
  const cells = [['x', r.left], ['y', r.top], ['l', r.width], ['h', r.height]];
  if (p) cells.push(['← parent', r.left - p.left], ['parent →', p.right - r.right], ['↑ parent', r.top - p.top], ['parent ↓', p.bottom - r.bottom]);
  box.innerHTML = cells.map(([k, v]) => `<span><small>${k}</small>${px(v)}</span>`).join('');
}
// Au doigt, seul l'élément sélectionné se laisse glisser (ailleurs, le doigt fait défiler la page).
function mark(el) { state.selected?.removeAttribute?.('data-rg-selected'); state.selected = el; el?.setAttribute?.('data-rg-selected', ''); }
function select(el) {
  if (!el || own(el)) return;
  mark(el); state.tab = 'element';
  renderBody(); draw();
}

// ----- Glisser-déposer, aimants, poignées --------------------------------------------------------------------
// L'élément « attrapé » : le premier ancêtre qui se voit comme un objet (bouton, lien, champ, image, boîte visible), pas
// le texte ou l'icône au fond. Un clic sur un élément déjà sélectionné (ou sur son contenu) le reprend tel quel.
const GRAB = 'button,a[href],input,select,textarea,label,img,video,canvas,iframe,[role="button"],[role="img"],[data-action]';
function visibleBox(el) {
  const cs = getComputedStyle(el), clear = c => !c || c === 'transparent' || /rgba?\([^)]*,\s*0(\.0+)?\s*\)$/.test(c);
  return !clear(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].some(k => parseFloat(cs['border' + k + 'Width']) > 0 && !clear(cs['border' + k + 'Color']));
}
function grabTarget(deep) {
  for (let e = deep; e && e !== document.body && e !== document.documentElement; e = e.parentElement) if (e.matches(GRAB) || visibleBox(e)) return e;
  return deep;
}
function hoverTarget(deep) { const sel = state.selected; return sel?.isConnected && sel.contains(deep) ? sel : grabTarget(deep); }
// Double-clic : l'objet suivant à l'intérieur de la sélection, en direction de l'élément touché.
function drillTarget(deep) {
  const sel = state.selected;
  if (!sel?.contains(deep) || sel === deep) return grabTarget(deep);
  let next = deep;
  for (let e = deep; e && e !== sel; e = e.parentElement) if (e.matches(GRAB) || visibleBox(e)) next = e;
  return next;
}
// Les éléments que le geste modifie : la cible choisie (cet élément, ses semblables, partout), au moins l'élément lui-même.
function movingElements(el) {
  const s = currentScope(); let list = [];
  try { list = s.selector ? [...document.querySelectorAll(s.selector)] : []; } catch { list = []; }
  return list.includes(el) ? list : [el];
}
// Lignes d'aimant : bords et axes des éléments visibles proches, et bords intérieurs des conteneurs de l'élément.
function snapLines(el, moving) {
  const xs = [], ys = [], W = innerWidth, H = innerHeight;
  const skip = e => moving.some(m => m === e || m.contains(e));
  const add = (r, inner) => {
    if (r.width < 2 || r.height < 2 || r.right < 0 || r.left > W || r.bottom < 0 || r.top > H) return;
    for (const v of [r.left, r.right, (r.left + r.right) / 2]) xs.push({ v, from: r.top, to: r.bottom, inner });
    for (const v of [r.top, r.bottom, (r.top + r.bottom) / 2]) ys.push({ v, from: r.left, to: r.right, inner });
  };
  // Conteneurs : leur zone de contenu (après le remplissage), là où un enfant se cale naturellement.
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const r = p.getBoundingClientRect(), cs = getComputedStyle(p), n = k => parseFloat(cs[k]) || 0;
    add({ left: r.left + n('borderLeftWidth') + n('paddingLeft'), right: r.right - n('borderRightWidth') - n('paddingRight'), top: r.top + n('borderTopWidth') + n('paddingTop'), bottom: r.bottom - n('borderBottomWidth') - n('paddingBottom'), get width() { return this.right - this.left; }, get height() { return this.bottom - this.top; } }, true);
    if (visibleBox(p)) add(r, true);
  }
  // Voisins : tout ce qui se voit à l'écran, sauf ce qui bouge avec l'élément.
  for (const it of state.engine.collect(document.body, { maxItems: 2500 })) {
    if (skip(it.el) || moving.some(m => it.el.contains(m))) continue;
    add({ left: it.rect.left - scrollX, right: it.rect.right - scrollX, top: it.rect.top - scrollY, bottom: it.rect.bottom - scrollY, width: it.rect.width, height: it.rect.height }, false);
  }
  return { xs, ys };
}
const SNAP = 6;
// Ajuste une position pour qu'un de ses bords tombe sur une ligne : renvoie le décalage et la ligne retenue.
export function snapAxis(edges, lines, grid) {
  let best = null;
  for (const [k, e] of edges.entries()) for (const l of lines) { const d = l.v - e; if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: l, edge: k }; }
  if (!best && grid) for (const [k, e] of edges.entries()) { const g = Math.round((e + (grid.origin || 0)) / 8) * 8 - (grid.origin || 0), d = g - e; if (Math.abs(d) <= SNAP / 2 && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: null, edge: k }; }
  return best || { d: 0, line: null };
}
function remember() {
  const now = Date.now(), snap = JSON.stringify(overrides());
  if (state.undo.at(-1)?.snap === snap) return;
  if (state.lastRemember && now - state.lastRemember < 800 && !state.drag) return; // une saisie au clavier = une seule étape
  state.lastRemember = now; state.undo.push({ snap }); if (state.undo.length > 100) state.undo.shift(); state.redo = [];
}
function history(way) {
  const from = way === 'undo' ? state.undo : state.redo, to = way === 'undo' ? state.redo : state.undo;
  const entry = from.pop(); if (!entry) { status(way === 'undo' ? 'Rien à annuler.' : 'Rien à rétablir.'); return; }
  to.push({ snap: JSON.stringify(overrides()) });
  const list = JSON.parse(entry.snap);
  state.lastRemember = 0;
  saveOverrides(list).then(e => status(e ? 'Sur cet appareil seulement (' + e + ').' : way === 'undo' ? 'Annulé.' : 'Rétabli.'));
  if (state.tab !== 'issues') renderBody();
  requestAnimationFrame(() => { draw(); refreshMeasures(); setTimeout(runAudit, 50); });
}
// Poignées : coins et milieux des côtés de la sélection.
const HANDLES = { nw: [0, 0], n: [.5, 0], ne: [1, 0], e: [1, .5], se: [1, 1], s: [.5, 1], sw: [0, 1], w: [0, .5] };
function handles(r) {
  return Object.entries(HANDLES).map(([h, [fx, fy]]) => { const d = div('rg-handle rg-h-' + h, `left:${r.left + r.width * fx - 4}px;top:${r.top + r.height * fy - 4}px`); d.dataset.handle = h; return d; });
}
// Pendant un geste : guides d'aimant et étiquette de position ou de taille.
function dragMarks() {
  const d = state.drag, out = [];
  if (!d?.live) return out;
  const r = d.el.getBoundingClientRect();
  for (const g of d.guides) out.push(g.axis === 'x' ? div('rg-snap', `left:${g.v}px;top:${g.from}px;width:1px;height:${g.to - g.from}px`) : div('rg-snap', `top:${g.v}px;left:${g.from}px;height:1px;width:${g.to - g.from}px`));
  const text = d.kind === 'move' ? `${d.dx >= 0 ? '+' : ''}${px(d.dx)} , ${d.dy >= 0 ? '+' : ''}${px(d.dy)}` : `${px(r.width)} × ${px(r.height)}`;
  out.push(div('rg-drag-tag', `left:${r.left}px;top:${Math.max(0, r.top - 22)}px`, text));
  return out;
}
function startGesture(event, el, kind, handle) {
  const moving = movingElements(el), cs = getComputedStyle(el), tr = translateParts(ruleProps());
  state.drag = {
    kind, handle, el, moving, x0: event.clientX, y0: event.clientY, live: false, dx: 0, dy: 0, guides: [],
    rect0: el.getBoundingClientRect(), tx0: tr['translate-x'], ty0: tr['translate-y'],
    w0: parseFloat(cs.width) || el.getBoundingClientRect().width, h0: parseFloat(cs.height) || el.getBoundingClientRect().height,
    inline: cs.display === 'inline', lines: null, keepDisplay: moving.map(m => m.style.getPropertyValue('display'))
  };
  const move = e => gesture(e), up = e => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true); endGesture(e); };
  addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
}
function beginMove(event, deep) {
  const el = hoverTarget(deep);
  if (el !== state.selected) select(el);
  startGesture(event, el, 'move');
}
function beginResize(event, handle) { if (state.selected?.isConnected) startGesture(event, state.selected, 'resize', handle); }
function applyLive(d, { tx, ty, w, h }) {
  for (const m of d.moving) {
    if (d.inline) m.style.setProperty('display', 'inline-block', 'important');
    m.style.setProperty('translate', `${tx}px ${ty}px`, 'important');
    if (w != null) m.style.setProperty('width', `${Math.max(1, w)}px`, 'important');
    if (h != null) m.style.setProperty('height', `${Math.max(1, h)}px`, 'important');
  }
}
function clearLive(d) { for (const [n, m] of d.moving.entries()) { m.style.removeProperty('translate'); m.style.removeProperty('width'); m.style.removeProperty('height'); if (d.inline) { m.style.removeProperty('display'); if (d.keepDisplay[n]) m.style.setProperty('display', d.keepDisplay[n]); } } }
function gesture(e) {
  const d = state.drag; if (!d) return;
  e.preventDefault?.(); e.stopPropagation?.();
  const rx = e.clientX - d.x0, ry = e.clientY - d.y0;
  if (!d.live) { if (Math.hypot(rx, ry) < 3) return; d.live = true; d.lines = snapLines(d.el, d.moving); state.panel.classList.add('rg-dragging'); }
  const free = e.altKey, grid = state.grid ? { origin: 0 } : null, R = d.rect0;
  d.guides = [];
  const keep = (axis, hit, span) => { if (hit.line) d.guides.push({ axis, v: hit.line.v, from: Math.min(hit.line.from, span[0]), to: Math.max(hit.line.to, span[1]) }); };
  if (d.kind === 'move') {
    let dx = rx, dy = ry;
    if (!free) {
      const hx = snapAxis([R.left + dx, R.left + R.width / 2 + dx, R.right + dx], d.lines.xs, grid); dx += hx.d;
      const hy = snapAxis([R.top + dy, R.top + R.height / 2 + dy, R.bottom + dy], d.lines.ys, grid); dy += hy.d;
      keep('x', hx, [R.top + dy, R.bottom + dy]); keep('y', hy, [R.left + dx, R.right + dx]);
    } else if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    d.dx = dx; d.dy = dy;
    applyLive(d, { tx: px(d.tx0 + dx), ty: px(d.ty0 + dy) });
  } else {
    // Taille : le côté attrapé suit le pointeur (et s'aimante), le côté opposé ne bouge pas.
    const h = d.handle, want = { left: R.left, right: R.right, top: R.top, bottom: R.bottom };
    if (h.includes('e')) want.right = R.right + rx; if (h.includes('w')) want.left = R.left + rx;
    if (h.includes('s')) want.bottom = R.bottom + ry; if (h.includes('n')) want.top = R.top + ry;
    if (!free) {
      for (const [side, axis, lines] of [['right', 'x', d.lines.xs], ['left', 'x', d.lines.xs], ['bottom', 'y', d.lines.ys], ['top', 'y', d.lines.ys]]) {
        if (!h.includes({ right: 'e', left: 'w', bottom: 's', top: 'n' }[side])) continue;
        const hit = snapAxis([want[side]], lines, grid); want[side] += hit.d;
        keep(axis, hit, axis === 'x' ? [want.top, want.bottom] : [want.left, want.right]);
      }
    }
    if (want.right - want.left < 4) { if (h.includes('w')) want.left = want.right - 4; else want.right = want.left + 4; }
    if (want.bottom - want.top < 4) { if (h.includes('n')) want.top = want.bottom - 4; else want.bottom = want.top + 4; }
    const w = h.includes('e') || h.includes('w') ? d.w0 + (want.right - want.left) - R.width : null;
    const hh = h.includes('n') || h.includes('s') ? d.h0 + (want.bottom - want.top) - R.height : null;
    d.w = w == null ? null : px(w); d.h = hh == null ? null : px(hh);
    applyLive(d, { tx: d.tx0, ty: d.ty0, w: d.w, h: d.h });
    // Le reflux (contenu centré, aligné à droite) peut déplacer le bord fixe : on le remet en place par le décalage.
    const now = d.el.getBoundingClientRect();
    d.dx = h.includes('w') ? want.left - now.left : h.includes('e') ? want.left - now.left : 0;
    d.dy = h.includes('n') ? want.top - now.top : h.includes('s') ? want.top - now.top : 0;
    if (d.dx || d.dy) applyLive(d, { tx: px(d.tx0 + d.dx), ty: px(d.ty0 + d.dy), w: d.w, h: d.h });
  }
  draw(); refreshMeasures();
}
function endGesture() {
  const d = state.drag; if (!d) return;
  state.panel.classList.remove('rg-dragging');
  if (!d.live) { state.drag = null; draw(); return; } // simple clic : sélection seulement
  clearLive(d);
  state.drag = null;
  const change = { 'translate-x': String(px(d.tx0 + d.dx)), 'translate-y': String(px(d.ty0 + d.dy)) };
  if (d.kind === 'resize') { if (d.w != null) change.width = px(d.w) + 'px'; if (d.h != null) change.height = px(d.h) + 'px'; }
  if (d.inline) change.display = 'inline-block';
  const placed = setProps(change) !== false;
  if (state.tab === 'element') renderBody();
  status(placed ? 'Posé. Ctrl+Z pour annuler.' : GRID_NOTE);
  setTimeout(runAudit, 120);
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
      state.scopeProfile = !!r.profile;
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
  on(document, 'pointermove', event => { if (!state.inspect || state.drag) return; const deep = pick(event), el = deep && hoverTarget(deep); if (el !== state.hover) { state.hover = el; draw(); } }, { capture: true, passive: true });
  // Déplacer : on attrape, on pose. Les gestes ne déclenchent jamais les actions de Cockpit pendant ce temps.
  for (const type of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'touchstart', 'dragstart']) on(document, type, event => {
    if (!state.inspect || own(event.target)) return;
    if (type === 'touchstart') { event.stopPropagation(); return; } // pas de preventDefault : le défilement au doigt reste possible hors sélection
    event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
    const deep = pick(event); if (!deep) return;
    if (type === 'pointerdown' && event.button === 0) beginMove(event, deep);
    else if (type === 'dblclick') { const inner = drillTarget(deep); if (inner) select(inner); }
  }, { capture: true, passive: false });
  on(state.layer, 'pointerdown', event => { const h = event.target.closest?.('[data-handle]'); if (!h) return; event.preventDefault(); event.stopPropagation(); beginResize(event, h.dataset.handle); });
  on(document, 'keydown', event => {
    if (event.target.closest?.('input,textarea,select,[contenteditable="true"]') && !own(event.target)) return;
    if (event.key === 'Escape') {
      if (state.selected) { mark(null); state.tab = 'issues'; renderBody(); draw(); }
      else if (state.inspect) { state.inspect = false; document.documentElement.classList.remove('rg-inspecting'); renderBody(); draw(); }
      event.preventDefault(); event.stopPropagation(); return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.target.closest?.('.rg input')) { event.preventDefault(); event.stopPropagation(); history(event.shiftKey ? 'redo' : 'undo'); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !event.target.closest?.('.rg input')) { event.preventDefault(); event.stopPropagation(); history('redo'); return; }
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
    if (state?.drag || records.every(r => own(r.target) || r.target.id === 'ui-overrides')) return;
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
.rg-layer>.rg-handle{width:9px;height:9px;border:1.5px solid #2f6feb;border-radius:2px;background:#fff;pointer-events:auto;touch-action:none}
.rg-h-nw,.rg-h-se{cursor:nwse-resize}.rg-h-ne,.rg-h-sw{cursor:nesw-resize}.rg-h-n,.rg-h-s{cursor:ns-resize}.rg-h-e,.rg-h-w{cursor:ew-resize}
.rg-snap{background:#ff2d95}
.rg-inspecting [data-rg-selected],.rg-inspecting [data-rg-selected] *{touch-action:none!important;cursor:move!important}
.rg-drag-tag{height:18px;padding:0 6px;border-radius:4px;background:#ff2d95;color:#fff;font:600 11px/18px ui-monospace,monospace;white-space:nowrap}
.rg-dragging{opacity:.25;pointer-events:none;transition:opacity .15s}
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
.rg-inspecting body *:not([data-align-tool]):not([data-align-tool] *){cursor:default!important;user-select:none!important;-webkit-user-select:none!important}
@media (max-width:600px){.rg{top:auto;left:8px!important;right:8px!important;bottom:8px;width:auto;max-height:58vh}}
`;
