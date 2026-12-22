import { cockpitSymbol, cockpitWordmark } from './brand.js';
import { esc, icon, num, read } from './core.js';
import { defaultDock, dockIcon, lookAttr, lookClass, visibleDock } from './dock.js';
import { homeHeader, fullscreenSupported } from './home-display.js';
import { nativeTitle } from './native-renderers.js';
import { ownPage, usesGrid, visibleTabs } from './preferences.js';
import { bellButton } from './notifications.js';

export function shell({ serverMode = false, profile, page, pages, profiles, dock = defaultDock(Object.keys(pages), serverMode), sources, unreadCount, editing, room, rooms, list, widgetHTML, pageHTML = '' }) {
  const now = new Date(), home = usesGrid(profile);
  // CO-74 : dans l’application Windows, le plein écran se trouve dans la barre de la fenêtre, plus dans la page.
  const canFullscreen = fullscreenSupported() && !globalThis.window?.metaDesktop;
  const date = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const clock = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const surfaces = `<div class="surface-switch" aria-label="Disposition par écran">${Object.entries(profiles).map(([id, p]) => `<button class="${profile === id ? 'active' : ''}" data-action="profile" data-id="${id}" aria-label="Disposition ${p[0]}" title="${p[0]}" aria-pressed="${profile === id}">${icon(p[1])}</button>`).join('')}</div>`;
  const tools = `${home && !editing && (profile !== 'phone' || fullscreenSupported()) && !globalThis.window?.metaDesktop ? `<button class="card hov round-btn" data-action="fullscreen" aria-label="Plein écran" title="Plein écran">${icon('expand')}</button>` : ''}${home && profile === 'phone' && !editing ? '' : `<button class="${home ? 'card hov round-btn' : 'icon-btn'} ${editing ? 'active' : ''}" data-action="edit" aria-label="${editing ? 'Terminer' : 'Personnaliser'}" title="${editing ? 'Terminer' : 'Personnaliser'}">${icon(editing ? 'check' : 'edit')}</button>`}${!home || editing ? `<button class="${home ? 'card hov round-btn' : 'icon-btn'}" data-action="library" aria-label="Ajouter un module" title="Ajouter un module">${icon('grid')}</button>` : ''}`;
  // CO-119 : une page créée depuis le dock porte le nom qu’on lui a donné.
  const label = { ...Object.fromEntries(Object.entries(pages).map(([id, p]) => [id, p[0]])), overview: 'Mon bureau', home: 'Pièces', news: 'Veille', agents: 'Agents', projects: 'Projets', tv: 'Streaming', games: 'Jeux', system: 'Système', settings: 'Paramètres' };
  const pageIcon = id => id === 'settings' ? 'settings' : id === 'overview' ? 'home' : id === 'home' ? 'grid' : pages[id]?.[2];
  const roomTabs=page === 'home' ? `<div class="room-tabs" role="tablist" aria-label="Pièces de la maison">${rooms.map(r=>`<button role="tab" class="pill ${room?.id === r.id ? 'is-on' : ''}" aria-selected="${room?.id === r.id}" data-action="room" data-id="${esc(r.id)}">${esc(r.name)}</button>`).join('')}</div>` : '';
  const cards = page === 'home' && !room ? `<div class="dashboard-empty"><h2>Aucune pièce disponible</h2><p>Connectez Home Assistant pour retrouver vos pièces et leurs appareils.</p><button class="button primary" data-action="settings" data-id="services">Connexions</button></div>` : list.map(widgetHTML).join('') || `<div class="dashboard-empty"><h2>Aucun module</h2><button class="button primary" data-action="library">${icon('plus')} Ajouter un module</button></div>`;
  const dockLabel = item => item.label || (item.kind === 'link' ? '' : label[item.id]);
  const dockLink = (item, cls) => `<a class="${cls} ${lookClass(item)}"${lookAttr(item)} href="${esc(item.href)}"${item.newTab ? ' target="_blank" rel="noopener noreferrer"' : ''} aria-label="${esc(item.label + (item.newTab ? ' — nouvel onglet' : ''))}" title="${esc(item.label + (item.newTab ? ' — nouvel onglet' : ''))}">${dockIcon(item.icon)}</a>`;
  const shown = visibleDock(dock, visibleTabs(profile));
  const globeLink = shown.filter(item => item.kind === 'link').map(item => dockLink(item, 'rail-btn dock-link')).join('');
  // En mode édition, chaque entrée du dock ouvre son réglage au lieu de naviguer.
  const dockEntry = item => item.kind === 'sep' ? `<span class="rail-sep" role="separator"></span>`
    : editing ? `<button class="rail-btn ${lookClass(item)} ${item.kind === 'page' && page === item.id ? 'is-on' : ''}"${lookAttr(item)} data-action="dock-edit" data-id="${esc(item.id)}" aria-label="Modifier ${esc(dockLabel(item))}" title="Modifier ${esc(dockLabel(item))}">${dockIcon(item.icon || pageIcon(item.id))}</button>`
    : item.kind === 'link' ? dockLink(item, 'rail-btn dock-link')
    : item.kind === 'settings' ? `<button class="rail-btn ${lookClass(item)}"${lookAttr(item)} data-action="settings" aria-label="${esc(dockLabel(item))}" title="${esc(dockLabel(item))}">${dockIcon(item.icon || 'settings')}</button>`
    : `<button class="rail-btn ${lookClass(item)} ${page === item.id ? 'is-on' : ''}"${lookAttr(item)} data-action="page" data-id="${item.id}" aria-label="${esc(dockLabel(item))}" title="${esc(dockLabel(item))}" ${page === item.id ? 'aria-current="page"' : ''}>${dockIcon(item.icon || pageIcon(item.id))}</button>`;
  // CO-59 : sans en-tête (grille, hors téléphone et Projets), plein écran et personnalisation passent en bas du rail,
  // juste avant l'entrée Paramètres ; en personnalisation, ils laissent la place à Module · Terminé.
  // Projets, Agents, Veille, TV et Jeux occupent toute la page : pas d'en-tête de modules, seul le plein écran reste au rail.
  const fullPage = ownPage(page);
  const headless = home && profile !== 'phone' && !fullPage;
  // Le rail pleine hauteur vaut aussi pour Projets (plein écran seul : rien à personnaliser).
  const wideRail = home && profile !== 'phone';
  // CO-62 : sur téléphone, le crayon « Personnaliser » quitte l'en-tête pour le dock du bas (Module reste en tête).
  const phoneTools = home && profile === 'phone' && !fullPage;
  const railBtn = (action, glyph, text, cls = '') => `<button class="rail-btn rail-tool${cls}" data-action="${action}" aria-label="${text}" title="${text}">${icon(glyph)}</button>`;
  // CO-74 : bas du rail — la tuile de l’assistant (chat), un filet, puis un bouton qui ouvre un panneau regroupant
  // le groupe Paramètres du dock (liens…), Personnaliser la page (E), Plein écran (F) et Réglages (,).
  const voiceItem = dock.find(item => item.kind === 'voice') || { kind: 'voice', id: 'voice' }, voiceName = esc(voiceItem.label || 'Assistant');
  const voiceGlyph = dockIcon(voiceItem.icon || 'x:sparkles'), voiceCls = `rail-btn rail-voice ${lookClass(voiceItem)}${voiceItem.style ? ' is-plain' : ''}`;
  const voice = editing ? `<button class="${voiceCls}"${lookAttr(voiceItem)} data-action="dock-edit" data-id="voice" aria-label="Modifier ${voiceName}" title="Modifier ${voiceName}">${voiceGlyph}</button>`
    : `<button class="${voiceCls}"${lookAttr(voiceItem)} data-action="voice" aria-label="Ouvrir ${voiceName.toLowerCase() === 'assistant' ? 'l’assistant' : voiceName}" title="${voiceName} (écrit et vocal)">${voiceGlyph}<span class="rail-voice-dot" aria-hidden="true"></span></button>`;
  // Groupe Paramètres : du filet qui précède l’entrée Paramètres jusqu’au filet suivant ; il part dans le panneau.
  const settingsAt = shown.findIndex(item => item.kind === 'settings');
  let groupStart = settingsAt, groupEnd = settingsAt + 1;
  if (settingsAt >= 0) { while (groupStart > 0 && shown[groupStart - 1].kind !== 'sep') groupStart--; if (groupStart > 0) groupStart--; while (groupEnd < shown.length && shown[groupEnd].kind !== 'sep') groupEnd++; }
  const usePanel = wideRail && !editing;
  const railList = usePanel && settingsAt >= 0 ? [...shown.slice(0, groupStart), ...shown.slice(groupEnd)] : shown;
  const settingsItem = shown[settingsAt] || { kind: 'settings', id: 'settings' };
  const kbd = key => `<kbd>${key}</kbd>`;
  const menuItem = (attrs, glyph, text, key = '') => `<button type="button" class="rail-menu-item" role="menuitem" ${attrs}>${glyph.startsWith('<span') ? glyph : `<span>${glyph}</span>`}<span>${text}</span>${key ? kbd(key) : ''}</button>`;
  const panelEntries = usePanel && settingsAt >= 0 ? shown.slice(groupStart, groupEnd).filter(item => item.kind !== 'sep' && item.kind !== 'settings') : [];
  const panelEntry = item => item.kind === 'link'
    ? `<a class="rail-menu-item" role="menuitem" href="${esc(item.href)}"${item.newTab ? ' target="_blank" rel="noopener noreferrer"' : ''}><span class="${lookClass(item)}"${lookAttr(item)}>${dockIcon(item.icon)}</span><span>${esc(item.label)}</span></a>`
    : menuItem(`data-action="page" data-id="${esc(item.id)}"`, `<span class="${lookClass(item)}"${lookAttr(item)}>${dockIcon(item.icon || pageIcon(item.id))}</span>`, esc(dockLabel(item)));
  const panelTools = (headless ? menuItem('data-action="edit"', icon('edit'), 'Personnaliser la page', 'E') : '')
    + (canFullscreen ? menuItem('data-action="fullscreen"', icon('expand'), 'Plein écran', 'F') : '')
    + (serverMode || globalThis.window?.metaDesktop ? menuItem('data-action="windows-app"', icon('download'), 'Application Windows') : '') // CO-114
    + menuItem('data-action="settings"', dockIcon('x:cog'), esc(settingsItem.label || 'Réglages'), ',');
  const panel = usePanel ? `<div class="rail-menu" id="rail-menu" role="menu" aria-label="Réglages et outils" hidden>${panelEntries.map(panelEntry).join('')}${panelEntries.length ? '<hr class="rail-menu-sep">' : ''}${panelTools}</div>` : '';
  const menuBtn = `<span class="rail-sep rail-menu-sep" role="separator"></span><button class="rail-btn rail-menu-btn ${lookClass(settingsItem)}"${lookAttr(settingsItem)} data-action="rail-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="rail-menu" aria-label="Réglages et outils" title="Réglages et outils">${icon('menu')}</button>`; // CO-81 : toujours l’icône menu, quelle que soit celle de l’entrée Paramètres
  // CO-135 : cloche du centre de notifications, avec la pastille du nombre non lu (hors personnalisation).
  const bell = editing ? '' : bellButton();
  const railTools = usePanel ? bell + voice + menuBtn
    : phoneTools ? bell + railBtn('edit', editing ? 'check' : 'edit', editing ? 'Terminer la personnalisation' : 'Personnaliser cette page', editing ? ' is-on' : '')
    : headless && editing ? voice + railBtn('library', 'plus', 'Ajouter un module') + railBtn('edit', 'check', 'Terminer la personnalisation', ' is-on')
    : wideRail && editing ? voice : home ? bell : '';
  // Les outils se posent avant le groupe Paramètres (ou en fin de rail quand il part dans le panneau) ;
  // .rail-push les repousse en bas du rail pleine hauteur.
  const railItems = railList.map(dockEntry);
  const at = usePanel ? railItems.length : settingsAt < 0 ? railItems.length : settingsAt > 0 && shown[settingsAt - 1].kind === 'sep' ? settingsAt - 1 : settingsAt;
  if (wideRail || phoneTools || (home && railTools)) railItems.splice(at, 0, '<span class="rail-push" aria-hidden="true"></span>' + railTools);
  // CO-147 : sur téléphone, l'assistant occupe le bout droit de la barre du bas (phone.css), hors de la zone qui défile, au lieu d'un bouton flottant sur les modules.
  const railEnd = home && profile === 'phone' ? `<div class="rail rail-end">${voice}</div>` : '';
  const rail = () => `<nav class="rail${editing ? ' is-editing' : ''}${wideRail ? ' has-tools' : ''}" aria-label="Navigation principale"><span class="cockpit-rail-brand" role="img" aria-label="Cockpit" title="Cockpit">${cockpitSymbol}</span>${railItems.join('')}<span class="rail-spacer"></span></nav>${railEnd}${panel}`;
  if (page === 'projects' && home) return `${rail()}<main class="panel native-home-panel projects-panel">${pageHTML}</main>`;
  if (page === 'tv' && home) return `${rail()}<main class="panel native-home-panel tv-panel">${pageHTML}</main>`;
  if (page === 'games' && home) return `${rail()}<main class="panel native-home-panel games-panel">${pageHTML}</main>`; // CO-115
  if (page === 'agents' && home) return `${rail()}<main class="panel native-home-panel agents-panel">${pageHTML}</main>`; // CO-150
  if (page === 'news' && home) return `${rail()}<main class="panel native-home-panel news-panel">${pageHTML}</main>`; // CO-151
  if (home) {
    // Téléphone : en-tête inchangé (les boutons n'ont pas d'autre place que lui).
    const temperatures = sources.states('sensor').filter(s => s.attributes.device_class === 'temperature' && Number.isFinite(Number(s.state)));
    const indoor = temperatures.length ? num(temperatures.reduce((sum, s) => sum + Number(s.state), 0) / temperatures.length, 1) + '°' : '—';
    // Pastille « Ext. » de l’en-tête des pièces : retirable en mode personnalisation (mb.rooms.outdoor).
    const roomTemp = read('mb.rooms.outdoor', true) !== false;
    const weather = sources.states('weather')[0], outdoor = weather ? num(weather.attributes.temperature) + '°' : '—';
    const header = headless ? '' : page === 'home' ? `<header class="page-head"><div class="titles"><h1>${esc(room?.name || 'Pièces')}</h1><p class="muted">${room ? `${room.active} appareil${room.active>1?'s':''} actif${room.active>1?'s':''} · ${room.temp == null ? '—' : num(room.temp,1)+'°'}` : 'Connectez Home Assistant pour retrouver vos pièces.'}</p></div><div class="head-actions">${roomTemp ? `<span class="card temp-pill">${icon('cloud')} Ext. ${outdoor}${editing ? `<button class="temp-pill-remove" data-action="room-temp" data-id="off" aria-label="Retirer la température extérieure de l’en-tête">${icon('close')}</button>` : ''}</span>` : editing ? `<button class="btn-glass" data-action="room-temp" data-id="on">${icon('plus')} Température ext.</button>` : ''}${tools}</div></header>` : homeHeader({ editing, sources, title: page === 'overview' || page === 'home' ? '' : label[page], nativeTitle, phone: profile === 'phone', rooms });
    const hint = editing ? `<p class="edit-hint muted small">${profile === 'phone' ? 'Maintenez un module pour le déplacer · étirez son bord bas pour changer sa hauteur.' : 'Maintenez un module puis glissez-le où vous voulez sur la grille · étirez son bord droit, son bord bas ou son coin pour le redimensionner.'}</p>` : '';
    const add = editing ? `<button class="mod add-tile" style="grid-column:span 2;grid-row:span 4" data-action="library">${icon('plus')}<span>Ajouter un module</span></button>` : '';
    return `${rail()}<main class="panel native-home-panel ${editing ? 'is-editing' : ''}${headless ? ' is-headless' : ''}">${header}${roomTabs}${hint}<div class="dashboard mods" data-scroll="page:${page}" aria-label="Modules de ${esc(label[page])}">${cards}${add}</div></main>`;
  }
  const articleCount = sources.data.articles?.length;
  return `<main class="native-feed-panel"><header class="feed-header"><div class="top-row"><div class="header-id"><h1 class="brand">${cockpitWordmark}</h1><div class="status mono"><span class="status-new">● ${articleCount == null ? 'Cockpit' : unreadCount + ' non lu' + (unreadCount > 1 ? 's' : '')}</span><span> · <span data-clock>${clock}</span></span></div></div><div class="header-actions">${globeLink}${bellButton('icon-btn notif-head-bell')}<button class="icon-btn" data-action="refresh" aria-label="Actualiser" title="Actualiser">${icon('refresh')}</button>${fullPage ? '' : `<button class="icon-btn" data-action="library" aria-label="Ajouter un module" title="Ajouter un module">${icon('grid')}</button>`}<button class="icon-btn" data-action="settings" aria-label="Paramètres" title="Paramètres">${icon('settings')}</button></div></div></header><nav class="workspace-tabs" aria-label="Espaces" style="grid-template-columns:repeat(${visibleTabs(profile).length},minmax(0,1fr))">${visibleTabs(profile).map(id => `<button class="${page === id ? 'active' : ''}" data-action="page" data-id="${id}" ${page === id ? 'aria-current="page"' : ''}>${id === 'agents' ? icon('sparkle') : ''}${esc(label[id])}</button>`).join('')}</nav>${roomTabs}${editing ? `<div class="native-feed-toolbar"><button class="button" data-action="edit">${icon('check')} Terminé</button></div>` : ''}${page === 'projects' ? `<div class="dashboard projects-panel">${pageHTML}</div>` : page === 'tv' ? `<div class="dashboard tv-panel">${pageHTML}</div>` : page === 'games' ? `<div class="dashboard games-panel">${pageHTML}</div>` : page === 'agents' ? `<div class="dashboard agents-panel">${pageHTML}</div>` : page === 'news' ? `<div class="dashboard news-panel">${pageHTML}</div>` : `<div class="dashboard" aria-label="Modules de ${esc(label[page])}">${cards}</div>`}</main>`;
}
