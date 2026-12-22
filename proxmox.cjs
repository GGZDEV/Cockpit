'use strict';
// CO-128 : module « Serveur Proxmox » (tuile du bureau) — données directes de l'API Proxmox, en lecture seule.
// Le navigateur ne voit jamais le jeton : le serveur Cockpit interroge l'API avec un jeton PVEAuditor et ne renvoie
// que des valeurs calculées (GET /api/proxmox).
//
// Réglages : Paramètres › Serveur Proxmox (GET/PUT/DELETE /api/proxmox/settings), gardés dans <stateDir>/proxmox.json
// (mode 600, secret jamais renvoyé). Sans réglages enregistrés, les variables d'environnement servent encore :
//   COCKPIT_PROXMOX_URL         https://192.168.1.253:8006
//   COCKPIT_PROXMOX_TOKEN_FILE  fichier contenant USER@REALM!ID=SECRET (rôle PVEAuditor suffit, lecture seule)
//   COCKPIT_PROXMOX_INSECURE=1  certificat autosigné de Proxmox accepté, pour ce seul hôte
//   COCKPIT_PROXMOX_IGNORE      vmid sans alerte de sauvegarde (101,102)
//
// Rafraîchissement : instantané gardé 30 s (TTL) ; SMART, mises à jour et contenu des stockages de sauvegarde,
// plus coûteux pour l'hôte, gardés 10 min. « Actualiser » vide l'instantané au plus toutes les 10 s.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const TTL = 30000, SLOW_TTL = 10 * 60000, FORCE_GAP = 10000, TIMEOUT = 8000, DAY = 86400000;
const STORAGE_WARN = 85, STORAGE_CRIT = 95, BACKUP_DAYS = 7;
const STORAGE_TYPES = { dir: 'Répertoire', zfspool: 'ZFS', zfs: 'ZFS over iSCSI', lvm: 'LVM', lvmthin: 'LVM-thin', nfs: 'NFS', cifs: 'SMB/CIFS', pbs: 'Proxmox Backup', rbd: 'Ceph RBD', cephfs: 'CephFS', btrfs: 'Btrfs', iscsi: 'iSCSI', glusterfs: 'GlusterFS', esxi: 'ESXi' };

const line = (value, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const origin = value => { try { const u = new URL(String(value || '').trim()); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ''; } catch { return ''; } };
const path = require('node:path');
const readSecret = file => { if (!file) return ''; try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };
const n = value => { const v = Number(value); return Number.isFinite(v) ? v : null; };
const pct = (used, total) => { const u = n(used), t = n(total); return u != null && t > 0 ? Math.round(u / t * 1000) / 10 : null; };
const firstInt = raw => { const m = /\d[\d,.\s]*/.exec(String(raw ?? '')); if (!m) return null; const v = Number(m[0].replace(/[,.\s]/g, '')); return Number.isFinite(v) ? v : null; };
class SourceError extends Error {}
const TOKEN_ID = /^[^\s=!@]+@[^\s=!@]+![\w.-]+$/, SECRET = /^[\w-]{8,100}$/;
const clampInt = (v, min, max, fallback) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= min && x <= max ? x : fallback; };
const vmids = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(x => /^\d{1,9}$/.test(x)))].slice(0, 200);

// Réglages effectifs : fichier des Paramètres s'il existe, sinon variables d'environnement (utilisé aussi par « À traiter »).
function settingsFile(stateDir) { return stateDir ? path.join(stateDir, 'proxmox.json') : ''; }
function readSaved(stateDir) { const f = settingsFile(stateDir); if (!f) return null; try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } }
function resolveProxmoxConfig({ stateDir = '', env = process.env } = {}) {
  const saved = readSaved(stateDir);
  const thresholds = { storageWarn: clampInt(saved?.storageWarn, 50, 99, STORAGE_WARN), backupDays: clampInt(saved?.backupDays, 1, 90, BACKUP_DAYS) };
  thresholds.storageCrit = Math.max(thresholds.storageWarn, Math.min(99, STORAGE_CRIT));
  if (saved?.url) {
    const base = origin(saved.url), token = saved.tokenId && saved.secret ? saved.tokenId + '=' + saved.secret : '';
    return { source: 'settings', base, token, tokenId: saved.tokenId || '', insecure: saved.insecure !== false, ignore: vmids(saved.ignore), ...thresholds };
  }
  const base = origin(env.COCKPIT_PROXMOX_URL);
  if (!base || !env.COCKPIT_PROXMOX_TOKEN_FILE) return { source: 'none', base: '', token: '', tokenId: '', insecure: true, ignore: vmids(saved?.ignore), ...thresholds };
  const token = readSecret(env.COCKPIT_PROXMOX_TOKEN_FILE) || '';
  return { source: 'env', base, token, tokenId: token.split('=')[0] || '', insecure: env.COCKPIT_PROXMOX_INSECURE === '1', ignore: vmids(env.COCKPIT_PROXMOX_IGNORE), ...thresholds };
}
const tokenValid = token => /^[^\s=]+![^\s=]+=[\w-]+$/.test(token || '');

// Requête GET vers l'API (pas de fetch : le certificat autosigné ne peut être accepté que pour cet hôte, via https.request).
function pveRequester(base, token, insecure) {
  return route => new Promise((resolve, reject) => {
    const url = new URL(base + '/api2/json' + route), lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: 'GET', headers: { Authorization: 'PVEAPIToken=' + token, Accept: 'application/json' }, rejectUnauthorized: !insecure, timeout: TIMEOUT }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > 8 * 1024 * 1024) req.destroy(new SourceError('réponse trop volumineuse')); else chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode === 401) return reject(new SourceError('accès refusé (jeton invalide ?)'));
        if (res.statusCode === 403) return reject(Object.assign(new SourceError('permission manquante (rôle PVEAuditor ?)'), { denied: true }));
        if (res.statusCode !== 200) return reject(new SourceError('erreur ' + res.statusCode + (res.statusMessage ? ' · ' + line(res.statusMessage, 80) : '')));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).data); } catch { reject(new SourceError('réponse illisible')); }
      });
    });
    req.on('timeout', () => req.destroy(new SourceError('ne répond pas à temps')));
    req.on('error', error => reject(error instanceof SourceError ? error : new SourceError(/certificate|self.signed/i.test(error.message) ? 'certificat refusé (activez « Certificat autosigné »)' : 'injoignable')));
    req.end();
  });
}

// SMART : PASSED/FAILED, température, heures de fonctionnement et secteurs réalloués (ATA : attributs 194/190, 9, 5 ; NVMe : texte).
function parseSmart(smart) {
  const out = { temp: null, hours: null, realloc: null };
  if (!smart || typeof smart !== 'object') return out;
  const attrs = Array.isArray(smart.attributes) ? smart.attributes : [];
  const attr = (ids, re) => attrs.find(a => ids.includes(Number(String(a.id ?? '').trim())) || re.test(String(a.name || '')));
  if (attrs.length) {
    const t = attr([194, 190], /^(Temperature_Celsius|Airflow_Temperature_Cel)$/i), h = attr([9], /^Power_On_Hours/i), r = attr([5], /^Reallocated_Sector_Ct$/i);
    if (t) out.temp = firstInt(t.raw);
    if (h) out.hours = firstInt(h.raw);
    if (r) out.realloc = firstInt(r.raw);
  }
  const text = String(smart.text || '');
  if (text) {
    const t = /^Temperature:\s+(\d+)\s*Celsius/mi.exec(text), h = /^Power On Hours:\s+([\d,.\s]+)/mi.exec(text);
    if (out.temp == null && t) out.temp = Number(t[1]);
    if (out.hours == null && h) out.hours = firstInt(h[1]);
  }
  if (out.temp != null && (out.temp < 0 || out.temp > 150)) out.temp = null;
  return out;
}

const NO_RIGHTS = 'Le jeton de Cockpit n’a aucun droit de lecture : donnez le rôle PVEAuditor sur « / » au jeton et à son utilisateur (Datacenter › Permissions).';
function createProxmox({ stateDir = '', env = process.env, request = null, now = () => Date.now(), ttl = TTL, slowTtl = SLOW_TTL, onChange = () => {} } = {}) {
  let cache = null, pending = null, lastForced = 0;
  const slow = new Map(); // route → { at, value } (SMART, apt, contenu des sauvegardes)
  // request(route, cfg) remplace l'appel réseau dans les tests.
  const requester = cfg => request ? route => request(route, cfg) : pveRequester(cfg.base, cfg.token, cfg.insecure);

  function config() {
    const cfg = resolveProxmoxConfig({ stateDir, env });
    if (cfg.source === 'none') return null;
    if (!cfg.base) return { ...cfg, error: 'adresse Proxmox invalide' };
    if (!tokenValid(cfg.token)) return { ...cfg, error: 'jeton Proxmox incomplet ou illisible (identifiant USER@REALM!ID et secret)' };
    return { ...cfg, get: requester(cfg) };
  }

  async function collect() {
    const generatedAt = new Date(now()).toISOString(), cfg = config();
    const STORAGE_WARN = cfg?.storageWarn ?? 85, STORAGE_CRIT = cfg?.storageCrit ?? 95, BACKUP_DAYS = cfg?.backupDays ?? 7;
    if (!cfg) return { configured: false, ok: false, generatedAt };
    if (cfg.error) return { configured: true, ok: false, error: cfg.error, generatedAt };
    const denied = new Set(), warnings = [], warn = (what, error) => { if (error?.denied) denied.add(what); const text = what + ' : ' + (error instanceof SourceError ? error.message : 'erreur inattendue'); if (!warnings.includes(text)) warnings.push(text); };
    const get = route => cfg.get(route);
    const cached = async route => {
      const hit = slow.get(route);
      if (hit && now() - hit.at < slowTtl) return hit.value;
      const value = await get(route); slow.set(route, { at: now(), value }); return value;
    };
    const opt = (what, promise, fallback) => promise.catch(error => { warn(what, error); return fallback; });

    let resources;
    try { resources = await get('/cluster/resources'); }
    catch (error) { return { configured: true, ok: false, error: error instanceof SourceError ? error.message : 'erreur inattendue', generatedAt }; }
    const all = Array.isArray(resources) ? resources : [], t = now();
    const enc = encodeURIComponent;

    // ----- Nœuds : CPU, RAM, swap, charge, uptime ------------------------------------------------------------
    const nodeRes = all.filter(r => r.type === 'node').sort((a, b) => String(a.node).localeCompare(String(b.node)));
    const online = nodeRes.filter(r => r.status === 'online');
    const perNode = new Map(await Promise.all(online.map(async r => {
      const name = String(r.node), base = '/nodes/' + enc(name);
      const [status, zfs, disks, tasks, apt] = await Promise.all([
        opt('État du nœud ' + name, get(base + '/status'), null),
        opt('Pools ZFS', get(base + '/disks/zfs'), null),
        opt('Disques physiques', cached(base + '/disks/list'), null),
        opt('Tâches de sauvegarde', get(base + '/tasks?typefilter=vzdump&limit=200'), null),
        opt('Mises à jour', cached(base + '/apt/update'), null),
      ]);
      // SMART disque par disque (smartctl côté hôte : mis en cache 10 min).
      const smart = new Map();
      for (const d of Array.isArray(disks) ? disks : []) {
        if (!d.devpath) continue;
        smart.set(d.devpath, await opt('SMART', cached(base + '/disks/smart?disk=' + enc(d.devpath)), null));
      }
      return [name, { status, zfs, disks, tasks, apt, smart }];
    })));

    const nodes = nodeRes.map(r => {
      const name = String(r.node), on = r.status === 'online', s = perNode.get(name)?.status || null;
      const memUsed = n(s?.memory?.used ?? r.mem), memTotal = n(s?.memory?.total ?? r.maxmem);
      const load = Array.isArray(s?.loadavg) ? s.loadavg.map(n).filter(v => v != null) : [];
      return {
        name, online: on, cpu: on && n(s?.cpu ?? r.cpu) != null ? Math.round(n(s?.cpu ?? r.cpu) * 1000) / 10 : null,
        cpus: n(s?.cpuinfo?.cpus ?? r.maxcpu), cpuModel: line(s?.cpuinfo?.model || '', 80),
        memUsed: on ? memUsed : null, memTotal, mem: on ? pct(memUsed, memTotal) : null,
        swapUsed: n(s?.swap?.used), swapTotal: n(s?.swap?.total), swap: pct(s?.swap?.used, s?.swap?.total),
        load, uptime: on ? n(s?.uptime ?? r.uptime) : null,
        rootUsed: n(s?.rootfs?.used ?? r.disk), rootTotal: n(s?.rootfs?.total ?? r.maxdisk), root: pct(s?.rootfs?.used ?? r.disk, s?.rootfs?.total ?? r.maxdisk),
        version: line(s?.pveversion || '', 60), kernel: line(s?.kversion || '', 80),
      };
    });

    // ----- Stockage : datastores (partagés une seule fois) et pools ZFS ---------------------------------------
    const seen = new Set(), storage = [];
    for (const r of all.filter(x => x.type === 'storage')) {
      const key = r.shared ? 'shared:' + r.storage : r.node + '/' + r.storage;
      if (seen.has(key)) continue; seen.add(key);
      storage.push({
        id: line(r.id, 120), name: line(r.storage, 60), node: r.shared ? '' : line(r.node, 40), type: line(r.plugintype, 20), typeLabel: STORAGE_TYPES[r.plugintype] || line(r.plugintype, 20),
        shared: !!r.shared, available: r.status === 'available', used: n(r.disk), total: n(r.maxdisk), pct: pct(r.disk, r.maxdisk), content: String(r.content || '').split(',').filter(Boolean),
      });
    }
    storage.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name));
    const pools = [], disks = [], updates = [];
    for (const [node, d] of perNode) {
      for (const p of Array.isArray(d.zfs) ? d.zfs : []) pools.push({ node, name: line(p.name, 60), health: line(p.health || 'UNKNOWN', 20).toUpperCase(), size: n(p.size), alloc: n(p.alloc), free: n(p.free), pct: pct(p.alloc, p.size), frag: n(p.frag) });
      for (const k of Array.isArray(d.disks) ? d.disks : []) {
        const sm = d.smart.get(k.devpath), parsed = parseSmart(sm);
        const health = line(sm?.health || k.health || 'UNKNOWN', 20).toUpperCase();
        disks.push({ node, dev: line(k.devpath, 40), model: line(k.model || k.vendor || '', 60), serial: line(k.serial || '', 40), size: n(k.size), kind: line(k.type || '', 10), health, wearout: n(k.wearout), ...parsed });
      }
      if (Array.isArray(d.apt)) updates.push({ node, count: d.apt.length, packages: d.apt.slice(0, 40).map(p => ({ name: line(p.Package, 60), from: line(p.OldVersion, 40), to: line(p.Version, 40) })) });
    }

    // ----- Sauvegardes : dernière archive vzdump de chaque invité, complétée par les tâches vzdump --------------
    const latest = new Map(), failed = new Map();
    let backupKnown = false;
    // CO-149 : sans droit d'audit, Proxmox répond quand même, avec des listes vides. « none » = rien de lisible, donc aucun constat possible.
    const access = online.length && online.every(r => denied.has('État du nœud ' + r.node)) && !all.some(r => r.type === 'lxc' || r.type === 'qemu' || r.type === 'storage') ? 'none'
      : [...denied].some(what => what !== 'Mises à jour') ? 'partial' : 'full'; // les mises à jour demandent plus que PVEAuditor
    for (const s of storage.filter(x => x.available && x.content.includes('backup'))) {
      const node = s.node || online[0]?.node; if (!node) continue;
      const list = await opt('Sauvegardes (' + s.name + ')', cached(`/nodes/${enc(node)}/storage/${enc(s.name)}/content?content=backup`), null);
      if (!Array.isArray(list)) continue;
      backupKnown = true;
      for (const b of list) { const at = n(b.ctime) * 1000; const id = String(b.vmid ?? ''); if (id && at > (latest.get(id)?.at || 0)) latest.set(id, { at, storage: s.name }); }
    }
    const jobFailures = [];
    for (const [node, d] of perNode) {
      if (!Array.isArray(d.tasks) || access === 'none') continue; // sans droit : seulement les tâches du jeton lui-même
      backupKnown = true;
      for (const task of d.tasks) {
        if (task.type && task.type !== 'vzdump') continue;
        const end = n(task.endtime) * 1000 || n(task.starttime) * 1000; if (!end || task.status == null) continue; // tâche en cours
        const id = String(task.id || ''), ok = task.status === 'OK';
        if (id && ok && end > (latest.get(id)?.at || 0)) latest.set(id, { at: end, storage: latest.get(id)?.storage || '' });
        if (!ok && id && end > (failed.get(id) || 0)) failed.set(id, end);
        if (!ok && !id && t - end < BACKUP_DAYS * DAY) jobFailures.push({ node, at: end, status: line(task.status, 120) });
      }
    }

    // ----- Invités : statut, RAM, disque, uptime, dernier démarrage, dernière sauvegarde -----------------------
    const ignore = new Set(cfg.ignore);
    const guests = all.filter(r => (r.type === 'lxc' || r.type === 'qemu') && !r.template).map(r => {
      const vmid = String(r.vmid), running = r.status === 'running', up = running ? n(r.uptime) : null, last = latest.get(vmid);
      const lastFail = failed.get(vmid) || 0;
      return {
        vmid, name: line(r.name || '', 60), type: r.type, node: line(r.node, 40), status: line(r.status, 20), running,
        cpu: running && n(r.cpu) != null ? Math.round(n(r.cpu) * 1000) / 10 : null, cpus: n(r.maxcpu),
        memUsed: running ? n(r.mem) : null, memTotal: n(r.maxmem), mem: running ? pct(r.mem, r.maxmem) : null,
        // Disque des VM : 0 sans agent invité, donc inconnu ; celui des CT est réel quand ils tournent.
        diskUsed: (r.type === 'lxc' && running) || n(r.disk) > 0 ? n(r.disk) : null, diskTotal: n(r.maxdisk), disk: (r.type === 'lxc' && running) || n(r.disk) > 0 ? pct(r.disk, r.maxdisk) : null,
        uptime: up, startedAt: up ? new Date(t - up * 1000).toISOString() : '',
        lastBackup: last ? new Date(last.at).toISOString() : '', backupStorage: last?.storage || '',
        backupAgeDays: last ? Math.floor((t - last.at) / DAY) : null,
        backupFailed: lastFail > (last?.at || 0) ? new Date(lastFail).toISOString() : '', ignored: ignore.has(vmid),
      };
    }).sort((a, b) => Number(a.vmid) - Number(b.vmid));

    // ----- Alertes visibles sur la tuile ----------------------------------------------------------------------
    const alerts = [];
    const label = g => `${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid}${g.name ? ' · ' + g.name : ''}`;
    for (const x of nodes.filter(x => !x.online)) alerts.push({ level: 'critical', kind: 'node', text: 'Nœud ' + x.name + ' hors ligne' });
    for (const p of pools.filter(p => p.health !== 'ONLINE')) alerts.push({ level: 'critical', kind: 'zfs', text: 'Pool ZFS ' + p.name + ' : ' + p.health });
    for (const d of disks.filter(d => d.health === 'FAILED')) alerts.push({ level: 'critical', kind: 'smart', text: 'Disque ' + d.dev + (d.model ? ' (' + d.model + ')' : '') + ' : SMART en échec' });
    for (const s of storage.filter(s => s.pct != null && s.pct > STORAGE_WARN)) alerts.push({ level: s.pct > STORAGE_CRIT ? 'critical' : 'warning', kind: 'storage', text: 'Stockage ' + s.name + ' à ' + Math.round(s.pct) + ' %' });
    for (const s of storage.filter(s => !s.available)) alerts.push({ level: 'warning', kind: 'storage', text: 'Stockage ' + s.name + ' indisponible' });
    if (backupKnown) for (const g of guests.filter(g => !g.ignored)) {
      if (g.backupFailed) alerts.push({ level: 'warning', kind: 'backup', text: label(g) + ' : dernière sauvegarde en échec' });
      else if (g.backupAgeDays == null) alerts.push({ level: 'warning', kind: 'backup', text: label(g) + ' : aucune sauvegarde' });
      else if (g.backupAgeDays >= BACKUP_DAYS) alerts.push({ level: 'warning', kind: 'backup', text: label(g) + ' : sauvegarde de ' + g.backupAgeDays + ' j' });
    }
    if (jobFailures.length) alerts.push({ level: 'warning', kind: 'backup', text: jobFailures.length === 1 ? 'Tâche de sauvegarde en échec (' + jobFailures[0].node + ')' : jobFailures.length + ' tâches de sauvegarde en échec' });
    alerts.sort((a, b) => (a.level === 'critical' ? 0 : 1) - (b.level === 'critical' ? 0 : 1));

    return {
      configured: true, ok: true, access, ...(access === 'none' ? { error: NO_RIGHTS } : {}), generatedAt, url: cfg.base, nodes, guests, storage: storage.map(({ content, ...s }) => ({ ...s, backups: content.includes('backup') })), pools, disks,
      backups: { known: backupKnown, thresholdDays: BACKUP_DAYS, failedJobs: jobFailures }, updates, alerts, warnings,
      thresholds: { storageWarn: STORAGE_WARN, storageCrit: STORAGE_CRIT, backupDays: BACKUP_DAYS },
    };
  }

  async function snapshot({ force = false } = {}) {
    const t = now();
    if (force && t - lastForced >= FORCE_GAP) { lastForced = t; cache = null; }
    if (cache && t - cache.at < ttl) return cache.value;
    if (!pending) pending = collect().then(value => { cache = { at: now(), value }; return value; }).finally(() => { pending = null; });
    return pending;
  }

  // ----- Réglages (Paramètres › Serveur Proxmox) -------------------------------------------------------------
  function publicSettings() {
    const cfg = resolveProxmoxConfig({ stateDir, env });
    return { source: cfg.source, url: cfg.base, tokenId: cfg.tokenId, hasSecret: tokenValid(cfg.token), insecure: cfg.insecure, ignore: cfg.ignore,
      storageWarn: cfg.storageWarn, backupDays: cfg.backupDays, canSave: !!stateDir, status: cache?.value ? { ok: !!cache.value.ok && cache.value.access !== 'none', noRights: cache.value.access === 'none', configured: !!cache.value.configured, error: cache.value.error || '', at: cache.value.generatedAt } : null };
  }
  const reset = () => { cache = null; slow.clear(); onChange(); };
  async function write(next) {
    const file = settingsFile(stateDir); if (!file) throw Object.assign(new Error('Dossier d’état du serveur indisponible.'), { status: 503 });
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    if (!next) await fs.promises.rm(file, { force: true });
    else { await fs.promises.writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 }); await fs.promises.rename(file + '.tmp', file); }
    reset();
  }
  // Vérifie l'accès avant d'enregistrer : /version (tout jeton valide) puis /cluster/resources (droit d'audit).
  async function probe(cfg) {
    const get = requester(cfg);
    const version = await get('/version');
    const resources = await get('/cluster/resources');
    const list = Array.isArray(resources) ? resources : [], node = list.find(r => r.type === 'node' && r.status === 'online');
    let noRights = false; // le jeton est valide, mais il ne voit rien
    if (node && !list.some(r => ['lxc', 'qemu', 'storage'].includes(r.type))) await get('/nodes/' + encodeURIComponent(node.node) + '/status').catch(error => { noRights = !!error.denied; });
    return { ...(noRights ? { noRights, error: NO_RIGHTS } : {}), version: line(version?.version || '', 20), nodes: list.filter(r => r.type === 'node').length, guests: list.filter(r => (r.type === 'lxc' || r.type === 'qemu') && !r.template).length };
  }
  async function saveSettings(body = {}) {
    const saved = readSaved(stateDir) || {}, current = resolveProxmoxConfig({ stateDir, env });
    let tokenId = line(body.tokenId, 200), secret = line(body.secret, 200);
    const both = /^([^\s=]+![^\s=]+)=([\w-]+)$/.exec(tokenId); // jeton complet collé dans le premier champ
    if (both) { tokenId = both[1]; secret = secret || both[2]; }
    const url = origin(body.url);
    if (!url) throw Object.assign(new Error('Adresse invalide : par exemple https://192.168.1.253:8006'), { status: 400 });
    if (!TOKEN_ID.test(tokenId)) throw Object.assign(new Error('Identifiant du jeton attendu sous la forme utilisateur@pve!nom (Datacenter › Permissions › API Tokens).'), { status: 400 });
    if (!secret) secret = saved.tokenId === tokenId ? saved.secret || '' : current.tokenId === tokenId && tokenValid(current.token) ? current.token.slice(tokenId.length + 1) : '';
    if (!SECRET.test(secret)) throw Object.assign(new Error('Secret du jeton manquant ou invalide (valeur affichée une seule fois à sa création).'), { status: 400 });
    const next = { url, tokenId, secret, insecure: body.insecure !== false, ignore: vmids(body.ignore), storageWarn: clampInt(body.storageWarn, 50, 99, STORAGE_WARN), backupDays: clampInt(body.backupDays, 1, 90, BACKUP_DAYS) };
    let test;
    try { test = await probe({ base: url, token: tokenId + '=' + secret, insecure: next.insecure }); }
    catch (error) { throw Object.assign(new Error('Proxmox : ' + (error instanceof SourceError ? error.message : 'erreur inattendue') + '. Rien n’a été enregistré.'), { status: 400 }); }
    await write(next);
    return { settings: { ...publicSettings(), status: { ok: !test.noRights, noRights: !!test.noRights, configured: true, error: test.error || '', at: new Date(now()).toISOString() } }, test };
  }
  async function testSettings() {
    const cfg = config();
    if (!cfg) return { ok: false, error: 'Proxmox n’est pas encore configuré.' };
    if (cfg.error) return { ok: false, error: cfg.error };
    try { return { ok: true, ...(await probe(cfg)) }; } catch (error) { return { ok: false, error: error instanceof SourceError ? error.message : 'erreur inattendue' }; }
  }

  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 16384) throw Object.assign(new Error('Requête trop volumineuse.'), { status: 413 }); }
    try { const j = JSON.parse(raw || '{}'); return j && typeof j === 'object' ? j : {}; } catch { throw Object.assign(new Error('JSON invalide.'), { status: 400 }); }
  }
  async function handle(req, res, url, json) {
    if (url.pathname === '/api/proxmox') return req.method === 'GET' ? json(res, 200, await snapshot({ force: url.searchParams.get('refresh') === '1' })) : json(res, 405, { error: 'Lecture seule.' });
    try {
      if (url.pathname === '/api/proxmox/settings' && req.method === 'GET') return json(res, 200, publicSettings());
      if (url.pathname === '/api/proxmox/settings' && req.method === 'PUT') return json(res, 200, await saveSettings(await readBody(req)));
      if (url.pathname === '/api/proxmox/settings' && req.method === 'DELETE') { await write(null); return json(res, 200, { settings: publicSettings() }); }
      if (url.pathname === '/api/proxmox/settings/test' && req.method === 'POST') return json(res, 200, await testSettings());
    } catch (error) { return json(res, error.status || 500, { error: error.status ? error.message : 'Réglages Proxmox indisponibles.' }); }
    return json(res, 405, { error: 'Opération indisponible.' });
  }
  return { handle, snapshot, saveSettings, publicSettings, testSettings };
}

const handles = pathname => pathname === '/api/proxmox' || pathname === '/api/proxmox/settings' || pathname === '/api/proxmox/settings/test';
module.exports = { createProxmox, handles, parseSmart, resolveProxmoxConfig, STORAGE_WARN, BACKUP_DAYS };
