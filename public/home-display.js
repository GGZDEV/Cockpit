import { read, write, esc, icon, num, uid } from './core.js';
import { modules } from './modules.js';
import { bookmarkHost, bookmarkUrl } from './bookmark.js';

const key = 'mb.home.display.v1';
export const headerTypes = { 'h-date': 'Date', 'h-clock': 'Heure', 'h-temps': 'Températures int. / ext.', 'h-lights': 'Lampes allumées', 'h-fullscreen': 'Bouton plein écran' };
const defaults = () => ({ header: [['h-clock','center'],['h-date','center'],['h-temps','right'],['h-fullscreen','right']].map(([type, zone]) => ({ id: 'header-' + type, type, zone, options: {} })) });
export const color = value => /^#[0-9a-f]{6}$/i.test(value || '') ? value : '';
export function sanitizeDisplay(data) {
  const base = defaults(); if (!data || typeof data !== 'object') return base;
  if (Array.isArray(data.header)) base.header = data.header.filter(m => m && /^[\w-]{1,80}$/.test(m.id) && (Object.prototype.hasOwnProperty.call(headerTypes,m.type) || Object.prototype.hasOwnProperty.call(modules,m.type))).slice(0, 20).map(m => ({
    ...m, width: Number.isInteger(m.width) && m.width >= 1 && m.width <= 4 ? m.width : undefined, height: Number.isInteger(m.height) && m.height >= 1 && m.height <= 4 ? m.height : 2, title: String(m.title || '').slice(0, 80), zone: ['left','center','right'].includes(m.zone) ? m.zone : 'right',
    options: { ...(m.options && typeof m.options==='object' && !Array.isArray(m.options) ? m.options : {}), rooms: Array.isArray(m.options?.rooms) ? m.options.rooms.map(String).slice(0, 100) : undefined, fmt: ['long','full','short','day','num','s'].includes(m.options?.fmt) ? m.options.fmt : '', hSize: ['s','','l','xl'].includes(m.options?.hSize) ? m.options.hSize : '', hFont: ['','outfit','unbounded','syne','fraunces','dmserif','cormorant','comfortaa','orbitron','righteous','dancing'].includes(m.options?.hFont) ? m.options.hFont : '', hColor: color(m.options?.hColor) }
  }));
  return base;
}
export let homeDisplay = sanitizeDisplay(read(key, null));
export function saveDisplay() { const saved=write(key,homeDisplay); if (saved) window.dispatchEvent(new Event('mb:display-saved')); return saved; }
export function importDisplay(data) { homeDisplay = sanitizeDisplay(data); saveDisplay(); }
// Largeur sur la grille fine de la tablette (huit colonnes, home-grid.js).
export const spanWidth = m => Number.isInteger(m.width) && m.width >= 1 && m.width <= 8 ? m.width : (m.size === 'full' ? 8 : m.size === 'wide' ? 4 : 2);
export function addHeader(type) { if (!headerTypes[type] || homeDisplay.header.length >= 20) return; homeDisplay.header.push({ id: uid(), type, zone: 'right', options: {} }); saveDisplay(); }
export const fonts = [['','Standard',''],['outfit','Moderne',"'Outfit',sans-serif"],['unbounded','Affirmée',"'Unbounded',sans-serif"],['syne','Design',"'Syne',sans-serif"],['fraunces','Élégante',"'Fraunces',Georgia,serif"],['dmserif','Magazine',"'DM Serif Display',Georgia,serif",400],['cormorant','Raffinée',"'Cormorant Garamond',Georgia,serif"],['comfortaa','Douce',"'Comfortaa',sans-serif"],['orbitron','Futuriste',"'Orbitron',sans-serif"],['righteous','Rétro',"'Righteous',sans-serif",400],['dancing','Manuscrite',"'Dancing Script',cursive"]];
// Heure « 08:55 » avec des séparateurs balisés (colorés par le thème Instrument).
export const clockHTML = (now, seconds = false) => now.toLocaleTimeString('fr-FR', {hour:'2-digit',minute:'2-digit',...(seconds ? {second:'2-digit'} : {})}).split(':').join('<span class="clock-sep">:</span>');
// CO-59 : module « Heure et date », qui remplace l'heure et la date de l'en-tête retiré. Les champs marqués
// CO-133 : en colonne étroite (1×3 et plus), heures et minutes s'empilent (instrument.css).
// data-cm-* sont rafraîchis chaque seconde par app.js (clockModuleTick) sans redessiner la page.
export const isoWeek = date => {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())), day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  return Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};
const two = n => String(n).padStart(2, '0');
export const clockModuleParts = now => ({
  day: now.toLocaleDateString('fr-FR', { weekday: 'long' }), week: 'S' + isoWeek(now),
  hm: '<span class="cm-hh">' + two(now.getHours()) + '</span><span class="clock-sep">:</span><span class="cm-mm">' + two(now.getMinutes()) + '</span>', sec: two(now.getSeconds()),
  bar: ((now.getSeconds() + 1) / 60 * 100).toFixed(1) + '%',
  date: now.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
});
const sunTime = value => { const d = new Date(value || ''); return Number.isNaN(d.valueOf()) ? '' : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); };
export function clockModuleHTML(now, sun) {
  const p = clockModuleParts(now), rise = sunTime(sun?.attributes?.next_rising), set = sunTime(sun?.attributes?.next_setting);
  return `<div class="clock-mod"><div class="mod-head"><h2 data-cm-day>${esc(p.day)}</h2><span class="muted small" data-cm-week>${esc(p.week)}</span></div><div class="cm-main"><time class="cm-time"><span class="cm-hm" data-cm-hm>${p.hm}</span></time><div class="cm-secs"><span class="cm-bar" aria-hidden="true"><i data-cm-bar style="width:${p.bar}"></i></span><span class="cm-sec" data-cm-sec>${p.sec}</span></div><p class="cm-date" data-cm-date>${esc(p.date)}</p></div>${rise || set ? `<p class="cm-sun">${rise ? '<span>Lever ' + esc(rise) + '</span>' : ''}${rise && set ? '<span class="cm-sun-sep"> · </span>' : ''}${set ? '<span>Coucher ' + esc(set) + '</span>' : ''}</p>` : ''}</div>`;
}
export function clockModuleTick(root, now = new Date()) {
  const p = clockModuleParts(now);
  for (const el of root.querySelectorAll('.clock-mod')) for (const [key, value] of Object.entries(p)) {
    const field = el.querySelector('[data-cm-' + key + ']');
    if (!field) continue;
    if (key === 'hm') { if (field.innerHTML !== value) field.innerHTML = value; }
    else if (key === 'bar') { if (field.style.width !== value) field.style.width = value; }
    else if (field.textContent !== value) field.textContent = value;
  }
}
export const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
export const fullscreenSupported = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
export function enterFullscreen() {
  const el = document.documentElement, request = el.requestFullscreen || el.webkitRequestFullscreen;
  try { const result = request?.call(el, { navigationUI: 'hide' }); result?.catch(() => {}); } catch { /* Requires a user gesture. */ }
}
export function toggleFullscreen() {
  if (!fullscreenElement()) return enterFullscreen();
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  try { const result = exit?.call(document); result?.catch(() => {}); } catch { /* Browser controls remain available. */ }
}
export function formatHeaderDate(date, format = 'long') {
  if (format === 'num') return date.toLocaleDateString('fr-FR');
  const options = format === 'short' ? {weekday:'short',day:'numeric',month:'short'} : format === 'day' ? {weekday:'long',day:'numeric'} : {weekday:'long',day:'numeric',month:'long',...(format === 'full' ? {year:'numeric'} : {})};
  const text = date.toLocaleDateString('fr-FR',options); return text.charAt(0).toUpperCase()+text.slice(1);
}
// Température intérieure : moyenne des thermomètres des pièces choisies ; par défaut toutes sauf « Autres »,
// où atterrissent les sondes sans pièce (extérieur, frigo, processeur…).
export function indoorSensors(sources, rooms = [], chosen) {
  const ts = sources.states('sensor').filter(s => s.attributes.device_class === 'temperature' && Number.isFinite(Number(s.state)));
  if (!rooms.length) return ts;
  const ids = new Set(rooms.filter(r => Array.isArray(chosen) ? chosen.includes(r.id) : r.id !== '__autres' || rooms.length === 1).flatMap(r => r.ids || []));
  return ts.filter(s => ids.has(s.entity_id));
}
// Téléphone : les boutons fixes (crayon, ou Fond · Module · Terminé) quittent la zone droite qui défile pour rester toujours visibles,
// et la pastille « Plein écran », inutile là où l’écran ne peut pas passer en plein écran (iPhone), n’apparaît qu’en personnalisation.
export function homeHeader({ editing, sources, title, nativeTitle, phone = false, rooms = [] }) {
  const now = new Date();
  const chip = (glyph, content) => `<span class="hchip">${icon(glyph)}<span class="hchip-text">${content}</span></span>`;
  // Instrument : une page titrée (Veille, Système…) affiche son titre en grand à gauche, sans date ni heure (maquette) ;
  // en personnalisation, la date et l’heure restent visibles pour pouvoir les régler.
  // CO-111 : sur téléphone, quel que soit le thème, le titre dit où l’on est (le dock du bas n’a que des icônes).
  const titled = !!title && (phone || globalThis.document?.body?.dataset.theme === 'instrument');
  function item(m) {
    if (phone && !editing && m.type === 'h-fullscreen' && !fullscreenSupported()) return '';
    if (titled && !editing && (m.type === 'h-date' || m.type === 'h-clock')) return '';
    const o = m.options || {}, label = headerTypes[m.type] || m.title || nativeTitle(m.type);
    let body;
    if (m.type === 'h-date') {
      // Téléphone étroit : la date abrégée plutôt que coupée (« Jeu. 31 déc. »), à côté des températures et du plein écran.
      const full = formatHeaderDate(now, o.fmt), tight = phone && !o.fmt && full.length * 8.8 > globalThis.innerWidth - 230;
      body = `<h1 class="home-date">${esc(title || (tight ? formatHeaderDate(now, 'short') : full))}</h1>`;
    } else if (m.type === 'h-clock') body = `<time class="home-clock" data-home-clock="${o.fmt === 's' ? 's' : ''}">${clockHTML(now, o.fmt === 's')}</time>`;
    else if (m.type === 'h-fullscreen') body = fullscreenSupported() ? `<button class="card hov round-btn" data-action="fullscreen" aria-label="${fullscreenElement() ? 'Quitter le plein écran' : 'Plein écran'}">${icon('expand')}</button>` : chip('expand','Plein écran');
    else if (m.type === 'h-lights') body = chip('bulb', sources.states('light').filter(s => s.state === 'on').length + ' allumées');
    else if (m.type === 'h-temps') {
      const ts = indoorSensors(sources, rooms, o.rooms);
      const outside = sources.states('weather')[0]?.attributes.temperature, inside = ts.length ? num(ts.reduce((sum,s) => sum + Number(s.state),0)/ts.length,1) + '°' : '—';
      body = chip('thermo',`<span class="muted">Int.</span> ${inside} <span class="muted">| Ext.</span> ${outside == null ? '—' : num(outside) + '°'}`);
    } else if (m.type === 'bookmark' && bookmarkUrl(o.url)) body = `<a class="hchip is-btn" href="${esc(bookmarkUrl(o.url))}" target="_blank" rel="noopener noreferrer">${icon('bookmark')}<span class="hchip-text">${esc(m.title || bookmarkHost(bookmarkUrl(o.url)))}</span></a>`; // CO-155
    else body = `<button class="hchip is-btn" data-action="detail" data-id="${esc(m.id)}">${icon('grid')}<span class="hchip-text">${esc(m.title || nativeTitle(m.type))}</span></button>`;
    const scale = {s:.75,l:1.3,xl:1.7}[o.hSize] || 1, base = m.type === 'h-date' ? 30 : m.type === 'h-clock' ? 40 : 15;
    const family = (fonts.find(f => f[0] === o.hFont) || fonts[0])[2];
    const tools = editing ? `<span class="hitem-tools">${m.type === 'h-fullscreen' ? '' : `<button data-action="header-config" data-id="${esc(m.id)}" aria-label="Réglages de ${esc(label)}">${icon('settings')}</button>`}<button data-action="header-remove" data-id="${esc(m.id)}" aria-label="Retirer ${esc(label)} de l’en-tête">${icon('close')}</button></span>` : '';
    return `<div class="hitem ht-${esc(m.type)} ${(fonts.find(f=>f[0]===o.hFont) || [])[3] === 400 ? 'hf-regular' : ''} ${color(o.hColor) ? 'has-color' : ''}" data-hitem="${esc(m.id)}" data-mod="${esc(m.id)}" style="font-size:${base*scale}px;${color(o.hColor) ? '--hc:' + color(o.hColor) + ';' : ''}${family ? 'font-family:' + family + ';' : ''}"><div class="hitem-body" ${editing ? 'inert' : ''}>${body}</div>${tools}</div>`;
  }
  const fixed = editing ? `<button class="btn-glass" data-action="library">${icon('plus')} Module</button><button class="btn-solid" data-action="edit" aria-label="Terminer la personnalisation">${icon('check')} Terminé</button>` : phone ? '' : `<button class="card hov round-btn" data-action="edit" aria-label="Personnaliser cette page">${icon('edit')}</button>`;
  return `<header class="page-head is-home ${editing ? 'is-editing' : ''}">${['left','center','right'].map(zone => `<div class="hzone hz-${zone}" data-hzone="${zone}">${titled && zone === 'left' ? `<h1 class="page-title">${esc(title)}</h1>` : ''}${homeDisplay.header.filter(m => m.zone === zone).map(item).join('')}${zone === 'right' && !phone ? `<span class="head-fixed">${fixed}</span>` : ''}</div>`).join('')}${phone ? `<span class="head-fixed">${fixed}</span>` : ''}</header>`;
}
