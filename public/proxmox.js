import { esc, icon } from './core.js';
import { roomModel } from './rooms.js';
  const PVE_RE = /proxmox|(^|[._ ])pve([._ ]|$)/i;
  function fmtDur(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) return '';
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), mn = Math.floor((sec % 3600) / 60);
    return d ? d + ' j' + (h ? ' ' + h + ' h' : '') : h ? h + ' h ' + mn + ' min' : mn + ' min';
  }
export function proxmoxModel(sources) {
    const model=roomModel(sources), app={index:model.index,states:model.states}, M=HD.Model;
    const idx = app.index;
    const empty = { nodes: [], guests: [], storage: [] };
    if (!idx || !idx.reg) return empty;
    const groups = new Map();
    for (const st of app.states.values()) {
      const r = idx.reg.get(st.entity_id) || {};
      if (r.disabled_by || !['sensor', 'binary_sensor', 'button', 'switch'].includes(M.domainOf(st.entity_id))) continue;
      const dev = r.device_id ? idx.devices.get(r.device_id) : null;
      const hay = (r.platform || '') + ' ' + st.entity_id + ' ' + (dev ? (dev.manufacturer || '') + ' ' + (dev.model || '') : '');
      if (!PVE_RE.test(hay)) continue;
      const key = r.device_id || st.entity_id.split('.')[1].replace(/_(cpu|memory|mem|disk|status|uptime|network|net|start|stop|shutdown|reboot|restart|swap|health|state)(_.*)?$/, '');
      if (!groups.has(key)) groups.set(key, { id: key, dev, ents: [] });
      groups.get(key).ents.push(st);
    }
    const out = { nodes: [], guests: [], storage: [] };
    for (const g of groups.values()) {
      const rawName = g.dev ? g.dev.name_by_user || g.dev.name || '' : g.id.replace(/_/g, ' ');
      const model = g.dev ? g.dev.model || '' : '';
      const txt = (rawName + ' ' + model).toLowerCase();
      const kind = /lxc|container|conteneur/.test(txt) ? 'lxc' : /qemu|virtual|\bvm\b|machine/.test(txt) ? 'qemu' : /storage|stockage/.test(txt) ? 'storage' : 'node';
      const vm = rawName.match(/\((\d{2,})\)/) || rawName.match(/\b(\d{3,})\b/);
      const name = rawName.replace(/^(node|nœud|vm|qemu|lxc|ct|storage|stockage)\s*:?\s*/i, '').replace(/\s*\(\d{2,}\)\s*/, ' ').replace(/^\d{3,}\s+/, '').trim() || rawName;
      const hayOf = (s) => (s.entity_id + ' ' + ((idx.reg.get(s.entity_id) || {}).translation_key || '') + ' ' + (s.attributes.friendly_name || '')).toLowerCase();
      const sensors = g.ents.filter((s) => M.domainOf(s.entity_id) === 'sensor');
      const pct = (s) => s.attributes.unit_of_measurement === '%';
      const find = (re, pred) => sensors.find((s) => re.test(hayOf(s)) && (!pred || pred(s)));
      const num = (s) => { if (!s || !M.isAvail(s)) return null; const v = Number(s.state); return isFinite(v) ? v : null; };
      const cpu = num(find(/cpu/, pct));
      const memUsedS = find(/(mem|ram).*(used|utilis)|(used|utilis).*(mem|ram)/, (s) => !pct(s));
      const memTotS = find(/(mem|ram).*(total|max)|(total|max).*(mem|ram)/, (s) => !pct(s));
      let mem = num(find(/mem|ram/, (s) => pct(s) && !/swap|free|libre/.test(hayOf(s))));
      const memUsed = num(memUsedS), memTotal = num(memTotS);
      if (mem == null && memUsed != null && memTotal) mem = (memUsed / memTotal) * 100;
      const disk = num(find(/disk|rootfs|storage|stockage|used/, (s) => pct(s) && !/swap|mem|ram|cpu/.test(hayOf(s))));
      const temp = num(find(/temp/, (s) => s.attributes.device_class === 'temperature' || /°C|°F/.test(s.attributes.unit_of_measurement || ''))); // CO-128 : l'API Proxmox n'expose pas la température du nœud
      const upS = find(/uptime|durée|en ligne depuis/);
      let uptime = '';
      if (upS && M.isAvail(upS)) {
        if (upS.attributes.device_class === 'timestamp') uptime = fmtDur((Date.now() - Date.parse(upS.state)) / 1000);
        else {
          const u = upS.attributes.unit_of_measurement || 's';
          const mult = { s: 1, min: 60, h: 3600, d: 86400, j: 86400 }[u] || 1;
          uptime = fmtDur(Number(upS.state) * mult);
        }
      }
      const rate = (s) => (s && M.isAvail(s) ? M.fmtNum(Number(s.state), 1) + ' ' + (s.attributes.unit_of_measurement || '') : '');
      const netIn = rate(find(/network_in|net_?in|in_rate|download|reçu|entrant/));
      const netOut = rate(find(/network_out|net_?out|out_rate|upload|envoy|sortant/));
      const statusS = g.ents.find((s) => M.domainOf(s.entity_id) === 'binary_sensor' && (/status|running|state|etat|état/.test(hayOf(s)) || s.attributes.device_class === 'running'))
        || sensors.find((s) => /status|state|etat|état/.test(hayOf(s)) && !/%/.test(s.attributes.unit_of_measurement || ''));
      let running;
      if (statusS) running = statusS.state === 'on' || /running|online|en marche|started/i.test(statusS.state);
      else running = cpu != null;
      const buttons = {};
      for (const s of g.ents) {
        if (M.domainOf(s.entity_id) !== 'button') continue;
        const h = hayOf(s);
        if (/reboot|restart|redémarr/.test(h)) buttons.reboot = s.entity_id;
        else if (/shutdown|éteindre|arrêt propre/.test(h)) buttons.shutdown = s.entity_id;
        else if (/(^|[._ ])stop|arrêter/.test(h)) buttons.stop = s.entity_id;
        else if (/(^|[._ ])start|démarr/.test(h)) buttons.start = s.entity_id;
      }
      const memUnit = (memTotS && memTotS.attributes.unit_of_measurement) || (memUsedS && memUsedS.attributes.unit_of_measurement) || '';
      const item = { id: g.id, name, kind, vmid: vm ? vm[1] : '', cpu, mem, memUsed, memTotal, memUnit, disk, temp, uptime, netIn, netOut, running, online: statusS ? running : true, buttons };
      if (kind === 'storage') {
        const p = disk != null ? disk : num(find(/./, pct));
        out.storage.push({ name, pct: p, sub: memUsed != null && memTotal ? '' : '' });
      } else if (kind === 'node') { if (cpu != null || mem != null || disk != null || statusS) out.nodes.push(item); }
      else out.guests.push(item);
    }
    return out;
  }

// ===== CO-128 : données directes de l'API Proxmox (GET /api/proxmox, proxmox.cjs) ==================================
// Le serveur garde l'instantané 30 s ; la tuile le relit toutes les 45 s tant qu'elle est affichée (onglet visible).
// Si l'API n'est pas configurée ou ne répond pas, la tuile reprend le rendu Home Assistant avec le badge « via HA ».
const REFRESH = 45000;
const api = { at: 0, loading: false, seen: 0, timer: 0, promise: null };

export function loadProxmox(sources, force = false) {
  api.seen = Date.now();
  if (api.loading || (!force && Date.now() - api.at < REFRESH)) return api.promise;
  api.loading = true; api.at = Date.now();
  api.promise = fetch('/api/proxmox' + (force ? '?refresh=1' : ''), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout ? AbortSignal.timeout(40000) : undefined })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'API Proxmox indisponible.'); return j; })
    .then(data => { sources.data.proxmox = data; delete sources.errors.proxmox; })
    .catch(error => { sources.errors.proxmox = error.message || 'API Proxmox indisponible.'; })
    .finally(() => {
      api.loading = false; sources.emit();
      // Relecture périodique, seulement si la tuile a été affichée récemment et que l'onglet est visible.
      clearTimeout(api.timer);
      api.timer = setTimeout(() => { if (Date.now() - api.seen < 2 * REFRESH && !(typeof document !== 'undefined' && document.hidden)) loadProxmox(sources); }, REFRESH);
    });
  return api.promise;
}

const GB = 1024 ** 3;
export function fmtBytes(b) {
  if (b == null || !isFinite(b)) return '–';
  if (b >= 1024 ** 4) return (b / 1024 ** 4).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' To';
  if (b >= GB) return (b / GB).toLocaleString('fr-FR', { maximumFractionDigits: b >= 100 * GB ? 0 : 1 }) + ' Go';
  return Math.round(b / 1024 ** 2).toLocaleString('fr-FR') + ' Mo';
}
export const fmtPct = v => v == null || !isFinite(v) ? '–' : Math.round(v) + ' %';
export const fmtUptime = s => fmtDur(s) || '–';
export function fmtAge(iso, now = Date.now()) {
  const t = Date.parse(iso); if (!isFinite(t)) return '';
  const h = (now - t) / 3600000;
  if (h < 1) return 'il y a ' + Math.max(1, Math.round(h * 60)) + ' min';
  if (h < 24) return 'il y a ' + Math.round(h) + ' h';
  return 'il y a ' + Math.floor(h / 24) + ' j';
}
const fmtDate = iso => { const d = new Date(iso); return isFinite(d) ? d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '–'; };
const level = (v, warn = 75, crit = 90) => v == null ? '' : v > crit ? ' is-crit' : v > warn ? ' is-warn' : '';
const guestLabel = g => `${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid}${g.name ? ' · ' + g.name : ''}`;

// Résumé de la tuile, calculé une fois (testé dans tests/proxmox-view.test.js).
export function proxmoxSummary(data, { device = '' } = {}) {
  const all = data.nodes || [], picked = all.filter(x => 'pve:' + x.name === device || x.name === device);
  const nodes = device && picked.length ? picked : all; // nœud choisi dans les réglages (un ancien choix HA ne filtre rien)
  const alerts = data.alerts || [];
  const storage = (data.storage || []).filter(s => s.pct != null).sort((a, b) => b.pct - a.pct)[0] || null;
  const pool = (data.pools || []).find(p => p.health !== 'ONLINE') || null;
  const withBackup = (data.guests || []).filter(g => !g.ignored);
  const oldest = withBackup.slice().sort((a, b) => (a.lastBackup ? Date.parse(a.lastBackup) : 0) - (b.lastBackup ? Date.parse(b.lastBackup) : 0))[0] || null;
  const days = data.thresholds?.backupDays || 7;
  return {
    nodes, online: (data.nodes || []).filter(x => x.online).length, total: (data.nodes || []).length,
    critical: alerts.filter(a => a.level === 'critical').length, warning: alerts.filter(a => a.level !== 'critical').length, alerts,
    storage, pool, oldest: data.backups?.known ? oldest : null, backupLate: !!(oldest && data.backups?.known && (oldest.backupAgeDays == null || oldest.backupAgeDays >= days)),
    updates: (data.updates || []).reduce((sum, u) => sum + (u.count || 0), 0),
  };
}

const bar = (label, v, sub = '', lv = level(v)) => `<div class="pvx-bar${lv}"><span class="pvx-bar-top"><span>${esc(label)}</span><b>${fmtPct(v)}</b></span><span class="pvx-track"><i style="width:${Math.max(0, Math.min(100, v || 0))}%"></i></span>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
const refreshBtn = `<button type="button" class="inbox-refresh" data-action="proxmox-refresh" aria-label="Actualiser le serveur Proxmox" title="Actualiser">${icon('refresh')}</button>`;
function statusLine(sum, data, detail = true) {
  const allOn = sum.online === sum.total;
  return '<div class="pvx-status">' + (data.access === 'none' ? '' : `<span class="pvx-pill ${allOn ? 'is-ok' : 'is-crit'}"><i></i>${sum.online}/${sum.total} nœud${sum.total > 1 ? 's' : ''}${detail ? ' en ligne' : ''}</span>`)
    + (sum.critical ? `<span class="pvx-pill is-crit">${sum.critical} critique${sum.critical > 1 ? 's' : ''}</span>` : '')
    + (sum.warning ? `<span class="pvx-pill is-warn">${sum.warning} alerte${sum.warning > 1 ? 's' : ''}</span>` : '')
    + (data.access === 'none' ? '<span class="pvx-pill is-warn">Droits manquants</span>' : data.access === 'partial' ? '<span class="pvx-pill is-warn" title="Certaines données sont refusées au jeton de Cockpit : voir Détails">Partiel</span>' : !sum.critical && !sum.warning ? '<span class="pvx-pill is-ok">Aucune alerte</span>' : '')
    + (detail ? `<span class="inbox-grow"></span><span class="pvx-src" title="Données de l’API Proxmox, ${esc(fmtDate(data.generatedAt))}">API</span>${refreshBtn}` : '') + '</div>';
}

// CO-149 : jeton sans droit de lecture. Rien n'est lisible : le dire, au lieu de jauges vides et de « Aucune alerte ».
const noRights = (data, sum) => `<div class="pvx">${statusLine(sum, data)}<p class="pvx-reason">${esc(data.error || 'Droits de lecture manquants.')}</p><button type="button" class="inbox-all pvx-config" data-action="settings" data-id="services">Régler Proxmox${icon('arrow')}</button></div>`;
// Module « VM et conteneurs » : l'API Proxmox d'abord (Paramètres › Serveur Proxmox), sinon les entités Home Assistant.
// Les boutons (démarrer, éteindre…) n'existent que dans Home Assistant : repris par numéro de VM quand il les connaît.
export function proxmoxGuests(c) {
  const ha = proxmoxModel(c.sources);
  if (c.sources.demo) return ha;
  loadProxmox(c.sources);
  const data = c.sources.data.proxmox, error = c.sources.errors?.proxmox;
  if (data?.ok && data.access !== 'none') {
    const known = new Map(ha.guests.filter(g => g.vmid).map(g => [String(g.vmid), g]));
    return { nodes: data.nodes, storage: [], guests: data.guests.map(g => ({ id: 'pve:' + g.vmid, vmid: g.vmid, name: g.name || g.vmid, kind: g.type, running: g.running, cpu: g.cpu, mem: g.mem, uptime: fmtDur(g.uptime), buttons: known.get(String(g.vmid))?.buttons || {} })) };
  }
  return { ...ha, note: !data ? (error ? 'API Proxmox : ' + error : 'Chargement…') : !data.configured ? '' : data.error || 'API Proxmox indisponible.' };
}

function compact(c, data, sum, now = Date.now()) {
  const w = Number(c.widget.width) || (c.widget.size === 'wide' ? 2 : c.widget.size === 'full' ? 4 : 1), h = Number(c.widget.height) || 2;
  const nodes = sum.nodes.map(x => `<div class="pvx-node${x.online ? '' : ' is-off'}"><span class="pvx-name"><i class="pve-dot${x.online ? '' : ' is-off'}"></i>${esc(x.name)}${x.online ? '' : '<em>hors ligne</em>'}</span>`
    + (x.online ? `<div class="pvx-bars">${bar('CPU', x.cpu)}${bar('RAM', x.mem, w > 1 && h > 1 ? fmtBytes(x.memUsed) + ' / ' + fmtBytes(x.memTotal) : '')}</div>` : '') + '</div>').join('');
  const s = sum.storage, o = sum.oldest;
  const facts = [
    s ? `<div class="pvx-fact${level(s.pct, data.thresholds?.storageWarn ?? 85, data.thresholds?.storageCrit ?? 95)}"><span title="Stockage le plus plein">Stockage</span><b>${esc(s.name)} · ${fmtPct(s.pct)}</b></div>` : '',
    sum.pool ? `<div class="pvx-fact is-crit"><span>Pool ZFS</span><b>${esc(sum.pool.name)} · ${esc(sum.pool.health)}</b></div>` : '',
    o ? `<div class="pvx-fact${sum.backupLate ? ' is-warn' : ''}"><span title="Sauvegarde la plus ancienne">Sauvegarde</span><b>${esc(guestLabel(o))} · ${o.lastBackup ? esc(fmtAge(o.lastBackup, now)) : 'aucune'}</b></div>` : '',
  ].filter(Boolean).join('');
  const room = h >= 3 ? 4 : h >= 2 ? 2 : 1;
  const alerts = sum.alerts.length ? `<ul class="pvx-alerts">${sum.alerts.slice(0, room).map(a => `<li class="is-${a.level === 'critical' ? 'crit' : 'warn'}">${esc(a.text)}</li>`).join('')}${sum.alerts.length > room ? `<li class="is-more">+ ${sum.alerts.length - room}</li>` : ''}</ul>` : '';
  return `<div class="pvx is-compact pvx-w${Math.min(w, 4)} pvx-h${Math.min(h, 4)}">${statusLine(sum, data, false)}<div class="pvx-nodes">${nodes}</div>${facts ? `<div class="pvx-facts">${facts}</div>` : ''}${alerts}`
    + `<div class="upc-foot"><button type="button" class="inbox-all" data-action="detail" data-id="${esc(c.widget.id)}">Détails${icon('arrow')}</button><span class="inbox-grow"></span>${refreshBtn}</div></div>`;
}

function table(cls, head, rows, empty) {
  if (!rows.length) return `<p class="pvx-none">${esc(empty)}</p>`;
  return `<div class="pvx-table ${cls}" role="table"><div class="pvx-tr pvx-th" role="row">${head.map(x => `<span role="columnheader">${esc(x)}</span>`).join('')}</div>${rows.join('')}</div>`;
}
const cell = (label, html) => `<span role="cell" data-label="${esc(label)}">${html}</span>`;

function detailView(c, data, sum, now = Date.now()) {
  const days = data.thresholds?.backupDays || 7, ha = c.sources.data.states ? proxmoxModel(c.sources).nodes : [];
  const tempOf = x => { const m = ha.find(h => h.name.toLowerCase() === x.name.toLowerCase()) || (ha.length === 1 && data.nodes.length === 1 ? ha[0] : null); return m && m.temp != null ? Math.round(m.temp) + ' °C' : '–'; };
  const nodeCards = (data.nodes || []).map(x => `<article class="pvx-card${x.online ? '' : ' is-off'}"><h4><i class="pve-dot${x.online ? '' : ' is-off'}"></i>${esc(x.name)}${x.online ? '' : '<em>hors ligne</em>'}<small>${esc(x.version)}</small></h4>`
    + (x.online ? `<div class="pvx-bars">${bar('CPU' + (x.cpus ? ' · ' + x.cpus + ' cœurs' : ''), x.cpu)}${bar('RAM', x.mem, fmtBytes(x.memUsed) + ' / ' + fmtBytes(x.memTotal))}${bar('Swap', x.swap, x.swapTotal ? fmtBytes(x.swapUsed) + ' / ' + fmtBytes(x.swapTotal) : 'aucun')}${x.root != null ? bar('Disque système', x.root, fmtBytes(x.rootUsed) + ' / ' + fmtBytes(x.rootTotal)) : ''}</div>`
      + `<dl class="pvx-dl"><div><dt>Charge</dt><dd>${x.load.length ? esc(x.load.map(v => v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })).join(' · ')) : '–'}</dd></div><div><dt>Allumé depuis</dt><dd>${esc(fmtUptime(x.uptime))}</dd></div><div><dt>Température</dt><dd title="L’API Proxmox ne donne pas la température du processeur : valeur Home Assistant si disponible">${esc(tempOf(x))}</dd></div></dl>` : '') + '</article>').join('');

  const guests = table('pvx-guests', ['Invité', 'Statut', 'RAM', 'Disque', 'Allumé depuis', 'Démarré le', 'Sauvegarde'], (data.guests || []).map(g => {
    const late = data.backups?.known && !g.ignored && (g.backupAgeDays == null || g.backupAgeDays >= days || g.backupFailed);
    const backup = g.backupFailed ? `<b class="pvx-tag is-warn">échec ${esc(fmtAge(g.backupFailed, now))}</b>` : g.lastBackup ? `${esc(fmtDate(g.lastBackup))} <small class="${late ? 'pvx-tag is-warn' : ''}">${esc(fmtAge(g.lastBackup, now))}</small>` : data.backups?.known ? '<b class="pvx-tag is-warn">aucune</b>' : '–';
    return `<div class="pvx-tr${g.running ? '' : ' is-stopped'}${late ? ' is-late' : ''}" role="row">${cell('Invité', `<b>${esc(guestLabel(g))}</b><small>${esc(g.node)}</small>`)}${cell('Statut', `<span class="pvx-tag ${g.running ? 'is-ok' : ''}">${g.running ? 'en marche' : esc(g.status === 'stopped' ? 'arrêté' : g.status)}</span>`)}`
      + cell('RAM', g.running ? `${fmtBytes(g.memUsed)} / ${fmtBytes(g.memTotal)} <small>${fmtPct(g.mem)}</small>` : fmtBytes(g.memTotal))
      + cell('Disque', g.diskUsed != null ? `<span class="${level(g.disk, 85, 95).trim()}">${fmtBytes(g.diskUsed)} / ${fmtBytes(g.diskTotal)} <small>${fmtPct(g.disk)}</small></span>` : fmtBytes(g.diskTotal))
      + cell('Allumé depuis', g.running ? esc(fmtUptime(g.uptime)) : '–') + cell('Démarré le', g.startedAt ? esc(fmtDate(g.startedAt)) : '–') + cell('Sauvegarde', backup) + '</div>';
  }), 'Aucune VM ni conteneur.');

  const sw = data.thresholds?.storageWarn ?? 85, sc = data.thresholds?.storageCrit ?? 95;
  const storage = table('pvx-storage', ['Datastore', 'Type', 'Utilisé', 'Occupation'], (data.storage || []).map(s => `<div class="pvx-tr${level(s.pct, sw, sc)}${s.available ? '' : ' is-stopped'}" role="row">${cell('Datastore', `<b>${esc(s.name)}</b><small>${esc(s.shared ? 'partagé' : s.node)}${s.available ? '' : ' · indisponible'}</small>`)}${cell('Type', esc(s.typeLabel))}${cell('Utilisé', `${fmtBytes(s.used)} / ${fmtBytes(s.total)}`)}${cell('Occupation', `<span class="pvx-bar${level(s.pct, sw, sc)}"><span class="pvx-track"><i style="width:${Math.max(0, Math.min(100, s.pct || 0))}%"></i></span><b>${fmtPct(s.pct)}</b></span>`)}</div>`), 'Aucun stockage visible.');
  const pools = (data.pools || []).length ? table('pvx-pools', ['Pool ZFS', 'État', 'Alloué', 'Fragmentation'], data.pools.map(p => `<div class="pvx-tr${p.health === 'ONLINE' ? '' : ' is-crit'}" role="row">${cell('Pool ZFS', `<b>${esc(p.name)}</b><small>${esc(p.node)}</small>`)}${cell('État', `<span class="pvx-tag ${p.health === 'ONLINE' ? 'is-ok' : 'is-crit'}">${esc(p.health)}</span>`)}${cell('Alloué', `${fmtBytes(p.alloc)} / ${fmtBytes(p.size)} <small>${fmtPct(p.pct)}</small>`)}${cell('Fragmentation', p.frag != null ? p.frag + ' %' : '–')}</div>`), '') : '<p class="pvx-none">Aucun pool ZFS.</p>';

  const disks = table('pvx-disks', ['Disque', 'SMART', 'Température', 'Heures', 'Secteurs réalloués'], (data.disks || []).map(d => `<div class="pvx-tr${d.health === 'FAILED' ? ' is-crit' : ''}" role="row">${cell('Disque', `<b>${esc(d.dev)}</b><small>${esc([d.model, fmtBytes(d.size), d.kind, d.wearout != null ? 'usure ' + (100 - d.wearout) + ' %' : ''].filter(x => x && x !== '–').join(' · '))}</small>`)}`
    + cell('SMART', `<span class="pvx-tag ${d.health === 'PASSED' || d.health === 'OK' ? 'is-ok' : d.health === 'FAILED' ? 'is-crit' : ''}">${esc(d.health)}</span>`)
    + cell('Température', d.temp != null ? `<span class="${level(d.temp, 50, 60).trim()}">${d.temp} °C</span>` : '–') + cell('Heures', d.hours != null ? d.hours.toLocaleString('fr-FR') + ' h' : '–')
    + cell('Secteurs réalloués', d.realloc != null ? `<span class="${d.realloc > 0 ? 'is-warn' : ''}">${d.realloc}</span>` : '–') + '</div>'), 'Aucun disque visible (droit Sys.Audit ?).');

  const jobs = (data.backups?.failedJobs || []).map(j => `<li class="is-warn">Tâche vzdump en échec sur ${esc(j.node)} · ${esc(fmtDate(new Date(j.at).toISOString()))} · ${esc(j.status)}</li>`).join('');
  const updates = (data.updates || []).map(u => u.count ? `<details class="pvx-upd"><summary><b>${esc(u.node)}</b> · ${u.count} paquet${u.count > 1 ? 's' : ''} à mettre à jour</summary><ul>${u.packages.map(p => `<li><b>${esc(p.name)}</b> <small>${esc(p.from)} → ${esc(p.to)}</small></li>`).join('')}${u.count > u.packages.length ? `<li><small>… et ${u.count - u.packages.length} autres</small></li>` : ''}</ul></details>` : `<p class="pvx-none">${esc(u.node)} : à jour.</p>`).join('') || '<p class="pvx-none">Mises à jour non disponibles via l’API.</p>';
  const alerts = sum.alerts.length ? `<ul class="pvx-alerts is-full">${sum.alerts.map(a => `<li class="is-${a.level === 'critical' ? 'crit' : 'warn'}">${esc(a.text)}</li>`).join('')}</ul>` : '';
  const notes = (data.warnings || []).length ? `<details class="inbox-sources"><summary>Données partielles (${data.warnings.length})</summary><ul>${data.warnings.map(w => `<li><span>${esc(w)}</span></li>`).join('')}</ul></details>` : '';
  const open = data.url ? `<button type="button" class="upc-btn" data-action="inbox-open" data-kind="url" data-url="${esc(data.url)}">Ouvrir Proxmox</button>` : '';
  const section = (title, body, extra = '') => `<section class="pvx-sec"><h4>${esc(title)}${extra}</h4>${body}</section>`;
  return `<div class="pvx is-detail">${statusLine(sum, data)}${alerts}`
    + section('Nœuds', `<div class="pvx-cards">${nodeCards}</div>`)
    + section('VM et conteneurs', guests, `<span>${(data.guests || []).filter(g => g.running).length}/${(data.guests || []).length} en marche</span>`)
    + section('Stockage', storage + pools)
    + section('Disques physiques (SMART)', disks)
    + section('Sauvegardes', jobs ? `<ul class="pvx-alerts is-full">${jobs}</ul>` : `<p class="pvx-none">${data.backups?.known ? `Dernière sauvegarde réussie par invité dans le tableau ci-dessus ; alerte au-delà de ${days} jours.` : 'Aucune information de sauvegarde (aucun stockage de sauvegarde visible).'}</p>`)
    + section('Mises à jour', updates)
    + `<footer class="pvx-foot"><small>API Proxmox · ${esc(fmtDate(data.generatedAt))}</small>${open}</footer>${notes}</div>`;
}

// Rendu « API » de la tuile : { html } si l'API a répondu, sinon { reason } pour le repli Home Assistant.
export function proxmoxApiView(c) {
  if (c.sources.demo) return { reason: 'Démonstration' };
  loadProxmox(c.sources);
  const data = c.sources.data.proxmox, error = c.sources.errors?.proxmox;
  if (!data) return { reason: error ? 'API Proxmox : ' + error : '', loading: !error };
  if (!data.configured) return { reason: 'Proxmox non relié : Paramètres › Serveur Proxmox' };
  if (!data.ok) return { reason: 'API Proxmox : ' + (data.error || 'indisponible') };
  return { html: proxmoxView(c, data) };
}
export function proxmoxView(c, data, now = Date.now()) {
  const sum = proxmoxSummary(data, { device: c.widget.options?.device || '' });
  if (data.access === 'none') return noRights(data, sum);
  return c.detail ? detailView(c, data, sum, now) : compact(c, data, sum, now);
}

// Repli Home Assistant : badge « via HA » à côté du titre (ou en tête si le rendu n'a pas de titre).
export function withHaBadge(html, reason) {
  const badge = `<span class="pvx-ha" title="${esc(reason || 'Données Home Assistant')}">via HA</span>`;
  return /<\/h2>/.test(html) ? html.replace('</h2>', '</h2>' + badge) : `<div class="pvx-ha-row">${badge}</div>` + html;
}
