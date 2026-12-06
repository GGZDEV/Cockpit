// CO-65 : ContextModule — cartes contextuelles affichées quand JARVIS appelle un outil (pas sur mots-clés).
// Types : radio, spotify, home, server, weather. Rendu une fois (animation d’apparition), puis mises à jour en place.
import { radioState, radioControl } from '../../radio.js';
import { bar, skyOf } from './hud.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const deg = v => Number.isFinite(+v) ? (Math.round(+v * 10) / 10).toString().replace('.', ',').replace('-', '−') : '—';
const EQ = n => Array.from({ length: n }, (_, i) => `<span class="eqb" style="height:${[34, 22, 30, 18, 26, 32][i % 6]}px;animation-delay:${[0, .2, .1, .3, .05, .25][i % 6]}s"></span>`).join('');

// Outil appelé par l’agent → type de module (null : pas de module).
export function moduleFor(name) {
  if (/^radio_/.test(name)) return 'radio';
  if (/^spotify/.test(name)) return 'spotify';
  if (/^maison_/.test(name)) return 'home';
  if (/^(proxmox|serveur|systeme)/.test(name)) return 'server';
  if (name === 'meteo') return 'weather';
  return null;
}

// Crée la carte. ctx = { sources, hud, args, result, close } ; renvoie { el, type, update, destroy }.
export function createContextModule(type, ctx) {
  const el = document.createElement('section');
  el.className = 'card jv-card'; el.dataset.type = type;
  const title = { radio: 'RADIO · EN DIRECT', spotify: 'SPOTIFY · LECTURE', home: 'MAISON', server: 'SERVEUR', weather: 'MÉTÉO · MAISON' }[type];
  el.innerHTML = `<div class="ch"><span data-k="title">■ ${title}</span><button type="button" class="x" aria-label="Fermer le module">×</button></div><div class="jv-body"></div>`;
  el.querySelector('.x').addEventListener('click', () => ctx.close?.());
  const body = el.querySelector('.jv-body');
  const states = () => ctx.sources?.data?.states || [];
  const stateOf = id => states().find(s => s.entity_id === id);
  let update = () => {};

  if (type === 'radio') {
    body.innerHTML = `<div class="jv-row"><div class="jv-grow"><div class="c g jv-st" data-k="station"></div><div class="lb" data-k="sub"></div></div><div class="jv-eq">${EQ(6)}</div></div>
<div class="jv-ctl"><button type="button" class="btn" data-act="toggle" aria-label="Pause">⏸</button><div class="jv-grow"></div><span class="lb" data-k="now"></span></div>`;
    body.querySelector('[data-act=toggle]').addEventListener('click', async () => {
      try { if (radioState.playing) radioControl.stop(); else await radioControl.play(''); } catch (e) { ctx.toast?.(e.message); }
      update();
    });
    update = () => {
      const s = radioState.station;
      set('station', s?.name || ctx.result?.station || '—');
      set('sub', ['FLUX WEB', s?.country || ctx.result?.pays].filter(Boolean).join(' · ').toUpperCase());
      set('now', radioState.error ? 'HORS LIGNE' : radioState.loading ? 'CONNEXION…' : radioState.playing ? (radioState.title || 'EN DIRECT').toUpperCase().slice(0, 40) : 'EN PAUSE');
      const b = body.querySelector('[data-act=toggle]'); b.textContent = radioState.playing ? '⏸' : '▶'; b.setAttribute('aria-label', radioState.playing ? 'Pause' : 'Lecture');
      body.querySelector('.jv-eq').classList.toggle('is-off', !radioState.playing);
    };
  } else if (type === 'home') {
    // Appareils concernés : ceux de la commande, sinon ceux trouvés par la recherche. États lus en direct.
    const ids = [].concat(ctx.args?.entites || (ctx.result?.resultats || []).map(r => r.id)).map(String).slice(0, 8);
    const room = (ctx.result?.resultats || []).find(r => r.piece)?.piece;
    set('title', '■ MAISON' + (room ? ' · ' + String(room).toUpperCase() : ''));
    update = () => {
      const rows = ids.map(stateOf).filter(Boolean);
      const lamp = s => ['light', 'switch', 'fan'].includes(s.entity_id.split('.')[0]);
      const heat = rows.find(s => s.entity_id.startsWith('climate.')) || (ctx.sources?.states?.('climate') || [])[0];
      body.innerHTML = rows.map(s => { const on = s.state === 'on', isLamp = lamp(s), t = s.attributes?.current_temperature ?? (s.attributes?.unit_of_measurement === '°C' ? s.state : null);
        return `<div class="jv-room"><span class="jv-dot ${isLamp && on ? 'on' : ''}" aria-hidden="true">${isLamp ? (on ? '●' : '○') : '·'}</span><span class="jv-rn">${esc(s.attributes?.friendly_name || s.entity_id)}</span><span class="m jv-rs ${on ? 'on' : ''}">${isLamp ? (on ? 'ALLUMÉ' : 'ÉTEINT') : esc(String(s.state).toUpperCase())}</span><span class="c g">${t != null ? deg(t) + '°' : ''}</span></div>`; }).join('') || '<div class="lb">AUCUN APPAREIL</div>';
      if (heat?.attributes?.temperature != null) {
        const sp = +heat.attributes.temperature;
        body.insertAdjacentHTML('beforeend', `<div class="jv-heat"><span class="lb ${ctx.args?.action === 'temperature' ? 'hi' : ''}">CHAUFFAGE</span><div class="jv-track"><div style="width:${Math.max(5, Math.min(100, (sp - 14) * 12))}%"></div></div><span class="c g">${deg(sp)}°</span></div>`);
      }
    };
  } else if (type === 'weather') {
    update = () => {
      const w = ctx.sources?.states?.('weather')?.[0], a = w?.attributes || {}, r = ctx.result || {};
      const hourly = (w && ctx.sources.forecastFor?.(w, 'hourly')?.items) || [];
      const items = hourly.length ? hourly.slice(0, 5).map(f => [String(new Date(f.datetime).getHours()).padStart(2, '0') + 'H', f.temperature])
        : (r.previsions || []).slice(0, 5).map(f => [new Date(f.date).toLocaleDateString('fr-FR', { weekday: 'short' }).toUpperCase(), f.max]);
      body.innerHTML = `<div class="jv-row b"><span class="c g jv-big">${deg(a.temperature ?? r.temperature)}°</span><span class="lb">${esc(skyOf(w?.state || r.ciel))} · HUM ${a.humidity ?? r.humidite ?? '—'} % · VENT ${Math.round(a.wind_speed ?? r.vent_kmh ?? 0)} KM/H</span></div>
<div class="jv-hours">${items.map(([h, t]) => `<div><div class="lb">${esc(h)}</div><div class="c g">${deg(t)}°</div></div>`).join('')}</div>`;
    };
  } else if (type === 'server') {
    update = () => {
      const s = ctx.hud?.system();
      if (!s) { body.innerHTML = '<div class="lb">PROXMOX NON CONNECTÉ</div>'; return; }
      set('title', '■ SERVEUR · ' + s.name);
      const up = s.uptime ? Math.floor(s.uptime / 86400) + 'J ' + String(Math.floor(s.uptime % 86400 / 3600)).padStart(2, '0') + 'H' : '—';
      body.innerHTML = `<div class="m jv-srv"><div>CPU  <span class="g">${bar(s.cpu)}</span> ${Math.round(s.cpu ?? 0)} %</div><div>RAM  <span class="g">${bar(s.mem)}</span> ${Math.round(s.mem ?? 0)} %</div><div>DISK <span class="g">${bar(s.disk)}</span> ${Math.round(s.disk ?? 0)} %</div>
<div class="jv-cts">${s.guests.map(g => `<span><span class="${g.on ? 'on' : 'off'}">●</span> ${esc(g.name)}</span>`).join('')}</div><div class="dim">UPTIME ${up}</div></div>`;
    };
  } else if (type === 'spotify') {
    // Données du module Spotify de Cockpit ; progression interpolée chaque seconde entre deux rafraîchissements.
    body.innerHTML = `<div class="jv-row"><div class="jv-cover">${EQ(3)}</div><div class="jv-grow" style="min-width:0"><div class="c g jv-track-t" data-k="track"></div><div class="lb" data-k="artist"></div></div></div>
<div class="jv-prog m"><span data-k="pos">0:00</span><div class="jv-track"><div data-k="bar"></div></div><span class="dim" data-k="dur">0:00</span></div>
<div class="jv-ctl"><button type="button" class="btn" data-sp="previous" aria-label="Morceau précédent">⏮</button><button type="button" class="btn" data-sp="toggle" aria-label="Pause">⏸</button><button type="button" class="btn" data-sp="next" aria-label="Morceau suivant">⏭</button><div class="jv-grow"></div><span class="lb" data-k="device"></span></div>`;
    const mmss = ms => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    let seen = null, seenAt = 0;
    body.addEventListener('click', async event => {
      const b = event.target.closest('[data-sp]'); if (!b) return;
      const d = ctx.sources?.data?.spotify || {}, cmd = b.dataset.sp === 'toggle' ? (d.playing ? 'pause' : 'play') : b.dataset.sp;
      try { await ctx.sources.api('spotify/command/' + cmd, { method: 'POST', body: '{}' }); await ctx.sources.refresh?.(); } catch (e) { ctx.toast?.(e.message); }
      update();
    });
    update = () => {
      const d = ctx.sources?.data?.spotify || {}, t = d.track || {};
      if (d !== seen) { seen = d; seenAt = Date.now(); }
      const pos = Math.min(t.durationMs || 0, (d.progressMs || 0) + (d.playing ? Date.now() - seenAt : 0));
      set('track', t.title || 'AUCUNE LECTURE');
      set('artist', [t.artist, t.album].filter(Boolean).join(' · ').toUpperCase());
      set('pos', mmss(pos)); set('dur', mmss(t.durationMs));
      el.querySelector('[data-k="bar"]').style.width = (t.durationMs ? pos / t.durationMs * 100 : 0).toFixed(1) + '%';
      set('device', String(d.device?.name || '').toUpperCase().slice(0, 18));
      const b = body.querySelector('[data-sp=toggle]'); b.textContent = d.playing ? '⏸' : '▶'; b.setAttribute('aria-label', d.playing ? 'Pause' : 'Lecture');
      body.querySelector('.jv-cover').classList.toggle('is-off', !d.playing);
    };
  }
  function set(k, v) { const n = el.querySelector('[data-k="' + k + '"]'); if (n && n.textContent !== v) n.textContent = v; }
  update();
  const timer = setInterval(() => update(), type === 'spotify' ? 1000 : 2000);
  return { el, type, update, destroy() { clearInterval(timer); } };
}
