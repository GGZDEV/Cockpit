import { statesForWidget } from './rooms.js';
import { esc, icon, num, safeUrl } from './core.js';
import { radioView } from './radio.js';
import { tasksView } from './todo.js';
import { inboxView } from './inbox.js';
import { upcomingView } from './upcoming.js';
import { bookmarkView } from './bookmark.js';
import { youtubeView } from './youtube.js';
const empty = (text, source = '') => `<div class="empty-state">${icon('link')}<strong>${esc(text)}</strong><span>${source ? esc(source) : 'Les données apparaîtront dès que la source sera disponible.'}</span><button class="text-button" data-action="settings" data-id="services">Configurer les connexions ${icon('arrow')}</button></div>`;
// CO-149 : modules de l'ancienne application PC, sans données sur le serveur ; mieux vaut le dire et proposer de les retirer.
const retired = c => `<div class="empty-state">${icon('link')}<strong>Ce module ne fonctionne plus</strong><span>Il lisait ses données dans l’ancienne application PC, remplacée par Cockpit.</span><button class="text-button" data-action="remove" data-id="${esc(c.widget.id)}">Retirer ce module</button></div>`;
const name = s => s.attributes.friendly_name || s.entity_id;
// CO-163 : Home Assistant parle anglais et met des points décimaux ; mêmes mots et mêmes nombres que sur Grand écran (home-model.js).
const status = s => globalThis.HD?.Model ? globalThis.HD.Model.describe(s).status : s.state;
const value = s => s.entity_id.startsWith('sensor.') ? `${esc(s.state && Number.isFinite(Number(s.state)) ? num(s.state, 1) : s.state)} <small>${esc(s.attributes.unit_of_measurement || '')}</small>` : esc(status(s));
const meta = (title, category, provider, glyph, description, render, extra = {}) => ({ title, category, provider, glyph, description, render, ...extra });
const filtered = (c,list) => { const ids=new Set(statesForWidget(c.sources,c.widget,c.room).map(s=>s.entity_id)); return list.filter(s=>ids.has(s.entity_id)); };
// Rendus par native-renderers.js, dans toutes les dispositions.
const native = () => '';
// Le reste ne sert qu'à la vue Compact. La liste est complète dès que les appareils sont choisis, ou dans une pièce.
const some = (c, list, n) => c.detail || c.room || c.widget.entity || c.widget.entities?.length ? list.slice(0, 100) : list.slice(0, n);
const label = (c, s) => c.room && globalThis.HD?.Model ? globalThis.HD.Model.shortName(s, c.room.name) : name(s);
const rows = (c, list) => `<div class="sensor-list">${list.map(s => `<div><span>${esc(label(c, s))}</span><strong>${value(s)}</strong></div>`).join('')}</div>`;
const available = list => list.filter(s => !['unknown', 'unavailable'].includes(s.state));
// Modules intégrés (iframe) déjà réveillés : leur adresse reste dans le gabarit pour que les rendus suivants ne les rechargent pas.
export const awakeFrames = new Set();
export const modules = {
  'ha-todos':meta('Courses Home Assistant','Maison','ha','check','Vos listes Bring ou Home Assistant.',()=>empty('Choisissez une liste Home Assistant.'),{domains:['todo']}),
  'feedme-weather':meta('Météo par ville','Quotidien','feedme','sun','Météo Cockpit, recherche de ville et prévisions.',c=>globalThis.COCKPIT_SERVER_MODE === true ? retired(c) : empty('Connectez Cockpit pour choisir votre ville.')),
  temperature:meta('Température','Maison','ha','thermo','Thermomètres et humidité de la pièce.',c => {
    const list = filtered(c, available(c.sources.states('sensor')).filter(globalThis.HD.Model.isTemp));
    return list.length ? rows(c, some(c, list, 8)) : empty('Aucun thermomètre');
  },{domains:['sensor']}),
  'ha-media':meta('Spotify / musique','Maison','ha','music','Ce qui joue dans la maison.',native,{domains:['media_player']}),
  weather: meta('La météo', 'Quotidien', 'ha', 'sun', 'Un coup d’œil dehors, avant de sortir.', c => {
    const s = filtered(c, c.sources.states('weather'))[0];
    if (!s) return empty('Aucune météo connectée', 'Choisissez une entité weather dans Home Assistant.');
    const a = s.attributes, { Model, Modules, UI } = globalThis.HD;
    return `<div class="weather-location">${esc(name(s))}<span>${esc(Model.WEATHER[s.state] || s.state)}</span></div><div class="weather-now"><strong>${num(a.temperature)}<sup>°</sup></strong><div class="weather-art">${UI.icon(Modules.wxIcon(s.state), 40, 1.5)}</div></div><div class="weather-facts"><span>Humidité <b>${num(a.humidity)} %</b></span><span>Vent <b>${num(a.wind_speed)} km/h</b></span></div>`;
  }, { domains: ['weather'], tone: 'peach' }),
  rooms: meta('À la maison', 'Maison', 'ha', 'home', 'Les pièces, leurs températures et leurs lumières.', c => {
    const list = c.sources.data.rooms || [];
    if (!list.length) return empty('Vos pièces vous attendent', 'Connectez HA avec l’accès aux registres des pièces.');
    const lit = c.sources.states('light').filter(s => s.state === 'on').length;
    return `<div class="stat-line"><strong>${lit}</strong><span>lumière${lit > 1 ? 's' : ''} allumée${lit > 1 ? 's' : ''}</span></div><div class="room-list">${list.slice(0, 30).map(r => `<div><span class="room-icon">${icon('home')}</span><span><b>${esc(r.name)}</b><small>${r.lights ? `${r.lights} lumière${r.lights > 1 ? 's' : ''}` : 'Tout est éteint'}</small></span><strong>${r.temp == null ? '—' : num(r.temp, 1) + '°'}</strong></div>`).join('')}</div>`;
  }),
  agents: meta('Vos agents', 'Agents', 'feedme', 'chat', 'Vos assistants et leurs messages.', native, { tone: 'forest' }),
  rss: meta('Votre veille', 'Veille', 'feedme', 'rss', 'Les articles de vos flux RSS, sans le bruit.', native, { size: 'wide' }),
  system: meta('Ce PC', 'Système', 'feedme', 'monitor', 'CPU, mémoire et activité de votre ordinateur.', native),
  energy: meta('Énergie', 'Maison', 'ha', 'bolt', 'La puissance et les compteurs de la maison.', c => {
    const all = filtered(c, available(c.sources.states('sensor')).filter(s => ['power', 'energy'].includes(s.attributes.device_class)));
    if (!all.length) return empty('Aucun capteur d’énergie');
    return `<div class="energy-main"><span class="energy-bolt">${icon('bolt')}</span><div><strong>${value(all[0])}</strong><span>${esc(name(all[0]))}</span></div></div>${all[1] ? `<div class="energy-bottom"><span>${esc(name(all[1]))}</span><b>${value(all[1])}</b></div>` : ''}`;
  }, { tone: 'sage', domains: ['sensor'] }),
  lights: meta('Éclairage', 'Maison', 'ha', 'bulb', 'Allumez, éteignez, retrouvez la bonne ambiance.', c => {
    const lights = filtered(c, c.sources.states('light')); if (!lights.length) return empty('Aucune lumière connectée');
    return `<div class="light-grid">${some(c, lights, 12).map(s => `<button class="light-tile ${s.state === 'on' ? 'on' : ''}" data-action="toggle-light" data-id="${esc(s.entity_id)}" ${['unavailable', 'unknown'].includes(s.state) ? 'disabled' : ''} aria-pressed="${s.state === 'on'}">${icon('bulb')}<b>${esc(label(c, s))}</b><span>${s.state === 'on' ? 'Allumée' : s.state === 'off' ? 'Éteinte' : 'Indisponible'}</span><i class="switch"></i></button>`).join('')}</div>`;
  }, { domains: ['light'] }),
  climate: meta('Température idéale', 'Maison', 'ha', 'thermo', 'La consigne du thermostat, au degré près.', c => {
    const s = filtered(c, c.sources.states('climate'))[0]; if (!s) return empty('Aucun thermostat connecté');
    return `<div class="thermostat"><span>${esc(label(c, s))}</span><div class="thermo-dial"><span>Consigne</span><strong>${num(s.attributes.temperature, 1)}°</strong><small>${s.state === 'off' ? 'Chauffage arrêté' : 'Chauffage actif'}</small></div><div class="thermo-actions"><button class="round-button" data-action="temp" data-id="${esc(s.entity_id)}" data-step="-0.5" aria-label="Baisser la température">−</button><span>Pièce : ${num(s.attributes.current_temperature, 1)}°</span><button class="round-button" data-action="temp" data-id="${esc(s.entity_id)}" data-step="0.5" aria-label="Augmenter la température">+</button></div></div>`;
  }, { domains: ['climate'], tone: 'peach' }),
  spotify: meta('Dans vos oreilles', 'Quotidien', 'both', 'music', 'Lecture, volume, favoris et sortie audio.', native, { domains: ['media_player'] }),
  calendar: meta('À l’agenda', 'Quotidien', 'both', 'calendar', 'Vos rendez-vous Cockpit et Home Assistant.', native),
  todos: meta('À votre rythme', 'Quotidien', 'local', 'check', 'Une liste de courses simple, gardée dans Cockpit.', native),
  // CO-67 : vraies tâches (échéance, priorité, filtres), distinctes de la liste de courses « todos » ; rendu dans todo.js.
  todo: meta('To-do', 'Quotidien', 'local', 'check', 'Vos tâches, échéances et priorités.', c => tasksView(c), { tone: 'sage' }),
  // CO-126 : file « À traiter » (tâches à valider, déploiements en échec, réservations, alertes serveur, média et maison), servie par /api/inbox ; rendu dans inbox.js.
  inbox: meta('À traiter', 'Quotidien', 'feedme', 'inbox', 'Tout ce qui attend une action de votre part.', c => inboxView(c), { tone: 'peach', size: 'wide' }),
  // CO-127 : prochains épisodes (Sonarr) et sorties attendues (watchlist et demandes Seerr), servis par /api/upcoming ; rendu dans upcoming.js.
  upcoming: meta('À venir', 'Quotidien', 'feedme', 'calendar', 'Prochains épisodes et sorties de vos films et séries.', c => upcomingView(c), { tone: 'white', size: 'wide' }),
  clock: meta('Heure et date', 'Quotidien', 'local', 'clock', 'L’heure, la date, la semaine et le soleil du jour.', native),
  // CO-50 : lecteur radio adossé à l’OpenRadio auto-hébergé (CT113) ; jamais le site public.
  radio: meta('Radio', 'Quotidien', 'local', 'music', 'Les radios du monde entier, avec vos favoris.', c => radioView(c.widget.id)),
  // CO-48 : Excalidraw auto-hébergé (CT113), affiché dans la tuile ; jamais excalidraw.com.
  // CO-58 : l'iframe ne se charge qu'une fois la tuile réellement à l'écran (app.js, wakeFrames) ; « loading=lazy » la chargeait
  // dès le démarrage (marge de plusieurs écrans) et Excalidraw, en prenant le focus, faisait défiler l'accueil jusqu'à sa page.
  excalidraw: meta('Excalidraw', 'Quotidien', 'local', 'edit', 'Votre tableau blanc.', () => `<div class="excalidraw-mod"><iframe class="excalidraw-frame" title="Excalidraw" ${awakeFrames.has('excalidraw') ? 'src' : 'data-src'}="/excalidraw-frame" data-frame="excalidraw" allow="clipboard-read; clipboard-write; fullscreen"></iframe><div class="excalidraw-links"><a class="text-button" href="/schema/cockpit-vulgarise.excalidraw" download title="Télécharger le schéma de Cockpit, puis ☰ → Ouvrir (Ctrl+O) dans Excalidraw">Schéma Cockpit ⤓</a><a class="text-button" href="/excalidraw.html">Ouvrir en grand ↗</a></div></div>`, { size: 'wide' }),
  notes: meta('Un coin pour vos idées', 'Quotidien', 'local', 'note', 'Un mémo personnel.', native, { tone: 'butter' }),
  // CO-155 : lien vers un site, de la plus petite à la plus grande taille ; rendu dans bookmark.js.
  bookmark: meta('Marque-page', 'Quotidien', 'local', 'bookmark', 'Un raccourci vers un site, avec son aperçu.', c => bookmarkView(c)),
  // CO-157 : téléchargement d'une vidéo YouTube en MP4 ou MP3 ; rendu dans youtube.js.
  youtube: meta('YouTube', 'Quotidien', 'local', 'download', 'Téléchargez une vidéo (MP4) ou son audio (MP3).', () => youtubeView(), { size: 'wide' }),
  // CO-125 : module purement décoratif — une image pour meubler le tableau.
  image: meta('Image', 'Décor', 'local', 'image', 'Une image pour décorer votre tableau.', c => {
    const o = c.widget.options || {}, url = safeUrl(o.url || '');
    if (!url || url === '#') return `<div class="empty-state">${icon('image')}<strong>Aucune image</strong><button class="text-button" data-action="configure" data-id="${esc(c.widget.id)}">Choisir une image</button></div>`;
    const fit = ['cover', 'contain', 'fill'].includes(o.fit) ? o.fit : 'cover';
    return `<figure class="image-mod"><img src="${esc(url)}" alt="${esc(o.caption || '')}" data-decor loading="lazy" style="object-fit:${fit}">${o.caption ? `<figcaption>${esc(o.caption)}</figcaption>` : ''}</figure>`;
  }, { tone: 'butter' }),
  scenes: meta('Les bonnes ambiances', 'Maison', 'ha', 'sun', 'Lancez les scènes de votre maison en un geste.', c => {
    const list = filtered(c, c.sources.states('scene')); if (!list.length) return empty('Aucune scène disponible');
    return `<div class="scene-list">${some(c, list, 12).map(s => `<button data-action="scene" data-id="${esc(s.entity_id)}"><span class="scene-icon">${globalThis.HD.UI.icon(globalThis.HD.Model.sceneIcon(name(s)), 18, 1.8)}</span><b>${esc(label(c, s))}</b>${icon('arrow')}</button>`).join('')}</div>`;
  }, { domains: ['scene'] }),
  sensors: meta('Vos capteurs', 'Maison', 'ha', 'thermo', 'Les valeurs de vos capteurs.', c => {
    const list = filtered(c, available(c.sources.states('sensor'))); if (!list.length) return empty('Aucun capteur disponible');
    return rows(c, some(c, list, 8));
  }, { domains: ['sensor'] }),
  server: meta('Votre infrastructure', 'Système', 'ha', 'server', 'Processeur, mémoire et stockage du serveur.', c => {
    const list = filtered(c, c.sources.states('sensor').filter(s => /proxmox|pve/i.test(s.entity_id + name(s))));
    if (!list.length) return empty('Aucun capteur Proxmox', 'Connectez l’intégration Proxmox à Home Assistant.');
    return `<div class="server-intro"><span class="device-avatar">${icon('server')}</span><div><b>Proxmox</b><span>${list.length} mesures disponibles</span></div><span class="mini-tag green">Connecté</span></div>${rows(c, some(c, list, 4))}`;
  }, { domains: ['sensor'] }),
  updates: meta('Tout garder à jour', 'Système', 'ha', 'refresh', 'Les nouvelles versions signalées par Home Assistant.', c => {
    const list = filtered(c, c.sources.states('update')); if (!list.length) return empty('Aucune information de mise à jour');
    const due = list.filter(s => s.state === 'on').length; list.sort((a, b) => (b.state === 'on') - (a.state === 'on'));
    return `<div class="stat-line"><strong>${due}</strong><span>${due > 1 ? 'mises à jour disponibles' : 'mise à jour disponible'}</span></div><div class="updates-list">${some(c, list, Math.max(4, due)).map(s => `<div>${icon('refresh')}<span><b>${esc(name(s))}</b><small>${esc(s.attributes.latest_version || s.attributes.installed_version || '')}</small></span><span class="mini-tag ${s.state === 'on' ? 'orange' : 'green'}">${s.state === 'on' ? 'Disponible' : 'À jour'}</span></div>`).join('')}</div>${due ? '<p class="subtle">Installation depuis Home Assistant.</p>' : ''}`;
  }, { domains: ['update'] }),
  boards: meta('À garder de côté', 'Veille', 'feedme', 'book', 'Vos collections d’articles sauvegardées dans Cockpit.', c => {
    const list = c.sources.data.boards; if (!list?.length) return globalThis.COCKPIT_SERVER_MODE === true ? retired(c) : empty('Vos collections sont dans Cockpit');
    return `<div class="boards-list">${list.map((b, i) => `<button data-action="board" data-id="${esc(b.id)}"><span class="board-cover cover-${i % 3}">${icon('book')}</span><span><b>${esc(b.name)}</b><small>${b.items?.length || 0} article(s)</small></span>${icon('arrow')}</button>`).join('')}</div>`;
  }),
  quotas: meta('De la place pour créer', 'Agents', 'feedme', 'bolt', 'Ce qu’il reste de vos abonnements IA.', native),
  transit: meta('Le prochain départ', 'Quotidien', 'ha', 'train', 'Les capteurs train et RER de Home Assistant.', c => {
    const list = filtered(c, c.sources.states('sensor').filter(s => /rer|train|idfm|departure/i.test(s.entity_id + name(s))));
    if (!list.length) return empty('Aucun départ connecté', 'Ajoutez votre capteur de transport dans Home Assistant.');
    return `<div class="transit-title"><span class="line-badge">${icon('train')}</span><div><b>${esc(name(list[0]))}</b><small>Prochain départ</small></div></div><div class="departure"><strong>${esc(list[0].state)}</strong><span>${esc(list[0].attributes.unit_of_measurement || '')}</span></div>`;
  }, { domains: ['sensor'] }),
  cameras: meta('Un regard sur la maison', 'Maison', 'ha', 'camera', 'Les caméras et leurs images dans Home Assistant.', c => {
    const list = filtered(c, c.sources.states('camera'));
    if (!list.length) return empty('Aucune caméra connectée');
    const s = list[0], token = s.attributes.access_token, base = c.sources.ha?.baseUrl;
    return token && base ? `<div class="camera-live"><img src="${esc(base + '/api/camera_proxy/' + encodeURIComponent(s.entity_id) + '?token=' + encodeURIComponent(token))}" alt="${esc(name(s))}"><span>${esc(name(s))}</span></div><p class="subtle">Image fixe</p>` : empty('Image indisponible');
  }, { domains: ['camera'], size: 'wide' }),
  devices: meta('Les appareils', 'Maison', 'ha', 'grid', 'Prises, ventilateurs, volets, serrures et leurs états.', c => {
    const domains = ['switch', 'input_boolean', 'fan', 'cover', 'lock', 'vacuum', 'valve', 'humidifier', 'water_heater', 'binary_sensor'];
    const list = filtered(c, domains.flatMap(d => c.sources.states(d)));
    if (!list.length) return empty('Aucun appareil disponible');
    return `<div class="sensor-list">${some(c, list, 12).map(s => `<div><span>${esc(label(c, s))}</span>${['switch', 'input_boolean', 'fan'].includes(s.entity_id.split('.')[0]) ? `<button class="button" data-action="toggle-device" data-id="${esc(s.entity_id)}" ${['unavailable', 'unknown'].includes(s.state) ? 'disabled' : ''} aria-pressed="${s.state === 'on'}">${esc(status(s))}</button>` : `<strong>${esc(status(s))}</strong>`}</div>`).join('')}</div>`;
  }, { domains: ['switch', 'input_boolean', 'fan', 'cover', 'lock', 'vacuum', 'valve', 'humidifier', 'water_heater', 'binary_sensor'] }),
  automations: meta('Les automatismes', 'Maison', 'ha', 'bolt', 'Activer une automatisation ou lancer un script.', c => {
    const list = filtered(c, [...c.sources.states('automation'), ...c.sources.states('script')]);
    if (!list.length) return empty('Aucun automatisme connecté');
    return `<div class="scene-list">${some(c, list, 12).map(s => `<button data-action="${s.entity_id.startsWith('script.') ? 'run-script' : 'toggle-device'}" data-id="${esc(s.entity_id)}" ${['unavailable', 'unknown'].includes(s.state) ? 'disabled' : ''}><span class="scene-icon">${icon('bolt')}</span><b>${esc(name(s))}</b><span class="mini-tag green">${s.entity_id.startsWith('script.') ? 'Lancer' : s.state === 'on' ? 'Active' : 'Inactive'}</span></button>`).join('')}</div>`;
  }, { domains: ['automation', 'script'] }),
  guests: meta('VM & conteneurs', 'Système', 'ha', 'server', 'Les états de vos machines virtuelles et conteneurs.', c => {
    const list = filtered(c, (c.sources.data.states || []).filter(s => /qemu|lxc|\bvm\b|vm_|container|conteneur/i.test(s.entity_id + ' ' + name(s))));
    if (!list.length) return empty('Aucune VM ou conteneur détecté', 'Les mesures remontées par votre intégration Proxmox apparaîtront ici.');
    return rows(c, some(c, list, 12));
  }, { domains: ['sensor', 'binary_sensor'] }),
};
export const presets = {
  overview: ['weather', 'rooms', 'agents', 'energy', 'rss', 'system', 'spotify', 'calendar', 'todos', 'notes'],
  home: ['rooms', 'weather', 'scenes', 'lights', 'climate', 'energy', 'transit', 'calendar', 'devices', 'automations'],
  news: [], // CO-151 : idem ; app.js y garde seulement les réglages de la veille (newsWidget)
  agents: [], // CO-150 : page sans modules ; la clé reste pour ne pas effacer les dispositions déjà enregistrées (cleanLayouts)
  system: ['system', 'server', 'updates', 'sensors', 'guests'],
};
