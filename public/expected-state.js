// CO-163 : état attendu d'un appareil juste après une commande. L'écran l'affiche tout de suite, sans attendre la réponse de
// Home Assistant (souvent une demi-seconde, parfois plusieurs) ; data.js le remplace par l'état réel, ou revient en arrière.
const ON = ['light', 'switch', 'input_boolean', 'fan', 'siren', 'humidifier', 'automation'];
// Une réponse qui ne correspond pas encore (variation progressive, premier de deux appuis) est retenue ce temps-là, au plus.
export const holdFor = domain => domain === 'media_player' ? 6000 : 3000;

// Champs que la commande va changer : { state?, attributes?, hint? } ; null = rien de prévisible, on attend la réponse.
// hint : affiché sans être exigé de la réponse (dernière intensité connue d'une lampe qu'on rallume).
export function expectedPatch(st, service, data = {}, level = null, now = Date.now()) {
  const domain = st.entity_id.split('.')[0], a = st.attributes || {};
  if (['unavailable', 'unknown'].includes(st.state) && domain !== 'scene') return null;
  if (domain === 'scene') return service === 'turn_on' ? { state: new Date(now).toISOString() } : null;
  if (ON.includes(domain)) {
    const on = service === 'toggle' ? st.state !== 'on' : service === 'turn_on' ? true : service === 'turn_off' ? false : null;
    if (on === null) return null;
    if (!on || data.brightness_pct === 0) return { state: 'off' };
    const attributes = {};
    if (data.brightness_pct != null) attributes.brightness = Math.round(data.brightness_pct * 2.55);
    if (data.color_temp_kelvin) Object.assign(attributes, { color_mode: 'color_temp', color_temp_kelvin: data.color_temp_kelvin });
    if (data.rgb_color) Object.assign(attributes, { color_mode: 'rgb', rgb_color: data.rgb_color });
    return { state: 'on', attributes, ...(st.state !== 'on' && level != null && !attributes.brightness ? { hint: { brightness: level } } : {}) };
  }
  if (domain === 'climate') return service === 'set_temperature' && data.temperature != null ? { attributes: { temperature: data.temperature } } : service === 'set_hvac_mode' ? { state: data.hvac_mode } : service === 'turn_off' ? { state: 'off' } : null;
  if (domain === 'cover') { const open = service === 'toggle' ? st.state === 'closed' : service === 'open_cover' ? true : service === 'close_cover' ? false : null; return open === null ? null : { state: open ? 'opening' : 'closing' }; }
  if (domain === 'lock') return ['lock', 'unlock'].includes(service) ? { state: service + 'ing' } : null;
  if (domain === 'media_player') {
    if (service === 'media_play_pause' && ['playing', 'paused'].includes(st.state)) {
      const playing = st.state === 'playing', since = Date.parse(a.media_position_updated_at);
      const position = (Number(a.media_position) || 0) + (playing && Number.isFinite(since) ? Math.max(0, (now - since) / 1000) : 0);
      return { state: playing ? 'paused' : 'playing', attributes: a.media_position == null ? {} : { media_position: position, media_position_updated_at: new Date(now).toISOString() } };
    }
    if (service === 'media_seek') return { attributes: { media_position: data.seek_position, media_position_updated_at: new Date(now).toISOString() } };
    if (service === 'volume_set') return { attributes: { volume_level: data.volume_level } };
    if (service === 'shuffle_set') return { attributes: { shuffle: data.shuffle } };
    if (service === 'repeat_set') return { attributes: { repeat: data.repeat } };
    if (service === 'select_source') return { attributes: { source: data.source } };
  }
  return null;
}
export const applyPatch = (st, patch) => ({ ...st, ...(patch.state != null ? { state: patch.state } : {}), attributes: { ...st.attributes, ...patch.hint, ...patch.attributes } });
const END = { locking: 'locked', unlocking: 'unlocked', opening: 'open', closing: 'closed' }; // certains appareils sautent la transition
// La réponse confirme-t-elle ce qui est affiché ? Les nombres tolèrent les arrondis de l'appareil ; la position de lecture n'en fait pas partie.
export function confirms(st, patch) {
  if (st.entity_id?.startsWith('scene.')) return true;
  if (patch.state != null && st.state !== patch.state && st.state !== END[patch.state]) return false;
  return Object.entries(patch.attributes || {}).every(([key, value]) => {
    if (key.startsWith('media_position') || Array.isArray(value)) return true;
    const real = st.attributes?.[key];
    return typeof value === 'number' ? Math.abs(Number(real) - value) <= (key === 'brightness' ? 4 : key === 'volume_level' ? 0.03 : key === 'color_temp_kelvin' ? 120 : 0.01) : real === value;
  });
}
