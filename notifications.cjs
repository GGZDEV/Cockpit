'use strict';
// CO-135 : centre de notifications de Cockpit — ce qui vient de se passer, raconté par le serveur, sans IA ni jeton.
// « À traiter » (inbox.cjs) garde son rôle : ce qui attend une action. Ici, un journal daté, borné et persistant :
//   tasks    changement de colonne d'une tâche (à valider, bloquée, terminée, déployée) et fin d'exécution d'un agent
//   deploy   déploiement réussi, échoué ou revenu en arrière (état Deployer suivi par le service Projets)
//   proxmox · media · ha · cal  alertes de la file « À traiter » au moment où elles apparaissent (un état sain qui
//            devient à signaler), une seule fois tant qu'elles restent présentes.
// Tout est déduit par comparaison avec l'état précédent (gardé dans le fichier, donc un redémarrage ne répète rien) :
// au tout premier passage, l'état existant est appris sans rien notifier.
// Fichier : <stateDir>/notifications.json (réglages, journal, état de référence), écrit d'un bloc (fichier temporaire + renommage).
const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 200, MAX_AGE = 30 * 86400000;
const SOURCES = { tasks: 'Tâches', deploy: 'Déploiements', proxmox: 'Serveur', media: 'Streaming', ha: 'Maison', cal: 'Réservations' };
const SEVERITIES = { critical: 'Urgent', warning: 'Attention', success: 'Réussi', info: 'Info' };
const EXTERNAL = ['proxmox', 'media', 'ha', 'cal']; // sources reprises de « À traiter »
const TASK_STATUS = { review: ['info', 'à valider'], blocked: ['warning', 'bloquée'], done: ['success', 'terminée'], deployed: ['success', 'déployée'] };
const FINAL_DEPLOY = { succeeded: ['success', 'déploiement réussi'], failed: ['critical', 'déploiement échoué'], rolled_back: ['warning', 'déploiement annulé (retour à la version précédente)'], cancelled: ['warning', 'déploiement annulé'] };
const FROM_INBOX = { critical: 'critical', high: 'warning', action: 'warning', info: 'info' };
const LINKS = ['task', 'project', 'widget', 'room', 'streaming', 'url'];

const line = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const time = value => { const t = Date.parse(value); return Number.isFinite(t) ? t : 0; };
const defaults = () => ({ families: Object.fromEntries(Object.keys(SOURCES).map(k => [k, true])), system: ['critical', 'warning'], desktop: false });

function cleanSettings(input = {}, base = defaults()) {
  const out = { families: { ...base.families }, system: [...base.system], desktop: !!base.desktop };
  if (input.families && typeof input.families === 'object') for (const k of Object.keys(SOURCES)) if (k in input.families) out.families[k] = !!input.families[k];
  if (Array.isArray(input.system)) out.system = Object.keys(SEVERITIES).filter(s => input.system.includes(s));
  if ('desktop' in input) out.desktop = !!input.desktop;
  return out;
}
function cleanLink(link) {
  if (!link || !LINKS.includes(link.type)) return null;
  const out = { type: link.type };
  for (const k of ['id', 'query']) if (link[k]) out[k] = line(link[k], 255);
  if (link.url) { try { const u = new URL(String(link.url)); if (/^https?:$/.test(u.protocol)) out.url = u.href.slice(0, 2000); } catch {} }
  return out;
}
// Filtres de lecture : listes séparées par des virgules (source=tasks,deploy · severity=critical) et unread=1.
function filterItems(items, { source, severity, unread } = {}) {
  const list = value => (Array.isArray(value) ? value : String(value || '').split(',')).map(s => s.trim()).filter(Boolean);
  const sources = list(source), severities = list(severity);
  return items.filter(i => (!sources.length || sources.includes(i.source)) && (!severities.length || severities.includes(i.severity)) && (!unread || !i.read));
}
const tokens = n => Number(n) > 0 ? Number(n).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' jetons' : '';

function createNotifications({ stateDir = '', projects = () => null, inbox = () => null, now = () => Date.now(), limit = LIMIT, maxAge = MAX_AGE, log = () => {} } = {}) {
  const file = stateDir ? path.join(stateDir, 'notifications.json') : '';
  let store = { version: 1, settings: defaults(), items: [], baseline: { seeded: false, tasks: {}, runsAt: '', deploys: {}, alerts: {} } };
  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && Array.isArray(saved.items)) store = { version: 1, settings: cleanSettings(saved.settings || {}), items: saved.items.filter(i => i && typeof i.id === 'string'), baseline: { ...store.baseline, ...(saved.baseline || {}) } };
    } catch (error) { if (error.code !== 'ENOENT') { log('Notifications : fichier illisible, une copie est conservée.'); try { fs.copyFileSync(file, file + '.' + now() + '.bak'); } catch {} } }
  }
  const listeners = new Set();
  // Journal d'avant CO-149 : regroupé une fois.
  if (!store.baseline.grouped) { for (const id of new Set(store.items.filter(i => i.source === 'tasks' && i.link?.type === 'task').map(i => i.link.id))) settleTask(id);
    const told = store.items.filter(i => /^task:.*:deployed:/.test(i.id)).map(i => time(i.at));
    for (const i of store.items) if (/^deploy:.*:succeeded$/.test(i.id) && told.some(at => Math.abs(at - time(i.at)) < 60000)) i.read = true;
    store.baseline.grouped = true; }
  let saveTimer = null, observeTimer = null, inboxTimer = null, unsubscribe = null;

  function save() {
    clearTimeout(saveTimer); saveTimer = null;
    if (!file) return;
    try {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const temp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(temp, JSON.stringify(store), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch (error) { log('Notifications : enregistrement impossible (' + error.message + ').'); }
  }
  const saveSoon = () => { saveTimer ||= setTimeout(save, 300); saveTimer.unref?.(); };

  // Purge : plus vieilles que maxAge, puis les plus anciennes au-delà de la limite (lues ou non).
  function prune() {
    const floor = now() - maxAge;
    store.items = store.items.filter(i => time(i.at) >= floor).sort((a, b) => time(b.at) - time(a.at) || (a.id < b.id ? -1 : 1)).slice(0, limit);
  }
  // CO-149 : une seule non lue par tâche. La plus récente raconte l'état actuel ; les précédentes restent dans le journal, lues.
  function settleTask(id) {
    const list = store.items.filter(i => i.source === 'tasks' && i.link?.type === 'task' && i.link.id === id).sort((a, b) => time(b.at) - time(a.at));
    for (const i of list.slice(1)) i.read = true;
  }
  // « Déploiement réussi » répète « tâche déployée » : une seule des deux reste non lue.
  function settleDeploys(tasks) {
    for (const t of tasks) {
      const told = t.deployCheck && t.status === 'deployed' && store.items.some(i => i.id.startsWith(`task:${t.id}:deployed:`));
      const item = told && store.items.find(i => i.id === `deploy:${t.projectId}:${t.deployCheck}:succeeded`);
      if (item && !item.settled) { item.read = item.settled = true; saveSoon(); } // une seule fois : la remettre « non lue » reste possible
    }
  }
  // Ajout idempotent : un identifiant déjà connu ne crée rien (l'événement peut être revu sans doublon).
  function add(input) {
    const source = SOURCES[input.source] ? input.source : '';
    if (!source || !input.id || !store.settings.families[source]) return null;
    const id = line(input.id, 300);
    if (store.items.some(i => i.id === id)) return null;
    const item = { id, at: new Date(time(input.at) || now()).toISOString(), severity: SEVERITIES[input.severity] ? input.severity : 'info', source,
      title: line(input.title, 160) || SOURCES[source], detail: line(input.detail, 400), link: cleanLink(input.link), read: false };
    store.items.push(item); if (source === 'tasks' && item.link?.type === 'task') settleTask(item.link.id);
    prune();
    if (!store.items.includes(item)) return null; // plus ancien que tout l'historique gardé
    saveSoon(); for (const fn of listeners) { try { fn(item); } catch {} }
    return item;
  }

  // ----- Projets : colonnes, fins d'exécution, déploiements -------------------------------------------------------
  function observeProjects(state = projects()?.snapshot?.()) {
    if (!state || !Array.isArray(state.tasks)) return [];
    const b = store.baseline, seeded = b.seeded, created = [];
    const byId = new Map((state.projects || []).map(p => [p.id, p]));
    const label = t => line((t.code ? t.code + ' · ' : '') + (t.title || 'Tâche sans titre'), 160);
    const watermark = time(b.runsAt);
    let latestRun = watermark;
    const tasks = {};
    for (const t of state.tasks) {
      if (!t?.id || t.hidden) continue;
      const project = byId.get(t.projectId);
      tasks[t.id] = t.status;
      if (project?.archived) continue;
      const where = line(project?.name || '', 80), link = { type: 'task', id: t.id };
      let ended = false;
      for (const r of Array.isArray(t.runs) ? t.runs : []) {
        const at = time(r.endedAt);
        if (!at || ['pending', 'started'].includes(r.status)) continue;
        if (at > latestRun) latestRun = at;
        if (!seeded || at <= watermark || r.rewound) continue;
        const outcome = r.status === 'succeeded' ? (r.outcome === 'question' ? ['warning', 'bloquée : l’agent attend une réponse'] : ['success', 'réussie'])
          : r.status === 'interrupted' ? ['warning', 'interrompue'] : ['critical', 'en échec'];
        const after = t.status === 'review' ? 'Tâche à valider' : t.status === 'blocked' ? 'Tâche bloquée' : '';
        const used = tokens(r.metrics?.totalTokens ?? ((r.metrics?.input || 0) + (r.metrics?.output || 0) + (r.metrics?.cacheRead || 0) + (r.metrics?.cacheWrite || 0)));
        const item = add({ id: 'run:' + r.id, at: r.endedAt, source: 'tasks', severity: outcome[0], title: label(t) + ' · exécution ' + outcome[1],
          detail: [where, after, used, r.status !== 'succeeded' ? line(r.error, 200) : ''].filter(Boolean).join(' · '), link });
        if (item) { created.push(item); ended = true; }
      }
      const before = b.tasks?.[t.id];
      if (!seeded || before === undefined || before === t.status || !TASK_STATUS[t.status]) continue;
      // Une fin d'exécution vue au même passage raconte déjà « à valider » ou « bloquée ».
      if (ended && ['review', 'blocked'].includes(t.status)) continue;
      const [severity, word] = TASK_STATUS[t.status];
      const why = t.status === 'blocked' ? line(t.blocked?.message || t.question || '', 200) : '';
      const item = add({ id: `task:${t.id}:${t.status}:${t.movedAt || t.updatedAt || now()}`, at: t.movedAt || t.updatedAt, source: 'tasks', severity, title: label(t) + ' · ' + word, detail: [where, why].filter(Boolean).join(' · '), link });
      if (item) created.push(item);
    }
    const deploys = { ...(b.deploys || {}) };
    for (const p of state.projects || []) {
      const last = p.deployState?.last;
      if (!last || !FINAL_DEPLOY[last.status]) continue;
      const key = (last.id || last.finishedAt || last.createdAt || '') + ':' + last.status;
      if (deploys[p.id] === key) continue;
      deploys[p.id] = key;
      if (!seeded || p.archived) continue;
      const [severity, word] = FINAL_DEPLOY[last.status];
      const item = add({ id: 'deploy:' + p.id + ':' + key, at: last.finishedAt || last.startedAt || last.createdAt, source: 'deploy', severity, title: line(p.name, 80) + ' · ' + word,
        detail: [last.commit ? 'version ' + String(last.commit).slice(0, 7) : '', last.status !== 'succeeded' ? line(last.message || last.step || '', 200) : ''].filter(Boolean).join(' · '), link: { type: 'project', id: p.id } });
      if (item) created.push(item);
    }
    settleDeploys(state.tasks);
    for (const id of Object.keys(deploys)) if (!byId.has(id)) delete deploys[id];
    const changed = !seeded || JSON.stringify(tasks) !== JSON.stringify(b.tasks) || JSON.stringify(deploys) !== JSON.stringify(b.deploys) || latestRun !== watermark;
    store.baseline = { ...b, seeded: true, tasks, deploys, runsAt: latestRun ? new Date(latestRun).toISOString() : b.runsAt || new Date(now()).toISOString() };
    if (changed) saveSoon();
    return created;
  }

  // ----- Sources de « À traiter » : une alerte apparaît → une notification ; tant qu'elle reste, rien de plus -------
  function observeInbox(data) {
    if (!data || !Array.isArray(data.sources)) return [];
    const alerts = { ...(store.baseline.alerts || {}) }, created = [];
    for (const s of data.sources) {
      if (!EXTERNAL.includes(s.id)) continue;
      if (!s.configured) { delete alerts[s.id]; continue; }
      if (!s.ok) continue; // source en panne : rien n'est considéré comme réglé
      const items = (data.items || []).filter(i => i.source === s.id), before = alerts[s.id];
      alerts[s.id] = items.map(i => String(i.id));
      if (!Array.isArray(before)) continue; // première lecture : on apprend l'état sans notifier
      for (const i of items) {
        if (before.includes(String(i.id))) continue;
        const target = (i.actions || []).find(a => a.kind === 'open')?.target;
        const link = target ? { type: target.type === 'widget' ? 'widget' : target.type, id: target.id || target.widget || target.entity, url: target.url, query: target.query } : null;
        const item = add({ id: 'alert:' + i.id + ':' + new Date(now()).toISOString(), source: s.id, severity: FROM_INBOX[i.severity] || 'info',
          title: s.id === 'cal' ? 'Nouvelle réservation · ' + line(i.title, 140) : i.title, detail: i.detail, link });
        if (item) created.push(item);
      }
    }
    if (JSON.stringify(alerts) !== JSON.stringify(store.baseline.alerts || {})) { store.baseline = { ...store.baseline, alerts }; saveSoon(); }
    return created;
  }

  // ----- Lecture et gestes ------------------------------------------------------------------------------------
  const unreadCount = () => store.items.filter(i => !i.read).length;
  function list(filters = {}) {
    prune();
    const items = filterItems(store.items, filters);
    const counts = Object.fromEntries(Object.keys(SOURCES).map(k => [k, store.items.filter(i => i.source === k && !i.read).length]));
    return { generatedAt: new Date(now()).toISOString(), unread: unreadCount(), total: store.items.length, items, counts, sources: SOURCES, severities: SEVERITIES, settings: store.settings, limit };
  }
  function setRead(id, read = true) {
    const item = store.items.find(i => i.id === id);
    if (!item) return null;
    if (item.read !== !!read) { item.read = !!read; saveSoon(); }
    return item;
  }
  function readAll(filters = {}) {
    let n = 0;
    for (const i of filterItems(store.items, { ...filters, unread: true })) { i.read = true; n++; }
    if (n) saveSoon();
    return n;
  }
  function remove(id) {
    const before = store.items.length;
    store.items = store.items.filter(i => i.id !== id);
    if (store.items.length !== before) { saveSoon(); return true; }
    return false;
  }
  function clear({ readOnly = false } = {}) {
    const before = store.items.length;
    store.items = readOnly ? store.items.filter(i => !i.read) : [];
    if (store.items.length !== before) saveSoon();
    return before - store.items.length;
  }
  function updateSettings(input) { store.settings = cleanSettings(input || {}, store.settings); save(); return store.settings; }
  // Notifications système (application Windows) : les non lues des sévérités choisies, les plus récentes d'abord.
  const desktop = () => ({ enabled: !!store.settings.desktop, severities: store.settings.system, unread: unreadCount(),
    items: store.settings.desktop ? store.items.filter(i => !i.read && store.settings.system.includes(i.severity)).slice(0, 20) : [] });

  // Observation : à chaque enregistrement du service Projets (s'il le signale), et toutes les 15 s par sécurité ;
  // les sources de « À traiter » toutes les 5 minutes (leur propre cache de 60 s s'applique).
  function tick() { try { observeProjects(); } catch (error) { log('Notifications : ' + error.message); } }
  async function tickInbox() {
    if (!EXTERNAL.some(k => store.settings.families[k])) return;
    try { const service = inbox(); if (service) observeInbox(await service.snapshot()); } catch (error) { log('Notifications : ' + error.message); }
  }
  function start({ every = 15000, inboxEvery = 300000 } = {}) {
    if (observeTimer) return;
    const service = projects();
    if (service?.subscribe) unsubscribe = service.subscribe(() => { clearTimeout(start.soon); start.soon = setTimeout(tick, 400); start.soon.unref?.(); });
    tick();
    observeTimer = setInterval(tick, every); observeTimer.unref?.();
    setTimeout(tickInbox, 20000).unref?.();
    inboxTimer = setInterval(tickInbox, inboxEvery); inboxTimer.unref?.();
  }
  function close() { clearInterval(observeTimer); clearInterval(inboxTimer); clearTimeout(start.soon); observeTimer = inboxTimer = null; unsubscribe?.(); if (saveTimer) save(); }

  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw Object.assign(new Error('Requête trop longue.'), { status: 413 }); chunks.push(chunk); }
    if (!size) return {};
    try { const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); return body && typeof body === 'object' ? body : {}; }
    catch { throw Object.assign(new Error('Requête invalide.'), { status: 400 }); }
  }
  async function handle(req, res, url, json) {
    try {
      const p = url.pathname, q = Object.fromEntries(url.searchParams);
      if (p === '/api/notifications' && req.method === 'GET') { tick(); return json(res, 200, list({ source: q.source, severity: q.severity, unread: q.unread === '1' })); }
      if (p === '/api/notifications/summary' && req.method === 'GET') { tick(); return json(res, 200, { unread: unreadCount(), latest: store.items[0]?.at || '' }); }
      if (p === '/api/notifications/desktop' && req.method === 'GET') { tick(); return json(res, 200, desktop()); }
      if (p === '/api/notifications/settings') {
        if (req.method === 'GET') return json(res, 200, { settings: store.settings, sources: SOURCES, severities: SEVERITIES });
        if (req.method === 'PUT') return json(res, 200, { settings: updateSettings(await readBody(req)) });
      }
      if (p === '/api/notifications/read-all' && req.method === 'POST') { const body = await readBody(req); return json(res, 200, { marked: readAll({ source: body.source, severity: body.severity }), unread: unreadCount() }); }
      if (p === '/api/notifications' && req.method === 'DELETE') return json(res, 200, { removed: clear({ readOnly: q.read === '1' }), unread: unreadCount() });
      const one = p.match(/^\/api\/notifications\/item\/([^/]{1,600})(\/read)?$/);
      if (one) {
        let id; try { id = decodeURIComponent(one[1]); } catch { return json(res, 400, { error: 'Identifiant invalide.' }); }
        if (one[2] && req.method === 'POST') { const body = await readBody(req); const item = setRead(id, body.read !== false); return item ? json(res, 200, { item, unread: unreadCount() }) : json(res, 404, { error: 'Notification introuvable.' }); }
        if (!one[2] && req.method === 'DELETE') return remove(id) ? json(res, 200, { ok: true, unread: unreadCount() }) : json(res, 404, { error: 'Notification introuvable.' });
      }
      return json(res, 405, { error: 'Opération indisponible.' });
    } catch (error) { return json(res, error.status || 500, { error: error.status ? error.message : 'Notifications indisponibles.' }); }
  }

  return { handle, add, list, setRead, readAll, remove, clear, observeProjects, observeInbox, updateSettings, settings: () => store.settings, desktop, start, close, tick, tickInbox, flush: save,
    onAdd: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
}

const handles = pathname => pathname === '/api/notifications' || pathname.startsWith('/api/notifications/');
module.exports = { createNotifications, handles, filterItems, cleanSettings, SOURCES, SEVERITIES, LIMIT };
