import { cockpitSymbol, cockpitWordmark } from './brand.js';
import { esc, icon, num, read } from './core.js';
import { defaultDock, dockIcon, lookAttr, lookClass, visibleDock } from './dock.js';
import { homeHeader, fullscreenSupported } from './home-display.js';
import { nativeTitle } from './native-renderers.js';
import { usesGrid, visibleTabs } from './preferences.js';

// CO-59 : la LED de connexion du rail laisse sa place au bouton de l'assistant vocal (même micro que le bouton flottant).
const MIC = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
export function shell({ serverMode = false, profile, page, pages, profiles, dock = defaultDock(Object.keys(pages), serverMode), sources, unreadCount, editing, room, rooms, list, widgetHTML, pageHTML = '' }) {
  const now = new Date(), home = usesGrid(profile);
  // CO-74 : dans l’application Windows, le plein écran se trouve dans la barre de la fenêtre, plus dans la page.
  const canFullscreen = fullscreenSupported() && !globalThis.window?.metaDesktop;
  const date = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const clock = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const surfaces = `<div class="surface-switch" aria-label="Disposition par écran">${Object.entries(profiles).map(([id, p]) => `<button class="${profile === id ? 'active' : ''}" data-action="profile" data-id="${id}" aria-label="Disposition ${p[0]}" title="${p[0]}" aria-pressed="${profile === id}">${icon(p[1])}</button>`).join('')}</div>`;
  const tools = `${home && !editing && (profile !== 'phone' || fullscreenSupported()) && !globalThis.window?.metaDesktop ? `<button class="card hov round-btn" data-action="fullscreen" aria-label="Plein écran" title="Plein écran">${icon('expand')}</button>` : ''}${home && profile === 'phone' && !editing ? '' : `<button class="${home ? 'card hov round-btn' : 'icon-btn'} ${editing ? 'active' : ''}" data-action="edit" aria-label="${editing ? 'Terminer' : 'Personnaliser'}" title="${editing ? 'Terminer' : 'Personnaliser'}">${icon(editing ? 'check' : 'edit')}</button>`}${!home || editing ? `<button class="${home ? 'card hov round-btn' : 'icon-btn'}" data-action="library" aria-label="Ajouter un module" title="Ajouter un module">${icon('grid')}</button>` : ''}`;
  const label = { overview: 'Mon bureau', home: 'Pièces', news: 'Veille', agents: 'Agents', projects: 'Projets', tv: 'TV', system: 'Système', settings: 'Paramètres' };
  const pageIcon = id => id === 'settings' ? 'settings' : id === 'overview' ? 'home' : id === 'home' ? 'grid' : pages[id]?.[2];
  const roomTabs=page === 'home' ? `<div class="room-tabs" role="tablist" aria-label="Pièces de la maison">${rooms.map(r=>`<button role="tab" class="pill ${room?.id === r.id ? 'is-on' : ''}" aria-selected="${room?.id === r.id}" data-action="room" data-id="${esc(r.id)}">${esc(r.name)}</button>`).join('')}</div>` : '';
  const cards = page === 'home' && !room ? `<div class="dashboard-empty"><h2>Aucune pièce disponible</h2><p>Connectez Home Assistant pour retrouver vos pièces et leurs appareils.</p><button class="button primary" data-action="settings">Connexions</button></div>` : list.map(widgetHTML).join('') || `<div class="dashboard-empty"><h2>Aucun module</h2><button class="button primary" data-action="library">${icon('plus')} Ajouter un module</button></div>`;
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
  // juste avant l'entrée Paramètres ; en personnalisation, ils laissent la place à Fond · Module · Terminé.
  // Projets et TV occupent toute la page : pas d'en-tête de modules, seul le plein écran reste au rail.
  const fullPage = page === 'projects' || page === 'tv';
  const headless = home && profile !== 'phone' && !fullPage;
  // Le rail pleine hauteur vaut aussi pour Projets (plein écran seul : rien à personnaliser).
  const wideRail = home && profile !== 'phone';
  // CO-62 : sur téléphone, le crayon « Personnaliser » quitte l'en-tête pour le dock du bas (Fond · Module restent en tête).
  const phoneTools = home && profile === 'phone' && !fullPage;
  const railBtn = (action, glyph, text, cls = '') => `<button class="rail-btn rail-tool${cls}" data-action="${action}" aria-label="${text}" title="${text}">${icon(glyph)}</button>`;
  // CO-74 : bas du rail, de haut en bas : assistant (chat) · personnaliser · plein écran, puis Paramètres tout en bas.
  const voiceItem = dock.find(item => item.kind === 'voice') || { kind: 'voice', id: 'voice' }, voiceName = esc(voiceItem.label || 'Assistant');
  const voiceGlyph = voiceItem.icon ? dockIcon(voiceItem.icon) : MIC, voiceCls = `rail-btn rail-tool rail-voice ${lookClass(voiceItem)}${voiceItem.style ? ' is-plain' : ''}`;
  const voice = editing ? `<button class="${voiceCls}"${lookAttr(voiceItem)} data-action="dock-edit" data-id="voice" aria-label="Modifier ${voiceName}" title="Modifier ${voiceName}">${voiceGlyph}</button>`
    : `<button class="${voiceCls}"${lookAttr(voiceItem)} data-action="voice" aria-label="Ouvrir ${voiceName.toLowerCase() === 'assistant' ? 'l’assistant' : voiceName}" title="${voiceName} (écrit et vocal)">${voiceGlyph}</button>`;
  const fullscreen = canFullscreen ? railBtn('fullscreen', 'expand', 'Plein écran') : '';
  const railTools = wideRail && fullPage ? voice + fullscreen : phoneTools ? railBtn('edit', editing ? 'check' : 'edit', editing ? 'Terminer la personnalisation' : 'Personnaliser cette page', editing ? ' is-on' : '')
    : !headless ? '' : editing
    ? voice + railBtn('background', 'sun', 'Fond') + railBtn('library', 'plus', 'Ajouter un module') + railBtn('edit', 'check', 'Terminer la personnalisation', ' is-on')
    : voice + railBtn('edit', 'edit', 'Personnaliser cette page') + fullscreen;
  // Les outils se posent avant le filet qui précède Paramètres ; .rail-push les repousse en bas du rail pleine hauteur.
  const railItems = shown.map(dockEntry), settingsAt = shown.findIndex(item => item.kind === 'settings');
  const at = settingsAt < 0 ? railItems.length : settingsAt > 0 && shown[settingsAt - 1].kind === 'sep' ? settingsAt - 1 : settingsAt;
  if (wideRail || phoneTools) railItems.splice(at, 0, '<span class="rail-push" aria-hidden="true"></span>' + railTools);
  const rail = () => `<nav class="rail${editing ? ' is-editing' : ''}${wideRail ? ' has-tools' : ''}" aria-label="Navigation principale"><span class="cockpit-rail-brand" role="img" aria-label="Cockpit" title="Cockpit">${cockpitSymbol}</span>${railItems.join('')}<span class="rail-spacer"></span></nav>`;
  if (page === 'projects' && home) return `${rail()}<main class="panel native-home-panel projects-panel">${pageHTML}</main>`;
  if (page === 'tv' && home) return `${rail()}<main class="panel native-home-panel tv-panel">${pageHTML}</main>`;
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
  return `<main class="native-feed-panel"><header class="feed-header"><div class="top-row"><div class="header-id"><h1 class="brand">${cockpitWordmark}</h1><div class="status mono"><span class="status-new">● ${articleCount == null ? 'Cockpit' : unreadCount + ' non lu' + (unreadCount > 1 ? 's' : '')}</span><span> · <span data-clock>${clock}</span></span></div></div><div class="header-actions">${globeLink}<button class="icon-btn" data-action="refresh" aria-label="Actualiser" title="Actualiser">${icon('refresh')}</button><button class="icon-btn" data-action="library" aria-label="Ajouter un module" title="Ajouter un module">${icon('grid')}</button><button class="icon-btn" data-action="settings" aria-label="Paramètres" title="Paramètres">${icon('settings')}</button></div></div></header><nav class="workspace-tabs" aria-label="Espaces" style="grid-template-columns:repeat(${visibleTabs(profile).length},minmax(0,1fr))">${visibleTabs(profile).map(id => `<button class="${page === id ? 'active' : ''}" data-action="page" data-id="${id}" ${page === id ? 'aria-current="page"' : ''}>${id === 'agents' ? icon('sparkle') : ''}${esc(label[id])}</button>`).join('')}</nav>${roomTabs}${editing ? `<div class="native-feed-toolbar"><button class="button" data-action="edit">${icon('check')} Terminé</button></div>` : ''}${page === 'projects' ? `<div class="dashboard projects-panel">${pageHTML}</div>` : page === 'tv' ? `<div class="dashboard tv-panel">${pageHTML}</div>` : `<div class="dashboard" aria-label="Modules de ${esc(label[page])}">${cards}</div>`}</main>`;
}
