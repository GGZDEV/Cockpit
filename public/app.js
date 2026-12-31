import { TASKS_KEY, cleanTasks, addTask, updateTask, removeTask, clearDoneTasks, showDue, taskFilters } from './todo.js';
import { esc, icon, uid, read, write, safeUrl } from './core.js';
import { proxmoxModel, loadProxmox } from './proxmox.js';
import { agentsPageHTML, feedmeOverlayOpen, feedmePreferences, importFeedmePreferences } from './feedme-components.js';
import { haActions } from './ha-actions.js';
import { createCockpitSpotify, bindSpotifySettings, spotifyReturn } from './cockpit-spotify.js';
import { accountSync } from './account-sync.js';
import { Sources } from './data.js';
import { restoreHA } from './ha-session.js';
import { shrinkImage } from './image-shrink.js';
import { activeRoom, roomModel, roomLayoutKey, oldRoomKeys, savedRoomLayout, importedRoomWidgets, importedPageWidgets, defaultRoomWidgets, statesForWidget, spotifyStatesForWidget } from './rooms.js';
import { modules, presets, awakeFrames } from './modules.js';
import { loadInbox } from './inbox.js';
import { refreshUnread, loadNotifications, notificationsView, setFilter, markRead, markAllRead, removeNotification, clearRead, bindNotificationsSettings } from './notifications.js';
import { loadUpcoming } from './upcoming.js';
import { bookmarkUrl, failedIcons } from './bookmark.js';
import { wakePreviews } from './bookmark-preview.js';
import { openMediaSettings } from './media-settings.js';
import { nativeContent, nativeTitle, nativeEvents, newsPageHTML } from './native-renderers.js';
import { shell } from './shell.js';
import { openWeb, closeWeb } from './web-viewer.js';
import { openLayer, closeLayer, closeOutside, mayLeave } from './layers.js';
import { windowsAppApi, windowsAppHTML, installedApp, installUpdate, startUpdateBanner } from './windows-app.js';
import { createProjectsUI } from './projects.js';
import { createTvUI } from './tv.js';
import { createGamesUI } from './games.js';
import { createStreamingUI } from './streaming.js';
import { attachAssistant } from './voice/chat.js';
import { openVoiceSettings } from './voice/settings.js';
import { bindAgentsSettings } from './agents-settings.js';
import { bindProxmoxSettings } from './proxmox-settings.js';
import { ownPage, usesGrid, selectedTheme, instrumentAccent, instrumentAccents, themeVersion, visibleTabs, tabPreferences, setTabs, importTabs, setKnownPages, showTabEverywhere, forgetTab, isPhoneScreen, defaultProfile, phoneWidgets, maxHeight } from './preferences.js';
import { settingsSections, settingsHTML } from './settings.js';
import { attachHomeEditor } from './home-editor.js';
import { loadOverrides } from './ui-overrides.js';
import { sanitizeDock, defaultDock, customPageId, dockPages, offerNewLinks, builtinLinks, moveDockItem, iconLibrary, dockIcon, validIcon, validHref, iconStyles, validColor, lookClass, lookAttr } from './dock.js';
import { gridCols, gridRows, placeCells, placeModule, halfCells } from './home-grid.js';
import { headerSettingsHTML, moduleSettingsHTML, colorSettingsHTML, updateSettingControl, commitEntityChoice } from './module-settings.js';
import { clockHTML, homeDisplay, saveDisplay, importDisplay, spanWidth, color, headerTypes, addHeader, fullscreenSupported, fullscreenElement, enterFullscreen, toggleFullscreen, clockModuleTick } from './home-display.js';

for (const [type, def] of Object.entries(modules)) def.title = nativeTitle(type);
const $app = document.querySelector('#app'), modal = document.querySelector('#modal');
const sources = new Sources(); sources.haWaiting = read('mb.ha.autologin', true) !== false;
// CO-102 : Spotify relié à Cockpit (Paramètres › Spotify) ; le widget Spotify l'utilise en priorité sur Home Assistant.
sources.cockpitSpotify = createCockpitSpotify({ emit: () => sources.emit(), toast: m => toast(m), showModal: (...a) => showModal(...a) });
const serverMode = globalThis.COCKPIT_SERVER_MODE === true;
window.MetaBoardFeedMeFetch=(route,options)=>sources.feedmeFetch(String(route).replace(/^\/api\//,''),options); window.MetaBoardLayers={openLayer,closeLayer}; sources.roomPreferences=read('mb.rooms.v1',null);
// Pages d'origine : [nom, icône]. Le tableau « Système » n'existe que sur l'installation de la maison.
const builtinPages = { overview: ['Mon bureau', 'home'], home: ['Pièces', 'grid'], news: ['Veille', 'rss'], agents: ['Agents', 'chat'], projects: ['Projets', 'kanban'], tv: ['Streaming', 'x:tv'], games: ['Jeux', 'x:gamepad'], ...(serverMode ? {} : { system: ['Système', 'server'] }) };
// CO-147 : « Grand écran » (ordinateur et tablette) remplace l'ancienne disposition « Bureau » ; son identifiant reste « tablet ».
const profiles = { tablet: ['Grand écran', 'monitor'], phone: ['Téléphone', 'phone'], compact: ['Compact', 'panel'] };
// Accent de l'application, posé sur body.
const themeAccent = () => instrumentAccent();
function applyInstrument() {
  const hex = instrumentAccent(), n = parseInt(hex.slice(1), 16), rgb = [n >> 16, n >> 8 & 255, n & 255].join(',');
  document.body.style.setProperty('--accent', hex); document.body.style.setProperty('--accent-rgb', rgb);
  document.body.style.setProperty('--accent-soft', 'rgba(' + rgb + ',.16)'); document.body.style.setProperty('--accent-glow', 'rgba(' + rgb + ',.35)');
}
const params = new URLSearchParams(location.search);
let profile = profiles[params.get('surface')] ? params.get('surface') : read('mb.profile', defaultProfile({ phone: isPhoneScreen(), servedByHA: HD.Auth?.servedByHA() }));
if (!profiles[profile]) { profile = 'tablet'; write('mb.profile', profile); }
let selectedRoomId = read('mb.room', read('hd.room',null));
let dock = sanitizeDock(read('mb.dock.v1', null), Object.keys(builtinPages), serverMode), dockSelected = '', dockQuery = '';
// CO-119 : pages disponibles = pages d’origine non retirées du dock + pages créées depuis le dock ([nom, icône]).
let pages = {};
function syncPages() {
  const ids = dockPages(dock);
  if (!ids.length) { const first = dock.find(i => i.kind === 'page'); if (first) { delete first.removed; ids.push(first.id); } }
  pages = Object.fromEntries(ids.map(id => [id, builtinPages[id] || [dock.find(i => i.id === id)?.label || 'Nouvelle page', 'grid']]));
  setKnownPages(ids);
}
syncPages();
let page = read('mb.page', 'overview'); if (!pages[page]) page = Object.keys(pages)[0];
// Un nouveau lien d’origine (Excalidraw…) apparaît une fois dans un dock déjà enregistré ; s’il est retiré, il ne revient pas.
{ const saved = read('mb.dock.v1', null) !== null, next = offerNewLinks(dock, read('mb.dock.links', saved ? null : Object.keys(builtinLinks)), serverMode);
  if (next.changed) { dock = next.dock; if (saved) write('mb.dock.v1', dock); }
  if (next.changed || read('mb.dock.links', null) === null) write('mb.dock.links', next.offered); }
let layouts = cleanLayouts(read('mb.layouts.native.v1', {})), editing = false, query = '', dialogType = '', detailId, libraryCategory = 'Tous';
let todos = read('mb.todos.v1', []);
if (!Array.isArray(todos)) todos = [];
todos = todos.filter(t=>!['Explorer mon nouvel espace','Composer la vue de ma tablette'].includes(t?.title));
todos = todos.filter(t => typeof t?.id === 'string' && typeof t.title === 'string').slice(0, 1000);
let tasks = cleanTasks(read(TASKS_KEY, [])); // CO-67 : module « To-do »
let notes = read('mb.notes.v1', {}); if (!notes || typeof notes !== 'object' || Array.isArray(notes)) notes = {};
// Lecteur d'article affiché à côté de la liste RSS (écran scindé) : un seul article ouvert à la fois.
let reader = null;
let readArticles = read('mb.read.v1', []), savedArticles = read('mb.saved.v1', []), hiddenSources = read('mb.hidden-sources.v1', []);
if (!Array.isArray(readArticles)) readArticles=[]; if (!Array.isArray(savedArticles)) savedArticles=[]; if (!Array.isArray(hiddenSources)) hiddenSources=[];
let favorites = read('mb.favorites.v1', []); if (!Array.isArray(favorites)) favorites = [];
// CO-163 : un flux ne garde ses articles qu'un jour ou deux. Ceux mis en favori ou enregistrés sont donc copiés ici,
// et restent lisibles jusqu'à ce qu'on les retire.
let keptArticles = read('mb.kept-articles.v1', []), keptFrom = null; if (!Array.isArray(keptArticles)) keptArticles = [];
function keepArticles(changed = false) {
  const list = sources.data.articles || []; if (!changed && keptFrom === list) return keptArticles;
  keptFrom = list;
  const wanted = new Set([...favorites, ...savedArticles]), known = new Map(keptArticles.map(a => [a.id, a]));
  for (const a of list) if (wanted.has(a.id)) known.set(a.id, { id: a.id, title: a.title, link: a.link, source: a.source, category: a.category, pubDate: a.pubDate, image: a.image, description: String(a.description || '').slice(0, 600) });
  const next = [...known.values()].filter(a => wanted.has(a.id)).slice(-300);
  if (JSON.stringify(next) !== JSON.stringify(keptArticles)) { keptArticles = next; write('mb.kept-articles.v1', keptArticles); }
  return keptArticles;
}
const articleById = id => sources.data.articles?.find(a => a.id === id) || keptArticles.find(a => a.id === id);
let newsBusy = false;
let pendingRender, sliding = null, dragged, lastFocus, homeEditor, homeCells = new Map();
const projectsUI = createProjectsUI({ sources, modal, showModal: (...a) => showModal(...a), toast: m => toast(m), render: () => render(true), isActive: () => page === 'projects' });
const tvUI = createTvUI({ toast: m => toast(m) }); // CO-72 : page TV
const streamingUI = createStreamingUI({ tvUI }); // page Streaming : Jellyfin (cadre direct) ou TV, un seul à la fois
const gamesUI = createGamesUI({ toast: m => toast(m) }); // CO-115 : page Jeux (lanceur façon Steam)
// CO-56 : assistant général, écrit et vocal — CO-103 : en panneau, avec l’écran affiché pour contexte (« Projets › Cockpit »).
const assistantContext = () => {
  const pick = page === 'projects' ? document.querySelector('.pj-side-proj select') : null, project = pick && pick.value !== 'all' ? pick.selectedOptions[0]?.textContent : '';
  return [pages[page]?.[0], project].filter(Boolean).join(' › ');
};
attachAssistant({ sources, toast: m => toast(m), context: assistantContext });

const syncAccount=accountSync(sources,()=>({layouts,notes,todos,tasks,homeDisplay,feedmePreferences:feedmePreferences(),rooms:sources.roomPreferences,tabs:tabPreferences,dock,theme:selectedTheme,themeVersion}),data=>{
  if (data.feedmePreferences) importFeedmePreferences(data.feedmePreferences);
  sources.roomPreferences=data.rooms || null; write('mb.rooms.v1',sources.roomPreferences);
  layouts=cleanLayouts(data.layouts); notes={}; for (const [id,value] of Object.entries(data.notes || {})) if (/^[\w-]{1,80}$/.test(id) && typeof value==='string') notes[id]=value.slice(0,20000);
  todos=Array.isArray(data.todos) ? data.todos.filter(t=>typeof t?.id==='string' && typeof t.title==='string').slice(0,1000) : [];
  if (data.homeDisplay) importDisplay(data.homeDisplay); if (data.tabs) importTabs(data.tabs); if (Array.isArray(data.dock)) { dock=sanitizeDock(data.dock,Object.keys(builtinPages),serverMode); syncPages(); write('mb.dock.v1',dock); }
  if (Array.isArray(data.tasks)) tasks=cleanTasks(data.tasks);
  write('mb.layouts.native.v1',layouts); write('mb.notes.v1',notes); write('mb.todos.v1',todos); write(TASKS_KEY,tasks);
},message=>toast(message));
// CO-134 : l'assistant écrit dans la To-do et les Courses du tableau de bord comme l'interface (enregistrement, synchronisation, rendu).
sources.lists = { tasks: () => tasks, setTasks: next => saveTasks(next), todos: () => todos, setTodos: next => saveTodos(next) };
function cleanLayouts(data) {
  const result = {};
  if (!data || typeof data !== 'object') return result;
  // Les modules de l'ancienne disposition « desktop » restent enregistrés, sans être affichés.
  for (const p of ['desktop', ...Object.keys(profiles)]) for (const key of Object.keys(data[p] || {}).filter(key => Object.prototype.hasOwnProperty.call(presets,key) || key.startsWith('room:') || customPageId(key))) {
    const entries = data[p]?.[key]; if (!Array.isArray(entries)) continue;
    result[p] ||= {};
    result[p][key] = entries.filter(w => w && Object.prototype.hasOwnProperty.call(modules, w.type)).slice(0, 40).map(w => ({ id: typeof w.id === 'string' && /^[\w-]{1,80}$/.test(w.id) ? w.id : uid(), type: p === 'tablet' && w.type === 'todos' && w.id === 'native-tablet-overview-todos' ? 'ha-todos' : w.type, scope: w.scope === 'all' ? 'all' : 'room', ...(Array.isArray(w.entities) ? {entities:w.entities.filter(id=>typeof id==='string' && /^[a-z_]+\.[\w-]+$/.test(id))} : {}), options:w.options && typeof w.options==='object' && !Array.isArray(w.options) ? w.options : {}, size: ['normal', 'wide', 'full'].includes(w.size) ? w.size : 'normal', ...(Number.isInteger(w.width) && w.width >= 1 && w.width <= gridCols ? { width: w.width } : {}), ...(w.half === true ? { half: true } : {}), ...(Number.isInteger(w.x) && w.x >= 0 && w.x < gridCols && Number.isInteger(w.y) && w.y >= 0 && w.y < 1000 ? { x: w.x, y: w.y } : {}),title: typeof w.title === 'string' ? w.title.slice(0,80) : '', accent: color(w.accent), collapsed: !!w.collapsed, height: Number.isInteger(Number(w.height)) && Number(w.height) >= 1 && Number(w.height) <= maxHeight(p) ? Number(w.height) : 2, category: typeof w.category === 'string' ? w.category.slice(0, 150) : '', sort: w.sort === 'trending' ? 'trending' : 'date', showDisks: w.showDisks !== false, bigArt: !!w.bigArt, descriptions: w.descriptions !== false, ...(Array.isArray(w.metrics) ? {metrics:w.metrics.filter(k => ['cpu','ram','gpu','vram'].includes(k))} : {}), ...(typeof w.entity === 'string' && /^[a-z_]+\.[\w-]+$/.test(w.entity) ? { entity: w.entity } : {}) }));
  }
  return result;
}
function newWidget(type) { return { id: uid(), type, size: modules[type].size || 'normal', scope:page === 'home' ? 'room' : 'all' }; }
function currentRoom() { return page === 'home' ? activeRoom(sources,selectedRoomId) : null; }
function layoutKey() { const room=currentRoom(); return page === 'home' && room ? roomLayoutKey(sources,room) : page; }
// La tablette passe à la grille fine (home-grid.js) : un module encore en cellules 4 × 4 garde sa taille à l'écran.
function current() {
  const list = layoutList();
  if (profile === 'tablet' && !ownPage(page) && halfCells(list)) write('mb.layouts.native.v1', layouts);
  return list;
}
// CO-151 : la page Veille n'a plus de module. Ses réglages (tri, filtre, descriptions) restent dans l'entrée « rss » de l'ancienne
// disposition : les choix déjà faits et la synchronisation continuent, et les autres modules enregistrés ne sont pas effacés.
function newsWidget() {
  const saved = layouts[profile] ||= {};
  saved.news ||= profile === 'phone' && layouts.tablet?.news ? phoneWidgets(layouts.tablet.news) : [];
  let widget = saved.news.find(w => w.type === 'rss');
  if (!widget) saved.news.unshift(widget = { ...newWidget('rss'), id: 'native-' + profile + '-news-rss' });
  return widget;
}
// La liste de la page Veille change de colonnes à l'ouverture et à la fermeture d'un article : il y reste visible.
function showArticle(id) {
  if (page === 'news') $app.querySelector(`.news-page .article-link[data-id="${CSS.escape(id)}"]`)?.closest('.article').scrollIntoView({ block: 'nearest' });
}
function closeReader() { const id = reader?.id; reader = null; closeLayer('article'); render(true); if (id) showArticle(id); }
const readerLayer = () => openLayer('article', () => { closeWeb(false); closeReader(); refreshDetail(); });
function layoutList() {
  if (page === 'news') return [newsWidget()];
  if (ownPage(page)) return [];
  layouts[profile] ||= {};
  const room=currentRoom();
  if (page === 'home') {
    if (!room) return [];
    const key=layoutKey();
    if (!layouts[profile][key]) {
      const tablet=profile === 'phone' && savedRoomLayout(layouts.tablet,sources,room);
      layouts[profile][key]=savedRoomLayout(layouts[profile],sources,room) || (tablet ? phoneWidgets(tablet) : null) || importedRoomWidgets(sources,room,profile) || defaultRoomWidgets(sources,room,profile);
      for (const widget of layouts[profile][key]) if (widget.importedNote != null) { if (notes[widget.id] == null) notes[widget.id]=widget.importedNote; delete widget.importedNote; }
      write('mb.notes.v1',notes); write('mb.layouts.native.v1',layouts);
    }
    return layouts[profile][key];
  }
  if (!layouts[profile][page] && profile === 'phone' && layouts.tablet?.[page]) layouts[profile][page] = phoneWidgets(layouts.tablet[page]);
  if (!layouts[profile][page]) {
    const defaults = page === 'overview' ? (usesGrid(profile) ? ['weather', 'rooms', 'ha-todos', 'notes', 'calendar', 'spotify', 'transit'] : ['system', 'quotas', 'spotify', 'rss']) : page === 'home' ? ['weather', 'rooms', 'ha-todos', 'notes', 'calendar', 'spotify', 'transit'] : presets[page] || [];
    layouts[profile][page] = defaults.map(type => ({ ...newWidget(type), id: 'native-' + profile + '-' + page + '-' + type, size: type === 'calendar' && profile === 'tablet' ? 'wide' : 'normal' }));
    const old = read('mb.layouts.v1', {})[profile]?.[page] || [];
    const previousNote = old.find(w => w.type === 'notes' && notes[w.id]);
    const newNote = layouts[profile][page].find(w => w.type === 'notes');
    if (previousNote && newNote && !notes[newNote.id]) { notes[newNote.id] = notes[previousNote.id]; write('mb.notes.v1', notes); }
  }
  // CO-59 : l'en-tête disparaît ; « Mon bureau » reçoit une fois le module Heure et date à la première place libre.
  if (page === 'overview' && usesGrid(profile) && profile !== 'phone') {
    const done = read('mb.clock-module.v1', {});
    if (!done[profile]) {
      if (!layouts[profile][page].some(w => w.type === 'clock') && layouts[profile][page].length < 40) layouts[profile][page].unshift({ ...newWidget('clock'), id: 'native-' + profile + '-overview-clock' });
      // Les modules glissés dans l'ancien en-tête reviennent sur la page, à la première place libre.
      const moved = homeDisplay.header.filter(m => !headerTypes[m.type] && Object.prototype.hasOwnProperty.call(modules, m.type));
      if (moved.length) { for (const m of moved) { const { zone, x, y, ...widget } = m; if (layouts[profile][page].length < 40) layouts[profile][page].push({ size: 'normal', scope: 'all', ...widget }); } homeDisplay.header = homeDisplay.header.filter(m => !moved.includes(m)); saveDisplay(); }
      write('mb.clock-module.v1', { ...done, [profile]: true }); write('mb.layouts.native.v1', layouts); syncAccount();
    }
  }
  return layouts[profile][page];
}
function findWidget(id) { return current().find(w => w.id === id) || homeDisplay.header.find(w => w.id === id); }
// CO-163 : le panneau de détail se met à jour sur place ; défilement, sections ouvertes et focus restent où ils sont.
function refreshDetail() { if (sliding) return; const w = dialogType === 'detail' && modal.open && current().find(w => w.id === detailId); if (w) HD.morph(modal.querySelector('.detail-content'), widgetHTML(w, true)); }
function saveTodos(next) { todos = next; write('mb.todos.v1', todos); syncAccount(); render(true); refreshDetail(); }
function saveTasks(next) { tasks = next; if (!write(TASKS_KEY, tasks)) toast('Le navigateur ne peut pas enregistrer vos tâches.'); syncAccount(); render(true); refreshDetail(); }
function persist() { syncAccount(); saveDisplay(); if (!write('mb.layouts.native.v1', layouts)) toast('Le navigateur ne peut pas enregistrer la disposition.'); }
// Le toast passe dans la couche supérieure (popover) : sinon une fenêtre modale ouverte le recouvre de son fond flouté.
// CO-163 : avec undo, il porte « Annuler » pendant 8 s. Une fenêtre modale rend inerte tout ce qui est hors d'elle :
// le message s'y loge tant qu'elle est ouverte, et en ressort avant qu'elle change de contenu ou se ferme.
const toastEl = document.querySelector('#toast');
let undoLast = null, toastOn = false;
function placeToast(home) {
  const el = toastEl; if (el.parentNode === home) return;
  home.append(el); if (toastOn) try { el.showPopover(); } catch {}
}
function toast(message, undo = null) {
  if (/^(Failed to fetch|Load failed|NetworkError\b)/.test(message)) message = 'Cockpit est injoignable. Vérifiez la connexion, puis réessayez.';
  const el = toastEl; undoLast = undo; toastOn = true; placeToast(modal.open ? modal : document.body);
  el.innerHTML = `<span>${esc(message)}</span>${undo ? '<button type="button" class="toast-undo" data-action="undo">Annuler</button>' : ''}`;
  clearTimeout(toast.timer); clearTimeout(toast.hideTimer);
  if (el.showPopover) { try { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); } catch {} }
  requestAnimationFrame(() => el.classList.add('show'));
  toast.timer = setTimeout(hideToast, undo ? 8000 : Math.min(12000, Math.max(4200, message.length * 60)));
}
function hideToast() {
  clearTimeout(toast.timer); undoLast = null; toastOn = false; toastEl.classList.remove('show');
  toast.hideTimer = setTimeout(() => { try { if (toastEl.hidePopover && toastEl.matches(':popover-open')) toastEl.hidePopover(); } catch {} }, 250);
}
// Remet des éléments supprimés à leur place d'avant, sans toucher à ce qui a changé entre-temps.
function putBack(now, before, gone) {
  const next = [...now]; for (const item of gone) if (!next.some(x => x.id === item.id)) next.splice(Math.min(before.indexOf(item), next.length), 0, item);
  return next;
}
// Les modules adaptent leur contenu à l'ancienne grille 4 × 4 : sur la grille fine, deux cellules en font une.
const coarse = widget => widget.half ? { ...widget, width: Math.max(1, Math.floor(spanWidth(widget) / 2)), height: Math.max(1, Math.floor((widget.height || 4) / 2)) } : widget;
function context(widget, detail = false) { return { widget: profile === 'phone' ? { ...widget, width: 1, size: 'normal' } : coarse(widget), sources, query, todos, tasks, note: String(notes[widget.id] ?? ''), detail, home: usesGrid(profile), room:currentRoom(), favorites, readArticles, savedArticles, hiddenSources, ...(widget.type === 'rss' ? { keptArticles: keepArticles(), newsBusy } : {}), reader: reader?.widgetId === widget.id ? reader : null }; }
function widgetHTML(widget, detail = false) {
  const m = modules[widget.type], home = usesGrid(profile), title = widget.title || nativeTitle(widget.type);
  let content;
  try { content = nativeContent(context(widget, detail), m.render); }
  catch (e) { console.error(widget.type, e); content = '<div class="empty compact mod-empty"><p>Les données de ce module sont indisponibles.</p></div>'; }
  if (widget.title) content = content.replace(/(<h2\b[^>]*>)[\s\S]*?<\/h2>/, (_, start) => start + esc(widget.title) + '</h2>');
  if (detail) return content;
  const embedded=content.includes('data-native-feedme');
  const width = profile === 'phone' ? 1 : spanWidth(widget);
  const height = widget.height || 2;
  // Grille fine de la tablette : classes w/h et --h restent en cellules de l'ancienne grille (styles des modules).
  const cell = profile === 'tablet' ? homeCells.get(widget.id) : null;
  const clock = new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }).replace('/', '.') + ' · ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const center = widget.type === 'quotas' ? (sources.data.quotas?.stale || sources.data.quotas?.sources?.some(s => s.stale || s.providers?.some(p => p.stale)) ? '<span class="usage-stale">valeurs anciennes</span>' : '') : widget.type === 'system' ? `<span class="widget-clock mono" data-system-clock>${clock}</span>` : widget.type === 'rss' ? `<div class="segmented"><button class="seg ${widget.sort !== 'trending' ? 'active' : ''}" data-action="rss-sort" data-widget-id="${esc(widget.id)}" data-id="date">Récent</button><button class="seg ${widget.sort === 'trending' ? 'active' : ''}" data-action="rss-sort" data-widget-id="${esc(widget.id)}" data-id="trending">Tendances</button></div>` : '';
  const generic = `<button class="widget-btn" data-action="configure" data-id="${esc(widget.id)}" title="Réglages du module" aria-label="Configurer ${esc(title)}">${icon('settings')}</button>`;
  const buttons = widget.type === 'rss' ? generic : widget.type === 'system' ? `${generic}<button class="widget-btn" data-action="disks" data-id="${esc(widget.id)}" aria-label="Afficher ou masquer les disques" aria-pressed="${widget.showDisks !== false}">${icon('folder')}</button>` : widget.type === 'quotas' ? `<button class="widget-btn" data-action="refresh" aria-label="Actualiser les quotas">${icon('refresh')}</button>${generic}` : widget.type === 'spotify' && sources.status.ha === 'connected' ? generic : widget.type === 'spotify' ? `<button class="widget-btn" data-action="spotify-settings" aria-label="Informations Spotify">${icon('note')}</button><button class="widget-btn" data-action="spotify-settings" aria-label="Appareils Spotify">${icon('monitor')}</button><button class="widget-btn" data-action="spotify-settings" aria-label="Historique Spotify">${icon('clock')}</button><button class="widget-btn" data-action="spotify-art" data-id="${esc(widget.id)}" aria-label="Agrandir la pochette">${icon('expand')}</button>${generic}` : generic;
  const header = home ? `<div class="native-home-tools">${buttons}</div>` : `<header class="widget-head"><span class="widget-grip">${icon('grip')}</span><h2 class="widget-name">${esc(title)}</h2><span class="widget-center">${center}</span><span class="widget-tools">${buttons}</span><button class="widget-btn widget-fold" data-action="collapse" data-id="${esc(widget.id)}" aria-label="${widget.collapsed ? 'Déplier' : 'Replier'} ${esc(title)}">${icon('down')}</button></header>`;
  const embeddedTools = `<div class="embedded-module-tools">${generic}</div>`;
  const homeTools = editing ? `<div class="mod-tools"><button class="mod-grip" data-grip aria-label="Déplacer ${esc(title)} (${cell ? 'flèches' : 'flèches gauche / droite'})">${icon('grip')}<span data-size>${width}×${height}</span></button><span class="mod-tools-btns"><button data-action="colors" data-id="${esc(widget.id)}" aria-label="Couleurs du module ${esc(title)}">${icon('sun')}</button><button data-action="configure" data-id="${esc(widget.id)}" aria-label="Paramétrer le module ${esc(title)}">${icon('settings')}</button><button data-action="remove" data-id="${esc(widget.id)}" aria-label="Supprimer le module ${esc(title)}">${icon('close')}</button></span></div>${(profile === 'phone' ? [['s','Hauteur']] : [['e','Largeur'],['s','Hauteur'],['se','Taille']]).map(([dir,label]) => `<button class="rz rz-${dir}" data-rz="${dir}" aria-label="${label} de ${esc(title)} : ${width} × ${height} (flèches)" title="Étirer pour redimensionner"></button>`).join('')}` : '';
  const tools = home ? homeTools : editing ? `<footer class="edit-tools"><button data-action="move-up" data-id="${esc(widget.id)}" aria-label="Déplacer avant">←</button><span>${icon('grip')}</span><button data-action="remove" data-id="${esc(widget.id)}" aria-label="Retirer le module">${icon('close')}</button><button data-action="move-down" data-id="${esc(widget.id)}" aria-label="Déplacer après">→</button></footer>` : '';
  // CO-125 : fond propre à chaque module (image ou couleur), sur le tableau de bord.
  const wo = widget.options || {}, bgImage = home ? safeUrl(wo.bgImage || '') : '', bgColor = home && /^#(?!101014)[0-9a-f]{6}$/i.test(wo.bgColor || '') ? wo.bgColor : ''; // #101014 : ancienne valeur par défaut, jamais choisie
  const bgStyle = `${bgImage && bgImage !== '#' ? `background-image:linear-gradient(rgba(0,0,0,.35),rgba(0,0,0,.35)),url('${esc(bgImage)}');background-size:cover;background-position:center;` : ''}${bgColor ? `background-color:${bgColor};` : ''}`;
  const bgClass = bgImage && bgImage !== '#' ? 'has-bg-image' : bgColor ? 'has-bg-color' : '';
  return `<section class="widget native-widget ${embedded ? 'embedded-widget' : ''} ${feedmeOverlayOpen(widget.id) ? 'frame-overlay' : ''} type-${widget.type} ${home ? 'mod '+(page === 'home' && widget.type === 'image' ? 'bare ' : 'card ')+'w' + (cell ? Math.max(1, Math.floor(width / 2)) : width) + ' h' + (cell ? Math.max(1, Math.floor(height / 2)) : height) : ''} ${widget.collapsed && !home && !embedded ? 'collapsed' : ''} ${editing ? 'is-editing' : ''} ${bgClass}" data-widget="${esc(widget.id)}" ${home ? `data-mod="${esc(widget.id)}"` : ''} data-type="${widget.type}" ${home ? `style="grid-column:${cell ? cell.x + 1 + ' / ' : ''}span ${width};grid-row:${cell ? cell.y + 1 + ' / ' : ''}span ${height};--h:${cell ? height / 2 : height};${color(widget.accent) ? '--accent:' + color(widget.accent) + ';' : ''}${bgStyle}"` : ''} ${editing && !home ? 'draggable="true"' : ''} aria-label="${esc(title)}">${home ? '' : embedded ? embeddedTools : widget.type === 'image' ? `<div class="image-tools">${generic}</div>` : header}<div class="widget-content ${home ? 'mod-body' : 'widget-body'}" ${home && editing ? 'inert' : ''}>${content}</div>${tools}</section>`;
}
// CO-163 : hauteur de rangée et repères de page font partie du rendu (shell.js). Ils étaient retirés par chaque rendu puis remis
// ici : cinq calculs de style et trois mises en page au lieu d'une.
let gridFit = { row: '', snaps: '' };
function fitHomeGrid() {
  const grid = $app.querySelector('.mods'); if (!grid) return;
  if (matchMedia('(max-width:860px),(max-height:620px)').matches) { if (grid.style.getPropertyValue('--row')) grid.style.removeProperty('--row'); gridFit.row = ''; pageHomeGrid(grid, 0); return; }
  const cs = getComputedStyle(grid), gap = parseFloat(cs.rowGap) || 16;
  const inner = grid.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  const size = Math.max(36,(inner - (gridRows - 1)*gap)/gridRows), row = size.toFixed(2) + 'px';
  if (grid.style.getPropertyValue('--row').trim() !== row) grid.style.setProperty('--row', row);
  gridFit.row = row; pageHomeGrid(grid, gridRows*(size + gap));
}
// Accueil par pages : chaque bloc de huit rangées fines forme une page (ajouter des modules dessous en crée une, les retirer la supprime).
// Pendant la personnalisation, une page vide de plus attend en bas, pour y poser un module.
// Un repère invisible en tête de chaque page sert de point d'arrêt au défilement (scroll-snap, styles.css) et étire la zone
// de défilement jusqu'à une page pleine, pour que la dernière page, même incomplète, se cale en haut de l'écran.
function pageHomeGrid(grid, step) {
  const scroll = grid.scrollTop, mods = [...grid.children].filter(el => !el.classList.contains('page-snap'));
  const top = grid.getBoundingClientRect().top - scroll + (parseFloat(getComputedStyle(grid).paddingTop) || 0);
  const bottom = Math.max(0, ...mods.map(el => el.getBoundingClientRect().bottom - top));
  const snaps = step > 0 ? Array.from({ length: Math.max(1, Math.ceil(bottom / step - .01)) + (editing ? 1 : 0) },(_, i) => `<i class="page-snap" aria-hidden="true" style="top:${(i*step).toFixed(2)}px;height:${grid.clientHeight}px"></i>`).join('') : '';
  if (gridFit.snaps === snaps && grid.querySelectorAll(':scope>.page-snap').length === (snaps.match(/<i /g) || []).length) return;
  gridFit.snaps = snaps; grid.querySelectorAll(':scope>.page-snap').forEach(el => el.remove()); grid.insertAdjacentHTML('beforeend', snaps);
  grid.scrollTop = scroll;
}
// Tablette : chaque module à sa place sur la grille libre, dans l'ordre de lecture (haut gauche → bas droite).
function homeList() {
  const list = current();
  if (profile !== 'tablet' || ownPage(page)) return list;
  homeCells = placeCells(list);
  const at = id => homeCells.get(id);
  return [...list].sort((a, b) => at(a.id).y - at(b.id).y || at(a.id).x - at(b.id).x);
}
// Instrument : l'heure se centre au pixel près sur l'écart entre modules de la première rangée le plus proche du centre de la grille
// (comme la maquette), quelle que soit la disposition. Recalculé après chaque rendu, chaque seconde et au redimensionnement.
function alignClock() {
  const hz = document.querySelector('.page-head .hz-center'), mods = document.querySelector('.mods');
  if (!hz) return;
  if (!mods || document.body.dataset.theme !== 'instrument' || document.body.dataset.profile === 'phone') { hz.style.removeProperty('--hz-shift'); return; }
  const cells = [...mods.children].map(el => el.getBoundingClientRect()).filter(r => r.width && r.height);
  if (!cells.length) return;
  const top = Math.min(...cells.map(r => r.top)), row = cells.filter(r => Math.abs(r.top - top) < 2).sort((a, b) => a.left - b.left);
  const box = mods.getBoundingClientRect(), mid = (box.left + box.right) / 2;
  const gaps = row.slice(1).map((r, i) => (row[i].right + r.left) / 2).filter(x => x > row[0].right - 1);
  const target = gaps.length ? gaps.reduce((a, b) => Math.abs(b - mid) < Math.abs(a - mid) ? b : a) : mid;
  const now = hz.getBoundingClientRect(), before = parseFloat(hz.style.getPropertyValue('--hz-shift')) || 0;
  const shift = Math.round((target - ((now.left + now.right) / 2 - before)) * 2) / 2;
  if (shift !== before) hz.style.setProperty('--hz-shift', shift + 'px');
}
addEventListener('resize', () => requestAnimationFrame(alignClock));
// Un module intégré (Excalidraw…) qui prend le focus en se chargeant faisait défiler l’accueil jusqu’à sa page :
// sans geste de l’utilisateur, un défilement provoqué par une iframe qui s’active est annulé.
let lastGesture = 0;
for (const type of ['pointerdown', 'wheel', 'touchstart', 'touchmove', 'touchend', 'keydown']) addEventListener(type, () => { lastGesture = Date.now(); }, { capture: true, passive: true });
document.addEventListener('scroll', event => {
  const el = event.target;
  if (!(el instanceof Element) || !el.classList.contains('dashboard')) return;
  const settling = performance.now() < 10000, iframeFocus = document.activeElement?.tagName === 'IFRAME' && el.contains(document.activeElement);
  const recent = Date.now() - lastGesture < 1500;
  if (!recent && (settling || iframeFocus)) { el.scrollTop = Number(el.dataset.keptScroll || 0); return; }
  if (recent) lastGesture = Date.now(); // CO-163 : l'élan d'un défilement lancé au doigt va jusqu'au bout
  el.dataset.keptScroll = String(el.scrollTop);
}, true);
// CO-58 : une iframe intégrée (Excalidraw…) ne se charge qu'une fois sa tuile visible à plus de moitié, styles posés :
// chargée d'avance, elle prenait le focus au démarrage et l'accueil s'ouvrait sur sa page au lieu de la première.
const frameWatch = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  if (document.body.dataset.designReady !== 'true') return;
  for (const { target, isIntersecting, intersectionRatio } of entries) {
    if (!isIntersecting || intersectionRatio < .5 || !target.dataset.src) continue;
    awakeFrames.add(target.dataset.frame); target.src = target.dataset.src; target.removeAttribute('data-src'); frameWatch.unobserve(target);
  }
}, { threshold: [0, .5, 1] }) : null;
function wakeFrames() {
  const sleeping = $app.querySelectorAll('iframe[data-src]');
  if (!frameWatch) { sleeping.forEach(f => { awakeFrames.add(f.dataset.frame); f.src = f.dataset.src; f.removeAttribute('data-src'); }); return; }
  frameWatch.disconnect(); sleeping.forEach(f => frameWatch.observe(f));
}
// CO-163 : un module dont le contenu n'a pas changé n'est plus comparé élément par élément : home-morph.js le laisse tel quel.
// Dès qu'on y touche (case, curseur, menu…), il est relu en entier au rendu suivant, pour revenir à l'état réel si la commande échoue.
let drawn = new Map();
for (const type of ['click', 'input', 'change']) document.addEventListener(type, event => drawn.delete(event.target.closest?.('[data-widget]')?.dataset.widget), true);
// CO-163 : maison injoignable depuis plus de 5 s (data.js, haLost) : les modules gardent leurs dernières valeurs, et la page le dit.
function offlineNote() {
  const refused = sources.status.ha === 'auth_invalid', show = (sources.haLost || refused) && usesGrid(profile) && !ownPage(page);
  let el = document.getElementById('house-offline'); if (!show) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'house-offline'; el.className = 'house-offline'; el.setAttribute('role', 'status'); document.body.append(el); }
  HD.morph(el, refused ? '<span>Jeton Home Assistant refusé</span><button type="button" class="button" data-action="settings" data-id="services">Connexions</button>'
    : `<span>Maison hors ligne${sources.data.states?.length ? ' · valeurs anciennes' : ''}</span><button type="button" class="button" data-action="ha-retry">Réessayer</button>`);
}
function render(force = false) {
  if (homeEditor?.busy() || sliding && !force) { pendingRender = true; return; }
  if (!force && document.activeElement?.matches('.note-input, [data-form="todo"] input, [data-form="task"] input, .radio-search input')) { pendingRender = true; return; }
  pendingRender = false;
  if (!visibleTabs(profile).includes(page)) { page = visibleTabs(profile)[0]; write('mb.page',page); }
  const active = document.activeElement, searchFocused = active?.id === 'global-search', caret = searchFocused ? active.selectionStart : 0;
  const scroll = $app.querySelector('.dashboard')?.scrollTop || 0;
  const home = usesGrid(profile);
  applyInstrument(); document.body.dataset.theme = selectedTheme; document.body.dataset.profile = profile; document.body.dataset.design = home ? 'home' : 'feedme';
  const link = document.querySelector('#native-design'), href = (home ? 'design/home.css' : 'design/feedme.css') + (window.MB_ASSET_VERSION ? '?v=' + window.MB_ASSET_VERSION : '');
  if (link.getAttribute('href') !== href) {
    document.body.dataset.designReady = 'false'; link.dataset.loading = href;
    link.onload = () => { delete link.dataset.loading; document.body.dataset.designReady = 'true'; fitHomeGrid(); wakeFrames(); };
    link.onerror = () => { delete link.dataset.loading; document.body.dataset.designReady = 'true'; toast('Le style n’a pas pu se charger. Rechargez la page.'); };
    link.href = href;
  } else if (!link.dataset.loading) document.body.dataset.designReady = 'true';
  const shown = new Map(), widgetOut = w => {
    const html = widgetHTML(w), kept = !force && drawn.get(w.id) === html; shown.set(w.id, html);
    return kept ? `<section data-widget="${esc(w.id)}" data-same></section>` : html;
  };
  HD.morph($app,shell({ serverMode, profile, page, pages, profiles, dock, sources, unreadCount: (sources.data.articles || []).filter(a => !read('fm-read',readArticles).includes(a.id) && !hiddenSources.includes(a.source)).length, editing, room:currentRoom(), rooms:roomModel(sources).rooms, list: homeList(), widgetHTML: widgetOut, fit: gridFit, pageHTML: page === 'projects' ? projectsUI.html() : page === 'tv' ? streamingUI.html() : page === 'games' ? gamesUI.html() : page === 'agents' ? agentsPageHTML(sources) : page === 'news' ? newsPageHTML(context(newsWidget())) : '' }));
  drawn = shown; running.forEach(key => greyOut(key, true)); offlineNote();
  if (page === 'tv') streamingUI.enter(); else streamingUI.leave();
  if (page === 'games') gamesUI.enter(); else gamesUI.leave();
  if (page === 'projects') projectsUI.drawn();
  fitHomeGrid(); alignClock();
  const grid = $app.querySelector('.dashboard'); if (grid) grid.scrollTop = scroll;
  wakeFrames(); wakePreviews($app); if (profile === 'phone') revealActiveTab(); revealPill();
  if (searchFocused) { const input = document.querySelector('#global-search'); if (input && input !== document.activeElement) { input.focus(); input.setSelectionRange(caret, caret); } }
}
// CO-111 : dock du téléphone en carrousel : l'onglet affiché y reste entièrement visible, hors du dégradé des bords
// (il pouvait être coupé ou hors de l'écran, Système en fin de dock par exemple). Ailleurs, la position choisie est gardée.
function revealActiveTab() {
  const rail = $app.querySelector('.rail'), on = rail?.querySelector('.rail-tool.is-on') || rail?.querySelector('.rail-btn.is-on'); // en personnalisation : « Terminer »
  if (!on || rail.scrollWidth <= rail.clientWidth) return;
  const box = rail.getBoundingClientRect(), tab = on.getBoundingClientRect(), edge = 28;
  // CO-158 : on vise un cran du carrousel. Une position intermédiaire était ramenée au cran voisin, et l'onglet repassait sous le dégradé.
  const stops = [...rail.querySelectorAll('.rail-btn')].map(b => b.getBoundingClientRect().left - box.left - 8 + rail.scrollLeft);
  if (tab.left < box.left + edge) { const to = rail.scrollLeft - (box.left + edge - tab.left); rail.scrollLeft = stops.filter(x => x <= to).at(-1) ?? 0; }
  else if (tab.right > box.right - edge) { const to = rail.scrollLeft + tab.right - box.right + edge; rail.scrollLeft = stops.find(x => x >= to) ?? rail.scrollWidth; }
}
// CO-163 : la pièce choisie (ou l'onglet, en vue Compact) revient au milieu de sa barre quand elle en dépasse ; ensuite, la barre reste où on la met.
function revealPill() {
  for (const bar of $app.querySelectorAll('.room-tabs,.workspace-tabs')) {
    const on = bar.querySelector('.is-on,.active'), key = on && on.dataset.id + '/' + bar.childElementCount, before = bar.shownPill;
    if (!on || before === key || bar.scrollWidth <= bar.clientWidth) continue;
    const box = bar.getBoundingClientRect(), pill = on.getBoundingClientRect(); bar.shownPill = key;
    bar.scrollBy({ left: (pill.left + pill.right - box.left - box.right) / 2, behavior: before ? 'smooth' : 'auto' });
  }
}
window.addEventListener('resize', fitHomeGrid);
['fullscreenchange','webkitfullscreenchange'].forEach(type => document.addEventListener(type, () => { render(true); requestAnimationFrame(fitHomeGrid); }));
document.addEventListener('pointerup', event => {
  if (usesGrid(profile) && read('mb.autofs',false) && fullscreenSupported() && !fullscreenElement() && !event.target.closest('[data-action="fullscreen"],[data-action="auto-fullscreen"]')) enterFullscreen();
}, true);
// Renvoie de quoi suivre cette fenêtre : live() dit si elle est encore à l'écran, fill() la remplit. Une réponse arrivée après sa
// fermeture, ou après l'ouverture d'une autre, est oubliée (CO-163 : elle rouvrait la fenêtre toute seule).
let windowNo = 0;
function showModal(title, subtitle, html, type, wide = false) {
  const no = ++windowNo, live = () => modal.open && windowNo === no;
  if (!modal.open) lastFocus = document.activeElement;
  placeToast(document.body);
  dialogType = type; modal.className = wide ? 'wide-dialog' : '';
  modal.innerHTML = `<div class="dialog-heading"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><button class="icon-button" data-action="close-modal" aria-label="Fermer">${icon('close')}</button></div><div class="dialog-body">${html}</div>`;
  modal.querySelector('.dialog-heading h2').id = 'dialog-title'; modal.setAttribute('aria-labelledby', 'dialog-title');
  if (type === 'settings' && HD.Auth?.servedByHA()) modal.querySelector('[data-form="ha"]')?.insertAdjacentHTML('beforebegin', '<button class="button primary ha-session-button" data-action="connect-ha-session">Utiliser ma session Home Assistant</button>');
  if (type === 'settings' && sources.data.todos?.length) modal.querySelector('[data-layout-actions]')?.insertAdjacentHTML('beforeend', '<button class="button" data-action="copy-todos">Copier mes tâches Cockpit</button>');
  if (!modal.open) { modal.showModal(); openLayer('modal', () => mayLeave(modal) ? modal.close() : false); }
  if (toastOn) placeToast(modal);
  return { live, fill: next => live() && (modal.querySelector('.dialog-body').innerHTML = next, true) };
}
const waiting = text => `<p class="settings-help">${esc(text)}</p>`;
// CO-147 : sources de l'ancienne application PC, sans données en mode serveur ; noms distincts pour les modules homonymes.
const pcOnly = new Set(['system', 'boards', 'feedme-weather']);
const libraryNames = { todos: 'Courses (Cockpit)', 'ha-todos': 'Courses (Home Assistant)', 'ha-media': 'Lecteurs Home Assistant' };
function library() {
  // CO-163 : les éléments d’en-tête (téléphone seulement) sont une catégorie comme les autres, au lieu d’un bloc au-dessus de la liste.
  const items = Object.entries(modules).filter(([id]) => !(serverMode && pcOnly.has(id))).map(([id, m]) => ({ id, act: 'add', category: m.category, glyph: m.glyph, title: libraryNames[id] || nativeTitle(id), text: m.description, also: m.title }))
    .concat(profile === 'phone' ? Object.entries(headerTypes).map(([id, title]) => ({ id, act: 'header-add', category: 'En-tête', glyph: { 'h-date': 'calendar', 'h-clock': 'clock', 'h-temps': 'thermo', 'h-lights': 'bulb', 'h-fullscreen': 'expand' }[id] || 'plus', title, text: 'Affiché en haut de Mon bureau.', also: '' })) : []);
  const categories = ['Tous', ...new Set(items.map(m => m.category))]; if (!categories.includes(libraryCategory)) libraryCategory = 'Tous';
  showModal('Ajouter un module', '', `<div class="library-filters" role="group" aria-label="Catégorie">${categories.map(c => `<button type="button" data-action="category" data-id="${c}" class="${libraryCategory === c ? 'active' : ''}" aria-pressed="${libraryCategory === c}">${c}</button>`).join('')}</div><label class="library-search">${icon('search')}<input id="library-search" aria-label="Chercher un module" placeholder="Météo, agents, éclairage…"></label><div class="library-grid">${items.map(m => `<button type="button" class="library-item" data-action="${m.act}" data-id="${m.id}" data-category="${m.category}" data-search="${esc([m.title, m.also, m.text].join(' '))}" aria-label="Ajouter ${esc(m.title)}"><span class="library-icon">${icon(m.glyph)}</span><span class="library-copy"><b>${esc(m.title)}</b><small>${esc(m.text)}</small></span>${icon('plus')}</button>`).join('')}</div><p class="settings-help library-none" hidden>Aucun module ne correspond.</p>`, 'library', true);
  filterLibrary();
}
// CO-163 : la catégorie et la recherche filtrent sur place ; changer l’une n’efface plus l’autre et ne remonte plus la liste.
function filterLibrary() {
  const plain = t => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''), q = plain(modal.querySelector('#library-search').value.trim()); let shown = 0;
  modal.querySelectorAll('.library-item').forEach(item => { item.hidden = !(libraryCategory === 'Tous' || item.dataset.category === libraryCategory) || !plain(item.dataset.search).includes(q); if (!item.hidden) shown++; });
  modal.querySelectorAll('.library-filters button').forEach(b => { const on = b.dataset.id === libraryCategory; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); });
  modal.querySelector('.library-none').hidden = !!shown;
}
function roomSettings() {
  const model=roomModel(sources), prefs=sources.roomPreferences || {order:sources.originalLayout?.rooms?.order || [],hidden:sources.originalLayout?.rooms?.hidden || {},names:sources.originalLayout?.names || {}};
  const rooms=[...model.index.rooms].sort((a,b)=>(prefs.order.includes(a.id) ? prefs.order.indexOf(a.id) : 1000+model.index.rooms.indexOf(a))-(prefs.order.includes(b.id) ? prefs.order.indexOf(b.id) : 1000+model.index.rooms.indexOf(b)));
  showModal('Pièces et appareils','',`<form data-form="rooms" class="connection-form"><div class="room-preferences">${rooms.map(r=>`<div class="room-pref" data-room-pref="${esc(r.id)}"><label><input type="checkbox" name="visibleRoom" value="${esc(r.id)}" ${prefs.hidden[r.id] ? '' : 'checked'}>${esc(r.name)}</label><button type="button" class="button" data-action="room-order" data-id="${esc(r.id)}" data-step="-1" aria-label="Monter ${esc(r.name)}">↑</button><button type="button" class="button" data-action="room-order" data-id="${esc(r.id)}" data-step="1" aria-label="Descendre ${esc(r.name)}">↓</button></div>`).join('')}</div><details class="field-more"><summary>Noms des appareils${icon('down')}</summary>${[...model.index.visible].map(id=>{const st=model.states.get(id);return `<label>${esc(st.attributes.friendly_name || id)}<input name="name:${esc(id)}" maxlength="80" value="${esc(prefs.names?.[id] || '')}" placeholder="Nom d’origine"></label>`;}).join('')}</details><button class="button primary">Enregistrer</button></form>`,'rooms',true);
}
// Dock : ordre, icônes, liens et séparateurs du rail ; chaque changement s’applique tout de suite.
const dockEntry = id => ({ voice: ['Assistant (chat)', 'x:sparkles'], settings: ['Paramètres', 'settings'] })[id] || pages[id] || builtinPages[id] || [];
const pageIcon = id => dockEntry(id)[1];
const dockName = item => item.kind === 'sep' ? 'Séparateur' : item.label || dockEntry(item.id)[0] || 'Lien';
// CO-74 : l’entrée de l’assistant n’existe dans le dock qu’une fois personnalisée ; elle reste toujours en bas du rail.
const voiceEntry = () => dock.find(i => i.kind === 'voice') || { kind: 'voice', id: 'voice' };
function selectedDockItem(create = false) {
  if (dockSelected !== 'voice') return dock.find(x => x.id === dockSelected);
  let item = dock.find(i => i.kind === 'voice'); if (!item && create) dock.push(item = { kind: 'voice', id: 'voice' });
  return item || voiceEntry();
}
function saveDock() { syncPages(); write('mb.dock.v1', dock); syncAccount(); render(true); }
function dockRows() {
  const shown = visibleTabs(profile), rows = dock.filter(item => item.kind !== 'voice' && !item.removed), voice = voiceEntry();
  const rowIcon = item => `<span class="dock-row-icon ${lookClass(item)}"${lookAttr(item)}>${dockIcon(item.icon || pageIcon(item.id))}</span>`;
  return rows.map((item, i) => `<li class="dock-row ${dockSelected === item.id ? 'is-on' : ''}" draggable="true" data-dock-item="${esc(item.id)}"><span class="dock-grip" aria-hidden="true">${icon('grip')}</span><button type="button" class="dock-row-main" data-action="dock-select" data-id="${esc(item.id)}" aria-pressed="${dockSelected === item.id}">${item.kind === 'sep' ? '<span class="dock-row-icon"><span class="dock-row-sep"></span></span>' : rowIcon(item)}<span class="dock-row-name">${esc(dockName(item))}${item.kind === 'page' && !shown.includes(item.id) ? '<small>Masqué sur cet écran</small>' : item.kind === 'link' ? `<small>${esc(item.href || 'Adresse à saisir')}</small>` : ''}</span></button><button type="button" class="button" data-action="dock-move" data-id="${esc(item.id)}" data-step="-1" aria-label="Monter ${esc(dockName(item))}" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="button" data-action="dock-move" data-id="${esc(item.id)}" data-step="1" aria-label="Descendre ${esc(dockName(item))}" ${i === rows.length - 1 ? 'disabled' : ''}>↓</button>${item.kind === 'settings' ? '' : `<button type="button" class="button" data-action="dock-remove" data-id="${esc(item.id)}" aria-label="${item.kind === 'page' ? 'Supprimer la page' : 'Retirer'} ${esc(dockName(item))}" title="${item.kind === 'page' ? 'Supprimer la page' : 'Retirer'}" ${item.kind === 'page' && Object.keys(pages).length <= 1 ? 'disabled' : ''}>${icon('trash')}</button>`}</li>`).join('')
    + `<li class="dock-row dock-row-fixed ${dockSelected === 'voice' ? 'is-on' : ''}"><span class="dock-grip" aria-hidden="true"></span><button type="button" class="dock-row-main" data-action="dock-select" data-id="voice" aria-pressed="${dockSelected === 'voice'}">${rowIcon(voice)}<span class="dock-row-name">${esc(dockName(voice))}<small>Toujours affiché</small></span></button></li>`;
}
// CO-119 : une page d’origine supprimée se rétablit ici, avec ses modules d’avant.
function removedPages() {
  const list = dock.filter(i => i.kind === 'page' && i.removed);
  return list.length ? `<div class="dock-removed"><h4>Pages supprimées</h4><div class="settings-buttons">${list.map(i => `<button type="button" class="button" data-action="dock-restore-page" data-id="${esc(i.id)}" aria-label="Rétablir la page ${esc(dockName(i))}">${icon('plus')} ${esc(dockName(i))}</button>`).join('')}</div></div>` : '';
}
function filterDockIcons() {
  const q = dockQuery.trim().toLowerCase();
  modal.querySelectorAll('.dock-icon-choice').forEach(b => b.hidden = !!q && !b.dataset.search.includes(q));
  modal.querySelectorAll('.dock-icon-group').forEach(g => g.hidden = !g.querySelector('.dock-icon-choice:not([hidden])'));
}
function dockSettings(selected = dockSelected) {
  dockSelected = selected === 'voice' || dock.some(i => i.id === selected) ? selected : '';
  const reopen = modal.open && dialogType === 'dock', scroll = reopen ? modal.querySelector('.dialog-body')?.scrollTop : 0, gridScroll = reopen ? modal.querySelector('.dock-icon-grid')?.scrollTop : 0;
  const item = selectedDockItem(), current = item && (item.icon || pageIcon(item.id));
  const groups = {}; for (const entry of iconLibrary()) (groups[entry.group] ||= []).push(entry);
  const choices = Object.entries(groups).map(([group, list]) => `<section class="dock-icon-group"><h4>${esc(group)}</h4><div>${list.map(e => `<button type="button" class="dock-icon-choice ${current === e.ref ? 'is-on' : ''}" data-action="dock-icon" data-id="${esc(e.ref)}" data-search="${esc(e.search + ' ' + e.ref.toLowerCase())}" aria-label="Icône ${esc(e.ref.replace(/^[xhe]:/, ''))}" title="${esc(e.ref.replace(/^[xhe]:/, ''))}" aria-pressed="${current === e.ref}">${dockIcon(e.ref)}</button>`).join('')}</div></section>`).join('');
  const editor = !item ? '<p class="settings-help">Choisissez une entrée pour changer son nom ou son icône. Glissez les lignes, ou utilisez ↑ ↓, pour changer l’ordre.</p><p class="settings-help">Le groupe de Paramètres (les entrées entre le séparateur qui le précède et le suivant) s’ouvre dans le panneau du bas du rail, avec Personnaliser, Plein écran et Réglages.</p>'
    : item.kind === 'sep' ? '<p class="settings-help">Un séparateur trace un trait entre deux groupes d’entrées du dock.</p>'
    : `<div class="connection-form dock-fields"><label>Nom<input data-dock-field="label" maxlength="60" value="${esc(item.label || '')}" placeholder="${esc(dockEntry(item.id)[0] || 'Lien')}"></label>${item.kind === 'link' ? `<label>Adresse<input data-dock-field="href" inputmode="url" maxlength="500" value="${esc(item.href)}" placeholder="https://… ou /page.html"></label><label class="dock-check"><input type="checkbox" data-dock-field="newTab" ${item.newTab ? 'checked' : ''}> Ouvrir dans un nouvel onglet</label>` : ''}</div><div class="dock-icon-head"><h3>Style</h3></div><div class="dock-styles" role="group" aria-label="Style de l’icône">${iconStyles.map(([id, name]) => `<button type="button" class="dock-style-choice ${(item.style || '') === id ? 'is-on' : ''}" data-action="dock-style" data-id="${id}" aria-pressed="${(item.style || '') === id}"><span class="${lookClass({ ...item, style: id })}"${lookAttr(item)}>${dockIcon(current)}</span>${name}</button>`).join('')}<label class="dock-color" title="Couleur de l’icône"><input type="color" data-dock-field="color" value="${esc(item.color || themeAccent())}" aria-label="Couleur de l’icône"><span>${item.color ? 'Couleur' : 'Couleur du thème'}</span></label>${item.color ? '<button type="button" class="button" data-action="dock-color-reset">Sans couleur</button>' : ''}</div><div class="dock-icon-head"><h3>Icône</h3>${item.kind !== 'link' && item.icon ? '<button type="button" class="button" data-action="dock-icon-reset">Icône d’origine</button>' : ''}</div><label class="library-search">${icon('search')}<input id="dock-icon-search" aria-label="Chercher une icône" placeholder="Maison, musique, météo…" value="${esc(dockQuery)}"></label><div class="dock-icon-grid">${choices}</div>`;
  showModal('Dock', '', `<div class="dock-editor"><div class="dock-side"><ol class="dock-list">${dockRows()}</ol><div class="settings-buttons"><button type="button" class="button" data-action="dock-add-page">${icon('plus')} Page</button><button type="button" class="button" data-action="dock-add-sep">${icon('plus')} Séparateur</button><button type="button" class="button" data-action="dock-add-link">${icon('link')} Lien</button><button type="button" class="button" data-action="dock-reset">${icon('refresh')} Dock d’origine</button></div>${removedPages()}</div><section class="dock-item-editor" aria-label="${item ? esc(dockName(item)) : 'Entrée du dock'}">${item ? `<h3>${esc(dockName(item))}</h3>` : ''}${item?.custom ? `<p class="settings-help">Page créée : ouvrez-la, puis ajoutez-y des modules avec Personnaliser.</p><div class="settings-buttons"><button type="button" class="button" data-action="page" data-id="${esc(item.id)}">${icon('arrow')} Ouvrir la page</button></div>` : ''}${editor}</section></div>`, 'dock', true);
  filterDockIcons();
  if (reopen) { modal.querySelector('.dialog-body').scrollTop = scroll || 0; const grid = modal.querySelector('.dock-icon-grid'); if (grid) grid.scrollTop = gridScroll || 0; }
}
// section : ouvre directement la bonne partie (ex. « services » depuis un module à relier) ; sinon la dernière consultée.
function settings(section) {
  const before = read('mb.settings.section', 'display'), top = modal.open && dialogType === 'settings' && (!section || section === before) ? modal.querySelector('.dialog-body').scrollTop : 0;
  if (settingsSections[section]) write('mb.settings.section', section);
  showModal('Paramètres', '', settingsHTML({ section: read('mb.settings.section', 'display'), profile, profiles, pages, sources, serverMode, rerender: settingsRerender }), 'settings');
  modal.classList.add('settings-dialog');
  // CO-152 : la section ouverte reste visible dans la ligne d'onglets, qui défile sur téléphone.
  modal.querySelector('.settings-tab.is-on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (top) modal.querySelector('.dialog-body').scrollTop = top;
}
function detail(widget) {
  detailId = widget.id;
  showModal(nativeTitle(widget.type), '', `<div class="detail-content tone-${modules[widget.type].tone || 'white'}">${widgetHTML(widget, true)}</div>`, 'detail', true);
}
function showModuleSettings(title, html, type) {
  showModal(title,'',html,type); modal.classList.add('module-settings-dialog');
}
function configure(widget) {
  const def = {...modules[widget.type]}, nativeDef=HD.Modules.types[{sensors:'sensor','ha-media':'media',cameras:'camera'}[widget.type] || widget.type], entities = nativeDef?.pick ? (sources.data.states || []).filter(nativeDef.pick) : (def.domains || []).flatMap(domain => sources.states(domain));
  if (widget.type === 'transit') def.directions=HD.Modules.transitDirections(entities,{states:roomModel(sources).states,index:roomModel(sources).index});
  if (widget.type === 'server') def.nodes=sources.data.proxmox?.ok ? sources.data.proxmox.nodes.map(n=>({id:'pve:'+n.name,name:n.name})) : proxmoxModel(sources).nodes; // CO-128 : nœuds de l'API Proxmox si elle répond
  showModuleSettings(widget.title || nativeTitle(widget.type), moduleSettingsHTML(widget,def,entities,usesGrid(profile),themeAccent(),currentRoom(),roomModel(sources).rooms,{ phone: profile === 'phone' }),'module-config');
}
function moduleColors(widget) {
  showModuleSettings('Couleurs · '+(widget.title || nativeTitle(widget.type)),colorSettingsHTML(widget,themeAccent()),'colors');
}
function headerSettings(item) {
  if (item.type === 'h-fullscreen') return;
  showModuleSettings(headerTypes[item.type] || item.title || nativeTitle(item.type),headerSettingsHTML(item,new Date(),roomModel(sources).rooms),'header');
}
// Ajoute ou retire un flux, puis relit les articles.
async function saveFeeds(method, body) {
  sources.data.feeds = await sources.api('feeds', { method, body: JSON.stringify(body) }); delete sources.errors.feeds;
  settingsRerender(); sources.data.articles = await sources.api('articles'); sources.emit(true); settingsRerender();
}
function exportLayout() {
  const blob = new Blob([JSON.stringify({ version: 1, theme: selectedTheme, tabs: tabPreferences, dock, homeDisplay, feedmePreferences:feedmePreferences(), layouts, notes, todos, tasks }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'cockpit-mon-espace.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// CO-163 : chaque page retrouve sa position de lecture (la suivante s'ouvrait là où la précédente était défilée).
const places = new Map(), scrollers = () => [document.scrollingElement, ...['.dashboard', '.articles-grid', '.rss-reader'].map(s => $app.querySelector(s))];
function toTop(behavior = 'auto') { for (const el of scrollers()) el?.scrollTo({ top: 0, behavior }); }
function goPage(id) {
  places.set(page, scrollers().map(el => el?.scrollTop || 0));
  editing = false; page = id; query = ''; write('mb.page', page); if (reader) id === 'news' ? readerLayer() : closeLayer('article'); render(true); persist();
  if (id === 'projects') projectsUI.enter(); else projectsUI.leave();
  const saved = places.get(id) || []; scrollers().forEach((el, i) => { if (el) el.scrollTop = saved[i] || 0; });
}
// CO-163 : le panneau s'ouvre avec ce qui est déjà connu, puis se met à jour sur place : défilement et filtres ne bougent plus.
const drawNotifications = () => { if (modal.open && dialogType === 'notifications') HD.morph(modal.querySelector('.dialog-body'), notificationsView()); };
async function openNotifications() {
  if (!modal.open || dialogType !== 'notifications') showModal('Notifications', '', notificationsView(), 'notifications', true);
  await relistNotifications();
}
const relistNotifications = async () => { drawNotifications(); await loadNotifications(); drawNotifications(); render(); };
// Geste sur une notification : l'écran change aussitôt (notifications.js), puis la liste du serveur fait foi.
async function changeNotifications(change) { try { const sent = change(); drawNotifications(); render(); await sent; } finally { await relistNotifications(); } }
// CO-126 : destination d'une ligne « À traiter » (tâche, projet et son journal de déploiement, pièce, tuile serveur, Streaming, adresse).
async function inboxOpen({ kind, id, url, query: title }) {
  const external = () => { const href = safeUrl(url || ''); if (href && href !== '#') window.open(href, '_blank', 'noopener,noreferrer'); else toast('Aucun lien disponible pour cet élément.'); };
  const leaveModal = () => { if (modal.open) modal.close(); };
  if (kind === 'task' || kind === 'project') {
    if (!pages.projects) return toast('La page Projets n’est pas dans votre dock.');
    leaveModal(); goPage('projects');
    return kind === 'task' ? projectsUI.openTask(id) : projectsUI.showProject(id);
  }
  if (kind === 'room') {
    const room = roomModel(sources).rooms.find(r => (r.ids || []).includes(id));
    if (!room || !pages.home) return external();
    leaveModal(); return openRoom(room.id);
  }
  if (kind === 'widget') {
    const tile = current().find(w => w.type === id) || current().find(w => w.type === 'guests');
    if (!tile) return external();
    return detail(tile);
  }
  if (kind === 'streaming') {
    if (!pages.tv) return external();
    leaveModal(); streamingUI.search(title || ''); goPage('tv'); return;
  }
  external();
}
function openRoom(id) {
  if (!roomModel(sources).rooms.some(r => r.id === id)) return;
  if (!pages.home) return toast('La page Pièces n’est pas dans votre dock.');
  selectedRoomId = id; write('mb.room', id); if (page === 'home') { render(true); toTop(); } else goPage('home');
}
// CO-163 : un second appui pendant l'envoi ne relance rien. Le bouton ne suffit pas à le garantir : chaque rendu le réactive.
const running = new Set(), onlyOnce = /^(inbox-run|(inbox|proxmox|upcoming)-refresh|windows-app-update|scene|run-script)$/;
const runKey = b => [b.dataset.action, b.dataset.id, b.dataset.url].join('|');
const greyOut = (key, on) => { for (const b of document.querySelectorAll('[data-action]')) if (runKey(b) === key) b.disabled = on; };
async function action(button) {
  const act = button.dataset.action, key = runKey(button);
  if (!onlyOnce.test(act)) return perform(button, act);
  if (running.has(key)) return;
  running.add(key); greyOut(key, true); try { await perform(button, act); } finally { running.delete(key); greyOut(key, false); }
}
async function perform(button, act) {
  const id = button.dataset.id, widget = findWidget(id);
  switch (act) {
    case 'undo': { const back = undoLast; hideToast(); await back?.(); break; }
    case 'room': openRoom(id); break;
    case 'page': if (!pages[id]) return; if (dialogType === 'dock' && modal.open) modal.close();
      // Toucher l'onglet de la page affichée remonte en haut, ou ferme l'article ouvert.
      if (id !== page || editing || id === 'projects') goPage(id); else if (id === 'news' && reader) { closeWeb(false); closeReader(); } else toTop('smooth');
      break;
    // CO-126 : module « À traiter » — lien profond vers l'endroit exact, action en un clic, actualisation.
    case 'inbox-refresh': await loadInbox(sources, true); break;
    case 'proxmox-refresh': await loadProxmox(sources, true); break; // CO-128
    case 'upcoming-refresh': await loadUpcoming(sources, true); break; // CO-127
    case 'inbox-open': await inboxOpen(button.dataset); break;
    // CO-135 : centre de notifications (cloche) — liste filtrable, lu / non lu, suppression, lien vers l'élément.
    case 'notif-open': railMenu(false); await openNotifications(); break;
    case 'notif-filter': setFilter(button.dataset.kind, id); await relistNotifications(); break;
    case 'notif-read': await changeNotifications(() => markRead(id, button.dataset.read === '1')); break;
    case 'notif-read-all': await changeNotifications(markAllRead); break;
    case 'notif-delete': await changeNotifications(() => removeNotification(id)); break;
    case 'notif-clear-read': if (confirm('Effacer de l’historique les notifications déjà lues ?')) await changeNotifications(clearRead); break;
    case 'notif-settings': settings('app'); requestAnimationFrame(() => modal.querySelector('[data-notif-card]')?.scrollIntoView({ block: 'start', behavior: 'smooth' })); break;
    case 'notif-go': {
      const { kind, target, url, query: q } = button.dataset;
      if (!kind) { await changeNotifications(() => markRead(id, true)); break; }
      markRead(id, true).then(() => render()).catch(() => {});
      await inboxOpen({ kind, id: target, url, query: q }); break;
    }
    case 'inbox-run': {
      const { url, method, confirm: question, label } = button.dataset;
      if (!/^\/api\//.test(url || '') || (question && !confirm(question))) return;
      const r = await fetch(url, { method: method === 'PUT' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Action impossible.');
      toast(j.message || (j.warnings?.length ? 'Lancé. Attention : ' + j.warnings[0] : `Action lancée : ${label || ''}`.trim()));
      await loadInbox(sources, true); break;
    }
    case 'room-temp': write('mb.rooms.outdoor', id !== 'off'); render(true); persist(); break;
    case 'edit':
      if (dialogType === 'settings' && modal.open) modal.close();
      // Projets, Veille, Streaming… n'ont pas de module : on personnalise la première page qui en a.
      if (!editing && ownPage(page)) { const next = visibleTabs(profile).find(p => !ownPage(p)); if (!next) return toast('Aucune page à modules sur cet écran : ajoutez-en une dans Paramètres › Modifier le dock.'); goPage(next); }
      editing = !editing; render(true); break;
    case 'library': library(); break;
    case 'category': libraryCategory = id; filterLibrary(); break;
    case 'settings': settings(id); break;
    case 'settings-section': settings(id); modal.querySelector('.settings-tab.is-on')?.focus({ preventScroll: true }); modal.querySelector('.settings-tab.is-on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); break;
    case 'windows-app': { railMenu(false); const w = showModal('Application Windows', '', waiting('Lecture de l’état…'), 'windows-app'); await Promise.all([windowsAppApi(), installedApp()]).then(([status, app]) => w.fill(windowsAppHTML(status, app)), e => w.fill(waiting(e.message))); break; }
    case 'windows-app-update': await installUpdate(toast); break;
    case 'dock-edit': dockQuery = ''; dockSettings(id || ''); break;
    case 'dock-select': dockSettings(dockSelected === id ? '' : id); break;
    case 'dock-move': { const i = dock.findIndex(x => x.id === id); if (i < 0) return; dock = moveDockItem(dock, id, i + Number(button.dataset.step)); saveDock(); dockSettings(); break; }
    // CO-119 : supprimer une page. Une page d’origine se rétablit plus tard avec ses modules ; une page créée part avec les siens.
    case 'dock-remove': {
      const item = dock.find(x => x.id === id); if (!item || item.kind === 'settings') return;
      if (item.kind === 'page') {
        if (Object.keys(pages).length <= 1) { toast('Gardez au moins une page.'); return; }
        if (item.custom) {
          if (!confirm(`Supprimer la page « ${dockName(item)} » et ses modules ?`)) return;
          dock = dock.filter(x => x.id !== id); forgetTab(id);
          for (const p of Object.values(layouts)) delete p[id];
          persist();
        } else item.removed = true;
        toast(`Page « ${dockName(item)} » supprimée.`, item.custom ? null : () => { const page = dock.find(x => x.id === id); if (!page?.removed) return; delete page.removed; saveDock(); if (modal.open && dialogType === 'dock') dockSettings(); });
      } else {
        const before = dock; dock = dock.filter(x => x.id !== id);
        toast(item.kind === 'sep' ? 'Séparateur retiré.' : `« ${dockName(item)} » retiré du dock.`, () => { dock = putBack(dock, before, [item]); saveDock(); if (modal.open && dialogType === 'dock') dockSettings(); });
      }
      saveDock(); dockSettings(); break;
    }
    case 'dock-restore-page': { const item = dock.find(x => x.id === id && x.kind === 'page' && x.removed); if (!item) return; delete item.removed; showTabEverywhere(id); saveDock(); dockSettings(id); break; }
    case 'dock-add-page': {
      if (dock.filter(x => x.custom).length >= 40) { toast('40 pages créées au plus.'); return; }
      const item = { kind: 'page', id: 'page-' + uid().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10), custom: true, label: 'Nouvelle page' };
      // Après l’entrée choisie ; sinon avant le groupe de Paramètres, pour que la page reste dans le rail.
      const sel = dock.findIndex(x => x.id === dockSelected), group = dock.findIndex(x => x.id === 'sep-settings' || x.kind === 'settings'), at = sel >= 0 ? sel + 1 : group >= 0 ? group : dock.length;
      dock = [...dock.slice(0, at), item, ...dock.slice(at)]; showTabEverywhere(item.id); saveDock(); dockSettings(item.id);
      const name = modal.querySelector('[data-dock-field="label"]'); name?.focus(); name?.select(); break;
    }
    case 'dock-add-sep': case 'dock-add-link': { const item = act === 'dock-add-sep' ? { kind: 'sep', id: 'sep-' + uid().slice(0, 8) } : { kind: 'link', id: 'link-' + uid().slice(0, 8), label: 'Nouveau lien', href: '', icon: 'link', newTab: true }; const at = dock.findIndex(x => x.id === dockSelected); dock = at < 0 ? [...dock, item] : [...dock.slice(0, at + 1), item, ...dock.slice(at + 1)]; saveDock(); dockSettings(item.id); if (item.kind === 'link') modal.querySelector('[data-dock-field="href"]')?.focus(); break; }
    case 'dock-icon': case 'dock-icon-reset': { const item = selectedDockItem(true); if (!item || item.kind === 'sep' || (act === 'dock-icon' && !validIcon(id))) return; if (act === 'dock-icon') item.icon = id; else delete item.icon; saveDock(); dockSettings(); break; }
    case 'dock-style': case 'dock-color-reset': { const item = selectedDockItem(true); if (!item || item.kind === 'sep') return; if (act === 'dock-color-reset') delete item.color; else if (iconStyles.some(([s]) => s && s === id)) item.style = id; else delete item.style; saveDock(); dockSettings(); break; }
    case 'dock-reset': if (confirm('Rétablir le dock d’origine ? Vos liens, séparateurs et icônes choisies seront retirés ; les pages supprimées reviennent et vos pages créées restent.')) {
      const created = dock.filter(x => x.custom).map(({ kind, id, custom, label }) => ({ kind, id, custom, label })), fresh = defaultDock(Object.keys(builtinPages), serverMode), at = fresh.findIndex(x => x.kind !== 'page');
      for (const x of dock) if (x.removed) showTabEverywhere(x.id);
      dock = [...fresh.slice(0, at), ...created, ...fresh.slice(at)]; saveDock(); dockSettings('');
    } break;
    case 'desktop': if (window.metaDesktop) { const state=await window.metaDesktop.command(id); toast('Fenêtre mise à jour · ancrage '+(state.reserved?'actif':'inactif')); } break;
    case 'legacy-pages': {
      const keys=Object.keys(sources.originalLayout?.pages || {}).filter(key=>!key.startsWith('room:'));
      showModal('Reprendre une page Cockpit','Les pages originales restent conservées',`<form data-form="legacy-page" class="connection-form"><label>Page d’origine<select name="original">${keys.map(key=>`<option value="${esc(key)}">${esc(key)}</option>`).join('')}</select></label><label>Vue Cockpit à remplacer<select name="target">${Object.entries(pages).filter(([key])=>key!=='home').map(([key,value])=>`<option value="${key}">${esc(value[0])}</option>`).join('')}</select></label><p>Cette opération copie les modules et leurs réglages dans le profil ${profiles[profile][0]}.</p><button class="button primary" ${keys.length ? '' : 'disabled'}>Reprendre cette page</button></form>`,'legacy-pages'); break;
    }
    case 'room-settings': roomSettings(); break;
    case 'room-order': { const row=button.closest('[data-room-pref]'),before=Number(button.dataset.step)<0 ? row.previousElementSibling : row.nextElementSibling; if (before) row.parentElement.insertBefore(Number(button.dataset.step)<0 ? row : before, Number(button.dataset.step)<0 ? before : row); break; }
    case 'auto-fullscreen': write('mb.autofs',!read('mb.autofs',false)); settings(); break;
    case 'colors': if (widget) moduleColors(widget); break;
    case 'header-add': addHeader(id); render(true); toast('Élément ajouté à l’en-tête.'); break;
    case 'header-config': if (widget) headerSettings(widget); break;
    case 'header-remove': {
      if (dialogType === 'header' && modal.open) modal.close();
      const before = homeDisplay.header, gone = before.filter(w => w.id === id); if (!gone.length) return;
      homeDisplay.header = before.filter(w => w.id !== id); persist(); render(true);
      toast('Retiré de l’en-tête.', () => { homeDisplay.header = putBack(homeDisplay.header, before, gone); persist(); render(true); }); break;
    }
    case 'header-to-page': if (widget && !headerTypes[widget.type]) { homeDisplay.header = homeDisplay.header.filter(w => w.id !== id); delete widget.zone; current().push(widget); persist(); modal.close(); render(true); } break;
    case 'accent': if (instrumentAccents.some(([c]) => c === id)) { write('mb.accent', id); render(true); settings(); } break;
    case 'align-tool': modal.close(); openRegle(); break;
    case 'fullscreen': toggleFullscreen(); break;
    case 'rail-menu': railMenu(button.getAttribute('aria-expanded') !== 'true'); break;
    case 'voice': document.querySelector('.voice-fab')?.click(); break;
    case 'close-modal': if (mayLeave(modal)) modal.close(); break;
    case 'detail': if (widget) detail(widget); break;
    case 'configure': if (widget) configure(widget); break;
    case 'add': if (!Object.prototype.hasOwnProperty.call(modules, id)) return; if (current().length >= 40) return toast('Cette vue contient déjà 40 modules.'); current().push(newWidget(id)); persist(); render(true); button.innerHTML = icon('check') + ' Ajouté'; toast(`${modules[id].title} ajouté à votre vue ${profiles[profile][0].toLowerCase()}.`); break;
    // CO-163 : « Annuler » remet le même module, avec sa note et ses réglages, là où il était.
    case 'remove': {
      if (dialogType === 'module-config' && modal.open) modal.close();
      const p = profile, key = layoutKey(), before = current(), gone = before.filter(w => w.id === id); if (!gone.length) return;
      layouts[p][key] = before.filter(w => w.id !== id); persist(); render(true);
      toast(`« ${gone[0].title || nativeTitle(gone[0].type)} » retiré.`, () => { layouts[p][key] = putBack(layouts[p]?.[key] || [], before, gone); persist(); render(true); }); break;
    }
    case 'collapse': if (widget) { widget.collapsed = !widget.collapsed; persist(); render(true); } break;
    case 'rss-category': case 'rss-sort': { const w = current().find(w => w.id === button.dataset.widgetId); if (w) { if (act === 'rss-category') w.category = id; else w.sort = id; persist(); render(true); refreshDetail(); if (page === 'news') toTop(); } break; }
    case 'favorite': favorites = favorites.includes(id) ? favorites.filter(k => k !== id) : [...favorites, id]; write('mb.favorites.v1', favorites); keepArticles(true); render(true); refreshDetail(); break;
    case 'room-lights': { const room = roomModel(sources).rooms.find(r=>r.id === id); if (!room) return; const lights = sources.states('light').filter(s => room.ids ? room.ids.includes(s.entity_id) : s.attributes.friendly_name === room.name); if (!lights.length) return toast('Aucune lumière dans cette pièce.'); await sources.action('light', room.lights ? 'turn_off' : 'turn_on', lights.map(s => s.entity_id)); break; }
    case 'disks': if (widget) { widget.showDisks = widget.showDisks === false; persist(); render(true); } break;
    case 'spotify-art': if (widget) { widget.bigArt = !widget.bigArt; persist(); render(true); } break;
    case 'spotify-settings': showModal('Spotify','Connexion gérée par Cockpit',`<p class="settings-help">${esc(sources.data.spotify?.device?.name || 'Aucun appareil actif.')} · ${sources.data.spotify?.connected ? 'Compte connecté' : 'Connectez votre compte dans Paramètres › Maison et services.'}</p><p class="settings-help">Les paroles, l’historique et le choix des appareils restent dans Cockpit pour cette version.</p><button class="button" data-action="open-music">Ouvrir Spotify</button>`,'spotify'); break;
    case 'spotify-toggle': case 'spotify-previous': case 'spotify-next': {
      const command = act === 'spotify-toggle' ? sources.data.spotify?.playing ? 'pause' : 'play' : act === 'spotify-next' ? 'next' : 'previous';
      await sources.api('spotify/command/'+command,{method:'POST',body:'{}'}); await sources.refresh(); break;
    }
    case 'rss-options': if (widget) showModal('Présentation des articles',page === 'news' ? 'Réglages de cette page' : 'Réglages propres à ce module',`<form data-form="rss-options" data-id="${esc(widget.id)}" class="connection-form"><label><input type="checkbox" name="descriptions" ${widget.descriptions !== false ? 'checked' : ''}> Afficher les descriptions</label><button class="button primary">Enregistrer</button></form><p class="settings-help">${hiddenSources.length} source(s) masquée(s) dans ce navigateur.</p><button class="button" data-action="restore-sources">Réafficher toutes les sources</button>`,'rss-options'); break;
    case 'restore-sources': hiddenSources=[]; write('mb.hidden-sources.v1',hiddenSources); modal.close(); render(true); break;
    case 'rss-saved': if (widget) { widget.category = widget.category === '__saved' ? '' : '__saved'; persist(); render(true); refreshDetail(); } break;
    case 'save-article': { const had = savedArticles.includes(id); savedArticles = had ? savedArticles.filter(k=>k!==id) : [...savedArticles,id]; write('mb.saved.v1',savedArticles); keepArticles(true); render(true); toast(had ? 'Article retiré des enregistrés.' : 'Article enregistré.'); break; }
    case 'hide-source': { const a = articleById(id); if (a) { hiddenSources=[...new Set([...hiddenSources,a.source])]; write('mb.hidden-sources.v1',hiddenSources); render(true); toast('Source masquée. Vous pouvez la réafficher dans la présentation des articles.'); } break; }
    case 'copy-article': { const a = articleById(id); if (!a?.link) return toast('Cet article n’a pas de lien.'); const url=safeUrl(a.link); if (url === '#') return; if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url); else { const input=document.createElement('textarea'); input.value=url; document.body.appendChild(input); input.select(); document.execCommand('copy'); input.remove(); } toast('Lien copié.'); break; }
    case 'open-music': { const url = safeUrl(sources.data.spotify?.track?.url || 'https://open.spotify.com/'); window.open(url, '_blank', 'noopener,noreferrer'); break; }
    case 'move-up': case 'move-down': { const list = current(), index = list.findIndex(w => w.id === id), target = index + (act === 'move-up' ? -1 : 1); if (index >= 0 && target >= 0 && target < list.length) { [list[index], list[target]] = [list[target], list[index]]; persist(); render(true); document.querySelector(`[data-widget="${CSS.escape(id)}"] button[data-action="${act}"]`)?.focus(); } break; }
    case 'feed-remove': {
      const feed = (sources.data.feeds || []).find(f => f.url === id);
      await saveFeeds('DELETE', { url: id });
      toast(`« ${feed?.title || 'Flux'} » retiré de votre veille.`, () => saveFeeds('POST', { url: id, category: feed?.category || '' })); break;
    }
    case 'refresh': await sources.refresh(); break;
    // CO-163 : relit vraiment les flux (le serveur garde sinon sa dernière lecture 15 minutes) et dit ce qui a changé.
    case 'news-refresh': {
      if (newsBusy) return;
      const known = new Set((sources.data.articles || []).map(a => a.id)); newsBusy = true; render(true);
      try {
        await sources.api('articles/refresh', { method: 'POST', body: '{}' });
        [sources.data.articles, sources.data.feeds] = await Promise.all([sources.api('articles'), sources.api('feeds')]);
        const fresh = sources.data.articles.filter(a => !known.has(a.id)).length, down = (sources.data.feeds || []).filter(f => f.error);
        toast([fresh ? `${fresh} ${fresh > 1 ? 'nouveaux articles' : 'nouvel article'}` : 'Votre veille est à jour', down.length ? `${down.length > 1 ? down.length + ' flux ne répondent pas' : (down[0].title || 'un flux') + ' ne répond pas'}` : ''].filter(Boolean).join(' · ') + '.');
      } finally { newsBusy = false; sources.emit(); }
      break;
    }
    case 'connect-ha-session': {
      write('mb.ha.autologin', true);
      const provider = await HD.Auth.init(true);
      if (provider) { await sources.connectHA(provider.hassUrl, provider); toast('La session Home Assistant est connectée.'); settings(); }
      else HD.Auth.login();
      break;
    }
    case 'media-settings': await openMediaSettings({ showModal, modal, toast, onSaved: () => { loadUpcoming(sources, true); loadInbox(sources, true); } }); break; // CO-127
    case 'voice-settings': await openVoiceSettings({ showModal, modal, toast }); break;
    case 'disconnect-ha':
      if (!confirm('Déconnecter la maison ? Le jeton enregistré sera effacé pour tous vos appareils.')) return;
      write('mb.ha.autologin', false); write('mb.ha.token', null); clearTimeout(haTimer); haSession('DELETE'); sources.disconnectHA(); sources.data.states = []; sources.data.rooms = []; sources.data.haCalendar = []; sources.emit(); settings(); break;
    case 'ha-retry': if (sources.ha) sources.ha.retryNow(); else await restoreHomeAssistant(); break;
    case 'toggle-light': await sources.action('light', 'toggle', id); break;
    case 'toggle-device': { const domain = id.split('.')[0]; if (!['switch', 'input_boolean', 'fan', 'automation'].includes(domain)) return; await sources.action(domain, 'toggle', id); break; }
    case 'run-script': if (id.startsWith('script.')) { await sources.action('script', 'turn_on', id); toast('Script demandé à Home Assistant.'); } break;
    case 'scene': await sources.action('scene', 'turn_on', id); toast('Scène demandée à Home Assistant.'); break;
    case 'temp': { const s = sources.states('climate').find(s => s.entity_id === id), t = Number(s?.attributes.temperature); if (!Number.isFinite(t)) throw new Error('Consigne indisponible.'); await sources.action('climate', 'set_temperature', id, { temperature: Number((t + Number(button.dataset.step)).toFixed(2)) }); break; }
    case 'article': {
      const a = articleById(id); if (!a) return;
      const listed = sources.data.articles?.some(x => x.id === id);
      const widgetId = button.closest('[data-widget]')?.dataset.widget || current().find(w => w.type === 'rss')?.id;
      if (!readArticles.includes(id)) { readArticles.push(id); write('mb.read.v1',readArticles.slice(-5000)); }
      const opened = reader = { widgetId, id, article: a, status: a.link && listed ? 'loading' : 'ready', data: null, ...(listed ? {} : { error: 'Cet article n’est plus dans son flux.' }) };
      readerLayer();
      render(true); refreshDetail(); showArticle(id);
      const pane = document.querySelector(`[data-widget="${CSS.escape(widgetId || '')}"] .rss-reader`);
      pane?.scrollTo(0, 0); pane?.focus({ preventScroll: true }); // les touches de défilement agissent sur l'article
      if (opened.status === 'loading') {
        try { opened.data = await sources.api('articles/' + encodeURIComponent(id) + '/content'); opened.status = 'ready'; }
        catch (e) { opened.status = 'error'; opened.error = e.message; }
        if (reader === opened) { render(true); refreshDetail(); }
      }
      break;
    }
    case 'reader-close': closeWeb(false); closeReader(); refreshDetail(); break;
    // CO-124 : la page d'origine dans le navigateur intégré (surcouche hors du rendu des modules).
    case 'reader-web': { const a = reader?.data || reader?.article; if (a?.link) openWeb(a.link, { title: a.title, source: a.source }); break; }
    case 'reader-close-web': closeWeb(); break;
    case 'board': { const b = sources.data.boards?.find(b => b.id === id); if (b) showModal(b.name, 'Votre collection Cockpit', `<div class="board-detail">${(b.items || []).map(a => `<article><h3>${esc(a.title)}</h3>${a.notes ? `<p>${esc(a.notes)}</p>` : ''}${a.link ? `<a class="text-button" href="${esc(safeUrl(a.link))}" target="_blank" rel="noopener noreferrer">Lire l’article ${icon('arrow')}</a>` : ''}</article>`).join('') || '<p>Cette collection est vide.</p>'}</div>`, 'board'); break; }
    case 'export': exportLayout(); break;
    case 'task-filter': { const w = findWidget(button.dataset.widgetId); if (w && taskFilters.includes(id)) { w.options = { ...(w.options || {}), filter: id }; persist(); render(true); refreshDetail(); } break; }
    case 'task-star': { const t = tasks.find(t => t.id === id); if (t) saveTasks(updateTask(tasks, id, { important: !t.important })); break; }
    case 'task-delete': case 'task-clear': {
      const before = tasks, gone = act === 'task-clear' ? tasks.filter(t => t.done) : tasks.filter(t => t.id === id); if (!gone.length) return;
      saveTasks(act === 'task-clear' ? clearDoneTasks(tasks) : removeTask(tasks, id));
      toast(act === 'task-clear' ? `${gone.length} tâche${gone.length > 1 ? 's' : ''} terminée${gone.length > 1 ? 's' : ''} effacée${gone.length > 1 ? 's' : ''}.` : `« ${gone[0].title.slice(0, 60)} » supprimée.`, () => saveTasks(putBack(tasks, before, gone))); break;
    }
    case 'todo-clear': { const before = todos, gone = todos.filter(t => t.done); saveTodos(todos.filter(t => !t.done)); toast(`${gone.length} article${gone.length > 1 ? 's' : ''} retiré${gone.length > 1 ? 's' : ''}.`, () => saveTodos(putBack(todos, before, gone))); break; }
    case 'ha-todo-clear': if (sources.states('todo').some(s => s.entity_id === id)) await haTodoChange(id, items => items.filter(it => it.status !== 'completed'), 'remove_completed_items'); break;
    case 'copy-todos': {
      const incoming = sources.data.todos;
      if (!Array.isArray(incoming)) return toast('Les tâches Cockpit ne sont pas disponibles.');
      const known = new Set(todos.map(t => t.title.toLowerCase())); let added = 0;
      for (const t of incoming) if (typeof t.title === 'string' && !known.has(t.title.toLowerCase())) { todos.push({ id: uid(), title: t.title.slice(0, 200), done: !!t.done }); known.add(t.title.toLowerCase()); added++; }
      write('mb.todos.v1', todos); syncAccount(); render(true); toast(`${added} tâche(s) copiée(s) dans la liste Courses.`); break;
    }
    case 'reset': if (confirm('Réinitialiser uniquement cette page dans cette disposition ? Vos autres vues sont conservées.')) {
      const oldNotes = current().filter(w => w.type === 'notes' && notes[w.id]).map(w => notes[w.id]);
      if (currentRoom()) for (const key of oldRoomKeys(layouts[profile],sources,currentRoom())) delete layouts[profile][key];
      delete layouts[profile][layoutKey()];
      if (oldNotes.length) {
        let noteWidgets = current().filter(w => w.type === 'notes');
        while (noteWidgets.length < oldNotes.length) { const w = newWidget('notes'); current().push(w); noteWidgets.push(w); }
        oldNotes.forEach((text, i) => notes[noteWidgets[i].id] = text); write('mb.notes.v1', notes);
      }
      persist(); render(true); modal.close();
    } break;
  }
}
// CO-74 : panneau du bas du rail (groupe Paramètres, Personnaliser, Plein écran, Réglages), posé à côté du bouton.
function railMenu(open) {
  const menu = document.getElementById('rail-menu'), btn = document.querySelector('.rail-menu-btn'); if (!menu || !btn) return;
  btn.setAttribute('aria-expanded', String(open)); btn.classList.toggle('is-on', open); menu.hidden = !open; if (!open) return;
  const b = btn.getBoundingClientRect(), rail = btn.closest('.rail')?.getBoundingClientRect() || b, m = menu.getBoundingClientRect(), gap = 12;
  const side = rail.height > rail.width; // rail vertical : panneau à droite ; barre basse : panneau au-dessus
  menu.style.left = Math.max(8, Math.min(innerWidth - m.width - 8, side ? rail.right + gap : b.right - m.width)) + 'px';
  menu.style.top = Math.max(8, side ? b.bottom - m.height : b.top - m.height - gap) + 'px';
  menu.querySelector('.rail-menu-item')?.focus({ preventScroll: true });
}
document.addEventListener('click', event => { if (!event.target.closest('.rail-menu-btn') && !document.getElementById('rail-menu')?.hidden) railMenu(false); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.getElementById('rail-menu')?.hidden === false) { railMenu(false); document.querySelector('.rail-menu-btn')?.focus(); return; }
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open], .voice-overlay') || event.target.matches('input,textarea,select,[contenteditable],[contenteditable] *')) return;
  const act = { e: 'edit', f: 'fullscreen', ',': 'settings' }[event.key.toLowerCase()];
  if (act === 'fullscreen' && document.querySelector('.tv-panel')) return; // la TV garde F pour son lecteur
  const el = act && document.querySelector(`.rail-menu [data-action="${act}"],.rail [data-action="${act}"]`);
  if (el) { event.preventDefault(); railMenu(false); el.click(); }
});
document.addEventListener('click', event => { const button = event.target.closest('[data-action]'); if (!button || button.disabled || button.tagName === 'INPUT') return; event.preventDefault(); action(button).catch(e => toast(e.message)); });
document.addEventListener('click', event => {
  const choice = event.target.closest('button[data-setting]');
  if (!choice || !choice.closest('.visual-settings-form')) return;
  event.preventDefault(); updateSettingControl(choice.closest('form'),choice.dataset.setting,choice.dataset.value);
});
document.addEventListener('input', event => {
  const el = event.target;
  if (el.matches('[name=entities]')) { const automatic=el.closest('form')?.querySelector('[name=automatic]'); if (automatic) automatic.checked=false; }
  if (el.name === 'due') showDue(el.closest('form'));
  if (el.dataset.settingColor && el.closest('.visual-settings-form')) updateSettingControl(el.closest('form'),el.dataset.settingColor,el.value);
  if (el.id === 'global-search') { query = el.value; render(true); }
  if (el.id === 'detail-search') { query = el.value; refreshDetail(); }
  if (el.id === 'dock-icon-search') { dockQuery = el.value; filterDockIcons(); }
  if (el.id === 'library-search') filterLibrary();
  if (el.dataset.note) { syncAccount(); const footer=el.parentElement.querySelector('.note-foot span'); if (footer) footer.textContent=el.value.split('\n').filter(l=>l.trim()).length+' ligne(s) · '+el.value.length+' caractère(s)'; notes[el.dataset.note] = el.value; if (!write('mb.notes.v1', notes)) toast('La note ne peut pas être enregistrée.'); }
});
// CO-149 : une image de caméra qui échoue passe à l'image fixe, puis à « Image indisponible » (jamais d'image cassée marquée « En direct »).
document.addEventListener('error', event => {
  const img = event.target; if (!img.matches?.('img[data-cam]')) return;
  const id = img.dataset.cam, live = img.src.includes('/camera_proxy_stream/');
  sources.cameraFailed(id, live);
  if (!img.classList.contains('cam-full')) return;
  const still = live ? sources.cameraUrl(sources.states('camera').find(s => s.entity_id === id), false) : '';
  if (still) img.src = still; else img.outerHTML = '<p>Image indisponible.</p>';
}, true);
// CO-163 : image introuvable (adresse changée, fichier supprimé) : un message à sa place, jamais l'icône d'image cassée.
document.addEventListener('error', event => {
  const img = event.target; if (!img.matches?.('img[data-decor]')) return;
  const note = document.createElement('p'); note.className = 'image-missing'; note.textContent = 'Image introuvable'; img.replaceWith(note);
}, true);
// CO-155 : site sans favicon.ico lisible : l'initiale du marque-page prend la place de l'icône.
document.addEventListener('error', event => {
  const img = event.target; if (!img.matches?.('img[data-favicon]')) return;
  failedIcons.add(img.dataset.favicon); img.replaceWith(img.dataset.initial);
}, true);
document.addEventListener('change', async event => {
  const el = event.target;
  // CO-125 : envoi d'une photo pour le module Image ou pour le fond d'un module.
  if (el.dataset.uploadTarget && el.files?.[0]) {
    const file = el.files[0], formEl = el.closest('form'), target = formEl?.elements.namedItem(el.dataset.uploadTarget);
    if (!target) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast('Choisissez une image PNG, JPEG, WebP ou GIF.'); el.value = ''; return; }
    el.disabled = true;
    try {
      const image = await shrinkImage(file);
      if (image.size > 8 * 1024 * 1024) throw new Error('Image trop lourde : 8 Mo au maximum.');
      const r = await fetch('/api/module-image', { method: 'POST', headers: { 'Content-Type': image.type }, body: image });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) throw new Error(d.error || 'Envoi impossible.');
      target.value = d.url;
      toast('Photo ajoutée. Enregistrez pour l’appliquer.');
    } catch (e) { toast(e.message); } finally { el.disabled = false; el.value = ''; }
    return;
  }
  if (el.dataset.dockField) {
    const item = selectedDockItem(true), field = el.dataset.dockField, value = el.value.trim(); if (!item) return;
    if (field === 'color') { if (!validColor(value)) return; item.color = value.toLowerCase(); saveDock(); dockSettings(); return; }
    if (field === 'href') { if (!validHref(value)) { toast('Adresse invalide : commencez par https://, http:// ou /.'); return; } item.href = value; }
    else if (field === 'newTab') item.newTab = el.checked;
    else if (value) item.label = value.slice(0, 60); else if (item.kind === 'link') item.label = 'Lien'; else if (item.custom) item.label = 'Nouvelle page'; else delete item.label;
    saveDock(); HD.morph(modal.querySelector('.dock-list'), dockRows()); return;
  }
  if (el.matches('[name=entities]')) { const automatic=el.closest('form')?.querySelector('[name=automatic]'); if (automatic) automatic.checked=false; }
  if (el.dataset.settingColor && el.closest('.visual-settings-form')) updateSettingControl(el.closest('form'),el.dataset.settingColor,el.value);
  if (el.matches('[data-spotify-volume]')) { const volume=Math.max(0,Math.min(100,Number(el.value))); try { await sources.api('spotify/volume',{method:'POST',body:JSON.stringify({volume})}); } catch(e) { toast(e.message); } }
  // CO-163 : la case reste cochée et l'article s'ajoute aussitôt ; Home Assistant relit ensuite sa liste (et annule en cas d'échec).
  if (el.dataset.haTodo) { const id = el.dataset.haTodo, uid = el.dataset.item, done = el.checked; await haTodoChange(id, items => items.map(it => String(it.uid) === uid ? { ...it, status: done ? 'completed' : 'needs_action' } : it), 'update_item', { item: uid, status: done ? 'completed' : 'needs_action' }).catch(e => toast(e.message)); }
  if (el.dataset.tabScreen) { syncAccount(); const screen = el.dataset.tabScreen, id = el.dataset.tabPage; const ids = el.checked ? [...visibleTabs(screen),id] : visibleTabs(screen).filter(p => p !== id); if (!setTabs(screen,ids)) toast('Gardez au moins un onglet visible.'); render(true); settings(); }
  if (el.matches('[data-layout-profile]') && profiles[el.value]) { profile = el.value; write('mb.profile', profile); render(true); persist(); }
  if (el.dataset.action === 'task-check' && tasks.some(t => t.id === el.dataset.id)) saveTasks(updateTask(tasks, el.dataset.id, { done: el.checked }));
  if (el.dataset.action === 'todo-check') saveTodos(todos.map(t => t.id === el.dataset.id ? { ...t, done: el.checked } : t));
  if (el.id === 'import-layout' && el.files?.[0]) {
    try {
      if (el.files[0].size > 2000000) throw new Error('Le fichier est trop volumineux.');
      const data = JSON.parse(await el.files[0].text()); if (data.version !== 1 || !data.layouts) throw new Error('Ce fichier n’est pas un export Cockpit.');
      const imported = cleanLayouts(data.layouts); if (!Object.keys(imported).length) throw new Error('Aucune disposition valide dans ce fichier.');
      if (!confirm('Remplacer les dispositions, notes et tâches locales par cet export ?')) return;
      layouts = imported; notes = {};
      if (data.feedmePreferences) importFeedmePreferences(data.feedmePreferences);
      if (data.homeDisplay) importDisplay(data.homeDisplay);
      if (data.tabs) importTabs(data.tabs); if (Array.isArray(data.dock)) { dock=sanitizeDock(data.dock,Object.keys(builtinPages),serverMode); syncPages(); write('mb.dock.v1',dock); }
      for (const [k, v] of Object.entries(data.notes || {})) if (/^[\w-]{1,80}$/.test(k) && typeof v === 'string') notes[k] = v.slice(0, 20000);
      todos = Array.isArray(data.todos) ? data.todos.filter(t => typeof t?.title === 'string').slice(0, 1000).map(t => ({ id: uid(), title: t.title.slice(0, 200), done: !!t.done })) : [];
      if (Array.isArray(data.tasks)) tasks = cleanTasks(data.tasks);
      persist(); write('mb.notes.v1', notes); write('mb.todos.v1', todos); write(TASKS_KEY, tasks); syncAccount(); modal.close(); render(true); toast('Votre espace a été importé.');
    } catch (e) { toast(e.message); }
  }
});
document.addEventListener('submit', async event => {
  const form = event.target.closest('[data-form]'); if (!form) return; event.preventDefault(); const fd = new FormData(form);
  try {
    if (form.dataset.form === 'legacy-page') { const target=String(fd.get('target')),original=String(fd.get('original')); if (!pages[target] || target==='home') throw Error('Vue invalide.'); const widgets=importedPageWidgets(sources,original,profile); if (!widgets) throw Error('Page introuvable.'); if (!confirm('Remplacer cette vue Cockpit par la page originale choisie ?')) return; layouts[profile] ||= {}; layouts[profile][target]=widgets; for (const w of widgets) if (w.importedNote != null) {notes[w.id]=w.importedNote;delete w.importedNote;} write('mb.notes.v1',notes);page=target;write('mb.page',page);persist();modal.close();render(true); }
    if (form.dataset.form === 'ha-todo') { const title = String(fd.get('title')).trim(); if (!title) return form.elements.title.focus(); form.reset(); try { await haTodoChange(form.dataset.entity, items => [...items, { uid: '', summary: title, status: 'needs_action' }], 'add_item', { item: title }); } catch (e) { const field = document.querySelector(`[data-form="ha-todo"][data-entity="${CSS.escape(form.dataset.entity)}"] [name=title]`); if (field && !field.value) field.value = title; throw e; } }
    if (form.dataset.form === 'rooms') { const order=[...form.querySelectorAll('[data-room-pref]')].map(e=>e.dataset.roomPref),visible=fd.getAll('visibleRoom'),hidden=Object.fromEntries(order.map(id=>[id,!visible.includes(id)])),names=Object.fromEntries([...fd].filter(([k,v])=>k.startsWith('name:') && String(v).trim()).map(([k,v])=>[k.slice(5),String(v).trim().slice(0,80)])); sources.roomPreferences={order,hidden,names}; write('mb.rooms.v1',sources.roomPreferences); syncAccount(); modal.close(); sources.emit(); }
    if (form.dataset.form === 'task') { if (!String(fd.get('title')).trim()) return form.elements.title.focus(); const next = addTask(tasks, { title: fd.get('title'), due: fd.get('due') }, uid()); if (next === tasks) return toast('Limite de 1000 tâches atteinte.'); form.reset(); showDue(form); saveTasks(next); form.querySelector('[name=title]')?.focus(); }
    if (form.dataset.form === 'todo') { const title = String(fd.get('title')).trim(); if (!title) return form.elements.title.focus(); form.reset(); saveTodos([...todos, { id: uid(), title: title.slice(0, 200), done: false }]); }
    if (form.dataset.form === 'configure') { const w = findWidget(form.dataset.id); if (!w) return; const site = w.type === 'bookmark' ? bookmarkUrl(fd.get('url')) : ''; if (w.type === 'bookmark' && String(fd.get('url') || '').trim() && !site) { form.querySelector('[name=url]').focus(); return toast('Adresse invalide : indiquez un site web, par exemple https://exemple.fr.'); } if (w.type === 'system') w.metrics = fd.getAll('metric').filter(k=>['cpu','ram','gpu','vram'].includes(k)); if (fd.has('accent')) w.accent = color(fd.get('accent')); if (fd.has('title')) w.title = String(fd.get('title')).trim().slice(0,80); if (fd.has('width')) { w.width = Math.max(1,Math.min(gridCols,Number(fd.get('width')) || 1)); w.size = w.width >= 8 ? 'full' : w.width >= 4 ? 'wide' : 'normal'; } if (fd.has('size')) w.size = String(fd.get('size')); commitEntityChoice(w,fd); w.options ||= {}; for (const k of ['group','view','mode','fit','direction','device','kind','url','caption','bgImage']) if (fd.has(k)) w.options[k]=String(fd.get(k)).trim().slice(0, k === 'caption' ? 120 : 500); if (fd.has('bgColor')) w.options.bgColor = /^#[0-9a-f]{6}$/i.test(String(fd.get('bgColor'))) ? String(fd.get('bgColor')) : ''; if (w.type === 'bookmark') w.options.url = site; const okImg = v => /^https?:\/\//i.test(String(v)) || String(v).startsWith('/api/module-image/'); if (w.type === 'image' && fd.has('url') && fd.get('url') && !okImg(fd.get('url'))) w.options.url = ''; if (fd.has('bgImage') && fd.get('bgImage') && !okImg(fd.get('bgImage'))) w.options.bgImage = ''; for (const k of ['tLo','tHi','tHot','days']) if (fd.has(k) && Number.isFinite(Number(fd.get(k)))) w.options[k]=Number(fd.get(k)); if (form.querySelector('[name=tempColors]')) w.options.tempColors=fd.has('tempColors'); if (form.querySelector('[name=traffic]')) w.options.traffic=fd.has('traffic'); if (fd.has('roomPicker')) w.options.rooms=fd.getAll('rooms'); if (fd.has('scope')) w.scope=fd.get('scope') === 'all' ? 'all' : 'room'; if (fd.has('height')) w.height = Math.max(1,Math.min(maxHeight(profile),Math.round(Number(fd.get('height'))) || 2)); if (profile === 'tablet' && current().includes(w)) placeModule(current(), w.id); persist(); modal.close(); render(true); }
    if (form.dataset.form === 'rss-options') { const w=findWidget(form.dataset.id); if (w) { w.descriptions=fd.has('descriptions'); persist(); modal.close(); render(true); } }
    if (form.dataset.form === 'colors') { const w = findWidget(form.dataset.id); if (w) { w.accent = color(fd.get('accent')); persist(); modal.close(); render(true); } }
    if (form.dataset.form === 'header') { const w = homeDisplay.header.find(m => m.id === form.dataset.id); if (w) { w.zone = String(fd.get('zone')); w.options = {...w.options,...Object.fromEntries(['fmt','hSize','hFont','hColor'].map(k => [k,String(fd.get(k) || '')]))}; if (fd.has('roomPicker')) w.options.rooms = fd.getAll('rooms').map(String); importDisplay(homeDisplay); modal.close(); render(true); } }
    if (form.dataset.form === 'feed-add') { const button = form.querySelector('button'); button.disabled = true; try { await saveFeeds('POST', { url: String(fd.get('url')).trim(), category: String(fd.get('category')).trim() }); toast('Flux ajouté.'); } finally { if (button.isConnected) button.disabled = false; } }
    if (form.dataset.form === 'ha') {
      const button = form.querySelector('button[type="submit"],button:not([type])'), status = form.querySelector('.form-status'); button.disabled = true; status.textContent = 'Connexion à votre maison…';
      const token = String(fd.get('token')).trim() || read('mb.ha.token', ''); try { await sources.connectHA(String(fd.get('url')), token); write('mb.ha.token', fd.get('remember') ? token : null); write('mb.ha.autologin', true); if (fd.get('remember')) haSession('PUT', { url: read('mb.ha.url', String(fd.get('url'))), token }); if (form.isConnected) { form.elements.token.value = ''; status.textContent = 'Connexion établie. Les appareils se chargent…'; } toast('Home Assistant est connecté.'); }
      catch (e) { if (form.isConnected) status.textContent = e.message; }
      finally { if (button.isConnected) button.disabled = false; }
    }
  } catch (e) { toast(e.message); }
});
$app.addEventListener('dragstart', event => { if (usesGrid(profile) || !editing || event.target.closest('input,textarea,button')) { event.preventDefault(); return; } const card = event.target.closest('[data-widget]'); if (!card) return; dragged = card.dataset.widget; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', dragged); card.classList.add('dragging'); });
$app.addEventListener('dragover', event => { if (!dragged) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; document.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target')); event.target.closest('[data-widget]')?.classList.add('drop-target'); });
$app.addEventListener('drop', event => { event.preventDefault(); const target = event.target.closest('[data-widget]')?.dataset.widget, list = current(), from = list.findIndex(w => w.id === dragged), to = list.findIndex(w => w.id === target); if (from >= 0 && to >= 0) { const [w] = list.splice(from, 1); list.splice(to, 0, w); persist(); } dragged = null; render(true); });
$app.addEventListener('dragend', () => { dragged = null; document.querySelectorAll('.dragging,.drop-target').forEach(el => el.classList.remove('dragging', 'drop-target')); });
document.addEventListener('focusout', () => { if (pendingRender) setTimeout(() => { if (pendingRender) render(); }, 0); });
document.addEventListener('keydown', event => { if ((event.key === '/' || (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey))) && !modal.open && !event.target.matches('input,textarea,select')) { event.preventDefault(); document.querySelector('#global-search')?.focus(); } else if (event.key === 'Escape' && reader && $app.querySelector('.rss-reader') && !modal.open && !event.target.matches('input,textarea,select')) closeReader(); });
closeOutside(modal);
// Dock : glisser une ligne de la liste sur une autre la place à cet endroit.
let dockDragged = null;
modal.addEventListener('dragstart', event => { const row = event.target.closest?.('[data-dock-item]'); if (!row) return; dockDragged = row.dataset.dockItem; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', dockDragged); row.classList.add('dragging'); });
modal.addEventListener('dragover', event => { const row = dockDragged && event.target.closest('[data-dock-item]'); if (!row) return; event.preventDefault(); modal.querySelectorAll('.dock-row.drop-target').forEach(r => r.classList.remove('drop-target')); row.classList.add('drop-target'); });
modal.addEventListener('drop', event => { if (!dockDragged) return; event.preventDefault(); const target = event.target.closest('[data-dock-item]')?.dataset.dockItem, to = dock.findIndex(x => x.id === target); if (to >= 0 && target !== dockDragged) { dock = moveDockItem(dock, dockDragged, to); saveDock(); } dockDragged = null; dockSettings(); });
modal.addEventListener('dragend', () => { dockDragged = null; modal.querySelectorAll('.dock-row.dragging,.dock-row.drop-target').forEach(r => r.classList.remove('dragging', 'drop-target')); });
modal.addEventListener('close', () => { dialogType = ''; closeLayer('modal'); placeToast(document.body); lastFocus?.isConnected && lastFocus.focus(); });
// CO-163 : une maison bavarde envoie des dizaines d'états par seconde. La page se redessine au plus cinq fois par seconde,
// aussitôt après un geste (event.now), et jamais tant qu'elle n'est pas à l'écran.
let drawTimer = 0, drawnAt = 0, drawLate = false;
function draw() { clearTimeout(drawTimer); drawTimer = 0; drawLate = document.hidden; if (drawLate) return; drawnAt = performance.now(); render(); refreshDetail(); }
sources.addEventListener('change', event => { if (event.now) draw(); else drawTimer ||= setTimeout(draw, Math.max(0, drawnAt + 200 - performance.now())); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && drawLate) draw(); });
// CO-163 : luminosité et volume suivent le doigt. La commande part au relâchement, et la page attend ce moment pour se redessiner.
document.addEventListener('pointerdown', event => { if (event.target.matches?.('input[type=range]')) sliding = event.target; }, true);
for (const type of ['pointerup', 'pointercancel', 'change']) document.addEventListener(type, () => { if (!sliding) return; sliding = null; if (pendingRender) setTimeout(() => { if (pendingRender) render(); }, 0); }, true);
document.addEventListener('input', event => {
  const el = event.target; if (el.matches?.('.thin-range')) el.style.setProperty('--v', el.value + '%');
  if (el.dataset?.act !== 'bri') return;
  const box = el.closest('[data-widget],.detail-content'); box.querySelector('[data-bri-fill]').style.width = el.value + '%'; box.querySelector('[data-bri-num]').textContent = el.value + ' %';
});
homeEditor = attachHomeEditor({ root: $app, isEditing: () => editing, isHome: () => usesGrid(profile), maxHeight: () => maxHeight(profile), cells: () => profile === 'tablet' ? { placeCells, placeModule, halfCells } : null, getWidgets: current, getHeaderItems: () => homeDisplay.header, persist, render, toast });
render(); window.MB_BOOT?.ready(); sources.refresh(); if (page === 'projects') projectsUI.enter();
if (window.parent !== window && params.get('surface') === 'compact') window.parent.postMessage({ type: 'metaboard:ready' }, '*');
// Connexion Home Assistant mémorisée par le serveur Cockpit (partagée par tous les appareils) ; sans serveur (export statique), rien.
async function haSession(method, body) {
  try {
    const response = await fetch('/api/ha-session', { method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return response.ok && /json/.test(response.headers.get('content-type') || '') ? await response.json() : null;
  } catch { return null; }
}
// Un téléphone resté sur une autre disposition : on indique une fois où choisir « Téléphone ».
if (isPhoneScreen() && profile !== 'phone' && !params.get('surface') && !read('mb.phone.hint', false)) { write('mb.phone.hint', true); setTimeout(() => toast('Disposition Téléphone disponible : Paramètres › Sur cet appareil.'), 1500); }
// Essai d'un jeton sans toucher à la connexion en cours (jeton d'un autre appareil).
async function probeHA(url, token) { const conn = new HD.HAConnection(new URL(url).origin, token); try { await conn.connect(); } finally { conn.close(); } }
// Jeton de cet appareil, sinon celui du serveur ; HA injoignable : on garde le jeton et on réessaie au retour sur la page.
let haRetry = false, haTimer = 0;
function restoreHomeAssistant() {
  haRetry = false; clearTimeout(haTimer); sources.haWaiting = true;
  return restoreHA({
    local: read('mb.ha.token', null) ? { url: read('mb.ha.url', sources.suggestedHA || ''), token: read('mb.ha.token', '') } : null,
    loadServer: () => haSession('GET'), connect: (url, token) => sources.connectHA(url, token), probe: probeHA,
    saveLocal: saved => { write('mb.ha.url', new URL(saved.url).origin); write('mb.ha.token', saved.token); },
    dropLocal: () => write('mb.ha.token', null), saveServer: saved => haSession('PUT', saved)
  }).then(result => {
    if (result.reason === 'network') { haRetry = sources.haLost = true; haTimer = setTimeout(() => { if (haRetry && !sources.ha && !document.hidden) restoreHomeAssistant(); }, 20000); }
    else if (result.reason === 'refused') { sources.haLost = false; toast('Jeton Home Assistant refusé : reconnectez la maison dans les réglages.'); }
  }).catch(e => toast(e.message)).finally(() => { sources.haWaiting = false; sources.emit(); });
}
if (HD.Auth?.servedByHA() && read('mb.ha.autologin', true)) HD.Auth.init(true).then(provider => provider && sources.connectHA(provider.hassUrl, provider)).catch(e => toast(e.message)).finally(() => { sources.haWaiting = false; sources.emit(); });
else if (read('mb.ha.autologin', true)) restoreHomeAssistant();
// CO-135 : le compteur de la cloche suit le même rythme (et le panneau ouvert se met à jour).
const syncNotifications = async () => { if (await refreshUnread()) { render(); if (modal.open && dialogType === 'notifications') relistNotifications(); } };
setInterval(() => { if (!document.hidden) { sources.refresh(); syncNotifications(); } }, 60000);
syncNotifications();
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNotifications(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (haRetry && !sources.ha) restoreHomeAssistant(); sources.ha?.retryNow(); sources.refresh(); } });

$app.addEventListener('dblclick', event => { const head = event.target.closest('.widget-head'); if (head && !event.target.closest('button')) { const w = current().find(w => w.id === head.closest('[data-widget]').dataset.widget); if (w) { w.collapsed = !w.collapsed; persist(); render(true); } } });
const advancedHA=haActions({sources,showModal,toast,opened:widget=>{detailId=widget.id;}});
bindSpotifySettings(sources.cockpitSpotify, { toast: m => toast(m), rerender: settingsRerender });
// CO-128 : Paramètres › Serveur Proxmox ; un enregistrement relit aussitôt la tuile serveur.
function settingsRerender() { if (modal.open && dialogType === 'settings') settings(); }
bindNotificationsSettings({ toast: m => toast(m), rerender: settingsRerender }); // CO-135 : Paramètres › Notifications
bindProxmoxSettings({ toast: m => toast(m), rerender: settingsRerender, refreshTile: () => { delete sources.data.proxmox; loadProxmox(sources, true); } });
bindAgentsSettings(sources, { toast: m => toast(m), rerender: settingsRerender, openAgents: () => { if (modal.open) modal.close(); goPage('agents'); } });
spotifyReturn(sources.cockpitSpotify, m => toast(m));
async function haTodoChange(id, change, service, data) {
  const slot = sources.todoCache?.[id], before = slot?.items; if (slot) { slot.items = change(before || []); sources.emit(true); }
  try { await sources.action('todo', service, id, data); const items = slot && await sources.ha?.listTodo(id); if (items) slot.items = items; }
  catch (e) { if (slot) slot.items = before; throw e; } finally { sources.emit(true); }
}
async function originalControl(element) {
  if (editing) return;
  const widget = findWidget(element.closest('[data-widget]')?.dataset.widget || detailId);
  if (!widget) return;
  const act = element.dataset.act, arg = element.dataset.arg;
  // Spotify relié à Cockpit : les commandes du lecteur partent vers Cockpit, pas vers Home Assistant.
  if (widget.type === 'spotify' && sources.cockpitSpotify?.linked() && act?.startsWith('media-')) { await sources.cockpitSpotify.control(element); return; }
  const nativeDef=HD.Modules.types[{sensors:'sensor','ha-media':'media',spotify:'media'}[widget.type] || widget.type];
  const pick=widget.entity || Array.isArray(widget.entities) ? nativeDef?.pick : nativeDef?.auto || nativeDef?.pick;
  const pool=widget.type === 'spotify' ? spotifyStatesForWidget(sources,widget,currentRoom()) : statesForWidget(sources,widget,currentRoom()).filter(pick || (()=>true));
  const selected = domain => pool.filter(s=>s.entity_id.startsWith(domain+'.'));
  if (await advancedHA(element,widget,pool)) return;
  if (act === 'temp') {
    const state = selected('climate')[0], a = state?.attributes || {}, value = Number(a.temperature), next = Math.max(a.min_temp ?? 7, Math.min(a.max_temp ?? 35, Number((value + Number(arg)).toFixed(2))));
    if (state && Number.isFinite(value) && next !== value) await sources.action('climate', 'set_temperature', state.entity_id, { temperature: next });
  } else if (act === 'mode') {
    const state = selected('climate')[0]; if (state) await sources.action('climate', 'set_hvac_mode', state.entity_id, { hvac_mode: arg });
  } else if (act === 'lights-toggle' || act === 'bri' || act === 'tone' || act === 'tone-custom') {
    const ids = selected('light').map(s => s.entity_id); if (!ids.length) return;
    if (act === 'lights-toggle') await sources.action('light', selected('light').some(s => s.state === 'on') ? 'turn_off' : 'turn_on', ids);
    else if (act === 'bri') await sources.action('light', 'turn_on', ids, { brightness_pct: Number(element.value) });
    else if (act === 'tone-custom') { if (/^#[0-9a-f]{6}$/i.test(element.value)) await sources.action('light', 'turn_on', ids, { rgb_color: [1, 3, 5].map(i => parseInt(element.value.slice(i, i + 2), 16)) }); }
    else { const tone = HD.Modules.TONES.find(t => t.id === arg); if (tone) await sources.action('light', 'turn_on', ids, tone.kelvin ? { color_temp_kelvin: tone.kelvin } : { rgb_color: tone.rgb }); }
  } else if (act === 'scene' || act === 'script' || act === 'auto-toggle') {
    const domain = act === 'scene' ? 'scene' : act === 'script' ? 'script' : 'automation';
    if (pool.some(s=>s.entity_id===arg) && arg?.startsWith(domain + '.')) await sources.action(domain, act === 'auto-toggle' ? 'toggle' : 'turn_on', arg);
  } else if (act === 'dev') {
    const state=pool.find(s=>s.entity_id===arg); if (!state) return;
    const command=HD.Model.describe(state,currentRoom()?.name).action;
    if (command) await sources.action(command[0],command[1],arg);
  } else if (act === 'open-room') openRoom(arg);
  else if (act === 'mod-config') configure(widget);
  else if (act === 'event-open') {
    const index = Number(arg?.split('|').pop()), key=arg?.split('|')[0], ev=(sources.moduleEvents?.[key] || nativeEvents(context(widget, true)))[index];
    if (ev) {
      const { dayTitle, whenLabel, cleanDesc } = HD.Modules, day = dayTitle(ev.start), when = whenLabel(ev), text = cleanDesc(ev.description);
      showModal(ev.title, when === 'Journée' ? day : day + ' · ' + when.charAt(0).toLowerCase() + when.slice(1), `<div class="event-detail">${ev.location ? `<p>${icon('home')}<span>${esc(ev.location)}</span></p>` : ''}<p>${icon('calendar')}<span>${esc(ev.calName || 'Calendrier')}</span></p>${text ? `<div class="article-description">${esc(text)}</div>` : ''}</div>`, 'event');
    }
  } else if (act === 'weather-open') detail(widget);
  else if (act === 'media-like') await toggleSpotifyLike(arg);
  else if (act === 'media-cmd' || act === 'media-vol' || act === 'media-source' || act === 'media-seek' || act === 'media-mute') {
    const state = selected('media_player')[0]; if (!state) return;
    const service = { play_pause: 'media_play_pause', prev: 'media_previous_track', next: 'media_next_track' }[arg];
    if (act === 'media-source') await sources.action('media_player','select_source',state.entity_id,{source:element.value});
    else if (act === 'media-vol') await sources.action('media_player', 'volume_set', state.entity_id, { volume_level: Number(element.value) / 100 });
    else if (act === 'media-seek') { delete element.dataset.dragging; await sources.action('media_player', 'media_seek', state.entity_id, { seek_position: Math.max(0, Number(element.value) || 0) }); }
    else if (act === 'media-mute') {
      // Spotify (via HA) ne gère pas « muet » : on descend à 0 et on se souvient du niveau pour le rétablir.
      const level = Number(state.attributes.volume_level) || 0;
      if (level > 0) mutedVolumes.set(state.entity_id, level);
      await sources.action('media_player', 'volume_set', state.entity_id, { volume_level: level > 0 ? 0 : mutedVolumes.get(state.entity_id) || 0.5 });
    }
    // Sans appareil actif, l'entité Spotify de HA ne sait plus régler l'aléatoire (bit SHUFFLE_SET) : on ne la sollicite pas.
    else if (arg === 'shuffle') { const features = state.attributes.supported_features; if (features == null || Number(features) & 32768) await sources.action('media_player','shuffle_set',state.entity_id,{shuffle:!state.attributes.shuffle}); }
    else if (arg === 'repeat') await sources.action('media_player','repeat_set',state.entity_id,{repeat:({off:'all',all:'one',one:'off'})[state.attributes.repeat || 'off'] || 'off'});
    else if (service) await sources.action('media_player', service, state.entity_id);
    else toast('Ce réglage reste dans Cockpit.');
  }
}
const mutedVolumes = new Map();
// Favori Spotify : l'intégration HA n'expose pas la bibliothèque, on passe par le compte Spotify relié à Cockpit.
async function toggleSpotifyLike(id) {
  if (!/^[A-Za-z0-9]{22}$/.test(id || '')) return;
  const saved = sources.spotifySaved ||= {}, next = !saved[id];
  saved[id] = next; sources.emit();
  try { await sources.api('spotify/saved', { method: 'POST', body: JSON.stringify({ id, saved: next }) }); toast(next ? 'Ajouté à vos titres likés' : 'Retiré de vos titres likés'); }
  catch (e) { saved[id] = !next; sources.emit(); toast('Favori Spotify indisponible : ' + e.message + ' (reliez Spotify dans les réglages de Cockpit).'); }
}
// CO-163 : agenda, vue Jours. Le titre et les points suivent la semaine affichée ; toucher un point y va.
function showWeek(pager, at) {
  const box = pager.closest('[data-widget],.detail-content'), id = box?.dataset.widget || detailId, weeks = sources.weeks ||= {}; if (!box || (weeks[id] || 0) === at) return;
  weeks[id] = at; const meta = box.querySelector('.mod-head>.muted'); if (meta) meta.textContent = pager.children[at].dataset.meta;
  box.querySelectorAll('[data-pg]').forEach(b => b.classList.toggle('is-on', Number(b.dataset.pg) === at));
}
document.addEventListener('scroll', event => { const el = event.target; if (el.nodeType === 1 && el.hasAttribute('data-pager') && el.clientWidth) showWeek(el, Math.max(0, Math.min(el.children.length - 1, Math.round(el.scrollLeft / el.children[0].getBoundingClientRect().width)))); }, true);
document.addEventListener('click', event => {
  const dot = event.target.closest('[data-pg]'), pager = dot?.closest('.mod-body,.detail-content')?.querySelector('[data-pager]'); if (!pager) return;
  pager.scrollTo({ left: pager.children[Number(dot.dataset.pg)].offsetLeft - pager.children[0].offsetLeft, behavior: 'smooth' });
});
// Position des lecteurs : avance chaque seconde entre deux états HA, et suit le doigt pendant un glisser.
function mediaTick(root = document) {
  const now = Date.now();
  root.querySelectorAll('[data-media-pos]').forEach(el => {
    const seek = el.querySelector('.mp-seek'), dur = Number(el.dataset.dur) || 1;
    const pos = seek?.dataset.dragging ? Number(seek.value) : Math.min(dur, Number(el.dataset.pos) + (el.dataset.playing === '1' ? (now - Number(el.dataset.at)) / 1000 : 0));
    const fill = el.querySelector('.mp-bar i'); if (fill) fill.style.width = Math.min(100, pos / dur * 100).toFixed(2) + '%';
    const cur = el.querySelector('[data-cur]'); if (cur && Number(el.dataset.dur) > 1) cur.textContent = HD.Modules.mmss(pos);
    if (seek && !seek.dataset.dragging) seek.value = Math.round(pos);
  });
}
document.addEventListener('input', event => { if (event.target.matches?.('.mp-seek')) { event.target.dataset.dragging = '1'; mediaTick(event.target.closest('[data-media-pos]').parentNode); } });
setInterval(() => { if (!document.hidden) mediaTick(); }, 1000);
document.addEventListener('click', event => { const el = event.target.closest('[data-act]:not(input):not(select):not(textarea)'); if (!el || el.disabled || el.dataset.action) return; event.preventDefault(); originalControl(el).catch(e => toast(e.message)); });
document.addEventListener('change', event => { if (event.target.matches('input[data-act],select[data-act]')) originalControl(event.target).catch(e => toast(e.message)); });
setInterval(() => { alignClock(); const now = new Date(); document.querySelectorAll('[data-system-clock]').forEach(el => el.textContent=now.toLocaleDateString('fr-FR',{day:'2-digit',month:'2-digit'}).replace('/','.')+' · '+now.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})); clockModuleTick(document, now); document.querySelectorAll('[data-home-clock]').forEach(el => { const html = clockHTML(now, el.dataset.homeClock === 's'); if (el.innerHTML !== html) el.innerHTML = html; }); document.querySelectorAll('[data-clock]').forEach(el => el.textContent = now.toLocaleTimeString('fr-FR', {hour:'2-digit',minute:'2-digit'})); }, 1000);

setInterval(()=>{ if (!document.hidden && current().some(w=>w.type === 'cameras' && w.options?.mode === 'still')) render(); },10000);
document.addEventListener('keydown',event=>{ if (['Enter',' '].includes(event.key) && event.target.matches('[role=button][data-act]')) { event.preventDefault(); originalControl(event.target).catch(e=>toast(e.message)); } });

window.addEventListener('storage',event=>{ if (event.key && (/^mb\.feedme\.widget:/.test(event.key) || ['fm-read','fm-favorites','fm-hidden-sources'].includes(event.key))) {syncAccount();render();} });

startUpdateBanner({ toast }); // CO-114 : bandeau « mise à jour de l’application Windows disponible »
window.metaDesktop?.onSurface(surface=>{ if (surface==='notifications') { openNotifications().catch(e=>toast(e.message)); return; } if (surface==='agents') {page='agents';editing=false;if (!visibleTabs(profile).includes('agents')) setTabs(profile,[...visibleTabs(profile),'agents']);} else if (profiles[surface] || surface === 'desktop') {profile=surface === 'desktop' ? 'tablet' : surface;write('mb.profile',profile);}render(true); });

window.addEventListener('mb:display-saved',()=>syncAccount());

// CO-141 : réglages faits avec la Règle (communs à tous les appareils), puis la Règle elle-même à la demande.
loadOverrides().catch(() => {});
const openRegle = () => import('./align-tool.js').then(m => m.openAlignTool()).catch(e => toast('Règle indisponible : ' + e.message));
document.addEventListener('keydown', event => { if (event.altKey && event.shiftKey && event.code === 'KeyR') { event.preventDefault(); import('./align-tool.js').then(m => m.toggleAlignTool()).catch(e => toast('Règle indisponible : ' + e.message)); } });
if (params.has('regle')) openRegle();
