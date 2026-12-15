// CO-114 : application Windows — état de la construction, téléchargement, bandeau « mise à jour disponible ».
// L'interface de Cockpit est servie par le serveur : elle se met à jour toute seule (updates.js). Seule la fenêtre
// Windows (desktop*.cjs) a besoin d'un nouvel exe ; l'application installée se met alors à jour depuis le bandeau.
import { esc, icon, read, write } from './core.js';

export async function windowsAppApi(route = '', method = 'GET') {
  const response = await fetch('/api/windows-app' + (route ? '/' + route : ''), { method, credentials: 'same-origin', cache: 'no-store' });
  let data = {}; try { data = await response.json(); } catch { /* réponse vide */ }
  if (!response.ok) throw Error(data.error || 'Service de l’application Windows indisponible.');
  return data;
}
export function compareVersions(a, b) {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
export const downloadUrl = (kind = '') => '/api/windows-app/download' + (kind ? '?kind=' + kind : '');
const size = n => n > 1e6 ? (n / 1e6).toFixed(0) + ' Mo' : Math.max(1, Math.round(n / 1e3)) + ' ko';
const when = iso => { try { return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
// Application installée : version connue (≥ CO-114), ancienne application (sans appInfo) ou simple navigateur (null).
export async function installedApp() {
  const d = globalThis.window?.metaDesktop; if (!d) return null;
  if (!d.appInfo) return { version: '0.1.0', canUpdate: false, legacy: true };
  try { return await d.appInfo(); } catch { return { version: '0.1.0', canUpdate: false, legacy: true }; }
}
export const updateAvailable = (status, app) => !!(app && status?.latest && compareVersions(status.latest.version, app.version) > 0);

// Panneau « Application Windows » (rail › Réglages et outils) : télécharger, ou mettre à jour depuis l'application.
export function windowsAppHTML(status, app) {
  const latest = status?.latest;
  if (!latest) return `<div class="winapp"><p class="settings-help">Aucune application Windows n’a encore été construite. Elle se construit depuis le projet Cockpit (page Projets › Cockpit › Application Windows).</p></div>`;
  const update = updateAvailable(status, app);
  const mine = app ? `<p class="winapp-line">${icon('check')} Version installée : <b>${esc(app.version)}</b>${update ? ` · <b class="winapp-new">${esc(latest.version)} disponible</b>` : ' · à jour'}</p>` : '';
  const updateBtn = update ? (app.canUpdate ? `<button class="button primary" data-action="windows-app-update">${icon('refresh')} Mettre à jour maintenant</button>`
    : `<p class="settings-help">Cette version de l’application ne sait pas encore se mettre à jour : téléchargez et installez l’installateur une fois (vos réglages sont conservés). Les suivantes s’installeront depuis le bandeau.</p>`) : '';
  return `<div class="winapp">${mine}
    <p class="winapp-line">Dernière version : <b>${esc(latest.version)}</b> · ${esc(when(latest.builtAt))}${latest.commit ? ` · <code>${esc(latest.commit.slice(0, 7))}</code>` : ''}</p>
    ${updateBtn}
    <div class="settings-buttons"><a class="button ${update && app?.canUpdate ? '' : 'primary'}" href="${downloadUrl()}" download target="_blank" rel="noopener">${icon('download')} Installateur · ${esc(size(latest.setup.size))}</a>${latest.portable ? `<a class="button" href="${downloadUrl('portable')}" download target="_blank" rel="noopener">${icon('download')} Version portable (.zip)</a>` : ''}</div>
    <p class="settings-help">L’interface de Cockpit se met à jour seule : l’application n’affiche que le Cockpit hébergé. Une nouvelle version de l’exe n’est utile que lorsque la fenêtre elle-même change. Exe non signé : Windows peut afficher « Windows a protégé votre ordinateur » › Informations complémentaires › Exécuter quand même.</p></div>`;
}

export async function installUpdate(toast) {
  const d = globalThis.window?.metaDesktop;
  if (!d?.installUpdate) { globalThis.window.open(downloadUrl(), '_blank', 'noopener'); return; }
  toast?.('Téléchargement de la mise à jour… Cockpit va se fermer puis se relancer.');
  await d.installUpdate();
}

// Bandeau en haut de la fenêtre de l'application Windows quand une version plus récente est construite.
export function startUpdateBanner({ toast } = {}) {
  if (!globalThis.window?.metaDesktop || !globalThis.document) return;
  let shown = '';
  async function check() {
    if (document.hidden) return;
    let status, app;
    try { [status, app] = await Promise.all([windowsAppApi(), installedApp()]); } catch { return; }
    const version = status.latest?.version;
    const bar = document.getElementById('winapp-banner');
    if (!updateAvailable(status, app) || read('mb.winapp.dismissed', '') === version) { bar?.remove(); shown = ''; return; }
    if (shown === version && bar) return;
    shown = version; bar?.remove();
    const el = document.createElement('div'); el.id = 'winapp-banner'; el.className = 'winapp-banner'; el.setAttribute('role', 'status');
    el.innerHTML = `<span>${icon('download')} Mise à jour de l’application Windows disponible : <b>${esc(version)}</b> (installée : ${esc(app.version)}).</span>
      <button type="button" class="button primary" data-winapp="install">${app.canUpdate ? 'Mettre à jour' : 'Télécharger'}</button><button type="button" class="icon-button" data-winapp="later" aria-label="Plus tard" title="Plus tard">${icon('close')}</button>`;
    el.addEventListener('click', event => {
      const b = event.target.closest('[data-winapp]'); if (!b) return;
      if (b.dataset.winapp === 'later') { write('mb.winapp.dismissed', version); el.remove(); return; }
      b.disabled = true; installUpdate(toast).catch(e => { b.disabled = false; toast?.(e.message); });
    });
    document.body.prepend(el);
  }
  setTimeout(check, 4000); setInterval(check, 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}

// Carte du projet Cockpit (page Projets) : état, « Reconstruire l'exe » et téléchargement.
export function windowsBuildCard(status, error = '') {
  if (!status) return `<div class="pj-deploy pj-winapp"><div class="pj-repo"><b>Application Windows</b></div><p class="pj-help ${error ? 'is-warn' : ''}">${esc(error || 'Lecture de l’état…')}</p></div>`;
  const l = status.latest, busy = status.building;
  const pill = busy ? '<span class="pj-ws s-cloning">Construction en cours</span>' : !l ? '<span class="pj-ws">Jamais construite</span>' : status.needsBuild ? '<span class="pj-ws s-failed">À reconstruire</span>' : '<span class="pj-ws s-ready">À jour</span>';
  const line = l ? `<p class="pj-help">Version ${esc(l.version)} · ${esc(when(l.builtAt))}${l.commit ? ' · ' + esc(l.commit.slice(0, 7)) : ''}${status.needsBuild && !busy ? ' — la fenêtre Windows a changé depuis cette construction.' : ''}</p>` : '';
  const log = busy || status.error ? `<pre class="pj-winapp-log">${esc((status.log || []).slice(-8).join('\n'))}</pre>` : '';
  return `<div class="pj-deploy pj-winapp" data-pj-winapp><div class="pj-repo"><b>Application Windows</b>${pill}</div>${line}
    ${status.error ? `<p class="pj-help is-bad">${esc(status.error)}</p>` : ''}${log}
    <div class="pj-repo"><button class="button ${status.needsBuild ? 'primary' : ''}" type="button" data-pj="winapp-build" ${busy ? 'disabled' : ''} title="Construit l’installateur et la version portable depuis le code en service (commit ${esc((status.commit || '').slice(0, 7))}), sans IA. Compter quelques minutes.">${icon('refresh')} ${busy ? 'Construction…' : 'Reconstruire l’exe'}</button>
      ${l ? `<a class="button" href="${downloadUrl()}" download target="_blank" rel="noopener">${icon('download')} Télécharger</a>` : ''}</div>
    <p class="pj-help">Inutile après chaque fonction : l’application affiche le Cockpit hébergé. À reconstruire seulement quand la fenêtre change ; les applications installées proposent alors la mise à jour.</p></div>`;
}
