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

// « open » mène à l'endroit exact (data-*), « run » agit via une route du serveur.
const openAttrs = action => { const t = action.target || {}; return `data-action="inbox-open" data-kind="${esc(t.type || 'url')}" data-id="${esc(t.id || t.widget || t.entity || '')}" data-url="${esc(t.url || '')}" data-query="${esc(t.query || '')}"`; };
function actionButton(action, item) {
  if (action.kind === 'run' && /^\/api\//.test(action.url || '')) return `<button type="button" class="inbox-btn" data-action="inbox-run" data-url="${esc(action.url)}" data-method="${esc(action.method || 'POST')}" data-confirm="${esc(action.confirm || '')}" data-label="${esc(item.title)}">${esc(action.label)}</button>`;
  return `<button type="button" class="inbox-btn" ${openAttrs(action)}>${esc(action.label)}</button>`;
}
// CO-163 : toucher le titre ouvre l'endroit exact ; sur la tuile, seul ce qui agit vraiment (« Relancer »…) garde un bouton.
function row(item, now, detail) {
  const actions = item.actions || [], main = actions.find(a => a.kind !== 'run'), shown = detail ? actions : actions.filter(a => a.kind === 'run').slice(0, 1);
  const copy = `<span class="inbox-title">${esc(item.title)}</span>${detail && item.detail ? `<small>${esc(item.detail)}</small>` : ''}`;
  return `<li class="inbox-row sev-${esc(item.severity)}"><i class="inbox-dot" title="${esc(DOT[item.severity] || '')}" aria-label="${esc(DOT[item.severity] || '')}"></i>`
    + `<span class="inbox-src" title="${esc(item.sourceLabel || '')}">${icon(GLYPH[item.source] || 'bolt')}<span>${esc(item.sourceLabel || '')}</span></span>`
    + (main ? `<button type="button" class="inbox-copy" ${openAttrs(main)} title="${esc(main.label)}">${copy}</button>` : `<span class="inbox-copy">${copy}</span>`)
    + (shown.length ? `<span class="inbox-acts">${shown.map(a => actionButton(a, item)).join('')}</span>` : '')
    + `<span class="inbox-age">${esc(ageLabel(item, now))}</span></li>`;
}
// Lignes rendues sur la tuile selon sa hauteur ; celles qui n'y tiennent pas entières ne s'affichent pas (styles.css, « lignes entières »).
export const compactRows = widget => Math.max(1, Number(widget?.height) || 2) * 7;

export function inboxView(c, now = Date.now()) {
  if (!c.sources.demo) loadInbox(c.sources);
  const data = c.sources.data.inbox, error = c.sources.errors?.inbox, wid = esc(c.widget.id);
  const refresh = `<button type="button" class="inbox-refresh" data-action="inbox-refresh" aria-label="Actualiser la file À traiter" title="Actualiser">${icon('refresh')}</button>`;
  if (!data) return `<div class="inbox-mod"><div class="inbox-empty">${error ? `${icon('link')}<strong>File indisponible</strong><span>${esc(error)}</span>${refresh}` : `<span class="inbox-spin"></span><span>Chargement…</span>`}</div></div>`;
  const items = Array.isArray(data.items) ? data.items : [], broken = (data.sources || []).filter(s => s.configured && !s.ok);
  const urgent = items.filter(i => ['critical', 'high'].includes(i.severity)).length;
  // Même pied que « À venir » (CO-154) : « Tout voir » ou les sources, l'essentiel à savoir, puis Actualiser à droite.
  const foot = left => `<div class="upc-foot">${left}${urgent && !c.detail ? `<span class="inbox-urgent">${urgent} important${urgent > 1 ? 's' : ''}</span>` : ''}${broken.length ? `<span class="inbox-warn" title="${esc(broken.map(s => s.label + ' : ' + s.error).join(' · '))}">${broken.length} source${broken.length > 1 ? 's' : ''} en panne</span>` : ''}<span class="inbox-grow"></span>${refresh}</div>`;
  const sourcesList = c.detail ? `<details class="inbox-sources"><summary>Sources</summary><ul>${(data.sources || []).map(s => `<li><b>${esc(s.label)}</b><span>${s.ok ? `${s.count} élément${s.count > 1 ? 's' : ''}` : s.configured ? 'en panne · ' + esc(s.error || '') : 'non configurée sur le serveur'}</span></li>`).join('')}</ul><p>Mis à jour ${esc(ageLabel({ since: data.generatedAt }, now))}${error ? ' · ' + esc(error) : ''}.</p></details>` : '';
  if (!items.length) return `<div class="inbox-mod${c.detail ? ' is-detail' : ''}"><div class="inbox-empty is-clear">${icon('check')}<strong>Rien à traiter</strong></div>${foot(sourcesList)}</div>`;
  const shown = c.detail ? items : items.slice(0, compactRows(c.widget));
  return `<div class="inbox-mod${c.detail ? ' is-detail' : ''}"><ul class="inbox-list">${shown.map(i => row(i, now, c.detail)).join('')}</ul>`
    + foot(c.detail ? sourcesList : `<button type="button" class="inbox-all" data-action="detail" data-id="${wid}">Tout voir (${items.length})${icon('arrow')}</button>`) + '</div>';
}
