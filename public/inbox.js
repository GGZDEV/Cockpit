// CO-126 : module « À traiter » — la file unique de ce qui attend une action, servie par le serveur (/api/inbox, inbox.cjs).
// Le navigateur ne fait que lire cette file (au plus une fois par minute, et seulement quand le module est affiché)
// et déclencher les actions que le serveur propose : ouvrir l'endroit exact (lien profond) ou agir en un clic.
import { esc, icon, timeoutSignal } from './core.js';

const FRESH = 60000;
const DOT = { critical: 'Urgent', high: 'Important', action: 'À faire', info: 'Pour info' };
const GLYPH = { projects: 'kanban', deploy: 'refresh', cal: 'calendar', proxmox: 'server', media: 'play', ha: 'home' };
const state = { at: 0, loading: false };

// Lecture paresseuse : appelée par le rendu ; ne relance une requête que si la dernière a plus d'une minute (ou sur demande).
export function loadInbox(sources, force = false) {
  if (state.loading || (!force && Date.now() - state.at < FRESH)) return state.promise;
  state.loading = true; state.at = Date.now();
  state.promise = fetch('/api/inbox' + (force ? '?refresh=1' : ''), { headers: { Accept: 'application/json' }, signal: timeoutSignal(30000) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'File « À traiter » indisponible.'); return j; })
    .then(data => { sources.data.inbox = data; delete sources.errors.inbox; })
    .catch(error => { sources.errors.inbox = error.message || 'File « À traiter » indisponible.'; })
    .finally(() => { state.loading = false; sources.emit(); });
  return state.promise;
}

export function ageLabel(item, now = Date.now()) {
  if (item.at) { // réservation : quand elle commence
    const t = Date.parse(item.at); if (!Number.isFinite(t)) return '';
    const d = new Date(t), day = new Date(now); day.setHours(0, 0, 0, 0);
    const days = Math.floor((d - day) / 86400000), time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return (days <= 0 ? 'auj. ' : days === 1 ? 'demain ' : d.toLocaleDateString('fr-FR', { weekday: 'short' }) + ' ') + time;
  }
  const t = Date.parse(item.since); if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((now - t) / 60000));
  return min < 1 ? 'à l’instant' : min < 60 ? min + ' min' : min < 1440 ? Math.floor(min / 60) + ' h' : Math.floor(min / 1440) + ' j';
}

// Un bouton par action : « open » mène à l'endroit exact (data-*), « run » agit via une route du serveur.
function actionButton(action, item, primary) {
  const cls = `inbox-btn${primary ? ' primary' : ''}`;
  if (action.kind === 'run' && /^\/api\//.test(action.url || '')) return `<button type="button" class="${cls}" data-action="inbox-run" data-url="${esc(action.url)}" data-method="${esc(action.method || 'POST')}" data-confirm="${esc(action.confirm || '')}" data-label="${esc(item.title)}">${esc(action.label)}</button>`;
  const t = action.target || {};
  return `<button type="button" class="${cls}" data-action="inbox-open" data-kind="${esc(t.type || 'url')}" data-id="${esc(t.id || t.widget || t.entity || '')}" data-url="${esc(t.url || '')}" data-query="${esc(t.query || '')}">${esc(action.label)}</button>`;
}
function row(item, now, detail) {
  const actions = item.actions || [], shown = detail ? actions : actions.slice(0, 2);
  return `<li class="inbox-row sev-${esc(item.severity)}"><i class="inbox-dot" title="${esc(DOT[item.severity] || '')}" aria-label="${esc(DOT[item.severity] || '')}"></i>`
    + `<span class="inbox-src" title="${esc(item.sourceLabel || '')}">${icon(GLYPH[item.source] || 'bolt')}<span>${esc(item.sourceLabel || '')}</span></span>`
    + `<span class="inbox-copy"><span class="inbox-title">${esc(item.title)}</span>${detail && item.detail ? `<small>${esc(item.detail)}</small>` : ''}</span>`
    + `<span class="inbox-age">${esc(ageLabel(item, now))}</span><span class="inbox-acts">${shown.map((a, i) => actionButton(a, item, i === 0)).join('')}</span></li>`;
}
// Lignes visibles en mode compact selon la hauteur de la tuile (3 à 5).
export const compactRows = widget => Math.min(5, Math.max(3, (Number(widget?.height) || 2) + 1));

export function inboxView(c, now = Date.now()) {
  if (!c.sources.demo) loadInbox(c.sources);
  const data = c.sources.data.inbox, error = c.sources.errors?.inbox, wid = esc(c.widget.id);
  const refresh = `<button type="button" class="inbox-refresh" data-action="inbox-refresh" aria-label="Actualiser la file À traiter" title="Actualiser">${icon('refresh')}</button>`;
  if (!data) return `<div class="inbox-mod"><div class="inbox-empty">${error ? `${icon('link')}<strong>File indisponible</strong><span>${esc(error)}</span>${refresh}` : `<span class="inbox-spin"></span><span>Chargement…</span>`}</div></div>`;
  const items = Array.isArray(data.items) ? data.items : [], broken = (data.sources || []).filter(s => s.configured && !s.ok);
  const urgent = items.filter(i => ['critical', 'high'].includes(i.severity)).length;
  const head = `<div class="inbox-head"><strong>${items.length}</strong><span>${items.length > 1 ? 'éléments' : 'élément'}</span>${urgent ? `<span class="inbox-urgent">${urgent} important${urgent > 1 ? 's' : ''}</span>` : ''}${broken.length ? `<span class="inbox-warn" title="${esc(broken.map(s => s.label + ' : ' + s.error).join(' · '))}">${broken.length} source${broken.length > 1 ? 's' : ''} en panne</span>` : ''}<span class="inbox-grow"></span>${refresh}</div>`;
  const sourcesList = c.detail ? `<details class="inbox-sources"><summary>Sources</summary><ul>${(data.sources || []).map(s => `<li><b>${esc(s.label)}</b><span>${s.ok ? `${s.count} élément${s.count > 1 ? 's' : ''}` : s.configured ? 'en panne · ' + esc(s.error || '') : 'non configurée sur le serveur'}</span></li>`).join('')}</ul><p>Mis à jour ${esc(ageLabel({ since: data.generatedAt }, now))}${error ? ' · ' + esc(error) : ''}.</p></details>` : '';
  if (!items.length) return `<div class="inbox-mod">${head}<div class="inbox-empty is-clear">${icon('check')}<strong>Rien à traiter</strong><span>Tout est en ordre pour le moment.</span></div>${sourcesList}</div>`;
  const limit = c.detail ? items.length : compactRows(c.widget), more = items.length - limit; // « Tout voir » : toujours là, détails et sources dans le panneau
  return `<div class="inbox-mod${c.detail ? ' is-detail' : ''}">${head}<ul class="inbox-list">${items.slice(0, limit).map(i => row(i, now, c.detail)).join('')}</ul>`
    + (!c.detail ? `<button type="button" class="inbox-all" data-action="detail" data-id="${wid}">${more > 0 ? `Tout voir (${items.length})` : 'Tout voir'}${icon('arrow')}</button>` : '') + sourcesList + '</div>';
}
