import { read, write, timeoutSignal } from './core.js';
import { expectedPatch, applyPatch, confirms, holdFor } from './expected-state.js';
export class Sources extends EventTarget {
  constructor() {
    super(); this.demo = false; this.data = { states: [] }; write('mb.demo',false);
    this.status = { agents: 'offline', feedme: 'offline', ha: 'offline' }; this.errors = {}; this.history = []; this.metricHistory = {}; this.loading = false; this.generation = 0;
  }
  // now : réponse à un geste, à afficher sans attendre (app.js, draw).
  emit(now = false) { this.revision = (this.revision || 0) + 1; this.dispatchEvent(Object.assign(new Event('change'), { now })); }
  async feedmeFetch(route,options={}) {
    let base='',headers={...options.headers};
    if (!this.runtime) { const response=await fetch(new URL('runtime.json?v='+(window.MB_ASSET_VERSION || Date.now()),location.href),{cache:'no-store'});if (!response.ok) throw Error('Configuration des services indisponible.');this.runtime=await response.json(); }
    const agentRoute=/^(agents(?:\/|$)|ai-usage(?:[/?]|$)|__agents_status$)/.test(route);
    const remote=agentRoute && this.runtime.agentsOrigin || (HD.Auth?.servedByHA() ? this.runtime.pcOrigin : null);
    if (remote) {
      if (!this.ha || this.status.ha !== 'connected') throw Error('Connectez votre session Home Assistant.');
      const endpoint=new URL(remote); if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw Error('Adresse du service invalide.');
      base=endpoint.origin;headers.Authorization='Bearer '+await this.ha.getToken();
    } else if (HD.Auth?.servedByHA()) throw Error('Le service demandé n’est pas configuré.');
    try { return await fetch(base+(['__status','__agents_status'].includes(route) ? '/api/status' : route.startsWith('/api/projects/') ? route : '/api/feedme/'+route),{...options,headers,signal:options.signal || timeoutSignal(22000)}); }
    catch(e) { if (e.name==='TimeoutError') throw Error('Cockpit met trop de temps à répondre.'); if (e instanceof TypeError) throw Error('Cockpit est injoignable. Vérifiez la connexion, puis réessayez.'); throw e; }
  }
  async api(route, options = {}) {
    const r = await this.feedmeFetch(route,{...options,headers:{'Content-Type':'application/json',...options.headers}});
    const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Service indisponible'); return j;
  }
  async refresh() {
    if (this.loading) return;
    if (HD.Auth?.servedByHA() && (!this.ha || this.status.ha !== 'connected')) { this.status.feedme='offline';this.errors.feedme='Connectez votre session Home Assistant pour joindre les services.';this.emit();return; }
    const generation = this.generation; this.loading = true; this.emit();
    const agentRefresh=Promise.all([['agents','agents/'],['quotas','ai-usage']].map(async ([key,route])=>{
          try { const value=await this.api(route);if(generation!==this.generation)return;this.data[key]=value;delete this.errors[key];if(key==='agents')this.status.agents='connected';this.emit(); }
          catch(e) { if(generation===this.generation){this.errors[key]=e.message;if(key==='agents')this.status.agents='offline';this.emit();} }
        }));
    try {
      const statusResponse=await this.feedmeFetch('__status');const status=await statusResponse.json();if (!statusResponse.ok) throw Error(status.error || 'Service PC indisponible.');
      if (generation !== this.generation) return;
      this.suggestedHA = status.haSuggestedUrl; this.status.feedme = status.feedme ? 'connected' : 'offline';
      if (!status.feedme) this.errors.feedme = 'Le service PC est indisponible.';
      if (status.feedme) delete this.errors.feedme; this.emit();
      const endpoints = { articles: 'articles', metrics: 'system/metrics', spotify: 'spotify/now-playing', spotifyStatus: 'spotify/status', calendar: 'calendar', todos: 'todos', boards: 'boards' };
      // La veille est servie par Cockpit lui-même ; le reste dépend encore du service PC.
      const routes = Object.entries(status.feedme ? endpoints : status.rss ? { articles: 'articles', feeds: 'feeds' } : {});
      if (status.feedme && status.rss) routes.push(['feeds', 'feeds']);
      await Promise.all(routes.map(async ([key, route]) => {
        try { const value = await this.api(route); if (generation !== this.generation) return; this.data[key] = value; delete this.errors[key]; }
        catch (e) { if (generation === this.generation) this.errors[key] = e.message; }
      }));
      if (generation !== this.generation) return;
      this.metricHistory ||= {}; const sample = this.data.metrics; for (const [key,value] of Object.entries({ cpu:sample?.cpu?.usagePercent, ram:sample?.memory?.usedPercent, gpu:sample?.gpu?.loadPercent ?? sample?.gpu?.usagePercent, vram:sample?.gpu?.vramPercent })) if (Number.isFinite(value)) this.metricHistory[key]=[...(this.metricHistory[key] || []),value].slice(-60);
      const cpu = this.data.metrics?.cpu?.usagePercent;
      if (Number.isFinite(cpu)) this.history = [...this.history, cpu].slice(-30);
      this.updatedAt = Date.now();
    } catch (e) { if (generation === this.generation) {this.status.feedme='offline';this.errors.feedme = e.message || 'Le service local est indisponible.';} }
    finally {
      if (generation === this.generation) {
        await agentRefresh;
        if(generation===this.generation){this.loading=false;this.emit();}
      }
    }
  }
  disconnectHA() { for (const w of this.expected?.values() || []) clearTimeout(w.timer); this.expected = null; clearTimeout(this.lostTimer); this.lostTimer = null; this.haLost = this.haReady = false; this.generation++;this.loading=false;this.ha?.close(); this.ha = null; this.forecasts = {}; this.calendarCache={}; this.todoCache={}; this.registries = null; this.originalLayout = null; this.status.ha = 'offline'; this.status.agents='offline'; delete this.data.agents; delete this.data.quotas; }
  async connectHA(url, token) {
    let parsed; try { parsed = new URL(url); } catch { throw new Error('Adresse Home Assistant invalide.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Utilisez une adresse HTTP ou HTTPS.');
    const auth = typeof token === 'string' ? token.trim() : token;
    if (!auth || typeof auth !== 'string' && typeof auth.getToken !== 'function') throw new Error('Renseignez un jeton Home Assistant.');
    const lost = this.haLost; this.disconnectHA(); this.haLost = lost; // déjà injoignable : le bandeau ne clignote pas à chaque essai
    this.data.states = []; this.data.rooms = []; this.data.haCalendar = [];
    const conn = new HD.HAConnection(parsed.origin, auth); this.ha = conn; this.status.ha = 'connecting'; this.emit();
    // CO-147 : disconnectHA() vient d'annuler le chargement en cours (veille, agents, quotas) : le relancer sans attendre la minute suivante.
    if (!HD.Auth?.servedByHA()) this.refresh();
    conn.on('status', status => {
      if (this.ha !== conn) return; this.status.ha = status;
      // CO-163 : après 5 s de coupure, la page dit que la maison est hors ligne (app.js) : les valeurs affichées sont les dernières connues.
      if (status === 'connected') { clearTimeout(this.lostTimer); this.lostTimer = null; this.haLost = false; }
      else { this.haReady = false; this.lostTimer ||= setTimeout(() => { this.haLost = true; this.emit(); }, 5000); }
      this.emit();
    });
    conn.on('ready', async () => {
      try {
        // La dernière prévision reste affichée jusqu'à la suivante : seuls les abonnements sont tombés avec l'ancienne liaison.
        for (const slot of Object.values(this.forecasts || {})) slot.live = false;
        const [result, original, meta] = await Promise.all([conn.fetchAll(), conn.getUserData('maison_dashboard').catch(() => null), conn.getUserData('metaboard_dashboard_v1').catch(() => null)]);
        this.remoteMeta=meta; if (this.ha !== conn) return;
        this.originalLayout = original && typeof original === 'object' ? original : HD.Auth?.servedByHA() ? read('hd.layout', null) : null;
        this.data.states = this.withExpected(result.states); this.registries = result; this.haReady = true;
        // Les listes suivies (courses) le sont à nouveau : leur abonnement est tombé avec l'ancienne liaison.
        for (const [id, slot] of Object.entries(this.todoCache || {})) { slot.asked = slot.subscribed = false; this.followTodo(id, slot); }
        const devices = new Map(result.devices.map(d => [d.id, d.area_id]));
        const registry = new Map(result.entities.map(e => [e.entity_id, e]));
        this.data.rooms = result.areas.map(area => {
          const states = result.states.filter(s => { const e = registry.get(s.entity_id); return e && (e.area_id || devices.get(e.device_id)) === area.area_id; });
          const temps = states.filter(s => s.attributes.device_class === 'temperature' && Number.isFinite(Number(s.state)));
          return { name: area.name, ids: states.map(s => s.entity_id), temp: temps.length ? temps.reduce((n, s) => n + Number(s.state), 0) / temps.length : null, lights: states.filter(s => s.entity_id.startsWith('light.') && s.state === 'on').length };
        });
        const calendars = result.states.filter(s => s.entity_id.startsWith('calendar.')).slice(0, 12);
        const end = new Date(Date.now() + 7 * 86400000);
        const events = (await Promise.all(calendars.map(s => conn.fetchCalendarEvents(s.entity_id, new Date(), end).catch(() => [])))).flat();
        if (this.ha !== conn) return;
        this.data.haCalendar = events;
        delete this.errors.ha; this.emit(); if (HD.Auth?.servedByHA()) this.refresh();
      } catch (e) { if (this.ha === conn) { this.errors.ha = e.message; this.emit(); setTimeout(() => { if (this.ha === conn && this.status.ha === 'connected' && !this.haReady) conn.emit('ready'); }, 5000); } }
    });
    conn.on('state', event => {
      if (this.ha !== conn) return;
      if (this.receiveState(event.entity_id, event.new_state)) { this.syncRooms(); this.emit(); }
    });
    try { await conn.connect(); write('mb.ha.url', parsed.origin); }
    catch (e) { if (this.ha === conn) { conn.close(); this.ha = null; this.status.ha = 'offline'; this.errors.ha = e.message; this.emit(); } throw e; }
  }
  states(domain) { return (this.data.states || []).filter(s => s.entity_id.startsWith(domain + '.')); }
  forecastFor(st, type) {
    this.forecasts ||= {};
    const key = st.entity_id + ':' + type;
    if (!this.forecasts[key]?.live && this.ha) {
      const slot = this.forecasts[key] ||= { items: [], type }, conn = this.ha; slot.live = true;
      conn.subscribeForecast(st.entity_id, type, ev => { if (this.ha !== conn) return; slot.items = ev.forecast || []; this.emit(); }).catch(() => {});
    }
    return this.forecasts[key] || null;
  }
  todoFor(st) {
    this.todoCache ||= {}; const slot=this.todoCache[st.entity_id] ||= {items:[],at:0};
    if (!slot.subscribed && Date.now()-slot.at>=30000) this.followTodo(st.entity_id,slot);
    return slot;
  }
  followTodo(id, slot) {
    const conn=this.ha; slot.at=Date.now(); slot.loading=true; delete slot.error; if (!conn) return;
    const receive=items=>{slot.items=items;slot.loading=false;delete slot.error;if (this.ha===conn) this.emit();};
    conn.listTodo(id).then(receive).catch(e=>{if (!e.lost) slot.error=e.message;slot.loading=false;if (this.ha===conn) this.emit();});
    if (!slot.asked) { slot.asked=true; conn.subscribeTodo(id,receive).then(()=>{slot.subscribed=true;}).catch(()=>{}); } // Home Assistant ancien : relu toutes les 30 s
  }
  calendarFor(list, days=7) {
    this.calendarCache ||= {}; const key=list.map(s=>s.entity_id).sort().join(',')+':'+days;
    const old=this.calendarCache[key]; if (old && Date.now()-old.at<60000) return old;
    // CO-149 : un agenda en panne ne cache pas les autres, et il est compté (failed) : l'affichage ne doit jamais le prendre pour un agenda vide.
    const slot=this.calendarCache[key]={raw:old?.raw || {},at:Date.now(),loading:true,error:null,failed:old?.failed || 0,total:list.length}, conn=this.ha;
    if (!conn) { slot.loading=false; return slot; }
    const end=new Date(Date.now()+Math.max(1,Math.min(365,days))*86400000);
    Promise.allSettled(list.map(async st=>{ slot.raw[st.entity_id]=await conn.fetchCalendarEvents(st.entity_id,new Date(new Date().setHours(0,0,0,0)),end); })).then(results=>{
      slot.failed=results.filter(r=>r.status==='rejected').length;slot.loading=false;
      slot.error=!slot.failed ? null : list.length===1 ? 'Cet agenda ne répond pas. Vérifiez son intégration dans Home Assistant.' : `${slot.failed} agenda${slot.failed>1 ? 's' : ''} sur ${list.length} ne répond${slot.failed>1 ? 'ent' : ''} pas. Vérifiez l’intégration dans Home Assistant.`;
      if (this.ha===conn) this.emit();
    });
    return slot;
  }
  // CO-149 : caméra en panne pendant cinq minutes. Le direct échoue (1) → image fixe ; l'image fixe aussi (2) → « Image indisponible ».
  cameraDown(id) { const d=this.cameraFailures?.[id]; return d && Date.now()-d.at<300000 ? d.level : 0; }
  cameraFailed(id,live) {
    const level=live ? 1 : 2; if (this.cameraDown(id)>=level) return;
    (this.cameraFailures ||= {})[id]={level,at:Date.now()}; this.emit();
  }
  cameraUrl(st,live=true) {
    if (!this.ha || !st?.attributes.access_token) return '';
    return this.ha.baseUrl.replace(/\/$/,'')+'/api/camera_proxy'+(live ? '_stream/' : '/')+encodeURIComponent(st.entity_id)+'?token='+encodeURIComponent(st.attributes.access_token)+(live ? '' : '&t='+Math.floor(Date.now()/10000));
  }
  // CO-163 : une commande faite pendant une reconnexion (téléphone qui se réveille) attend la maison quelques secondes au lieu
  // de se perdre. Liaison tombée avant la réponse : elle repart une fois, si la maison ne l'a pas déjà faite. Jamais pour une
  // serrure ou un volet : rien ne doit s'ouvrir plusieurs secondes après le geste.
  async action(domain, service, id, data = {}, again = null) {
    if (!this.ha) throw new Error(this.haLost ? 'Maison injoignable : commande non envoyée.' : 'Connectez Home Assistant dans les réglages.');
    const wait = again || this.expect(service, [id].flat(), data);
    try { const ha = await this.online(); wait.sent(10000); await ha.callService(domain, service, id, data); wait.sent(); } // 10 s : le temps de voir qu'une liaison est morte (ha.js, probe)
    catch (e) {
      if (!e.lost || again || !wait.known || ['lock', 'cover'].includes(domain)) { wait.cancel(); throw e.lost ? new Error('Maison injoignable : commande non confirmée.') : e; }
      wait.hold();
      try { await this.online(); } catch (late) { wait.cancel(); throw late; }
      if (!wait.done()) await this.action(domain, service, id, data, wait);
    }
  }
  // La liaison, une fois ouverte et les états relus.
  online(delay = this.haLost ? 3000 : 8000) {
    const conn = this.ha, ready = () => this.ha === conn && this.status.ha === 'connected' && this.haReady !== false;
    if (ready()) return Promise.resolve(conn);
    conn.retryNow?.();
    return new Promise((resolve, reject) => {
      const end = (done, value) => { clearTimeout(timer); this.removeEventListener('change', check); done(value); };
      const check = () => { if (ready()) end(resolve, conn); else if (this.ha !== conn || this.status.ha === 'auth_invalid') end(reject, new Error('Connectez Home Assistant dans les réglages.')); };
      const timer = setTimeout(() => end(reject, new Error('Maison injoignable : commande non envoyée.')), delay);
      this.addEventListener('change', check);
    });
  }
  // CO-163 : un appareil qui change garde sa place ; avant, il passait en fin de liste et sa tuile sautait sous le doigt.
  putState(id, next) {
    const states = this.data.states.slice(), i = states.findIndex(s => s.entity_id === id);
    if (i < 0) { if (next) states.push(next); } else if (next) states[i] = next; else states.splice(i, 1);
    this.data.states = states;
  }
  // État réel reçu. Tant qu'une commande est en cours, une réponse qui ne la confirme pas est gardée sans être affichée (false).
  receiveState(id, next) {
    const wait = this.expected?.get(id);
    if (wait && next && !confirms(next, wait.patch)) { wait.real = next; return false; }
    if (wait) { clearTimeout(wait.timer); this.expected.delete(id); }
    this.putState(id, next); return true;
  }
  // Relecture complète (reconnexion) : ce qu'une commande attend reste affiché par-dessus, jusqu'à sa confirmation.
  withExpected(states) {
    return states.map(st => {
      const wait = this.expected?.get(st.entity_id); if (!wait) return st;
      if (confirms(st, wait.patch)) { clearTimeout(wait.timer); this.expected.delete(st.entity_id); return st; }
      wait.real = st; return applyPatch(st, wait.patch);
    });
  }
  // Affiche l'état attendu de ces appareils ; renvoie de quoi suivre la commande : envoyée (le délai de confirmation part),
  // retenue (reconnexion en cours), confirmée, ou annulée (retour à l'état réel).
  expect(service, ids, data) {
    this.expected ||= new Map(); const waits = [];
    for (const st of (this.data.states || []).filter(s => ids.includes(s.entity_id))) {
      const id = st.entity_id, levels = this.levels ||= {}; if (st.attributes.brightness != null) levels[id] = st.attributes.brightness;
      const patch = expectedPatch(st, service, data, levels[id]); if (!patch) continue;
      const old = this.expected.get(id); if (old) clearTimeout(old.timer);
      // Deux commandes de suite : la seconde complète la première (consigne puis mode), un nouvel état l'annule (allumer puis éteindre).
      const wait = { patch: patch.state == null && old ? { state: old.patch.state, attributes: { ...old.patch.attributes, ...patch.attributes } } : patch, real: old?.real || st };
      wait.back = () => { clearTimeout(wait.timer); this.expected.delete(id); this.putState(id, wait.real); this.syncRooms(); this.emit(true); };
      this.expected.set(id, wait); waits.push([id, wait]); this.putState(id, applyPatch(st, patch));
    }
    if (waits.length) { this.syncRooms(); this.emit(true); }
    const live = () => waits.filter(([id, wait]) => this.expected?.get(id) === wait);
    return {
      known: waits.length > 0, done: () => !live().length,
      sent: delay => live().forEach(([id, wait]) => { clearTimeout(wait.timer); wait.timer = setTimeout(() => { if (this.expected?.get(id) === wait) wait.back(); }, delay || holdFor(id.split('.')[0])); }),
      hold: () => live().forEach(([, wait]) => clearTimeout(wait.timer)), cancel: () => live().forEach(([, wait]) => wait.back()),
    };
  }
  syncRooms() {
    for (const room of this.data.rooms || []) {
      if (!room.ids) continue;
      const states = this.data.states.filter(s => room.ids.includes(s.entity_id));
      const temps = states.filter(s => s.attributes.device_class === 'temperature' && Number.isFinite(Number(s.state)));
      room.temp = temps.length ? temps.reduce((v, s) => v + Number(s.state), 0) / temps.length : null;
      room.lights = states.filter(s => s.entity_id.startsWith('light.') && s.state === 'on').length;
    }
  }
}
