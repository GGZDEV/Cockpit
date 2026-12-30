'use strict';
// CO-148 · Maison de démonstration pour l'audit d'alignement (scripts/ui-audit.cjs, pages « @maison »).
// Sans elle, l'audit ne mesurait que des modules vides : un défaut qui n'apparaît qu'avec de vraies pièces lui échappait.
// Rien ne sort de la page : le WebSocket et les calendriers de Home Assistant sont imités dans le navigateur, à l'adresse fictive ORIGIN.
// Noms volontairement courts, longs et sans espace ; appareils allumés, éteints et indisponibles.
const ORIGIN = 'http://maison.invalid';
const AREAS = { salon: 'Salon', cuisine: 'Cuisine', chambre: 'Chambre parentale du premier étage', sdb: 'SdB', bureau: 'Bureau' };
const e = (area, entity_id, state, friendly_name, more = {}) => ({ area, entity_id, state, attributes: { friendly_name, ...more } });
const temp = { device_class: 'temperature', unit_of_measurement: '°C' }, hum = { device_class: 'humidity', unit_of_measurement: '%' };
const dim = { supported_color_modes: ['brightness'], color_mode: 'brightness' };
const ENTITIES = [
  e('salon', 'light.salon_plafonnier', 'on', 'Salon Plafonnier', { supported_color_modes: ['color_temp', 'hs'], color_mode: 'hs', rgb_color: [255, 143, 177], brightness: 178 }), e('salon', 'light.salon_lampadaire', 'on', 'Salon Lampadaire à côté du canapé', { ...dim, brightness: 90 }),
  e('salon', 'light.salon_ruban', 'off', 'Salon Ruban', dim), e('cuisine', 'light.cuisine', 'on', 'Cuisine', { ...dim, brightness: 230 }), e('chambre', 'light.chambre', 'off', 'Chevet', dim),
  e('sdb', 'light.miroir', 'unavailable', 'Miroir'), e('bureau', 'light.bureau', 'on', 'Bureau', { ...dim, brightness: 255 }),
  e('salon', 'sensor.salon_temperature', '21.4', 'Salon Température', temp), e('salon', 'sensor.salon_humidite', '48', 'Salon Humidité', hum),
  e('cuisine', 'sensor.cuisine_temperature', '22.1', 'Cuisine Température', temp), e('chambre', 'sensor.chambre_temperature', '19.8', 'Chambre Température', temp),
  e('sdb', 'sensor.sdb_temperature', 'unavailable', 'SdB Température', temp), e('sdb', 'sensor.sdb_humidite', '67', 'SdB Humidité', hum), e('bureau', 'sensor.bureau_temperature', '-3.5', 'Bureau Température', temp),
  e('salon', 'climate.salon', 'heat', 'Salon Chauffage', { current_temperature: 21.4, temperature: 21, min_temp: 7, max_temp: 30, target_temp_step: 0.5, hvac_modes: ['off', 'heat', 'auto'], hvac_action: 'heating' }),
  e('salon', 'media_player.spotify', 'playing', 'Spotify', { media_title: 'Un titre de morceau assez long pour dépasser la largeur de la tuile', media_artist: 'Artiste', volume_level: 0.4, supported_features: 152463, source: 'Salon', source_list: ['Salon', 'Cuisine'] }),
  e('cuisine', 'media_player.cuisine', 'idle', 'Enceinte cuisine', { volume_level: 0.2, supported_features: 152463 }),
  e('bureau', 'switch.prise_bureau', 'on', 'Prise du bureau'), e('cuisine', 'switch.cafetiere', 'off', 'Cafetière'), e('salon', 'fan.salon', 'off', 'Salon Ventilateur'),
  e('salon', 'cover.volet', 'open', 'Salon Volet', { current_position: 60, supported_features: 15 }), e('bureau', 'lock.porte', 'locked', 'Porte'), e('cuisine', 'binary_sensor.fenetre', 'on', 'Cuisine Fenêtre', { device_class: 'window' }),
  e('', 'scene.soiree', 'unknown', 'Soirée tranquille'), e('', 'scene.depart', 'unknown', 'Je pars'), e('', 'scene.cinema', 'unknown', 'Cinéma'),
  e('', 'automation.lumieres', 'on', 'Lumières au coucher du soleil'), e('', 'script.depart', 'off', 'Préparer le départ'),
  e('', 'weather.maison', 'partlycloudy', 'Maison', { temperature: 7, humidity: 64, wind_speed: 12, temperature_unit: '°C', wind_speed_unit: 'km/h', supported_features: 3 }),
  e('', 'sun.sun', 'above_horizon', 'Soleil', { next_rising: '2026-01-16T07:38:00+00:00', next_setting: '2026-01-15T16:22:00+00:00' }),
  e('', 'sensor.maison_puissance', '1428', 'Puissance maison', { device_class: 'power', unit_of_measurement: 'W', state_class: 'measurement' }), e('', 'sensor.maison_energie', '6.8', 'Consommation du jour', { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing' }),
  e('', 'sensor.rer_d', '6', 'RER D · Paris Gare de Lyon', { unit_of_measurement: 'min' }),
  e('', 'todo.courses', '3', 'Courses', { supported_features: 15 }), e('', 'calendar.famille', 'off', 'Famille'),
  e('', 'update.home_assistant', 'on', 'Home Assistant Core', { installed_version: '2025.12.1', latest_version: '2026.1.0', title: 'Home Assistant Core' }), e('', 'update.hacs', 'off', 'HACS', { installed_version: '2.0.1', latest_version: '2.0.1' }),
  e('', 'sensor.proxmox_cpu', '12', 'Proxmox CPU', { unit_of_measurement: '%' }), e('', 'sensor.proxmox_memoire', '43', 'Proxmox mémoire', { unit_of_measurement: '%' }),
  e('', 'binary_sensor.lxc_medias', 'on', 'Conteneur médias'), e('', 'sensor.vm_services_cpu', '8', 'VM Services · CPU', { unit_of_measurement: '%' })
];
const day = (d, h) => new Date(Date.UTC(2026, 0, 15 + d, h)).toISOString();
const REPLIES = {
  get_states: ENTITIES.map(({ area, ...s }) => ({ ...s, last_changed: day(0, 7), last_updated: day(0, 7) })),
  'config/area_registry/list': Object.entries(AREAS).map(([area_id, name]) => ({ area_id, name })),
  'config/device_registry/list': [],
  'config/entity_registry/list': ENTITIES.map(x => ({ entity_id: x.entity_id, area_id: x.area || null, device_id: null })),
  get_config: { location_name: 'Maison', unit_system: { temperature: '°C' } },
  'frontend/get_user_data': { value: null },
  'todo/item/list': { items: ['Lait', 'Un article au nom vraiment très long qui passe à la ligne', 'Pain'].map((summary, i) => ({ uid: 't' + i, summary, status: i === 2 ? 'completed' : 'needs_action' })) }
};
const FORECAST = ['sunny', 'cloudy', 'rainy', 'snowy', 'partlycloudy', 'fog', 'pouring'].map((condition, i) => ({ datetime: day(i, 11), condition, temperature: 8 - i * 2, templow: 1 - i * 2, precipitation: i }));
const EVENTS = [[0, 14, 'Dentiste'], [0, 18, 'Un rendez-vous au titre particulièrement long'], [1, 9, 'Réunion'], [3, 20, 'Dîner']].map(([d, h, summary]) => ({ summary, start: { dateTime: day(d, h) }, end: { dateTime: day(d, h + 1) } }));
// Page Système : tous les modules de la maison, en deux vues (« @maison » et « @maison2 » : un écran de tablette chacune, le reste
// serait hors champ), dont l'horloge verticale étroite (tablette : grille de huit colonnes).
const TYPES = ['lights', 'climate', 'temperature', 'energy', 'scenes', 'sensors', 'devices', 'automations', 'ha-media', 'ha-todos', 'calendar', 'transit', 'server', 'guests', 'updates'];
const FIRST = 6;
const layout = (tablet, second) => [...(second ? [] : [{ id: 'm-clock-v', type: 'clock', scope: 'all', ...(tablet ? { width: 1, height: 6, half: true } : {}) }]), ...(second ? TYPES.slice(FIRST) : TYPES.slice(0, FIRST)).map(type => ({ id: 'm-' + type, type, scope: 'all', size: 'normal', ...(tablet ? { width: 2, height: 4, half: true } : {}) }))];

// Exécuté dans la page, avant les scripts de Cockpit.
function browser(origin, replies, forecast, events, layouts) {
  const put = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  try { put('mb.ha.url', origin); put('mb.ha.token', 'audit'); put('mb.ha.autologin', true); put('mb.layouts.native.v1', layouts); } catch { /* stockage refusé */ }
  const RealSocket = globalThis.WebSocket, realFetch = globalThis.fetch;
  class HomeSocket {
    constructor(url) {
      if (!String(url).startsWith(origin.replace('http', 'ws'))) return new RealSocket(url);
      this.readyState = 1; this.reply({ type: 'auth_required' });
    }
    reply(message) { setTimeout(() => this.onmessage?.({ data: JSON.stringify(message) }), 0); }
    send(raw) {
      const { id, type, forecast_type } = JSON.parse(raw);
      if (type === 'auth') return this.reply({ type: 'auth_ok', ha_version: '2026.1.0' });
      if (type === 'ping') return this.reply({ id, type: 'pong' });
      this.reply({ id, type: 'result', success: true, result: replies[type] ?? null });
      if (type === 'get_states') setTimeout(() => { globalThis.__maison = true; }, 300);
      if (type === 'weather/subscribe_forecast') this.reply({ id, type: 'event', event: { type: forecast_type, forecast } });
      if (type === 'todo/item/subscribe') this.reply({ id, type: 'event', event: replies['todo/item/list'] });
    }
    close() { this.readyState = 3; }
  }
  Object.assign(HomeSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  globalThis.WebSocket = HomeSocket;
  globalThis.fetch = (url, options) => String(url?.url || url).startsWith(origin + '/api/calendars/') ? Promise.resolve(new Response(JSON.stringify(events), { headers: { 'Content-Type': 'application/json' } })) : realFetch(url, options);
}
const homeScript = (second = false) => `(${browser})(${[ORIGIN, REPLIES, FORECAST, EVENTS, { tablet: { system: layout(true, second) }, phone: { system: layout(false, second) } }].map(v => JSON.stringify(v)).join(', ')});`;

// Vrai une fois la connexion faite et plus aucun module en attente.
const HOME_READY = `globalThis.__maison === true && !/Chargement…/.test(document.querySelector('#app')?.innerText || '')`;

// CO-158 · Projets de démonstration (« projects@tableau », « projects@grille ») : l'audit ne voyait qu'une page Projets vide. Un projet dont une seule
// colonne est remplie, comme sur la capture d'origine : les colonnes vides doivent garder la même hauteur, les boutons la même ligne.
const PROJECT = { id: 'p1', key: 'SO', name: 'SoiréeJeux', description: 'Jeux en famille sur TV', status: 'prep', color: '#22d3ee', engine: 'claude', archived: false, createdAt: day(-3, 9), updatedAt: day(-1, 9),
  context: { repository: 'https://github.com/exemple/Soiree-jeux' }, workspace: { status: 'ready', path: '/srv/soiree-jeux' }, deployment: { url: 'https://jeux.exemple.invalid', auto: true, branch: 'main' }, deployState: {} };
const task = (n, status, title) => ({ id: 't' + n, code: 'SO-' + n, projectId: 'p1', status, title, runs: [], comments: [], attachments: [], createdAt: day(-2, 8), updatedAt: day(-1, 8 + n) });
const BOARD = {
  state: { projects: [PROJECT, { ...PROJECT, id: 'p2', key: 'MM', name: 'Un projet au nom nettement plus long', status: 'active' }], tasks: [task(1, 'doing', 'Mise en ligne automatique de jeux.exemple.invalid')],
    engineByTask: {}, deployInfo: { p1: { missing: 'À compléter : la recette de déploiement de ce projet (à préparer une seule fois dans Deployer).' } },
    capabilities: { checkGate: true, direct: true, engines: { claude: true, codex: false, openclaw: false }, deploy: { configured: true } } },
  usage: { plan: 'Max', windows: [{ id: 'session', label: 'Session', percent: 42, resetsAt: day(0, 12) }, { id: 'weekly', label: 'Semaine', percent: 78, resetsAt: day(3, 9) }] }
};
function browserProjects(board, mode) {
  localStorage.setItem('mb.projects.mode', JSON.stringify(mode)); localStorage.setItem('mb.projects.filter', JSON.stringify('p1'));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => { const name = /\/api\/projects\/(state|usage)\b/.exec(String(url?.url || url))?.[1];
    return name ? Promise.resolve(new Response(JSON.stringify(board[name]), { headers: { 'Content-Type': 'application/json' } })) : realFetch(url, options); };
}
const projectsScript = mode => `(${browserProjects})(${JSON.stringify(BOARD)}, ${JSON.stringify(mode)});`;
const PROJECTS_READY = `!!document.querySelector('.pj-col,.pj-pcard') && !/Lecture du quota/.test(document.querySelector('#app')?.innerText || '')`;

module.exports = { homeScript, HOME_READY, ENTITIES, projectsScript, PROJECTS_READY };
