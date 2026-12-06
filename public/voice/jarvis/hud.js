// CO-65 : JarvisHud — blocs d’ambiance (heure, météo, marchés, système, journal).
// Sans cadre : texte vert phosphore. Visibles par défaut, masqués seulement en .pre (boot).
// Chaque source charge en parallèle dès l’ouverture et signale sa fin à la séquence de démarrage (report).
import { proxmoxModel } from '../../proxmox.js';

const p2 = x => String(x).padStart(2, '0');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v, d) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
export const bar = (p, L = 14) => { const f = Math.max(0, Math.min(L, Math.round((p || 0) / 100 * L))); return '█'.repeat(f) + '░'.repeat(L - f); };
const tz = (n, z) => n.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: z });
const deg = v => Number.isFinite(+v) ? String(Math.round(+v)).replace('-', '−') + '°' : '—';

// Codes WMO (Open-Meteo) → libellé court.
const WMO = c => c === 0 ? 'CLAIR' : c <= 2 ? 'ÉCLAIRCIES' : c === 3 ? 'COUVERT' : c <= 48 ? 'BROUILLARD' : c <= 57 ? 'BRUINE' : c <= 67 ? 'PLUIE' : c <= 77 ? 'NEIGE' : c <= 82 ? 'AVERSES' : c <= 86 ? 'NEIGE' : 'ORAGE';
// États météo Home Assistant → libellé court.
const HA_SKY = { 'clear-night': 'CLAIR', cloudy: 'NUAGEUX', fog: 'BROUILLARD', hail: 'GRÊLE', lightning: 'ORAGE', 'lightning-rainy': 'ORAGE', partlycloudy: 'ÉCLAIRCIES', pouring: 'AVERSES', rainy: 'PLUIE', snowy: 'NEIGE', 'snowy-rainy': 'NEIGE FONDUE', sunny: 'ENSOLEILLÉ', windy: 'VENT', exceptional: 'ALERTE' };
export const skyOf = s => HA_SKY[s] || String(s || '').toUpperCase();
const CITIES = [['PARIS', 'PAR', 48.85, 2.35], ['LONDRES', 'LON', 51.51, -0.13], ['NEW YORK', 'NYC', 40.71, -74.01], ['TOKYO', 'TYO', 35.68, 139.69]];

// Marchés : VALEURS SIMULÉES (aucune API de cotations sans clé n’est branchée pour l’instant).
// Base + variation du jour, avec une petite oscillation pour l’ambiance. À remplacer par une vraie source.
const MARKETS = [['CAC 40', 'CAC', 7842, 2, .62], ['S&P 500', 'S&P', 6912, 2, .41], ['NIKKEI', 'NKY', 41205, 0, -.37], ['BTC', 'BTC', 98340, 0, 1.92]];
function simulatedMarkets(n) {
  const t = n.getTime() / 1000, w = (k, p) => Math.sin(t / k + p);
  return MARKETS.map(([name, short, base, d, chg], i) => {
    const f = .0015 * w(5 + i, i) + .0008 * w(1.1 + i / 3, i * 2), p = chg + f * 100;
    return { name, short, value: fmt(base * (1 + f), d), delta: (p >= 0 ? '▲ +' : '▼ ') + fmt(p, 2) + ' %', up: p >= 0 };
  });
}
// Journal : entrées simulées, utilisées seulement si Home Assistant ne fournit rien.
const SIM_EVENTS = [['HA', 'porte entrée', 'fermée'], ['NAS', 'snapshot pve-01', 'ok'], ['RSS', 'flux', '+3 articles'], ['DNS', 'requêtes bloquées', '1 204'], ['CRON', 'backup-photos', '42 %'], ['ÉNERGIE', 'conso maison', '1,8 kW']];
const JOURNAL_DOMAINS = /^(light|switch|binary_sensor|lock|cover|climate|media_player|person|alarm_control_panel|automation|vacuum|fan)\./;

export function createHud(root, { sources, report = () => {}, compact = false }) {
  const st = { cities: null, home: null, sys: null, journal: [] };
  const timers = [];
  const q = sel => root.querySelectorAll(sel);
  const put = (k, v) => { for (const el of q('[data-k="' + k + '"]')) if (el.textContent !== v) el.textContent = v; };
  const html = (k, v) => { for (const el of q('[data-k="' + k + '"]')) if (el.innerHTML !== v) el.innerHTML = v; };

  // Météo de la maison : l’entité weather de Home Assistant (celle du widget Météo).
  function readHome() {
    const w = sources?.status?.ha === 'connected' ? sources.states?.('weather')?.[0] : null;
    st.home = w ? { temp: w.attributes?.temperature, sky: skyOf(w.state), hum: w.attributes?.humidity, wind: w.attributes?.wind_speed } : null;
  }
  async function loadCities() {
    try {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + CITIES.map(c => c[2]).join(',') + '&longitude=' + CITIES.map(c => c[3]).join(',') + '&current=temperature_2m,weather_code&timezone=auto';
      const r = await fetch(url); if (!r.ok) throw new Error(r.status);
      const data = [].concat(await r.json());
      st.cities = CITIES.map(([name, short], i) => ({ name, short, temp: data[i]?.current?.temperature_2m, sky: WMO(data[i]?.current?.weather_code ?? 3) }));
      return true;
    } catch { return false; }
  }
  function readSystem() {
    let m; try { m = proxmoxModel(sources); } catch { m = null; }
    const node = m?.nodes?.[0];
    if (!node) { st.sys = null; return; }
    const guests = m.guests || [];
    st.sys = { name: String(node.name || 'PVE').toUpperCase(), cpu: node.cpu, mem: node.mem, disk: node.disk, net: node.netIn, uptime: node.uptime,
      running: guests.filter(g => g.running).length, total: guests.length, guests: guests.slice(0, 9).map(g => ({ name: g.name, on: !!g.running })) };
  }
  // Journal : derniers changements d’état Home Assistant (vrais événements). Simulé seulement si vide.
  function readJournal(n) {
    const states = sources?.data?.states || [];
    const list = states.filter(s => JOURNAL_DOMAINS.test(s.entity_id) && s.last_changed).sort((a, b) => b.last_changed.localeCompare(a.last_changed)).slice(0, 5).reverse();
    if (list.length) {
      st.journal = list.map(s => { const d = new Date(s.last_changed);
        return { time: p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()), src: s.entity_id.startsWith('binary_sensor') ? 'CAPTEUR' : 'HA', what: String(s.attributes?.friendly_name || s.entity_id).toLowerCase(), val: haValue(s) }; });
      return;
    }
    const jk = Math.floor(n.getTime() / 3200);
    st.journal = [4, 3, 2, 1, 0].map(d => { const i = jk - d, e = SIM_EVENTS[((i % SIM_EVENTS.length) + SIM_EVENTS.length) % SIM_EVENTS.length], ts = new Date(i * 3200);
      return { time: p2(ts.getHours()) + ':' + p2(ts.getMinutes()) + ':' + p2(ts.getSeconds()), src: e[0], what: e[1], val: e[2] }; });
  }
  const haValue = s => ({ on: 'allumé', off: 'éteint', open: 'ouvert', closed: 'fermé', locked: 'verrouillé', unlocked: 'déverrouillé', home: 'présent', not_home: 'absent', playing: 'lecture', paused: 'pause', idle: 'veille', heat: 'chauffe' }[s.state] || s.state);

  function tick() {
    const n = new Date();
    put('hh', p2(n.getHours())); put('mm', p2(n.getMinutes())); put('ss', p2(n.getSeconds()));
    put('date', n.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));
    put('tzL', tz(n, 'Europe/London')); put('tzN', tz(n, 'America/New_York')); put('tzT', tz(n, 'Asia/Tokyo'));
    const mk = simulatedMarkets(n);
    html('markets', mk.map(m => `<div class="jv-mk"><span>${esc(m.name)}</span><span class="g">${m.value}</span><span class="${m.up ? 'up' : 'down'}">${m.delta}</span></div>`).join(''));
    html('markets-mini', [mk[0], mk[3]].map(m => `<div>${m.short} <span class="${m.up ? 'up' : 'down'}">${m.delta}</span></div>`).join(''));
  }
  function slow() {
    readHome(); readSystem(); readJournal(new Date());
    const h = st.home;
    put('home-t', h ? deg(h.temp) : '—'); put('home-sky', h ? h.sky + (h.hum != null ? ' · ' + Math.round(h.hum) + ' %' : '') : 'MÉTÉO INDISPONIBLE');
    const cities = st.cities || CITIES.map(([name, short]) => ({ name, short }));
    html('cities', cities.map(c => `<div>${c.name} <span class="g">${c.temp == null ? '—' : deg(c.temp) + ' ' + c.sky}</span></div>`).join(''));
    html('cities-mini', `<div><b class="c g">${h ? deg(h.temp) : '—'}</b> MAISON</div>` + cities.slice(0, 2).map(c => `<div>${c.short} <span class="g">${c.temp == null ? '—' : deg(c.temp)}</span></div>`).join(''));
    const s = st.sys, pct = v => v == null ? '—' : Math.round(v) + '%';
    put('sys-name', 'SYSTÈME · ' + (s?.name || 'PROXMOX'));
    html('sys', s ? `<div>CPU <span class="g">${bar(s.cpu)}</span> ${pct(s.cpu)}</div><div>RAM <span class="g">${bar(s.mem)}</span> ${pct(s.mem)}</div><div>NET <span class="g">${bar(Math.min(100, (s.net || 0) / 3))}</span> ${s.net == null ? '—' : Math.round(s.net) + 'M'}</div><div class="dim">CT ${s.running}/${s.total} · LAT ${latency} MS</div>`
      : '<div class="dim">PROXMOX NON CONNECTÉ</div>');
    html('sys-mini', s ? `<div>CPU <span class="g">${pct(s.cpu)}</span></div><div>RAM <span class="g">${pct(s.mem)}</span></div><div>CT <span class="g">${s.running}/${s.total}</span> · ${latency} MS</div>` : '<div>—</div>');
    const ops = [.35, .5, .65, .82, 1];
    html('journal', st.journal.map((e, i) => `<div style="opacity:${ops[i + 5 - st.journal.length]}"><span class="t">${e.time}</span> ${esc(e.src)} · ${esc(e.what)} · <span class="g">${esc(e.val)}</span></div>`).join(''));
  }
  // Latence : aller-retour vers Cockpit (pas de ping réseau en boucle : mesuré toutes les 15 s).
  let latency = '—';
  async function ping() { const t0 = performance.now(); try { await fetch('/api/voice/tools', { credentials: 'same-origin', cache: 'no-store' }); latency = Math.round(performance.now() - t0); } catch { latency = '—'; } }

  // Démarrage : tout en parallèle, chaque source rapporte sa ligne quand elle a fini.
  const ha = sources?.status?.ha === 'connected';
  report(ha ? 'OK' : 'ERR', ha ? 'home assistant · ' + (sources.data?.states?.length || 0) + ' entités' : 'home assistant · non connecté');
  readHome(); report(st.home ? 'OK' : 'ERR', st.home ? 'météo maison · ' + deg(st.home.temp) : 'météo maison · indisponible');
  readSystem(); report(st.sys ? 'OK' : 'ERR', st.sys ? 'proxmox · ' + st.sys.name.toLowerCase() : 'proxmox · non trouvé dans home assistant');
  report('OK', 'marchés · valeurs simulées');
  loadCities().then(ok => { report(ok ? 'OK' : 'ERR', ok ? 'météo · ' + CITIES.length + ' villes' : 'météo · open-meteo injoignable'); slow(); });
  ping().then(() => slow());
  tick(); slow();
  timers.push(setInterval(tick, 1000), setInterval(slow, 3200), setInterval(loadCities, 15 * 60e3), setInterval(ping, 15e3));
  return { destroy() { timers.forEach(clearInterval); }, system: () => st.sys, home: () => st.home, compact };
}

// Gabarits : desktop (blocs aux coins) et mobile (4 mini blocs autour de l’œil).
export const hudDesktopHTML = () => `
<div class="hc tl jv-clock"><div class="amb"><div class="lb">■ HEURE LOCALE · PARIS</div><div class="jv-time"><span class="c g"><span data-k="hh">--</span>:<span data-k="mm">--</span></span><span class="c jv-ss" data-k="ss">--</span></div>
<div class="m jv-date" data-k="date"></div><div class="m jv-tz">LON <span data-k="tzL"></span> · NYC <span data-k="tzN"></span> · TYO <span data-k="tzT"></span></div></div></div>
<div class="hc tr jv-wx"><div class="amb" style="--d:1"><div class="lb">MÉTÉO · MAISON ■</div><div class="jv-wx-main"><span class="m jv-sky" data-k="home-sky"></span><span class="c g jv-big" data-k="home-t">—</span></div><div class="m jv-cities" data-k="cities"></div></div></div>
<div class="hc nb jv-journal"><div class="amb" style="--d:2.5"><div class="lb">JOURNAL · ÉVÉNEMENTS ■</div><div class="m jv-jr" data-k="journal" aria-live="off"></div></div></div>
<div class="hc bl jv-markets"><div class="amb" style="--d:2"><div class="lb">■ MARCHÉS</div><div class="m jv-mks" data-k="markets"></div></div></div>
<div class="hc br jv-sys"><div class="amb" style="--d:3"><div class="lb" data-k="sys-name">SYSTÈME</div><div class="m jv-sysl" data-k="sys"></div></div></div>`;
export const hudMobileHTML = () => `
<div class="amb m jv-mini" style="left:16px;top:0"><div class="lb">■ MÉTÉO</div><div data-k="cities-mini"></div></div>
<div class="amb m jv-mini r" style="right:16px;top:0;--d:1"><div class="lb">SYSTÈME ■</div><div data-k="sys-mini"></div></div>
<div class="amb m jv-mini" style="left:16px;bottom:2px;--d:2"><div class="lb">■ MARCHÉS</div><div data-k="markets-mini"></div></div>
<div class="amb m jv-mini r" style="right:16px;bottom:2px;--d:3"><div class="lb">HORLOGES ■</div><div>NYC <span class="g" data-k="tzN"></span></div><div>TYO <span class="g" data-k="tzT"></span></div></div>`;
