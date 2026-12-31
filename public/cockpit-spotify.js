// CO-102 : Spotify intégré à Cockpit, côté navigateur.
// Le serveur Cockpit garde l'appli et le compte Spotify ; ici : l'état de lecture (interrogé toutes les quelques
// secondes), les commandes du widget, le choix d'une playlist et la carte Paramètres › Spotify.
// Le widget garde son apparence : l'état Spotify est présenté comme un lecteur Home Assistant au rendu habituel.
import { esc, icon } from './core.js';

const FAST = 3000, SLOW = 10000, DEVICES_EVERY = 20000;
const REPEAT_TO_HA = { off: 'off', context: 'all', track: 'one' }, NEXT_REPEAT = { off: 'context', context: 'track', track: 'off' };

export async function spotifyApi(route, { method = 'GET', body } = {}) {
  const r = await fetch('/api/spotify/' + route, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Spotify indisponible (' + r.status + ').'), { status: r.status, code: j.code });
  return j;
}

// Ce que le rendu « lecteur » de Home Assistant attend, à partir de l'état Spotify de Cockpit.
export function haState(player, devices = []) {
  if (!player) return null;
  const t = player.track, d = player.device;
  const list = devices.length ? devices : d ? [d] : [];
  return {
    entity_id: 'media_player.spotify_cockpit', state: !player.active ? 'idle' : player.playing ? 'playing' : 'paused',
    attributes: {
      friendly_name: 'Spotify', app_name: 'Spotify',
      ...(t && player.active ? { media_title: t.title, media_artist: t.artist, media_album_name: t.album, entity_picture: t.art, media_content_id: t.uri, media_duration: t.durationMs / 1000 } : {}),
      media_position: (player.progressMs || 0) / 1000, media_position_updated_at: new Date(player.at || Date.now()).toISOString(),
      ...(d?.volume != null ? { volume_level: d.volume / 100 } : {}),
      shuffle: !!player.shuffle, repeat: REPEAT_TO_HA[player.repeat] || 'off',
      source: d?.name || '', source_list: list.map(x => x.name),
    },
  };
}

export function createCockpitSpotify({ emit = () => {}, toast = () => {}, showModal = () => {}, fetchStatus = true } = {}) {
  const s = { status: null, player: null, devices: [], saved: {}, asked: {}, playlists: null, muted: 0 };
  let timer = 0, devicesAt = 0, lastKey = '', commands = 0; // une lecture partie avant une commande ne remet plus l'ancien état

  const key = p => JSON.stringify(p && [p.active, p.playing, p.track?.uri, p.device?.id, p.device?.volume, p.shuffle, p.repeat, s.devices.map(d => d.id + d.active)]);
  function setPlayer(p, force = false) {
    // Heure de réception locale : la barre de progression avance depuis ce moment (horloges différentes du serveur).
    p = p && { ...p, at: Date.now() };
    const before = s.player, expected = before?.playing ? before.progressMs + (Date.now() - before.at) : before?.progressMs;
    s.player = p;
    const k = key(p), jumped = p && before && Math.abs((p.progressMs || 0) - (expected || 0)) > 3000;
    if (force || k !== lastKey || jumped) { lastKey = k; emit(); }
  }
  async function poll(fresh = false) {
    clearTimeout(timer);
    if (!s.status?.linked) return;
    if (!document.hidden) {
      try {
        if (Date.now() - devicesAt > DEVICES_EVERY) { devicesAt = Date.now(); s.devices = (await spotifyApi('devices')).devices || []; }
        const before = commands, player = await spotifyApi('player' + (fresh ? '?fresh=1' : '')); if (before === commands) setPlayer(player);
      } catch (e) { if (e.code === 'NOT_LINKED' || e.status === 409 && /relié/.test(e.message)) return refreshStatus(); }
    }
    timer = setTimeout(poll, s.player?.playing ? FAST : SLOW);
  }
  async function refreshStatus() {
    try { s.status = await spotifyApi('status'); } catch { s.status = null; } s.asked = true;
    if (s.status?.linked) poll(); else { clearTimeout(timer); s.player = null; }
    emit();
    return s.status;
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && s.status?.linked) poll(); });
  if (fetchStatus) refreshStatus();

  const deviceId = () => s.player?.device?.id || s.devices.find(d => d.active)?.id || s.devices[0]?.id || '';
  async function cmd(name, body = {}, optimistic) {
    commands++; clearTimeout(timer);
    if (optimistic && s.player) { setPlayer({ ...s.player, ...optimistic(s.player) }, true); }
    let done = true;
    try { await spotifyApi('player/' + name, { method: 'POST', body: { deviceId: deviceId(), ...body } }); }
    catch (e) { toast(e.message); done = false; }
    setTimeout(() => poll(true), 700); return done;
  }
  function saved(id) {
    if (!id || s.saved[id] !== undefined || s.asked[id]) return s.saved[id];
    s.asked[id] = true;
    spotifyApi('saved?ids=' + encodeURIComponent(id)).then(j => { if (typeof j.saved?.[id] === 'boolean') { s.saved[id] = j.saved[id]; emit(); } }).catch(() => {});
    return undefined;
  }

  // Commandes du widget (mêmes attributs data-act que le lecteur Home Assistant). Renvoie true si traité.
  async function control(element) {
    const act = element.dataset.act, arg = element.dataset.arg, p = s.player || {};
    if (act === 'media-cmd') {
      if (arg === 'play_pause') return cmd(p.playing ? 'pause' : 'play', {}, () => ({ playing: !p.playing })), true;
      if (arg === 'next' || arg === 'prev') return cmd(arg === 'next' ? 'next' : 'previous'), true;
      if (arg === 'shuffle') return cmd('shuffle', { state: !p.shuffle }, () => ({ shuffle: !p.shuffle })), true;
      if (arg === 'repeat') { const next = NEXT_REPEAT[p.repeat] || 'context'; return cmd('repeat', { state: next }, () => ({ repeat: next })), true; }
    }
    if (act === 'media-vol') { const v = Number(element.value); return cmd('volume', { percent: v }, x => ({ device: x.device && { ...x.device, volume: v } })), true; }
    if (act === 'media-mute') {
      const v = p.device?.volume || 0;
      if (v > 0) s.muted = v;
      const target = v > 0 ? 0 : s.muted || 50;
      return cmd('volume', { percent: target }, x => ({ device: x.device && { ...x.device, volume: target } })), true;
    }
    if (act === 'media-seek') { delete element.dataset.dragging; const sec = Math.max(0, Number(element.value) || 0); return cmd('seek', { positionMs: sec * 1000 }, () => ({ progressMs: sec * 1000 })), true; }
    if (act === 'media-source') {
      const d = s.devices.find(x => x.name === element.value); if (!d) return true;
      try { await spotifyApi('player/transfer', { method: 'POST', body: { deviceId: d.id, play: !!p.playing || !p.active } }); devicesAt = 0; }
      catch (e) { toast(e.message); }
      setTimeout(() => poll(true), 800);
      return true;
    }
    if (act === 'media-like') {
      const id = arg, next = !s.saved[id];
      s.saved[id] = next; emit();
      try { await spotifyApi('saved', { method: 'POST', body: { id, saved: next } }); toast(next ? 'Ajouté à vos titres likés' : 'Retiré de vos titres likés'); }
      catch (e) { s.saved[id] = !next; emit(); toast(e.message); }
      return true;
    }
    if (act === 'media-browse') { browse(); return true; }
    return false;
  }

  // Bibliothèque : vos playlists, lancées sur l'appareil en cours (ou le premier disponible).
  async function browse() {
    const opening = showModal('Vos playlists', '', s.playlists ? '' : '<p class="settings-help">Lecture de vos playlists…</p>', 'media', true);
    try { s.playlists ||= (await spotifyApi('playlists')).playlists || []; }
    catch (e) { return opening.fill(`<p>${esc(e.message)}</p>`); }
    opening.fill(`<div class="media-lib">${s.playlists.map(pl => `<button class="media-item hov" data-spotify-play="${esc(pl.uri)}"><span class="media-thumb">${pl.art ? `<img src="${esc(pl.art)}" alt="" loading="lazy">` : icon('music')}</span><span class="media-item-name">${esc(pl.title)}</span></button>`).join('') || '<p>Aucune playlist.</p>'}</div>`);
  }
  document.addEventListener('click', e => {
    const el = e.target.closest?.('[data-spotify-play]'); if (!el) return;
    e.preventDefault();
    cmd('play', { contextUri: el.dataset.spotifyPlay }).then(done => { if (done) { toast('Lecture lancée.'); el.closest('dialog')?.close?.(); } });
  });

  return {
    linked: () => !!s.status?.linked, get waiting() { return !s.asked }, get status() { return s.status }, get player() { return s.player }, get devices() { return s.devices },
    state: () => haState(s.player, s.devices), saved, control, refreshStatus, poll, browse,
  };
}

// ——— Paramètres › Spotify ———
export function spotifySettingsCard(sp) {
  const st = sp?.status, tag = (on, label) => `<span class="settings-status ${on ? 'is-on' : ''}">${label}</span>`;
  const head = `<div class="settings-service"><span class="settings-service-icon">${icon('music')}</span><div><h4>Spotify</h4><p>Le lecteur du tableau de bord.</p></div>${tag(!!st?.linked, !st ? 'Indisponible' : st.linked ? 'Relié' : st.configured ? 'À relier' : 'Non configuré')}</div>`;
  if (!st) return `<section class="settings-card">${head}<p class="settings-help">Le serveur Cockpit ne répond pas pour Spotify.</p></section>`;
  const redirect = `<label class="settings-field">Adresse de redirection à déclarer dans l’appli Spotify<span class="voice-model-row"><input value="${esc(st.redirectUri)}" readonly data-spotify-redirect><button type="button" class="button settings-pill" data-spotify-act="copy">Copier</button></span></label>`;
  const appForm = `<form data-spotify-form="config" class="settings-ha-form" autocomplete="off">
    <p class="settings-help">Reprenez l’appli Spotify de Home Assistant, ou créez-en une sur <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">developer.spotify.com</a> (« Web API »), et ajoutez-y l’adresse de redirection.</p>
    <div class="settings-list">${redirect}
    <label class="settings-field">Client ID<input name="clientId" placeholder="${esc(st.clientId || '32 caractères')}" spellcheck="false"></label>
    <label class="settings-field">Client secret<input name="clientSecret" type="password" autocomplete="new-password" placeholder="${st.configured ? 'Enregistré · coller pour remplacer' : '32 caractères'}"></label></div>
    <div class="settings-buttons"><button class="button ${st.configured ? '' : 'primary '}settings-pill">${st.configured ? 'Remplacer la clé' : 'Enregistrer'}</button>${st.configured ? '<button type="button" class="button settings-pill" data-spotify-act="forget">Tout oublier</button>' : ''}</div></form>`;
  if (!st.configured) return `<section class="settings-card">${head}${appForm}</section>`;
  const account = st.linked
    ? `<div class="settings-row"><span><span>Compte</span><small>${esc(st.user?.name || 'Compte Spotify')}${st.missingScopes?.length ? ' · autorisations à mettre à jour' : ''}</small></span><span class="settings-buttons">${st.missingScopes?.length ? '<a class="button settings-pill" href="/api/spotify/authorize">Relier de nouveau</a>' : ''}<button type="button" class="button settings-pill" data-spotify-act="unlink">Délier</button></span></div>`
    : `<p class="settings-help">${esc(st.error || 'Dernière étape : autorisez Cockpit sur votre compte (Spotify Premium).')}</p><a class="button primary settings-pill" href="/api/spotify/authorize">Relier mon compte Spotify</a>`;
  return `<section class="settings-card">${head}<div class="settings-list">${account}</div><details class="spotify-app"><summary>Appli Spotify (${esc(st.clientId)})</summary>${appForm}</details></section>`;
}

// Gestion de la carte (délégation globale) ; `rerender` réaffiche les paramètres après un changement.
export function bindSpotifySettings(sp, { toast, rerender }) {
  document.addEventListener('click', async e => {
    const el = e.target.closest?.('[data-spotify-act]'); if (!el) return;
    e.preventDefault();
    const act = el.dataset.spotifyAct;
    try {
      if (act === 'copy') { const v = el.closest('label')?.querySelector('input')?.value || ''; await navigator.clipboard?.writeText(v); el.textContent = 'Copié ✓'; return; }
      if (act === 'unlink') await spotifyApi('link', { method: 'DELETE' });
      if (act === 'forget' && confirm('Oublier l’appli et le compte Spotify de Cockpit ?')) await spotifyApi('config', { method: 'DELETE' });
      await sp.refreshStatus(); rerender();
    } catch (err) { toast(err.message); }
  });
  document.addEventListener('submit', async e => {
    const form = e.target.closest?.('[data-spotify-form="config"]'); if (!form) return;
    e.preventDefault(); e.stopPropagation();
    const fd = new FormData(form), button = form.querySelector('button:not([type])');
    if (button) { button.disabled = true; button.textContent = 'Vérification…'; }
    try { await spotifyApi('config', { method: 'PUT', body: { clientId: String(fd.get('clientId') || '').trim() || undefined, clientSecret: String(fd.get('clientSecret') || '').trim() } }); toast('Appli Spotify enregistrée.'); await sp.refreshStatus(); rerender(); }
    catch (err) { toast(err.message); if (button) { button.disabled = false; button.textContent = 'Réessayer'; } }
  }, true);
}

// Retour de l'autorisation Spotify (/?spotify=linked|error) : message puis adresse nettoyée.
export function spotifyReturn(sp, toast) {
  const params = new URLSearchParams(location.search), v = params.get('spotify');
  if (!v) return;
  params.delete('spotify'); const reason = params.get('reason'); params.delete('reason');
  history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
  if (v === 'linked') sp.refreshStatus().then(st => toast('Spotify relié' + (st?.user?.name ? ' : ' + st.user.name : '') + '.'));
  else toast({ access_denied: 'Autorisation Spotify refusée.', state: 'Lien d’autorisation expiré : recommencez depuis Paramètres › Spotify.', config: 'Enregistrez d’abord l’appli Spotify dans les paramètres.', token: 'Spotify a refusé l’autorisation : vérifiez l’adresse de redirection déclarée dans l’appli.' }[reason] || 'Connexion Spotify interrompue.');
}
