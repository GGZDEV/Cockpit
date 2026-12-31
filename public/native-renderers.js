// Markup and component renderers from the two original applications.
// Their stylesheets are copied unchanged into public/design/.
import { proxmoxModel, proxmoxGuests, proxmoxApiView, withHaBadge } from './proxmox.js';
import { feedmeComponent } from './feedme-components.js';
import { roomModel, statesForWidget, spotifyStatesForWidget } from './rooms.js';
import { esc, icon, num, safeUrl, spark } from './core.js';
import { clockModuleHTML } from './home-display.js';
import { tasksMeta } from './todo.js';

const labels = { excalidraw: 'Excalidraw', clock: 'Heure', 'ha-todos':'Courses', 'feedme-weather':'Météo par ville', temperature:'Température', 'ha-media':'Spotify / musique', system: 'Système', quotas: 'Quotas IA', spotify: 'Spotify', radio: 'Radio', rss: 'Flux RSS', weather: 'Météo', rooms: 'Pièces', todos: 'Courses', todo: 'To-do', inbox: 'À traiter', upcoming: 'À venir', notes: 'Notes', image: 'Image', bookmark: 'Marque-page', youtube: 'YouTube', calendar: 'Agenda', agents: 'Agents', lights: 'Éclairage', climate: 'Thermostat', energy: 'Énergie', scenes: 'Scènes', sensors: 'Capteurs', server: 'Serveur Proxmox', updates: 'Mises à jour', boards: 'Boards', transit: 'Départs RER', cameras: 'Caméra', devices: 'Appareils', automations: 'Automatisations', guests: 'VM et conteneurs' };
export const nativeTitle = type => labels[type] || type;
const name = st => st.attributes.friendly_name || st.entity_id;
const duration = ms => `${Math.floor((ms || 0) / 60000)}:${String(Math.floor((ms || 0) / 1000) % 60).padStart(2, '0')}`;
const selected = (c,list) => { const ids=new Set(statesForWidget(c.sources,c.widget,c.room).map(s=>s.entity_id)); return list.filter(s=>ids.has(s.entity_id)); };
function empty(text) { return `<div class="empty compact mod-empty">${icon('link')}<p>${esc(text)}</p><button class="button btn-glass" data-action="settings" data-id="services">Connexions</button></div>`; }
// CO-163 : maison pas encore là. Elle se connecte, ou elle ne répond pas : les modules le disent, au lieu d'inviter à la configurer.
export const houseNote = sources => sources.data.states?.length ? '' : sources.haLost ? 'Maison hors ligne' : sources.haWaiting || ['connecting', 'reconnecting'].includes(sources.status?.ha) || sources.ha && sources.haReady === false ? 'Connexion à la maison…' : '';
const away = note => `<div class="mod-empty"><p class="muted small">${note}</p></div>`;
function head(title, meta = '') { return `<div class="mod-head"><h2>${esc(title)}</h2><span class="muted small">${meta}</span></div>`; }
function rawEvents(c) {
  return [...(c.sources.data.calendar?.events || []), ...(c.sources.data.haCalendar || [])].map(e => ({
    ...e, title: e.title || e.summary, start: new Date(typeof e.start === 'object' ? e.start.dateTime || e.start.date : e.start), end: new Date(typeof e.end === 'object' ? e.end.dateTime || e.end.date : e.end), color: '#FF9F0A', calName: e.calendar || 'Calendrier'
  })).filter(e => !Number.isNaN(e.start.valueOf())).sort((a, b) => a.start - b.start);
}
export { rawEvents as nativeEvents };
// État « liké » d'un titre Spotify, demandé une fois au compte Spotify de Cockpit (undefined tant qu'on ne sait pas).
function spotifySaved(sources, id) {
  const saved = sources.spotifySaved ||= {}, asked = sources.spotifySavedAsked ||= {};
  if (saved[id] !== undefined || asked[id] >= 3 || asked[id] < 0 || typeof sources.api !== 'function' || sources.demo) return saved[id];
  asked[id] = -(asked[id] || 0) - 1; // négatif = requête en cours
  sources.api('spotify/saved?ids=' + encodeURIComponent(id)).then(d => {
    const tries = -asked[id]; asked[id] = tries;
    if (d?.saved && typeof d.saved[id] === 'boolean') { saved[id] = d.saved[id]; sources.emit(); }
    else if (d?.pending) setTimeout(() => sources.emit(), 5000); // bibliothèque en cours d'indexation : on redemande
    else asked[id] = 3;
  }).catch(() => { asked[id] = 3; });
  return saved[id];
}
function homeContext(c) {
  return {
    states: roomModel(c.sources).states, index: roomModel(c.sources).index, global: !c.room || c.widget.scope === 'all', roomName:c.room?.name,
    targetTemp: st => st.attributes.temperature,
    roomOrder: list => list,
    mediaUrl: url => { if (!url) return ''; if (/^https?:/.test(url)) return safeUrl(url); return c.sources.ha ? c.sources.ha.baseUrl + url : ''; },
    forecast: st => c.sources.forecastFor?.(st, 'daily'),
    calendar: (list,days)=>c.sources.calendarFor?.(list,days) || {raw:{},loading:false,error:null}, week: id => c.sources.weeks?.[id] || 0, rememberEvents: (id,events)=>{ c.sources.moduleEvents ||= {}; c.sources.moduleEvents[id]=events; },
    cameraUrl:(st,live)=>c.sources.cameraDown?.(st.entity_id)===2 ? '' : c.sources.cameraUrl(st,live), cameraStill:st=>c.sources.cameraDown?.(st.entity_id)>0, proxmox:()=>c.widget.type === 'guests' ? proxmoxGuests(c) : proxmoxModel(c.sources), updQueue:()=>c.sources.updateQueue,
    spotifySaved: id => spotifySaved(c.sources, id),
  };
}
function homeWeather(c) {
    const m={id:c.widget.id,title:c.widget.title,w:c.widget.width || (c.widget.size === 'wide' ? 2 : c.widget.size === 'full' ? 4 : 1),h:c.widget.height || 2,options:c.widget.options || {}}, M=HD.Model, IC=HD.IC;
    const allStates=()=>selected(c,c.sources.data.states || []), forecastFor=(st,type)=>c.sources.forecastFor(st,type === 'main' ? 'daily' : type), hhmm=d=>d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
    const icon=(path,size=20,sw=1.8)=>HD.UI.icon(path,size,sw);
    const W = HD.Modules;
    const w = c.detail ? 4 : m ? m.w : 1, h = c.detail ? 4 : m ? m.h : 4;
    const st = allStates().find((s) => M.domainOf(s.entity_id) === 'weather');
    if (!st) return `<section class="hero-weather-content hero-card hero-weather"><div class="mod-head"><h2>Météo</h2></div>${houseNote(c.sources) ? away(houseNote(c.sources)) : '<p class="muted small">Aucune entité météo dans Home Assistant (intégration Météo-France par exemple).</p>'}</section>`;
    const a = st.attributes;
    const days = W.dailyItems(forecastFor(st, 'main'));
    const todayKey = new Date().toDateString();
    const todayFc = days.find((f) => new Date(f.datetime).toDateString() === todayKey);
    const hourlyFc = forecastFor(st, 'hourly');
    // Design « Météo »: 1×1 centered · x×1 a strip · 1×n a column · 2+×2+ complete. Each size its own selection.
    const tiny = w === 1 && h === 1, strip = h === 1 && w >= 2, narrow = w === 1 && h >= 2, big = w >= 2 && h >= 2;
    const nHours = strip ? (w === 2 ? 3 : w === 3 ? 6 : 9) : narrow ? 5 : big ? (w === 2 ? 5 : w === 3 ? 7 : 9) : 0;
    const nDays = tiny || strip ? 0 : h === 2 ? 3 : h === 3 ? 5 : 7;
    const upcoming = days.filter((f) => new Date(f.datetime).toDateString() === todayKey || new Date(f.datetime) > new Date());
    // Every upcoming day is rendered: the card shows as many as fit (see .wh-days), nDays stays the guaranteed minimum.
    const next = nDays ? upcoming : [];
    const hours = nHours && hourlyFc && hourlyFc.items ? hourlyFc.items.filter((x) => Date.parse(x.datetime) > Date.now() - 30 * 60000).slice(0, nHours) : [];
    const lowOf = (f) => (f.templow != null ? f.templow : f.temperature);
    const lo = Math.min(...next.map(lowOf)), hi = Math.max(...next.map((f) => f.temperature));
    const span = hi - lo || 1;
    const t0 = todayFc || days[0];
    const n0 = (v) => esc(M.fmtNum(v, 0)) + '°';
    const range = t0 && t0.templow != null ? n0(t0.templow) + ' / ' + n0(t0.temperature) : '';
    const cond = esc(M.WEATHER[st.state] || st.state);
    const temp = (size) => `<span class="wh-temp" style="font-size: ${size}px">${n0(a.temperature)}</span>`;
    const hum = a.humidity != null ? esc(M.fmtNum(a.humidity, 0)) + ' %' : null;
    const wind = a.wind_speed != null ? esc(M.fmtNum(a.wind_speed, 0)) + ' ' + esc(a.wind_speed_unit || 'km/h') : null;
    // Maquette « Tuile météo » (CO-60) : pictos au trait monochromes, froid (≤ 0°) en bleu glacier.
    const wx = (cond, size, sw = 1.6) => `<span class="wt-ic" role="img" aria-label="${esc(M.WEATHER[cond] || cond || '')}">${icon(W.wxIcon(cond), size, sw)}</span>`;
    const coldCls = (v) => v != null && v <= 0 ? ' wt-cold' : '';
    const hour0 = hourlyFc && hourlyFc.items ? hourlyFc.items.find((x) => Date.parse(x.datetime) > Date.now() - 60 * 60000) : null;
    const rainP = [todayFc && todayFc.precipitation_probability, hour0 && hour0.precipitation_probability].find((v) => v != null);
    const rain = rainP != null ? esc(M.fmtNum(rainP, 0)) + ' %' : null;
    const feels = a.apparent_temperature != null ? a.apparent_temperature : a.feels_like;
    const chip = (path, label, v) => v == null ? '' : `<span class="wt-chip" title="${label}">${icon(path, 18, 1.8)}<span class="muted">${label}</span><b class="wh-num">${v}</b></span>`;
    const chips = chip(IC.wind, 'Vent', wind) + chip(IC.drop, 'Humidité', hum) + chip('M3 12a9 9 0 0 1 18 0z M12 12v6.5a2 2 0 0 1-4 0', 'Pluie', rain);
    const hoursHtml = (boxed) => hours.length ? `<span class="wh-hours${boxed ? ' is-boxed' : ''}">${hours.map((x, i) =>
        `<span class="wh-hr${i === 0 ? ' is-now' : ''}"><span class="muted">${i === 0 && Date.parse(x.datetime) <= Date.now() + 30 * 60000 ? 'Maint.' : new Date(x.datetime).getHours() + 'h'}</span>${wx(x.condition || st.state, 22)}<b>${n0(x.temperature)}</b></span>`).join('')}</span>` : '';
    const pct = (v) => ((v - lo) / span) * 100;
    const daysHtml = next.length ? `<span class="wh-days${narrow ? ' is-narrow' : ''}">${next.map((f, i) => {
        const l = lowOf(f);
        const left = pct(l), width = Math.max(4, pct(f.temperature) - left);
        const isToday = new Date(f.datetime).toDateString() === todayKey;
        const now = isToday && a.temperature != null ? Math.min(100, Math.max(0, pct(a.temperature))) : null;
        return `<span class="wh-day${i >= nDays ? ' is-extra' : ''}${isToday ? ' is-today' : ''}"><span class="wh-dname">${esc(W.dayLabel(f.datetime, i))}</span>${wx(f.condition, 22)}<span class="muted wh-num${coldCls(l)}">${n0(l)}</span>
          <span class="wh-track"><i class="${l < 0 ? 'wt-cold' : ''}" style="left: ${left.toFixed(1)}%; width: ${Math.min(100 - left, width).toFixed(1)}%"></i>${now != null ? `<em style="left: ${now.toFixed(1)}%"></em>` : ''}</span><b class="wh-num">${n0(f.temperature)}</b></span>`;
      }).join('')}</span>` : '';
    const upd = st.last_updated ? 'Mis à jour ' + hhmm(new Date(st.last_updated)).replace(':', 'h') : '';
    const title = esc((m && m.title) || 'Météo');
    const headHtml = (meta) => `<span class="mod-head wt-head"><h2>${title}</h2><span class="wt-upd">${meta}</span></span>`;
    let inner;
    if (tiny) {
      inner = `<span class="wh-tiny">${wx(st.state, 44, 1.4)}${temp(44)}<b class="wh-cond">${cond}</b>${range ? `<span class="muted small wh-num">${range}</span>` : ''}</span>`;
    } else if (strip) {
      inner = `<span class="wh-strip"><span class="wh-strip-now"><span class="h2">${title}</span><span class="wh-now">${wx(st.state, 40, 1.4)}${temp(44)}</span>
          <span class="muted small wh-num">${cond}${range ? ' · ' + range : ''}</span></span><span class="wh-sep" aria-hidden="true"></span>${hoursHtml(false)}</span>`;
    } else {
      const lowHigh = t0 && t0.templow != null ? `<span class="wt-range wh-num"><span class="wt-lo">↓ ${n0(t0.templow)}</span><span>↑ ${n0(t0.temperature)}</span></span>` : '';
      const side = `<span class="wt-side"><b class="wh-cond">${cond}</b>${lowHigh}${feels != null ? `<span class="muted wt-feels">Ressenti ${n0(feels)}</span>` : ''}</span>`;
      inner = headHtml(esc(upd)) + `<span class="wt-main">${wx(st.state, 72, 1.4)}<span class="wh-temp wt-temp">${n0(a.temperature)}</span>${side}</span>
        ${chips ? `<span class="wt-chips">${chips}</span>` : ''}
        ${hoursHtml(true)}${daysHtml}`;
    }
    return `<div class="hero-weather-content hero-card hero-weather wxv-${tiny ? 'tiny' : strip ? 'strip' : narrow ? 'narrow' : 'big'}" role="button" tabindex="0" data-act="weather-open" data-arg="${esc(st.entity_id)}" data-key="hero:wx" aria-label="Météo, prévisions détaillées">
      ${inner}
    </div>`;
  }

function homeRooms(c) {
  const model=roomModel(c.sources), chosen=c.widget.options?.rooms;
  const rooms=model.rooms.filter(r=>(!Array.isArray(chosen) ? r.id !== '__autres' : chosen.includes(r.id)));
  const on=[...model.index.visible].filter(id=>id.startsWith('light.') && model.states.get(id)?.state === 'on').length, real=model.rooms.filter(r=>r.id !== '__autres');
  const avg=k=>{const v=real.map(r=>r[k]).filter(t=>t!=null);return v.length ? v.reduce((a,b)=>a+b,0)/v.length : null;}, t=avg('temp'), h=avg('hum');
  const average=[t==null ? '' : num(t,1)+'°',h==null ? '' : Math.round(h)+' % hum.'].filter(Boolean).join(' · ');
  const bulb=r=>`<button class="bulb ${r.lights ? 'is-on' : ''}" data-action="room-lights" data-id="${esc(r.id)}" aria-label="${r.lights ? 'Éteindre' : 'Allumer'} ${esc(r.name)}" aria-pressed="${!!r.lights}" ${r.lightTotal ? '' : 'disabled'}>${icon('bulb')}</button>`;
  const sub=r=>!r.lightTotal ? r.temp == null ? 'Aucun capteur' : 'Aucune lumière' : !r.lights ? 'Éteint' : `${r.lights}/${r.lightTotal} ${r.lights>1 ? 'allumées' : 'allumée'}`;
  // Une seule structure : les requêtes de conteneur (design/home.css) passent de la liste aux tuiles selon la largeur du module.
  const header=`<div class="mod-head rm-head"><h2>${esc(c.widget.title || 'Pièces')}</h2>${average ? `<span class="rm-avg">Moy. ${average}</span>` : ''}<span class="rm-pill${on ? ' is-on' : ''}"><i></i>${on ? on+(on>1 ? ' allumées' : ' allumée') : 'Tout éteint'}</span></div>`;
  return `<div class="rooms-mod">${header}${rooms.length ? `<div class="rm-grid">${rooms.map(r=>`<div class="rt${r.lights ? ' is-on' : ''}"><button class="rt-open" data-action="room" data-id="${esc(r.id)}" aria-label="Ouvrir ${esc(r.name)}"><span class="rt-name">${esc(r.name)}</span><span class="rt-sub">${esc(sub(r))}</span></button><span class="rt-vals"><span class="rt-temp${r.temp==null ? ' is-none' : ''}">${r.temp==null ? '—' : num(r.temp,1)+'°'}</span>${r.hum==null ? '' : `<span class="rt-hum">${icon('drop')}${Math.round(r.hum)} %</span>`}</span>${bulb(r)}</div>`).join('')}</div>` : houseNote(c.sources) ? away(houseNote(c.sources)) : empty('Connectez Home Assistant pour retrouver vos pièces.')}</div>`;
}
function clearDone(count, act, id = '') { return count ? `<button type="button" class="text-button todo-clear" data-action="${act}"${id ? ` data-id="${esc(id)}"` : ''}>${icon('trash')}Vider les articles cochés (${count})</button>` : ''; }
const articles = n => n ? `${n} article${n > 1 ? 's' : ''}` : '';
const listEmpty = '<div class="mod-empty"><p class="muted small">La liste est vide.</p></div>';
function todo(c) {
  return `<div class="native-todos">${c.todos.length ? '' : listEmpty}<div class="todo-list">${c.todos.map(t => `<label class="todo-row ${t.done ? 'done' : ''}"><input type="checkbox" data-action="todo-check" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''}><span>${esc(t.title)}</span></label>`).join('')}</div>${clearDone(c.todos.filter(t => t.done).length,'todo-clear')}<form data-form="todo" class="inline-add"><input name="title" aria-label="Nouvel article" placeholder="Ajouter un article…" maxlength="200" required><button class="button primary" aria-label="Ajouter l’article">${icon('plus')}</button></form></div>`;
}
function music(c, home) {
  const d = c.sources.data.spotify || {}, t = d.track;
  const media = selected(c, c.sources.states('media_player'))[0];
  if (home && media) return HD.Modules.types.media.render({ id: c.widget.id, w: 1, h: 2, options: {} }, [media], homeContext(c));
  if (!t && home) return head('Lecture en cours') + empty('Rien en lecture. Ouvrez Spotify pour lancer un titre.');
  const art = t?.art ? `<img src="${esc(safeUrl(t.art))}" alt="Pochette" loading="lazy">` : '';
  const button = `<button class="${home ? 'media-play' : 'player-btn play'}" style="--s:60px" data-action="open-music" aria-label="${d.playing ? 'Mettre en pause' : 'Lire dans Spotify'}">${icon(d.playing ? 'pause' : 'play')}</button>`;
  const progress = Math.max(0, Math.min(100, (d.progressMs || 0) / Math.max(1, t?.durationMs || 1) * 100));
  if (home) return head('Lecture en cours', esc(d.device?.name || 'Spotify')) + `<div class="native-home-media"><div class="media-art">${art || icon('music')}</div><div class="media-title">${esc(t.title)}</div><div class="muted">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</div><div class="native-progress"><i style="width:${progress}%"></i></div><div class="row-between muted small"><span>${duration(d.progressMs)}</span><span>${duration(t.durationMs)}</span></div><div class="media-ctrls">${button}</div></div>`;
  const connected = d.connected;
  const control = (action,glyph,label,enabled=true) => `<button class="player-btn ${glyph === 'play' || glyph === 'pause' ? 'play' : ''}" data-action="${action}" aria-label="${label}" title="${label}" ${enabled ? '' : 'disabled'}>${icon(glyph)}</button>`;
  const reauth = c.sources.data.spotifyStatus?.missingScopes?.length ? `<div class="sp-reauth">${icon('sparkle')}<span>Nouvelles fonctions disponibles (favoris, historique). Reconnectez votre compte dans Cockpit pour autoriser ces accès.</span><button class="btn" data-action="spotify-settings">Reconnecter</button></div>` : '';
  return `<div class="sp ${c.widget.bigArt ? 'big-art' : ''}"><div class="sp-top"><div class="sp-art">${art || icon('music')}</div><div class="sp-main"><div class="sp-title">${esc(t?.title || 'Rien en lecture')}</div><div class="sp-sub">${esc(t?.artist || (connected ? 'Ouvrez Spotify pour lancer un titre.' : 'Spotify non connecté'))}</div></div><div class="sp-controls">${control('open-music','star','Ouvrir Spotify',!!t)}${control('spotify-previous','previous','Morceau précédent',connected)}${control('spotify-toggle',d.playing ? 'pause' : 'play',d.playing ? 'Mettre en pause' : 'Lire',connected)}${control('spotify-next','next','Morceau suivant',connected)}</div></div><div class="sp-progress mono"><span>${duration(d.progressMs)}</span><div class="sp-seek"><div class="sp-seek-fill" style="width:${progress}%"></div></div><span>${duration(t?.durationMs)}</span></div><div class="sp-row"><span class="sp-vol-icon" title="${esc(d.device?.name || 'Appareil actif')}">${icon('monitor')}</span><input class="player-volume" type="range" min="0" max="100" value="${Number(d.device?.volume) || 0}" data-spotify-volume aria-label="Volume Spotify" ${connected ? '' : 'disabled'}><button class="player-btn open" data-action="open-music" aria-label="Ouvrir Spotify">${icon('expand')}</button></div></div>${reauth}${!connected ? '<p class="settings-help">Connectez Spotify depuis Cockpit.</p>' : ''}`;
}
// CO-163 : un lecteur de Home Assistant, au format attendu par le lecteur compact ci-dessous.
function housePlayer(c, st) {
  const a = st.attributes, { spotifyTrackId, mediaPos } = HD.Modules;
  return {
    entity: st.entity_id, saved: id => spotifySaved(c.sources, id), devices: (Array.isArray(a.source_list) ? a.source_list : []).map(id => ({ id, name: id })),
    player: {
      active: ['playing', 'paused'].includes(st.state), playing: st.state === 'playing', shuffle: !!a.shuffle, repeat: { one: 'track', all: 'context' }[a.repeat] || 'off', progressMs: mediaPos(st) * 1000, at: Date.now(),
      track: { id: spotifyTrackId(a), title: a.media_title || 'Lecture en cours', artist: a.media_artist, album: a.media_album_name, art: homeContext(c).mediaUrl(a.entity_picture), durationMs: (Number(a.media_duration) || 0) * 1000 },
      device: { id: a.source, name: a.source || name(st), volume: a.volume_level == null ? null : Math.round(a.volume_level * 100) },
    },
  };
}
// CO-102 : lecteur compact pour le Spotify relié à Cockpit. Les boutons portent les mêmes
// commandes data-act que le lecteur Home Assistant.
function cockpitMusic(c, sp) {
  const p = sp.player || {}, t = p.active ? p.track : null, d = p.device, devices = sp.devices || [];
  const dur = (t?.durationMs || 0) / 1000, pos = Math.min(dur || Infinity, (p.progressMs || 0) / 1000), pct = dur ? Math.min(100, pos / dur * 100) : 0;
  const mmss = sec => { sec = Math.max(0, Math.floor(sec || 0)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
  const btn = (arg, glyph, label, on = false) => `<button class="player-btn${glyph === 'play' || glyph === 'pause' ? ' play' : ''}${on ? ' is-on' : ''}" data-act="media-cmd" data-arg="${arg}" aria-label="${label}" title="${label}"${on ? ' aria-pressed="true"' : ''}>${icon(glyph)}</button>`;
  const liked = t?.id ? sp.saved(t.id) : undefined;
  const like = t?.id ? `<button class="player-btn${liked ? ' is-on' : ''}" data-act="media-like" data-arg="${esc(t.id)}" aria-pressed="${!!liked}" aria-label="${liked ? 'Retirer des titres likés' : 'Ajouter aux titres likés'}" title="${liked ? 'Retirer des titres likés' : 'Ajouter aux titres likés'}">${icon(liked ? 'check' : 'plus')}</button>` : '';
  const art = t?.art ? `<img src="${esc(safeUrl(t.art))}" alt="Pochette" loading="lazy">` : '';
  const repeatLabel = { off: 'Répéter', context: 'Répéter tout', track: 'Répéter le titre' }[p.repeat] || 'Répéter';
  const devicePicker = devices.length ? `<select class="sp-device" data-act="media-source" aria-label="Appareil de lecture">${devices.some(x => x.id === d?.id) ? '' : '<option value="">Choisir un appareil…</option>'}${devices.map(x => `<option${x.id === d?.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : `<span class="sp-device muted">${esc(d?.name || 'Aucun appareil')}</span>`;
  return `<div class="sp cockpit-sp ${c.widget.bigArt ? 'big-art' : ''}"><div class="sp-top"><div class="sp-art">${art || icon('music')}</div><div class="sp-main"><div class="sp-title">${esc(t?.title || 'Rien en lecture')}</div><div class="sp-sub">${esc(t ? [t.artist, t.album].filter(Boolean).join(' · ') : 'Choisissez une playlist ou reprenez la lecture.')}</div></div>${like}</div>
    <div class="sp-progress mono" data-media-pos data-pos="${pos}" data-at="${p.at || Date.now()}" data-dur="${dur || 1}" data-playing="${p.playing && dur ? 1 : 0}"><span data-cur>${mmss(pos)}</span><div class="sp-seek mp-bar"><i class="sp-seek-fill" style="width:${pct.toFixed(2)}%"></i>${dur ? `<input class="mp-seek" type="range" min="0" max="${Math.round(dur)}" step="1" value="${Math.round(pos)}" data-act="media-seek" aria-label="Position dans le morceau">` : ''}</div><span>${mmss(dur)}</span></div>
    <div class="sp-controls">${btn('shuffle', 'shuffle', p.shuffle ? 'Lecture aléatoire activée' : 'Lecture aléatoire', !!p.shuffle)}${btn('prev', 'previous', 'Morceau précédent')}${btn('play_pause', p.playing ? 'pause' : 'play', p.playing ? 'Pause' : 'Lecture')}${btn('next', 'next', 'Morceau suivant')}${btn('repeat', 'repeat', repeatLabel, p.repeat && p.repeat !== 'off')}</div>
    <div class="sp-row"><span class="sp-vol-icon">${icon('monitor')}</span>${devicePicker}<input class="player-volume" type="range" min="0" max="100" value="${Number(d?.volume) || 0}" data-act="media-vol" aria-label="Volume Spotify" ${d?.volume == null ? 'disabled' : ''}><button class="player-btn" data-act="media-browse"${sp.entity ? ` data-arg="${esc(sp.entity)}"` : ''} aria-label="Vos playlists" title="Vos playlists">${icon('list')}</button></div></div>`;
}
// CO-163 : une image qui n'a pas pu se charger n'est plus redemandée à chaque rafraîchissement de la page.
const brokenImages = new Set();
if (typeof document !== 'undefined') document.addEventListener('error', event => {
  const img = event.target; if (!img.matches?.('.article-thumb,.reader-hero,.reader-body figure img')) return;
  brokenImages.add(img.src); (img.closest('figure') || img).remove();
}, true);
const shownImage = value => { const url = value ? safeUrl(value) : ''; return url && url !== '#' && !brokenImages.has(url) ? url : ''; };
function rss(c) {
  const raw = c.sources.data.articles; if (!Array.isArray(raw)) return empty('Votre veille se connecte à Cockpit.');
  const all = raw.filter(a => !c.hiddenSources.includes(a.source)), category = c.widget.category || '';
  const unread = all.filter(a => !c.readArticles.includes(a.id)).length;
  const cats = [...new Set(all.map(a => a.category).filter(Boolean))], palette = ['#f472b6','#4f8cff','#c084fc','#f5b83d','#3dd68c'];
  // CO-163 : les favoris et les articles enregistrés restent là après leur sortie du flux.
  const pool = category === '__favorites' || category === '__saved' ? [...raw, ...(c.keptArticles || []).filter(k => !raw.some(a => a.id === k.id))].sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || '')) : all;
  const trending = raw.some(a => a.popularity);
  let list = pool.filter(a => (!category || (category === '__favorites' ? c.favorites.includes(a.id) : category === '__unread' ? !c.readArticles.includes(a.id) : category === '__saved' ? c.savedArticles.includes(a.id) : a.category === category)) && (!c.query || (a.title + a.source).toLowerCase().includes(c.query.toLowerCase())));
  if (trending && c.widget.sort === 'trending') list = [...list].sort((a,b) => (b.popularity || 0)-(a.popularity || 0));
  const categoryColor = cat => palette[Math.max(0,cats.indexOf(cat)) % palette.length];
  const filter = (id,text,extra='') => `<button class="chip ${category === id ? 'active' : ''}" data-action="rss-category" data-widget-id="${esc(c.widget.id)}" data-id="${esc(id)}" ${extra}>${text}</button>`;
  // CO-151 : page Veille, tri et articles enregistrés à portée de main ; ni « Agrandir » ni réglages de module.
  const sort = (id,text) => { const on = (c.widget.sort === 'trending') === (id === 'trending'); return `<button class="${on ? 'active' : ''}" aria-pressed="${on}" data-action="rss-sort" data-widget-id="${esc(c.widget.id)}" data-id="${id}">${text}</button>`; };
  const refresh = `<button class="widget-btn${c.newsBusy ? ' is-busy' : ''}" data-action="news-refresh" aria-label="Actualiser les flux" title="Actualiser les flux"${c.newsBusy ? ' aria-busy="true"' : ''}>${icon('refresh')}</button>`;
  const tools = c.page ? `${trending ? `<div class="reader-mode news-sort" role="group" aria-label="Tri des articles">${sort('date','Récent')}${sort('trending','Tendances')}</div>` : ''}<div class="rss-tools"><button class="widget-btn" data-action="rss-options" data-id="${esc(c.widget.id)}" aria-label="Présentation des articles" title="Présentation des articles">${icon('settings')}</button>${refresh}</div>` : '';
  const controls = `<div class="rss-controls"><label class="rss-search">${icon('search')}<input id="${c.detail ? 'detail-search' : 'global-search'}" placeholder="Rechercher" aria-label="Rechercher dans les articles" value="${esc(c.query)}"><span class="kbd">Ctrl K</span></label>${tools || `<div class="rss-tools"><button class="widget-btn" data-action="rss-options" data-id="${esc(c.widget.id)}" aria-label="Options des articles">${icon('sparkle')}</button><button class="widget-btn" data-action="rss-saved" data-id="${esc(c.widget.id)}" aria-label="Articles enregistrés">${icon('grid')}</button><button class="widget-btn" data-action="rss-options" data-id="${esc(c.widget.id)}" aria-label="Filtres et présentation">${icon('settings')}</button><button class="widget-btn" data-action="detail" data-id="${esc(c.widget.id)}" aria-label="Agrandir les articles">${icon('panel')}</button>${refresh}</div>`}</div><div class="filters">${filter('','Tout')}${filter('__unread','Non lus <span class="chip-count">'+unread+'</span>')}${filter('__favorites',icon('star')+' Favoris','style="--chip:#fbbf24"')}${c.page ? filter('__saved',icon('bookmark')+' Enregistrés') : ''}<span class="filters-sep"></span>${cats.map(cat => filter(cat,`<span class="chip-dot"></span>${esc(cat)} <span class="chip-count">${all.filter(a => a.category === cat && !c.readArticles.includes(a.id)).length}</span>`,`style="--chip:${categoryColor(cat)}"`)).join('')}</div>`;
  const age = date => { const minutes = Math.max(0,Math.floor((Date.now()-new Date(date))/60000)); return Number.isFinite(minutes) ? minutes < 1 ? 'à l’instant' : minutes < 60 ? minutes+' min' : minutes < 1440 ? Math.floor(minutes/60)+' h' : Math.floor(minutes/1440)+' j' : ''; };
  const open = c.reader?.id;
  // CO-124 : carte épurée — pastille de source colorée, titre, chapô, vignette à droite ; actions discrètes (visibles au survol).
  const card = a => { const read = c.readArticles.includes(a.id), fav = c.favorites.includes(a.id), saved = c.savedArticles.includes(a.id), img = shownImage(a.image);
    return `<article data-morph-key="${esc(a.id)}" class="article ${read ? 'read' : ''} ${open === a.id ? 'is-open' : ''} ${img ? 'has-thumb' : ''}" ${open === a.id ? 'aria-current="true"' : ''}><button class="article-link" data-action="article" data-id="${esc(a.id)}"><span class="article-main"><span class="article-meta"><span class="source-mark" style="--src:${sourceHue(a.source)}" aria-hidden="true">${esc(([...(a.source || 'F')][0] || 'F').toUpperCase())}</span><span class="source">${esc(a.source)}</span><span class="time">${age(a.pubDate)}</span>${read ? '' : '<span class="unread-dot" aria-label="Non lu"></span>'}</span><span class="article-title">${esc(a.title)}</span>${a.description && c.widget.descriptions !== false ? `<span class="article-desc">${esc(a.description.replace(/<[^>]*>/g,''))}</span>` : ''}</span>${img ? `<img class="article-thumb" src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</button><footer class="article-foot"><span class="cat-pill" style="--pill:${categoryColor(a.category)}">${esc(a.category || 'Veille')}</span><span class="spacer"></span><span class="article-actions"><button class="action-btn ${fav ? 'fav' : ''}" data-action="favorite" data-id="${esc(a.id)}" aria-label="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" title="Favori">${icon('star')}</button><button class="action-btn ${saved ? 'saved' : ''}" data-action="save-article" data-id="${esc(a.id)}" aria-label="Enregistrer pour plus tard" title="Plus tard" aria-pressed="${saved}">${icon('bookmark')}</button><button class="action-btn" data-action="copy-article" data-id="${esc(a.id)}" aria-label="Copier le lien" title="Copier le lien">${icon('link')}</button><button class="action-btn" data-action="hide-source" data-id="${esc(a.id)}" aria-label="Masquer ${esc(a.source)}" title="Masquer cette source">${icon('eyeOff')}</button></span></footer></article>`; };
  const grid = `<div class="articles-grid">${list.slice(0,c.detail || c.page ? 150 : 50).map(card).join('') || '<p class="empty">Aucun article correspondant.</p>'}</div>`;
  if (c.page) return controls + `<div class="rss-split${c.reader ? ' has-reader' : ''}">${grid}${c.reader ? articleReader(c.reader, age) : ''}</div>`;
  return controls + (c.reader ? `<div class="rss-split">${grid}${articleReader(c.reader, age)}</div>` : grid);
}
// CO-151 : page Veille, les flux occupent toute la page (plus de module). data-widget relie les actions aux réglages gardés par app.js.
export function newsPageHTML(c) {
  const { data, errors, loading } = c.sources;
  if (Array.isArray(data.articles) && data.articles.length) return `<div class="news-page" data-widget="${esc(c.widget.id)}">${rss({ ...c, page: true })}</div>`;
  const feeds = `<button class="button btn-glass" data-action="settings" data-id="services">Gérer les flux</button>`;
  if (Array.isArray(data.articles)) return `<div class="dashboard-empty news-page-empty">${icon('rss')}<h2>Aucun article</h2><p>Ajoutez des flux RSS pour remplir votre veille.</p>${feeds}</div>`;
  const error = errors.articles || (!loading && errors.feedme);
  return `<div class="dashboard-empty news-page-empty">${icon('rss')}<h2>${error ? 'Veille indisponible' : 'Chargement des articles…'}</h2>${error ? `<p>${esc(error)}</p>${feeds}` : ''}</div>`;
}
// Teinte stable par source (pastille avec l'initiale).
function sourceHue(source) { let h = 0; for (const ch of String(source || '')) h = (h * 31 + ch.codePointAt(0)) % 360; return `hsl(${h} 62% 58%)`; }
// Lecteur intégré : le texte extrait côté serveur (ou fourni par le flux) est rendu bloc par bloc, toujours échappé.
// CO-124 : bascule « Lecture / Page web » vers le navigateur intégré (web-viewer.js) quand la page peut y être affichée.
function articleReader(r, age) {
  const a = r.data || r.article, link = a.link ? safeUrl(a.link) : '';
  const web = !!link && (!!r.data?.frame || typeof globalThis.metaDesktop?.allowFrame === 'function');
  const blocks = (r.data?.blocks || []).map(b => b.type === 'img' ? shownImage(b.src) && `<figure><img src="${esc(shownImage(b.src))}" alt="${esc(b.alt || '')}" loading="lazy" referrerpolicy="no-referrer"></figure>` : b.type === 'li' ? `<p class="reader-li">${esc(b.text)}</p>` : `<${b.type}>${esc(b.text)}</${b.type}>`).join('');
  const summary = (r.article.description || '').replace(/<[^>]*>/g, '');
  const webButton = label => `<button class="button primary reader-web-cta" data-action="reader-web">${icon('globe')} ${label}</button>`;
  const external = label => `<a class="button reader-ext-cta" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${icon('external')} ${label}</a>`;
  const body = r.status === 'loading' ? `${summary ? `<p class="reader-lead">${esc(summary)}</p>` : ''}<div class="reader-loading" role="status"><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line short"></span><span class="sr-only">Chargement de l’article…</span></div>`
    : blocks ? `${r.data?.notice ? `<p class="reader-notice">${icon('rss')}<span>${esc(r.data.notice)}</span></p>` : ''}${blocks}${link ? `<div class="reader-end">${web ? webButton('Voir la page d’origine') : external('Lire sur le site')}</div>` : ''}`
    : `${summary ? `<p class="reader-lead">${esc(summary)}</p>` : ''}<div class="reader-note"><p>${esc(r.error || r.data?.error || (link ? 'Le texte complet de cet article n’a pas pu être extrait.' : 'Cet article n’a pas de lien.'))}</p>${link ? `<div class="reader-note-actions">${web ? webButton('Afficher la page dans Cockpit') : ''}${external('Ouvrir dans le navigateur')}</div>` : ''}</div>`;
  const tabs = web ? `<div class="reader-mode" role="group" aria-label="Affichage"><button class="active" aria-pressed="true" data-action="reader-close-web">${icon('book')}<span>Lecture</span></button><button aria-pressed="false" data-action="reader-web">${icon('globe')}<span>Page web</span></button></div>` : '';
  return `<aside class="rss-reader" data-morph-key="lecture-${esc(r.article.id)}" aria-label="Lecture de l’article" tabindex="-1"><div class="reader-bar"><button class="widget-btn reader-close" data-action="reader-close" aria-label="Fermer l’article" title="Fermer (Échap)">${icon('close')}${icon('back')}</button><span class="reader-source"><span class="source-mark" style="--src:${sourceHue(a.source)}" aria-hidden="true">${esc(([...(a.source || 'F')][0] || 'F').toUpperCase())}</span>${esc(a.source || '')}${a.pubDate ? ' · ' + esc(age(a.pubDate)) : ''}</span>${tabs}${link ? `<a class="widget-btn reader-open" href="${esc(link)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir dans le navigateur" title="Ouvrir dans le navigateur">${icon('external')}</a>` : ''}</div><div class="reader-body"><h2 class="reader-title">${esc(a.title)}</h2>${shownImage(r.data?.image || r.article.image) ? `<img class="reader-hero" src="${esc(shownImage(r.data?.image || r.article.image))}" alt="" referrerpolicy="no-referrer">` : ''}${body}</div></aside>`;
}
function metrics(c) {
  const m = c.sources.data.metrics; if (!m) return empty('Le PC n’est pas connecté.');
  const data = [['cpu','CPU',m.cpu?.usagePercent,m.cpu?.cores ? m.cpu.cores+' cœurs' : m.cpu?.speedGhz ? num(m.cpu.speedGhz,1)+' GHz' : ''],['ram','RAM',m.memory?.usedPercent,m.memory?.total ? num(m.memory.used/1073741824)+' Go / '+num(m.memory.total/1073741824)+' Go' : ''],['gpu','GPU',m.gpu?.loadPercent ?? m.gpu?.usagePercent,String(m.gpu?.model || '').replace(/^(AMD|NVIDIA|Intel)\s+/i,'').replace(/^Radeon\s+/i,'')],['vram','VRAM',m.gpu?.vramPercent,m.gpu?.vramTotal ? num(m.gpu.vramUsed/1073741824,1)+' Go / '+num(m.gpu.vramTotal/1073741824)+' Go' : '']];
  const enabled = c.widget.metrics || ['cpu','ram','gpu','vram'];
  const cards = data.filter(([id]) => enabled.includes(id)).map(([id,label,value,sub]) => {
    const tint = value >= 85 ? 'var(--danger)' : value >= 70 ? 'var(--warn)' : 'var(--accent)';
    const history = c.sources.metricHistory?.[id] || [];
    return `<div class="mon-card"><span class="mon-label">${label}</span><span class="mon-value" style="color:${tint}">${num(value)}<span class="mon-unit">%</span></span>${spark(history,'currentColor',false).replace('class="spark"',`class="spark mon-spark" style="color:${tint}"`)}<div class="mon-meta" title="${esc(sub)}">${esc(sub || (value == null ? 'Non disponible' : ''))}</div></div>`;
  }).join('');
  const disks = c.widget.showDisks !== false ? `<div class="metric-list">${(m.disks || []).map(d => `<div class="metric-row"><strong>${esc(d.name || 'Disque')}</strong><div class="meter"><div class="meter-fill" style="width:${Math.max(0,Math.min(100,Number(d.usedPercent)||0))}%;background:var(--accent)"></div></div><span>${num(d.usedPercent)}%</span></div>`).join('')}</div>` : '';
  return `<div class="mon-grid">${cards}</div>${disks}`;
}
function quotas(c) {
  const data = c.sources.data.quotas, providers = (data?.sources || []).flatMap(s => s.providers || []);
  if (!providers.length) return empty('Aucun quota disponible. Configurez vos abonnements dans Cockpit.');
  const reset = value => { const d = new Date(value); if (!Number.isFinite(d.valueOf())) return ''; const time = d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}); return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString('fr-FR',{weekday:'short'}).replace('.','')+' '+time; };
  const accounts = providers.map(p => `<article class="usage-account"><strong class="usage-name">${esc(p.name.split(' / ')[0])}</strong><div class="usage-windows">${(p.windows || []).map(w => {
    const left = Math.max(0,Math.min(100,w.remainingPercent ?? 100-w.usedPercent)), used = Math.max(0,Math.min(100,w.usedPercent ?? 100-left));
    return `<div class="usage-window usage-${left>66 ? 'ok' : left>33 ? 'mid' : 'low'}" title="${esc(w.label || '')}"><div class="usage-window-head mono"><strong>${num(left)}%</strong><span>${esc(w.resetAt ? reset(w.resetAt) : w.label || '')}</span></div><div class="usage-meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><span class="usage-meter-fill" style="width:${used}%"></span></div></div>`;
  }).join('')}</div>${p.error ? `<p class="usage-account-note">${esc(p.error)}</p>` : ''}</article>`).join('');
  const warnings = [...new Set([data?.error,...(data?.sources || []).map(s => s.error)].filter(Boolean))];
  return accounts + warnings.map(w => `<p class="usage-warning">${esc(w)}</p>`).join('');
}
function calendar(c, home) {
  const events = rawEvents(c);
  if (home) {
    const days = HD.Modules.calDays(events, { id: c.widget.id, w: c.widget.size === 'wide' ? 2 : 1, h: 2, days: 7, pages: 1 });
    return head('Agenda', esc(days.meta)) + days.html;
  }
  return `<div class="native-agenda">${events.map(e => `<div><span class="mono">${e.start.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })} · ${e.start.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span><strong>${esc(e.title)}</strong></div>`).join('') || '<p class="empty">Rien de prévu.</p>'}</div>`;
}
export function nativeContent(c, fallback) {
  const home = c.home, type = c.widget.type, title = nativeTitle(type), top = home ? head : () => ''; // Compact : la carte porte déjà son titre
  // CO-102 : Spotify relié à Cockpit (prioritaire) — même rendu que le lecteur Home Assistant, données de Cockpit.
  const cockpitSpotify = type === 'spotify' && c.sources.cockpitSpotify?.linked?.() ? c.sources.cockpitSpotify : null;
  if (cockpitSpotify) {
    const m={id:c.widget.id,title:c.widget.title || 'Spotify',w:c.widget.width || (c.widget.size === 'wide' ? 2 : 1),h:c.widget.height || 2,options:c.widget.options || {}};
    const st=cockpitSpotify.state();
    if (!st) return top(m.title)+'<div class="mod-empty"><p class="muted small">Connexion à Spotify…</p></div>';
    // Grille : le lecteur habituel ; Compact : le lecteur compact de Cockpit, mêmes commandes.
    if (!home) return cockpitMusic(c, cockpitSpotify);
    return HD.Modules.types.media.render(m,[st],{...homeContext(c),mediaUrl:url=>url ? safeUrl(url) : '',spotifySaved:id=>cockpitSpotify.saved(id)});
  }
  if (type === 'spotify' && (c.sources.cockpitSpotify?.waiting || !c.sources.data.spotify && houseNote(c.sources))) return top(c.widget.title || 'Spotify') + away(c.sources.cockpitSpotify?.waiting ? 'Connexion au lecteur…' : houseNote(c.sources));
  if (type === 'spotify' && c.sources.status?.ha === 'connected') {
    const list=spotifyStatesForWidget(c.sources,c.widget,c.room);
    if (!list.length) return top(c.widget.title || 'Spotify')+`<div class="mod-empty"><p>Choisissez votre lecteur Spotify intégré à Home Assistant.</p><button class="btn-glass" data-act="mod-config">Choisir le compte Spotify</button></div>`;
    if (!home) return cockpitMusic(c, housePlayer(c, list[0]));
    const m={id:c.widget.id,title:c.widget.title || 'Spotify',w:c.widget.width || (c.widget.size === 'wide' ? 2 : 1),h:c.widget.height || 2,options:c.widget.options || {}};
    return HD.Modules.types.media.render(m,list,homeContext(c));
  }
  if (type === 'clock') return clockModuleHTML(new Date(), c.sources.states('sun')[0]);
  const component=feedmeComponent(c); if (component) return component;
  if (type === 'ha-todos') {
    const state=selected(c,c.sources.states('todo'))[0]; if (!state) return top(c.widget.title || 'Courses')+(houseNote(c.sources) ? away(houseNote(c.sources)) : `<div class="mod-empty"><p>Choisissez une liste Home Assistant.</p><button class="btn-glass" data-act="mod-config">Choisir une liste</button></div>`);
    const slot=c.sources.todoFor(state); const listTitle=c.widget.title || 'Courses'; return top(listTitle,name(state) === listTitle ? '' : esc(name(state)))+`<div class="native-todos"><div class="todo-list">${slot.items.map(it=>`<label class="todo-row ${it.status === 'completed' ? 'done' : ''}"><input type="checkbox" data-ha-todo="${esc(state.entity_id)}" data-item="${esc(it.uid)}" ${it.status === 'completed' ? 'checked' : ''}><span>${esc(it.summary)}</span></label>`).join('')}${slot.error ? `<p>${esc(slot.error)}</p>` : slot.loading && !slot.items.length ? '<p>Chargement…</p>' : ''}</div>${!slot.items.length && !slot.loading && !slot.error ? listEmpty : ''}${clearDone(slot.items.filter(it=>it.status === 'completed').length,'ha-todo-clear',state.entity_id)}<form data-form="ha-todo" data-entity="${esc(state.entity_id)}" class="inline-add"><input name="title" required maxlength="300" placeholder="Ajouter un article…" aria-label="Nouvel article"><button class="button primary" aria-label="Ajouter à la liste Home Assistant">${icon('plus')}</button></form></div>`;
  }
  // CO-128 : tuile serveur alimentée par l'API Proxmox (serveur Cockpit) ; repli sur le rendu Home Assistant, badge « données HA ».
  if (type === 'server' && !c.pveFallback) {
    const pve = proxmoxApiView(c);
    if (pve.html) return (home && !c.detail ? head(c.widget.title || title) : '') + pve.html;
    const haEmpty = !proxmoxModel(c.sources).nodes.length;
    if (pve.loading && haEmpty) return (home && !c.detail ? head(c.widget.title || title) : '') + '<div class="pvx"><div class="inbox-empty"><span class="inbox-spin"></span><span>Chargement…</span></div></div>';
    const html = withHaBadge(nativeContent({ ...c, pveFallback: true }, fallback), pve.reason);
    return haEmpty && pve.reason ? html + `<p class="pvx-reason">${esc(pve.reason)}</p><button type="button" class="inbox-all pvx-config" data-action="settings" data-id="services">Régler Proxmox dans les paramètres${icon('arrow')}</button>` : html;
  }
  const originalType={sensors:'sensor','ha-media':'media',cameras:'camera',server:'pve-node',guests:'pve-guests'}[type] || type;
  if (type === 'ha-media' && !home) {
    const def = HD.Modules.types.media, st = selected(c, c.sources.states('media_player').filter(c.widget.entity || Array.isArray(c.widget.entities) ? def.pick : def.auto))[0];
    return st ? cockpitMusic(c, housePlayer(c, st)) : away(houseNote(c.sources) || 'Aucun lecteur ici.');
  }
  if (home && ['temperature','climate','lights','devices','scenes','sensors','energy','automations','ha-media','notes','calendar','cameras','server','guests','updates','transit'].includes(type)) {
    const def=HD.Modules.types[originalType];
    let list=selected(c,(c.sources.data.states || []).filter((c.widget.entity || Array.isArray(c.widget.entities) ? def.pick : def.auto || def.pick) || (()=>true)));
    const m={id:c.widget.id,title:c.widget.title || '',w:c.widget.width || (c.widget.size === 'wide' ? 2 : c.widget.size === 'full' ? 4 : 1),h:c.widget.height || 2,scope:c.widget.scope,options:{...c.widget.options,...(type === 'notes' ? {text:c.note} : {})}};
    if (type === 'calendar' && !m.options.view) m.options.view='jours';
    if (!def.noEntities && !list.length) return head(c.widget.title || title)+(houseNote(c.sources) ? away(houseNote(c.sources)) : `<div class="mod-empty"><p class="muted small">Aucun appareil compatible ici.</p><button class="btn-glass sm" data-act="mod-config">Choisir des appareils</button></div>`);
    if (def.single) list=list.slice(0,1);
    return def.render(m,list,homeContext(c)).replace('class="note','data-note="'+esc(c.widget.id)+'" class="note-input note');
  }
  if (type === 'system') return (home ? head(title) : '') + metrics(c);
  if (type === 'quotas') return (home ? head(title) : '') + quotas(c);
  if (type === 'rss') return (home ? head(title) : '') + rss(c);
  if (type === 'spotify') return music(c, home);
  if (type === 'todos') return (home ? head('Courses', articles(c.todos.filter(t => !t.done).length)) : '') + todo(c);
  if (type === 'notes') return (home ? head('Notes') : '') + `<textarea class="note-input note" data-note="${esc(c.widget.id)}" aria-label="Votre note" placeholder="Écrire une note… (rappels, code wifi invités)" maxlength="20000">${esc(c.note)}</textarea>`;
  if (type === 'calendar') return calendar(c, home);
  if (home && type === 'rooms') return homeRooms(c);
  if (home && type === 'weather') return homeWeather(c);
  if (type === 'agents') {
    const contacts = c.sources.data.agents?.contacts || [];
    return (home ? head(title) : '') + `<div class="messenger native-agent-list">${contacts.map(a => `<button class="messenger-contact" data-action="page" data-id="agents"><span class="messenger-avatar"><span class="messenger-initial">${esc(a.name?.[0] || 'A')}</span></span><span class="messenger-contact-copy"><strong>${esc(a.name)}</strong><span>${esc(a.preview || 'Ouvrir la conversation')}</span></span>${a.unread ? `<span class="messenger-count">${a.unread}</span>` : ''}</button>`).join('') || empty('Retrouvez vos conversations en connectant Cockpit.')}</div>`;
  }
  if (type === 'inbox' || type === 'upcoming') return (home && !c.detail ? head(title) : '') + fallback(c); // CO-126 : le panneau de détail porte déjà le titre
  if (type === 'todo') return (home ? head(title, tasksMeta(c.tasks)) : '') + fallback(c); // CO-163 : retards à droite du titre
  if (type === 'image' || type === 'bookmark') return fallback(c); // CO-125, CO-155 : aucune en-tête, l'image ou le lien seul.
  return (home ? head(title) : '') + fallback(c);
}
