'use strict';
// CO-126 : file « À traiter » — tout ce qui attend une action de Ggz, rassemblé par le serveur Cockpit.
// Le navigateur ne voit jamais une clé : chaque source est interrogée ici, avec les secrets du serveur
// (fichiers désignés par des variables d'environnement), et le résultat est gardé 60 s au plus.
//
// Sources :
//   projects  tâches Cockpit « À valider »                     (service Projets, toujours disponible)
//   deploy    derniers déploiements échoués / annulés          (état Deployer suivi par le service Projets)
//   cal       réservations Cal.com du jour et des 48 h         COCKPIT_CAL_API_URL, COCKPIT_CAL_API_KEY_FILE, COCKPIT_CAL_URL
//   proxmox   CT/VM arrêtés, disques > 85 %, sauvegardes > 7 j COCKPIT_PROXMOX_URL, COCKPIT_PROXMOX_TOKEN_FILE (USER@REALM!ID=SECRET),
//                                                              COCKPIT_PROXMOX_INSECURE=1 (certificat autosigné), COCKPIT_PROXMOX_IGNORE (vmid,…)
//   media     demandes Seerr en échec, téléchargements bloqués Paramètres › Médias (CO-127), sinon COCKPIT_SEERR_URL, COCKPIT_SEERR_API_KEY_FILE, COCKPIT_SEERR_WEB_URL
//   ha        alertes Home Assistant (fuite, fumée, portes…)   session Home Assistant de Cockpit (<stateDir>/ha-session.json)
const fs = require('node:fs');
const https = require('node:https');

const TTL = 60000, FORCE_GAP = 5000, TIMEOUT = 8000;
const LEVEL = { critical: 3, high: 2, action: 1, info: 0 };
const SOURCES = { projects: 'Tâches', deploy: 'Déploiements', cal: 'Réservations', proxmox: 'Serveur', media: 'Streaming', ha: 'Maison' };
const DAY = 86400000;

const line = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const iso = value => { const t = Date.parse(value); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
const origin = value => { try { const u = new URL(String(value || '').trim()); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ''; } catch { return ''; } };
const readSecret = file => { if (!file) return ''; try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };
class SourceError extends Error {}

// Sévérité puis ancienneté (le plus ancien d'abord) ; les réservations, à venir, passent par ordre de début.
function sortItems(items) {
  const key = item => Date.parse(item.at || item.since) || 0;
  return [...items].sort((a, b) => (LEVEL[b.severity] ?? 0) - (LEVEL[a.severity] ?? 0) || key(a) - key(b) || a.title.localeCompare(b.title));
}

function createInbox({ projects, media = null, stateDir = '', haSessionFile = stateDir ? require('node:path').join(stateDir, 'ha-session.json') : '', env = process.env, fetchImpl = fetch, now = () => Date.now(), ttl = TTL, onCollect = null } = {}) {
  let cache = null, pending = null, lastForced = 0;

  async function getJson(url, { headers = {}, method = 'GET', body } = {}) {
    let response;
    try { response = await fetchImpl(url, { method, headers: { Accept: 'application/json', ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(TIMEOUT), redirect: 'error' }); }
    catch (error) { throw new SourceError(error.name === 'TimeoutError' ? 'ne répond pas à temps' : 'injoignable'); }
    if (response.status === 401 || response.status === 403) throw new SourceError('accès refusé (clé invalide ?)');
    if (!response.ok) throw new SourceError('erreur ' + response.status);
    try { return await response.json(); } catch { throw new SourceError('réponse illisible'); }
  }

  // ----- Cockpit : tâches à valider et déploiements en échec ---------------------------------------------------
  function projectState() {
    if (!projects?.snapshot) throw new SourceError('service Projets indisponible');
    return projects.snapshot();
  }
  async function fromProjects() {
    const state = projectState(), byId = new Map(state.projects.map(p => [p.id, p]));
    return state.tasks.filter(t => t.status === 'review' && !t.hidden && !byId.get(t.projectId)?.archived).map(t => ({
      id: 'task:' + t.id, source: 'projects', severity: 'action',
      title: line((t.code ? t.code + ' · ' : '') + (t.title || 'Tâche sans titre')), detail: line(byId.get(t.projectId)?.name || '', 80) + ' · à valider',
      since: iso(t.movedAt || t.updatedAt || t.createdAt),
      actions: [{ kind: 'open', label: 'Ouvrir la tâche', target: { type: 'task', id: t.id } }],
    }));
  }
  async function fromDeploys() {
    const state = projectState(), service = state.capabilities?.deploy || {};
    return state.projects.filter(p => !p.archived && ['failed', 'rolled_back'].includes(p.deployState?.last?.status)).map(p => {
      const last = p.deployState.last, info = state.deployInfo?.[p.id] || {};
      const actions = [{ kind: 'open', label: 'Voir le journal', target: { type: 'project', id: p.id } }];
      // « Relancer » = le bouton Déployer du projet (même route, mêmes garde-fous) ; absent si le service ne peut pas le faire.
      if (service.configured && !info.missing && !info.active && p.deployState.registered?.status === 'ok')
        actions.push({ kind: 'run', label: 'Relancer', method: 'POST', url: '/api/projects/projects/' + encodeURIComponent(p.id) + '/deploy', confirm: `Relancer le déploiement de « ${line(p.name, 60)} » en production ?` });
      return {
        id: 'deploy:' + p.id, source: 'deploy', severity: last.status === 'failed' ? 'critical' : 'high',
        title: line(p.name, 80) + (last.status === 'failed' ? ' · déploiement échoué' : ' · retour à la version précédente'),
        detail: line(last.message || last.step || '', 160), since: iso(last.finishedAt || last.startedAt || last.createdAt), actions,
      };
    });
  }

  // ----- Cal.com : réservations d'aujourd'hui et des 48 heures à venir -----------------------------------------
  async function fromCal() {
    const api = origin(env.COCKPIT_CAL_API_URL), key = readSecret(env.COCKPIT_CAL_API_KEY_FILE), web = origin(env.COCKPIT_CAL_URL) || api;
    if (!api || !env.COCKPIT_CAL_API_KEY_FILE) return null;
    if (!key) throw new SourceError('clé Cal.com illisible');
    const start = new Date(now()); start.setHours(0, 0, 0, 0);
    const query = new URLSearchParams({ afterStart: start.toISOString(), beforeEnd: new Date(now() + 2 * DAY).toISOString(), sortStart: 'asc', take: '100' });
    const data = await getJson(api + '/v2/bookings?' + query, { headers: { Authorization: 'Bearer ' + key, 'cal-api-version': '2024-08-13' } });
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.data?.bookings) ? data.data.bookings : [];
    return list.filter(b => !['cancelled', 'rejected'].includes(String(b.status).toLowerCase()) && Date.parse(b.end || b.start) > now()).map(b => {
      const status = String(b.status).toLowerCase(), who = line(b.attendees?.[0]?.name || '', 60), uid = line(b.uid, 80);
      return {
        id: 'cal:' + (uid || b.id), source: 'cal', severity: status === 'pending' || status === 'unconfirmed' ? 'high' : 'info',
        title: line([who, b.title || b.eventType?.slug].filter(Boolean).join(' · '), 160) || 'Réservation',
        detail: status === 'pending' || status === 'unconfirmed' ? 'À confirmer' : 'Confirmée',
        at: iso(b.start), since: iso(b.createdAt || b.start),
        actions: [{ kind: 'open', label: 'Ouvrir la réservation', target: { type: 'url', url: web + '/booking/' + encodeURIComponent(uid || b.id) } }],
      };
    });
  }

  // ----- Proxmox : invités arrêtés, disques pleins, sauvegardes trop anciennes --------------------------------
  function pve(base, token, insecure, route) {
    // Certificat autosigné de Proxmox : vérification désactivable explicitement (COCKPIT_PROXMOX_INSECURE=1), pour ce seul hôte.
    if (!insecure || !base.startsWith('https:')) return getJson(base + '/api2/json' + route, { headers: { Authorization: 'PVEAPIToken=' + token } }).then(j => j?.data);
    return new Promise((resolve, reject) => {
      const req = https.get(base + '/api2/json' + route, { headers: { Authorization: 'PVEAPIToken=' + token, Accept: 'application/json' }, rejectUnauthorized: false, timeout: TIMEOUT }, res => {
        const chunks = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > 4 * 1024 * 1024) req.destroy(); else chunks.push(c); });
        res.on('end', () => {
          if (res.statusCode === 401 || res.statusCode === 403) return reject(new SourceError('accès refusé (jeton invalide ?)'));
          if (res.statusCode !== 200) return reject(new SourceError('erreur ' + res.statusCode));
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).data); } catch { reject(new SourceError('réponse illisible')); }
        });
      });
      req.on('timeout', () => req.destroy(new SourceError('ne répond pas à temps')));
      req.on('error', error => reject(error instanceof SourceError ? error : new SourceError('injoignable')));
    });
  }
  async function fromProxmox() {
    // CO-128 : mêmes réglages que la tuile serveur (Paramètres › Serveur Proxmox, sinon variables d'environnement).
    const cfg = require('./proxmox.cjs').resolveProxmoxConfig({ stateDir, env });
    if (cfg.source === 'none') return null;
    const base = cfg.base, token = cfg.token;
    if (!base) throw new SourceError('adresse Proxmox invalide');
    if (!token || !/^[^\s=]+![^\s=]+=[\w-]+$/.test(token)) throw new SourceError('jeton Proxmox illisible (format USER@REALM!ID=SECRET)');
    const insecure = cfg.insecure, ignore = new Set(cfg.ignore), warnAt = cfg.storageWarn / 100, critAt = cfg.storageCrit / 100, backupDays = cfg.backupDays;
    const resources = await pve(base, token, insecure, '/cluster/resources');
    const all = Array.isArray(resources) ? resources : [];
    // CO-149 : un jeton sans droit reçoit la liste des nœuds nue, sans invité ni stockage. C'est une panne de la source, pas « rien à signaler ».
    if (all.some(r => r.type === 'node' && r.status === 'online' && r.maxmem == null) && !all.some(r => ['lxc', 'qemu', 'storage'].includes(r.type))) throw new SourceError('jeton sans droit de lecture (rôle PVEAuditor)');
    const guests = all.filter(r => ['lxc', 'qemu'].includes(r.type) && !r.template && !ignore.has(String(r.vmid)));
    const kind = g => g.type === 'lxc' ? 'CT' : 'VM', label = g => `${kind(g)} ${g.vmid}${g.name ? ' · ' + line(g.name, 60) : ''}`;
    const link = id => ({ type: 'widget', widget: 'server', url: base + '/#v1:0:=' + encodeURIComponent(id) });
    const open = id => [{ kind: 'open', label: 'Voir le serveur', target: link(id) }];
    const items = [];
    for (const g of guests) if (g.status === 'stopped') items.push({ id: 'pve:stopped:' + g.id, source: 'proxmox', severity: 'high', title: label(g) + ' · arrêté', detail: 'Nœud ' + line(g.node, 40), since: '', actions: open(g.id) });
    const full = r => Number(r.maxdisk) > 0 && Number(r.disk) / Number(r.maxdisk) > warnAt;
    const pct = r => Math.round(Number(r.disk) / Number(r.maxdisk) * 100) + ' %';
    const seen = new Set();
    for (const s of all.filter(r => r.type === 'storage' && r.status === 'available' && full(r))) {
      if (s.shared && seen.has(s.storage)) continue; seen.add(s.storage);
      items.push({ id: 'pve:disk:' + s.id, source: 'proxmox', severity: Number(s.disk) / Number(s.maxdisk) > critAt ? 'critical' : 'high', title: 'Stockage ' + line(s.storage, 60) + ' · ' + pct(s), detail: 'Nœud ' + line(s.node, 40), since: '', actions: open(s.id) });
    }
    for (const g of guests.filter(g => g.type === 'lxc' && full(g))) items.push({ id: 'pve:disk:' + g.id, source: 'proxmox', severity: Number(g.disk) / Number(g.maxdisk) > critAt ? 'critical' : 'high', title: label(g) + ' · disque ' + pct(g), detail: 'Nœud ' + line(g.node, 40), since: '', actions: open(g.id) });
    // Sauvegardes : dernière archive vzdump de chaque invité, sur tous les stockages qui en contiennent.
    const stores = all.filter(r => r.type === 'storage' && r.status === 'available' && String(r.content || '').split(',').includes('backup'));
    if (stores.length) {
      const latest = new Map(), done = new Set();
      for (const s of stores) {
        if (s.shared && done.has(s.storage)) continue; done.add(s.storage);
        const content = await pve(base, token, insecure, `/nodes/${encodeURIComponent(s.node)}/storage/${encodeURIComponent(s.storage)}/content?content=backup`).catch(() => []);
        for (const b of Array.isArray(content) ? content : []) { const t = Number(b.ctime) * 1000; if (b.vmid && t > (latest.get(String(b.vmid)) || 0)) latest.set(String(b.vmid), t); }
      }
      for (const g of guests) {
        const last = latest.get(String(g.vmid)) || 0;
        if (now() - last > backupDays * DAY) items.push({ id: 'pve:backup:' + g.id, source: 'proxmox', severity: 'high', title: label(g) + ' · sauvegarde ' + (last ? '> ' + backupDays + ' jours' : 'absente'), detail: last ? 'Dernière : ' + new Date(last).toLocaleDateString('fr-FR') : 'Aucune archive trouvée', since: last ? new Date(last).toISOString() : '', actions: open(g.id) });
      }
    }
    return items;
  }

  // ----- Seerr : demandes en échec, téléchargements bloqués ----------------------------------------------------
  // CO-127 : Paramètres › Médias s'ils existent, sinon web.env (lien « Voir la demande » : adresse publique si renseignée).
  const seerrConfig = () => media ? media.resolve('seerr') : require('./media-settings.cjs').fromEnv(env, 'seerr');
  const BLOCKED = ['warning', 'failed', 'stalled', 'downloadclientunavailable'];
  async function fromSeerr() {
    const { url: base, key, web } = seerrConfig(); if (!base && !key) return null;
    if (!base) throw new SourceError('adresse Seerr manquante (Paramètres › Médias)');
    if (!key) throw new SourceError('clé Seerr manquante ou illisible');
    const headers = { 'X-Api-Key': key };
    const [failed, processing] = await Promise.all(['failed', 'processing'].map(filter => getJson(`${base}/api/v1/request?take=50&skip=0&sort=modified&filter=${filter}`, { headers })));
    const titles = new Map();
    const titleOf = async media => {
      const k = media.mediaType + ':' + media.tmdbId;
      if (!titles.has(k)) titles.set(k, getJson(`${base}/api/v1/${media.mediaType === 'tv' ? 'tv' : 'movie'}/${Number(media.tmdbId)}`, { headers }).then(d => line(d?.title || d?.name || '', 120)).catch(() => ''));
      return titles.get(k);
    };
    const links = (media, title) => [
      ...(web && media.tmdbId ? [{ kind: 'open', label: 'Voir la demande', target: { type: 'url', url: `${web}/${media.mediaType === 'tv' ? 'tv' : 'movie'}/${Number(media.tmdbId)}` } }] : []),
      ...(title ? [{ kind: 'open', label: 'Streaming', target: { type: 'streaming', query: title } }] : []),
    ];
    const items = [];
    for (const r of (failed?.results || []).slice(0, 20)) {
      const media = r.media || {}, title = await titleOf(media) || `${media.mediaType === 'tv' ? 'Série' : 'Film'} ${media.tmdbId || r.id}`;
      items.push({ id: 'seerr:failed:' + r.id, source: 'media', severity: 'high', title: title + ' · demande en échec', detail: line(r.requestedBy?.displayName || '', 60), since: iso(r.updatedAt || r.createdAt),
        actions: [{ kind: 'run', label: 'Relancer', method: 'POST', url: '/api/inbox/seerr/' + Number(r.id) + '/retry' }, ...links(media, title)] });
    }
    for (const r of processing?.results || []) {
      const media = r.media || {}, stuck = [...(media.downloadStatus || []), ...(media.downloadStatus4k || [])].filter(d => BLOCKED.includes(String(d.status || '').toLowerCase()));
      if (!stuck.length) continue;
      const title = line(stuck[0].title, 120) || await titleOf(media) || 'Téléchargement';
      items.push({ id: 'seerr:stuck:' + r.id, source: 'media', severity: 'action', title: title + ' · téléchargement bloqué', detail: 'État : ' + line(stuck[0].status, 40), since: iso(r.updatedAt || r.createdAt), actions: links(media, title) });
    }
    return items;
  }
  async function retrySeerr(id) {
    const { url: base, key } = seerrConfig();
    if (!base || !key) throw new SourceError('non configuré sur ce serveur.');
    await getJson(`${base}/api/v1/request/${Number(id)}/retry`, { method: 'POST', headers: { 'X-Api-Key': key }, body: {} });
  }

  // ----- Home Assistant : alertes (fuite, fumée, gaz, portes restées ouvertes…) -------------------------------
  const HA_ALERTS = {
    moisture: ['critical', 'Fuite d’eau détectée'], smoke: ['critical', 'Fumée détectée'], gas: ['critical', 'Gaz détecté'], carbon_monoxide: ['critical', 'Monoxyde de carbone'],
    safety: ['critical', 'Alerte de sécurité'], tamper: ['high', 'Sabotage détecté'], heat: ['high', 'Chaleur anormale'], cold: ['high', 'Froid anormal'],
    door: ['action', 'Porte ouverte'], garage_door: ['action', 'Porte de garage ouverte'], window: ['action', 'Fenêtre ouverte'], opening: ['action', 'Ouvert'],
    battery: ['action', 'Batterie faible'], problem: ['info', 'Problème signalé'],
  };
  const OPEN_FOR = 10 * 60000; // une porte n'est « à traiter » qu'au bout de dix minutes
  async function fromHomeAssistant() {
    let session;
    try { session = JSON.parse(fs.readFileSync(haSessionFile, 'utf8')); } catch { return null; }
    const base = origin(session?.url);
    if (!base || !session.token) return null;
    const states = await getJson(base + '/api/states', { headers: { Authorization: 'Bearer ' + session.token } });
    const items = [];
    for (const s of Array.isArray(states) ? states : []) {
      const domain = String(s.entity_id).split('.')[0], name = line(s.attributes?.friendly_name || s.entity_id, 100);
      let rule = null;
      if (domain === 'binary_sensor' && s.state === 'on') rule = HA_ALERTS[s.attributes?.device_class];
      else if (domain === 'alert' && s.state === 'on') rule = ['high', 'Alerte active'];
      if (!rule) continue;
      // CO-149 : info trafic (intégration Île-de-France Mobilités) : déjà dans « Départs RER », et rien à faire.
      if (s.attributes?.device_class === 'problem' && 'effect' in s.attributes && 'severity' in s.attributes) continue;
      if (rule[0] === 'action' && ['door', 'garage_door', 'window', 'opening'].includes(s.attributes?.device_class) && now() - Date.parse(s.last_changed) < OPEN_FOR) continue;
      items.push({ id: 'ha:' + s.entity_id, source: 'ha', severity: rule[0], title: name, detail: rule[1], since: iso(s.last_changed),
        actions: [{ kind: 'open', label: 'Voir l’appareil', target: { type: 'room', entity: line(s.entity_id, 255), url: base + '/history?entity_id=' + encodeURIComponent(s.entity_id) } }] });
    }
    return items;
  }

  const READERS = { projects: fromProjects, deploy: fromDeploys, cal: fromCal, proxmox: fromProxmox, media: fromSeerr, ha: fromHomeAssistant };
  async function collect() {
    const results = await Promise.all(Object.entries(READERS).map(async ([id, read]) => {
      try {
        const items = await read();
        return items === null ? { id, label: SOURCES[id], configured: false, ok: false, items: [] } : { id, label: SOURCES[id], configured: true, ok: true, items };
      } catch (error) { return { id, label: SOURCES[id], configured: true, ok: false, error: error instanceof SourceError ? error.message : 'erreur inattendue', items: [] }; }
    }));
    const items = sortItems(results.flatMap(r => r.items.map(item => ({ ...item, sourceLabel: SOURCES[item.source] }))));
    return { generatedAt: new Date(now()).toISOString(), items, sources: results.map(({ items: list, ...r }) => ({ ...r, count: list.length })) };
  }
  async function snapshot({ force = false } = {}) {
    const t = now();
    if (force && t - lastForced >= FORCE_GAP) { lastForced = t; cache = null; }
    if (cache && t - cache.at < ttl) return cache.value;
    if (!pending) pending = collect().then(value => { cache = { at: now(), value }; try { onCollect?.(value); } catch {} return value; }).finally(() => { pending = null; });
    return pending;
  }
  const invalidate = () => { cache = null; };

  async function handle(req, res, url, json) {
    if (url.pathname === '/api/inbox' && req.method === 'GET') return json(res, 200, await snapshot({ force: url.searchParams.get('refresh') === '1' }));
    const retry = url.pathname.match(/^\/api\/inbox\/seerr\/(\d{1,9})\/retry$/);
    if (retry && req.method === 'POST') {
      try { await retrySeerr(retry[1]); } catch (error) { return json(res, 502, { error: error instanceof SourceError ? 'Seerr : ' + error.message : 'Relance impossible.' }); }
      invalidate(); return json(res, 200, { ok: true, message: 'Demande relancée dans Seerr.' });
    }
    return json(res, 405, { error: 'Opération indisponible.' });
  }
  return { handle, snapshot, invalidate };
}

const handles = pathname => pathname === '/api/inbox' || pathname.startsWith('/api/inbox/');
module.exports = { createInbox, handles, sortItems, SOURCES };
