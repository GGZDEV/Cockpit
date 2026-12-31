// CO-135 : centre de notifications — la cloche du rail (ou de l'en-tête), son panneau et la carte Paramètres › Notifications.
// Tout vient du serveur (/api/notifications, notifications.cjs) : aucun appel d'IA, aucun jeton. Le compteur non lu
// est relu par le rafraîchissement existant de la page (toutes les minutes, au retour sur l'onglet) et après chaque geste.
import { esc, icon, timeoutSignal } from './core.js';

export const SOURCE_LABEL = { tasks: 'Tâches', deploy: 'Déploiements', proxmox: 'Serveur', media: 'Streaming', ha: 'Maison', cal: 'Réservations' };
export const SEVERITY_LABEL = { critical: 'Urgent', warning: 'Attention', success: 'Réussi', info: 'Info' };
const GLYPH = { tasks: 'kanban', deploy: 'refresh', proxmox: 'server', media: 'play', ha: 'home', cal: 'calendar' };
const BELL = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zm4 5h4"/></svg>';
const state = { unread: null, list: null, error: '', filters: { source: '', severity: '' }, settings: null, settingsError: '', loading: false, message: '' };

async function call(route = '', { method = 'GET', body } = {}) {
  const r = await fetch('/api/notifications' + route, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: timeoutSignal(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Notifications indisponibles (' + r.status + ').');
  if (typeof j.unread === 'number') state.unread = j.unread;
  return j;
}

export const unreadNotifications = () => state.unread || 0;
// Compteur seul (léger) : renvoie vrai s'il a changé, pour ne redessiner la page qu'à bon escient.
export async function refreshUnread() {
  const before = state.unread;
  try { await call('/summary'); } catch { return false; }
  return before !== state.unread;
}

let asked = 0; // deux filtres touchés de suite : seule la dernière demande compte
export async function loadNotifications() {
  const q = new URLSearchParams(Object.entries(state.filters).filter(([, v]) => v)), no = ++asked;
  try { const list = await call(q.size ? '?' + q : ''); if (no === asked) { state.list = list; state.error = ''; } } catch (e) { if (no === asked) state.error = e.message; }
}
// CO-163 : un geste s'affiche aussitôt ; la liste relue ensuite sur le serveur fait foi.
function edit(change) {
  const list = state.list; if (!list) return; asked++;
  const items = change(list.items), unread = all => all.filter(i => !i.read).length, gone = unread(list.items) - unread(items);
  state.list = { ...list, items, unread: Math.max(0, list.unread - gone), total: list.total - (list.items.length - items.length) }; state.unread = Math.max(0, unreadNotifications() - gone);
}

// Bouton de la cloche (rail du bureau, dock du téléphone, en-tête de la veille).
export function bellButton(cls = 'rail-btn rail-bell') {
  const n = unreadNotifications(), text = n ? `Notifications (${n} non lue${n > 1 ? 's' : ''})` : 'Notifications';
  const svg = BELL;
  return `<button class="${cls}${n ? ' has-unread' : ''}" data-action="notif-open" aria-label="${esc(text)}" title="${esc(text)}">${svg}${n ? `<span class="notif-count" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}</button>`;
}

export function ago(iso, now = Date.now()) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((now - t) / 60000));
  if (min < 1) return 'à l’instant';
  if (min < 60) return 'il y a ' + min + ' min';
  if (min < 1440) return 'il y a ' + Math.floor(min / 60) + ' h';
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' ' + new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

function row(item, now) {
  const link = item.link || {}, id = esc(item.id);
  return `<li class="notif-row sev-${esc(item.severity)}${item.read ? ' is-read' : ''}">`
    + `<button type="button" class="notif-main" data-action="notif-go" data-id="${id}" data-kind="${esc(link.type || '')}" data-target="${esc(link.id || '')}" data-url="${esc(link.url || '')}" data-query="${esc(link.query || '')}" title="${link.type ? 'Ouvrir' : 'Marquer comme lue'}">`
    + `<i class="notif-dot" aria-label="${esc(SEVERITY_LABEL[item.severity] || '')}"></i><span class="notif-src">${icon(GLYPH[item.source] || 'bolt')}</span>`
    + `<span class="notif-copy"><span class="notif-title">${esc(item.title)}</span>${item.detail ? `<small>${esc(item.detail)}</small>` : ''}<small class="notif-meta">${esc(SOURCE_LABEL[item.source] || item.source)} · ${esc(ago(item.at, now))}</small></span></button>`
    + `<span class="notif-acts"><button type="button" class="icon-button" data-action="notif-read" data-id="${id}" data-read="${item.read ? '0' : '1'}" aria-label="${item.read ? 'Marquer comme non lue' : 'Marquer comme lue'}" title="${item.read ? 'Marquer comme non lue' : 'Marquer comme lue'}">${icon(item.read ? 'eyeOff' : 'check')}</button>`
    + `<button type="button" class="icon-button" data-action="notif-delete" data-id="${id}" aria-label="Supprimer" title="Supprimer">${icon('trash')}</button></span></li>`;
}

export function notificationsView(now = Date.now()) {
  const data = state.list, f = state.filters;
  if (!data) return `<div class="notif-center"><p class="settings-help">${esc(state.error || 'Chargement…')}</p></div>`;
  const chip = (kind, value, label, count) => `<button type="button" class="notif-chip${f[kind] === value ? ' is-on' : ''}" data-action="notif-filter" data-kind="${kind}" data-id="${esc(value)}" aria-pressed="${f[kind] === value}">${esc(label)}${count ? ` <b>${count}</b>` : ''}</button>`;
  const sources = `<div class="notif-filters" role="group" aria-label="Filtrer par source">${chip('source', '', 'Toutes')}${Object.entries(SOURCE_LABEL).map(([k, l]) => chip('source', k, l, data.counts?.[k])).join('')}</div>`;
  const severities = `<div class="notif-filters" role="group" aria-label="Filtrer par sévérité">${chip('severity', '', 'Toutes sévérités')}${Object.entries(SEVERITY_LABEL).map(([k, l]) => chip('severity', k, l)).join('')}</div>`;
  const tools = `<div class="notif-tools"><span>${data.unread ? `<b>${data.unread}</b> non lue${data.unread > 1 ? 's' : ''}` : 'Tout est lu'} · ${data.total} dans l’historique</span><span class="notif-grow"></span>`
    + `<button type="button" class="button settings-pill" data-action="notif-read-all" ${data.unread ? '' : 'disabled'}>${icon('check')} Tout marquer comme lu</button>`
    + `<button type="button" class="button settings-pill" data-action="notif-clear-read">Effacer les lues</button>`
    + `<button type="button" class="button settings-pill" data-action="notif-settings">${icon('settings')} Réglages</button></div>`;
  const items = (data.items || []).filter(i => (!f.source || i.source === f.source) && (!f.severity || i.severity === f.severity));
  const list = items.length ? `<ul class="notif-list">${items.map(i => row(i, now)).join('')}</ul>`
    : `<div class="notif-empty">${icon('check')}<strong>${f.source || f.severity ? 'Rien pour ce filtre' : 'Aucune notification'}</strong>${f.source || f.severity ? '' : '<span>Les changements de tâches, fins d’exécution et déploiements apparaîtront ici.</span>'}</div>`;
  return `<div class="notif-center">${sources}${severities}${tools}${state.error ? `<p class="settings-help">${esc(state.error)}</p>` : ''}${list}</div>`;
}

export function setFilter(kind, value) { if (kind in state.filters) state.filters[kind] = state.filters[kind] === value ? '' : value; }
export const markRead = (id, read = true) => { edit(items => items.map(i => i.id === id ? { ...i, read } : i)); return call('/item/' + encodeURIComponent(id) + '/read', { method: 'POST', body: { read } }); };
export const markAllRead = () => { edit(items => items.map(i => ({ ...i, read: true }))); return call('/read-all', { method: 'POST', body: { source: state.filters.source || undefined, severity: state.filters.severity || undefined } }); };
export const removeNotification = id => { edit(items => items.filter(i => i.id !== id)); return call('/item/' + encodeURIComponent(id), { method: 'DELETE' }); };
export const clearRead = () => { edit(items => items.filter(i => !i.read)); return call('?read=1', { method: 'DELETE' }); };

// ----- Paramètres › Notifications ------------------------------------------------------------------------------
const FAMILY_HELP = { tasks: 'Avancement et fins d’exécution', deploy: 'Réussis, échoués ou annulés', proxmox: 'Arrêts, disques, sauvegardes', media: 'Demandes et téléchargements en échec', ha: 'Fuite, fumée, portes…', cal: 'Nouvelles réservations Cal.com' };
function loadSettings(rerender) {
  if (state.settings || state.loading) return;
  state.loading = true;
  call('/settings').then(j => { state.settings = j.settings; state.settingsError = ''; }).catch(e => { state.settingsError = e.message; }).finally(() => { state.loading = false; rerender(); });
}
export function notificationsSettingsCard(rerender = () => {}) {
  loadSettings(rerender);
  const s = state.settings;
  const head = `<div class="settings-service"><span class="settings-service-icon">${BELL}</span><div><h4>Notifications</h4><p>Ce qui vient de se passer.</p></div></div>`;
  if (!s) return `<section class="settings-card" data-notif-card>${head}<p class="settings-help">${esc(state.settingsError || 'Lecture des réglages…')}</p></section>`;
  const sw = (name, on, label, help) => `<label class="settings-row"><span><span>${esc(label)}</span>${help ? `<small>${esc(help)}</small>` : ''}</span><input class="settings-switch" type="checkbox" role="switch" data-notif-setting="${esc(name)}" ${on ? 'checked' : ''}></label>`;
  const families = Object.entries(SOURCE_LABEL).map(([k, l]) => sw('family:' + k, s.families?.[k] !== false, l, FAMILY_HELP[k])).join('');
  const system = Object.entries(SEVERITY_LABEL).map(([k, l]) => `<label class="notif-check"><input type="checkbox" data-notif-setting="system:${k}" ${s.system?.includes(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('');
  // CO-163 : les sévérités ne servent qu’aux bulles de l’application Windows ; les deux réglages vont ensemble, et pas sur téléphone.
  return `<section class="settings-card" data-notif-card>${head}<p class="settings-help">Une famille coupée n’ajoute plus rien au journal.</p><div class="settings-list">${families}</div>`
    + `<div class="settings-list notif-windows">${sw('desktop', s.desktop, 'Notifications du bureau Windows', 'Une bulle de l’application Windows pour les messages des agents et ces sévérités :')}<div class="notif-checks" role="group" aria-label="Sévérités affichées sur le bureau Windows">${system}</div></div>`
    + `<div class="form-status" role="status" data-notif-status>${esc(state.message)}</div></section>`;
}
export function bindNotificationsSettings({ toast, rerender }) {
  document.addEventListener('change', async e => {
    const el = e.target.closest?.('[data-notif-setting]'); if (!el || !state.settings) return;
    const [kind, key] = el.dataset.notifSetting.split(':'), s = state.settings;
    const body = kind === 'family' ? { families: { [key]: el.checked } } : kind === 'system' ? { system: el.checked ? [...new Set([...s.system, key])] : s.system.filter(x => x !== key) } : { desktop: el.checked };
    el.disabled = true;
    try { state.settings = (await call('/settings', { method: 'PUT', body })).settings; state.message = 'Enregistré.'; }
    catch (err) { state.message = err.message; toast(err.message); }
    finally { el.disabled = false; rerender(); }
  });
}
