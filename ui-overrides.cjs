'use strict';
// CO-141 · Réglages d'interface faits à la main avec la Règle (public/align-tool.js) : marges, tailles, décalages
// d'un élément, enregistrés une fois pour tous les appareils. Rangés dans le dossier d'état (ui-overrides.json), hors du clone.
//   GET /api/ui-overrides  → { rules: [...] }
//   PUT /api/ui-overrides  ← { rules: [...] }  (liste complète, validée : sélecteur sûr, propriétés et valeurs connues)
// Une règle : { selector, theme?: 'instrument'|'feedme'|'home', profile?: 'desktop'|'tablet'|'phone'|'compact', props: { 'margin-top': '4px', … }, note? }.
const fs = require('node:fs');
const path = require('node:path');

const ROUTE = '/api/ui-overrides';
const THEMES = ['instrument', 'feedme', 'home'];
const PROFILES = ['desktop', 'tablet', 'phone', 'compact'];
const LENGTH = /^-?\d{1,4}(\.\d{1,2})?(px|%|em|rem)$|^0$/;
const SIZE = v => LENGTH.test(v) || v === 'auto';
const KEYWORDS = {
  'align-items': ['flex-start', 'center', 'flex-end', 'baseline', 'stretch', 'start', 'end'],
  'align-self': ['auto', 'flex-start', 'center', 'flex-end', 'baseline', 'stretch', 'start', 'end'],
  'justify-content': ['flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly', 'start', 'end', 'stretch'],
  'justify-self': ['auto', 'start', 'center', 'end', 'stretch'],
  'text-align': ['left', 'center', 'right', 'start', 'end', 'justify'],
  'vertical-align': ['baseline', 'middle', 'top', 'bottom', 'text-top', 'text-bottom'],
  // Un élément « en ligne » (span, lien) ne se déplace ni ne se redimensionne : la Règle le passe en bloc en ligne.
  display: ['inline-block', 'block', 'inline-flex', 'flex']
};
// Propriétés réglables et leur validation.
const PROPS = {
  'margin-top': SIZE, 'margin-right': SIZE, 'margin-bottom': SIZE, 'margin-left': SIZE,
  'padding-top': v => LENGTH.test(v), 'padding-right': v => LENGTH.test(v), 'padding-bottom': v => LENGTH.test(v), 'padding-left': v => LENGTH.test(v),
  width: SIZE, height: SIZE, 'min-width': SIZE, 'min-height': SIZE, gap: v => LENGTH.test(v),
  'font-size': v => LENGTH.test(v), 'line-height': v => LENGTH.test(v) || /^\d(\.\d{1,2})?$/.test(v) || v === 'normal',
  'border-radius': v => LENGTH.test(v), translate: v => /^-?\d{1,4}(\.\d)?px -?\d{1,4}(\.\d)?px$/.test(v),
  ...Object.fromEntries(Object.entries(KEYWORDS).map(([k, list]) => [k, v => list.includes(v)]))
};
const MAX_RULES = 400;
const bad = message => Object.assign(new Error(message), { status: 400 });
// Sélecteur CSS sans rien qui puisse sortir de la règle (accolades, @, commentaires, balises, url()).
function safeSelector(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s || s.length > 300 || /[{}<;@\\]|\/\*|\*\/|url\s*\(|expression/i.test(s)) return '';
  return s;
}
// CO-160 : la grille seule place et dimensionne les modules ; mêmes règles que liveProps() de public/ui-overrides.js.
const gridOwned = selector => selector.split(',').some(s => /\.(native-widget|mods)(?![\w-])/.test(s.trim().split(/[\s>+~]+/).pop()));
const GRID_PROPS = /^(translate|width|height|min-width|min-height|gap|margin-.+|padding-.+|align-self|justify-self|display)$/;
const RETIRED = ['span.mp-bar:nth-of-type(1)|0px 10px', 'span.mp-times:nth-of-type(2) > span:nth-of-type(1)|0px 10px', 'span.mp-times:nth-of-type(2) > span:nth-of-type(2)|0px 5px', 'section.pj-context|0px -2.6px', 'section.pj-context|1752.6px'];
// CO-163 : un sélecteur sans classe ni identifiant toucherait n'importe quelle page.
const precise = selector => selector.split(',').every(s => /[.#]/.test(s));
const isLive = (selector, k, v) => precise(selector) && !(GRID_PROPS.test(k) && gridOwned(selector)) && !RETIRED.includes(selector + '|' + v);
function sanitize(rules) {
  if (!Array.isArray(rules)) throw bad('Liste de réglages attendue.');
  if (rules.length > MAX_RULES) throw bad(`${MAX_RULES} réglages au plus.`);
  return rules.map((rule, n) => {
    if (!rule || typeof rule !== 'object') throw bad(`Réglage ${n + 1} invalide.`);
    const selector = safeSelector(rule.selector);
    if (!selector) throw bad(`Réglage ${n + 1} : sélecteur refusé.`);
    const props = {};
    for (const [key, raw] of Object.entries(rule.props || {})) {
      const value = String(raw).trim();
      if (!PROPS[key]) throw bad(`Réglage ${n + 1} : propriété inconnue (${key}).`);
      if (!PROPS[key](value)) throw bad(`Réglage ${n + 1} : valeur refusée pour ${key} (${value.slice(0, 40)}).`);
      if (isLive(selector, key, value)) props[key] = value;
    }
    if (!Object.keys(props).length) return null;
    return {
      selector,
      ...(THEMES.includes(rule.theme) ? { theme: rule.theme } : {}),
      ...(PROFILES.includes(rule.profile) ? { profile: rule.profile } : {}),
      props,
      ...(typeof rule.note === 'string' && rule.note.trim() ? { note: rule.note.trim().slice(0, 120) } : {})
    };
  }).filter(Boolean);
}
// CSS produit (même logique que public/ui-overrides.js) : utile pour reporter les réglages dans les feuilles de style.
function toCss(rules) {
  return sanitize(rules).map(r => {
    const scope = `body${r.theme ? `[data-theme="${r.theme}"]` : ''}${r.profile ? `[data-profile="${r.profile}"]` : ''}`;
    const selector = r.selector.split(',').map(s => `${scope} ${s.trim()}`).join(', ');
    return `${selector} { ${Object.entries(r.props).map(([k, v]) => `${k}: ${v} !important;`).join(' ')} }`;
  }).join('\n');
}

function createUiOverrides({ stateDir = '' } = {}) {
  const file = stateDir ? path.join(stateDir, 'ui-overrides.json') : '';
  const read = () => { if (!file) return []; try { return sanitize(JSON.parse(fs.readFileSync(file, 'utf8')).rules || []); } catch { return []; } };
  function write(rules) {
    if (!file) throw Object.assign(new Error('Aucun dossier d’état pour enregistrer les réglages.'), { status: 500 });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ rules, updated: new Date().toISOString() }, null, 1));
    fs.renameSync(file + '.tmp', file);
  }
  async function handle(req, res, url, json) {
    if (url.pathname === ROUTE + '.css' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end('/* Réglages de la Règle (Cockpit · ui-overrides.json) */\n' + toCss(read()) + '\n');
    }
    if (url.pathname !== ROUTE) return json(res, 404, { error: 'Introuvable.' });
    if (req.method === 'GET') return json(res, 200, { rules: read() });
    if (req.method !== 'PUT') return json(res, 405, { error: 'Opération indisponible.' });
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 256 * 1024) return json(res, 413, { error: 'Réglages trop volumineux.' }); chunks.push(chunk); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return json(res, 400, { error: 'JSON invalide.' }); }
    try { const rules = sanitize(body.rules); write(rules); return json(res, 200, { rules }); }
    catch (error) { return json(res, error.status || 500, { error: error.message }); }
  }
  return { handle, read };
}
const handles = pathname => pathname === ROUTE || pathname === ROUTE + '.css';
module.exports = { createUiOverrides, handles, sanitize, toCss, safeSelector, PROPS, ROUTE };
