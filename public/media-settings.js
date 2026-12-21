// CO-127 : Paramètres › Médias — Seerr (seul réglage nécessaire : ses serveurs Sonarr sont détectés), et un Sonarr
// facultatif non relié à Seerr ; enregistrés sur le serveur Cockpit
// (communes à tous les appareils). Les clés sont en écriture seule : le formulaire ne les reçoit jamais.
// Utilisées par les modules « À venir » (prochaines sorties) et « À traiter » (demandes Seerr en échec).
import { esc, icon } from './core.js';

async function api(method, path, body) {
  const r = await fetch('/api/media-settings' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').');
  return data;
}

export function mediaSettingsCard() {
  return `<section class="settings-card"><div class="settings-service"><span class="settings-service-icon">${icon('play')}</span><div><h4>Médias</h4><p>Seerr (et ses serveurs Sonarr) : prochaines sorties (« À venir ») et demandes en échec (« À traiter »).</p></div></div><button type="button" class="button settings-pill" data-action="media-settings">Configurer Seerr ${icon('chevron')}</button></section>`;
}

const keyState = s => !s.keySet ? 'Aucune clé' : s.keySource === 'Paramètres' ? 'Clé enregistrée ici' : 'Clé lue dans ' + s.keySource;
function fields(id, s) {
  return `<label class="settings-field">Adresse de l’API<input name="${id}.url" type="url" value="${esc(id === 'seerr' ? s.url || s.suggested : s.url || '')}" placeholder="${esc(s.suggested)}" autocomplete="off"><small class="settings-help">Adresse jointe par le serveur Cockpit (réseau local).</small></label>
<label class="settings-field">Adresse pour les liens (facultative)<input name="${id}.webUrl" type="url" value="${esc(s.webUrl || '')}" placeholder="Vide = adresse de l’API" autocomplete="off"><small class="settings-help">Adresse publique ouverte au clic sur une fiche, si l’API n’est joignable qu’en local.</small></label>
<label class="settings-field">Clé API<input name="${id}.key" type="password" autocomplete="new-password" placeholder="${esc(keyState(s))} · coller pour remplacer"><small class="settings-help">${esc(s.keyHelp)}. Gardée sur le serveur, jamais renvoyée au navigateur.</small></label>
${s.keySource === 'Paramètres' ? `<label class="settings-row"><span>Effacer la clé enregistrée</span><input type="checkbox" name="${id}.clear"></label>` : ''}
<div class="settings-buttons"><button type="button" class="button settings-pill" data-media-test="${id}">Tester ${esc(s.label)}</button></div>`;
}
// Sonarr trouvés dans Seerr (Paramètres › Services de Seerr) : rien à saisir, ils sont lus avec la seule clé Seerr.
export function detectedHTML(sonarr = {}) {
  const list = sonarr.detected || [], notes = sonarr.notes || [];
  if (list.length) return `<ul class="media-detected">${list.map(d => `<li>${icon('check')}<b>${esc(d.name)}</b><span>${esc(d.url)}</span>${d.is4k ? '<small>4K</small>' : ''}</li>`).join('')}</ul>`;
  return `<p class="settings-help media-detected-none">${esc(notes.find(n => /Seerr/.test(n)) || 'Enregistrez Seerr pour détecter ses serveurs Sonarr.')}</p>`;
}
export function mediaSettingsForm(services) {
  const seerr = services.seerr, sonarr = services.sonarr, detected = (sonarr.detected || []).length;
  return `<form class="media-settings" novalidate>
<section class="settings-card" data-media="seerr"><h3>${esc(seerr.label)} <small class="media-state ${seerr.configured ? 'is-ok' : ''}">${seerr.configured ? 'Configuré' : 'À configurer'}</small></h3>
<p class="settings-help">Seul réglage nécessaire : avec la clé de Seerr, Cockpit lit ses demandes et sa watchlist, et retrouve tous les serveurs Sonarr qui y sont déclarés (HD, 4K…).</p>
<div class="settings-list">${fields('seerr', seerr)}</div>
<h4 class="media-sub">Sonarr détectés dans Seerr</h4><div data-media-detected>${detectedHTML(sonarr)}</div></section>
<details class="settings-card media-extra" data-media="sonarr"${sonarr.url && !detected ? ' open' : ''}><summary><h3>Sonarr non relié à Seerr <small class="media-state ${sonarr.configured ? 'is-ok' : 'is-off'}">${sonarr.configured ? 'Ajouté' : 'Facultatif'}</small></h3></summary>
<p class="settings-help">Seulement pour un Sonarr que Seerr ne connaît pas : il s’ajoute aux serveurs détectés.</p>
<div class="settings-list">${fields('sonarr', sonarr)}</div></details>
<p class="form-status" role="status"></p><div class="settings-buttons"><button class="button primary">Enregistrer</button></div></form>`;
}

// Corps du PUT : adresses telles que saisies ; clé seulement si elle a été collée (null si « Effacer » est coché).
export function collectMediaSettings(form) {
  const fd = new FormData(form), body = {};
  for (const id of ['sonarr', 'seerr']) {
    if (!form.querySelector(`[data-media="${id}"]`)) continue;
    const key = String(fd.get(id + '.key') || '').trim();
    body[id] = { url: String(fd.get(id + '.url') || ''), webUrl: String(fd.get(id + '.webUrl') || '') };
    if (key) body[id].key = key; else if (fd.has(id + '.clear')) body[id].key = null;
  }
  return body;
}

export async function openMediaSettings({ showModal, modal, toast, onSaved = () => {} }) {
  let data;
  try { data = await api('GET', ''); } catch (error) { toast(error.message); return; }
  showModal('Médias', 'Seerr et ses serveurs Sonarr', mediaSettingsForm(data.services), 'media-settings', true);
  const form = modal.querySelector('form.media-settings'), status = form.querySelector('.form-status');
  const save = async () => {
    const saved = await api('PUT', '', collectMediaSettings(form));
    for (const input of form.querySelectorAll('input[type=password]')) input.value = '';
    form.querySelector('[data-media-detected]').innerHTML = detectedHTML(saved.services.sonarr);
    for (const [id, s] of Object.entries(saved.services)) {
      const badge = form.querySelector(`[data-media="${id}"] .media-state`); if (badge) { badge.textContent = id === 'sonarr' ? (s.configured ? 'Ajouté' : 'Facultatif') : s.configured ? 'Configuré' : 'À configurer'; badge.classList.toggle('is-ok', s.configured); }
      const key = form.querySelector(`[name="${id}.key"]`); if (key) key.placeholder = keyState(s) + ' · coller pour remplacer';
    }
    onSaved();
    return saved;
  };
  form.addEventListener('submit', async event => {
    event.preventDefault(); event.stopPropagation(); status.textContent = 'Enregistrement…';
    try { await save(); modal.close(); toast('Réglages médias enregistrés.'); } catch (error) { status.textContent = error.message; }
  });
  form.addEventListener('click', async event => {
    const test = event.target.closest('[data-media-test]'); if (!test) return;
    event.preventDefault(); event.stopPropagation(); test.disabled = true; status.textContent = 'Test en cours…';
    try {
      await save(); const r = await api('POST', '/test', { service: test.dataset.mediaTest }); status.textContent = r.message;
      if (r.detected) form.querySelector('[data-media-detected]').innerHTML = detectedHTML({ detected: r.detected });
    }
    catch (error) { status.textContent = error.message; }
    finally { test.disabled = false; }
  });
}
