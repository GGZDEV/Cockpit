// CO-127 : module « À venir » — prochains épisodes (Sonarr) et sorties attendues (watchlist et demandes Seerr),
// servis par /api/upcoming (upcoming.cjs, clés côté serveur, cache 20 min). Le navigateur relit au plus toutes les
// 10 minutes, et seulement quand le module est affiché. Les liens réutilisent les destinations du module « À traiter »
// (data-action="inbox-open" : adresse externe ou recherche Jellyfin de la page Streaming).
import { esc, icon, timeoutSignal } from './core.js';

const FRESH = 10 * 60000, DAY = 86400000;
const state = { at: 0, loading: false };
const KIND = { episode: 'Épisode', movie: 'Film' };
export const GROUPS = ['En retard', 'Aujourd’hui', 'Cette semaine', 'Plus tard'];

export function loadUpcoming(sources, force = false) {
  if (state.loading || (!force && Date.now() - state.at < FRESH)) return state.promise;
  state.loading = true; state.at = Date.now();
  state.promise = fetch('/api/upcoming' + (force ? '?refresh=1' : ''), { headers: { Accept: 'application/json' }, signal: timeoutSignal(45000) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Calendrier « À venir » indisponible.'); return j; })
    .then(data => { sources.data.upcoming = data; delete sources.errors.upcoming; })
    .catch(error => { sources.errors.upcoming = error.message || 'Calendrier « À venir » indisponible.'; })
    .finally(() => { state.loading = false; sources.emit(); });
  return state.promise;
}

// Date d'un élément, dans le fuseau du navigateur : « 2026-12-25 » (jour seul, sortie Seerr) est un jour local.
export function when(item) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(item.date || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : new Date(item.date);
}
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const daysFrom = (item, now) => Math.round((startOfDay(when(item)) - startOfDay(now)) / DAY);
const hhmm = d => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
const part = (d, options) => capital(d.toLocaleDateString('fr-FR', options));

// Un seul format partout : « Vendredi 25 Décembre ».
export function dateLabel(item) {
  const d = when(item); if (!Number.isFinite(d.getTime())) return '';
  return `${part(d, { weekday: 'long' })} ${d.getDate()} ${part(d, { month: 'long' })}`;
}
// Heure de diffusion (vue complète) : seulement pour les épisodes d'aujourd'hui et de demain, quand elle est connue.
const timeLabel = (item, now) => !item.allDay && !item.late && daysFrom(item, now) <= 1 ? hhmm(when(item)) : '';
// « S03E05 » → « Saison 3 épisode 5 » ; « S02E05–E08 » → « Saison 2 épisodes 5 à 8 » ; saison 0 : épisodes spéciaux.
export function episodeLabel(code) {
  const m = /^S(\d+)E(\d+)(?:–E(\d+))?$/.exec(code || ''); if (!m) return code || '';
  const [season, first, last] = m.slice(1).map(Number);
  return `${season ? 'Saison ' + season : 'Hors saison,'} ${m[3] ? `épisodes ${first} à ${last}` : `épisode ${first}`}`;
}
export function groupOf(item, now = Date.now()) {
  if (item.late) return GROUPS[0];
  const days = daysFrom(item, now);
  return days <= 0 ? GROUPS[1] : days < 7 ? GROUPS[2] : GROUPS[3];
}

// Compact : un seul épisode en retard (le plus récent) en tête, puis les prochaines sorties.
export function compactItems(items, rows) {
  const late = items.filter(i => i.late), next = items.filter(i => !i.late);
  return [...late.slice(0, next.length ? 1 : rows), ...next].slice(0, rows);
}
// Lignes rendues sur la tuile selon sa hauteur ; celles qui n'y tiennent pas entières ne s'affichent pas (styles.css,
// « lignes entières »). Tuile agrandie (≥ 4 × 4) : vue complète groupée.
export const compactRows = widget => Math.max(1, Number(widget?.height) || 2) * 7;
const span = w => Number(w?.width) || (w?.size === 'full' ? 8 : w?.size === 'wide' ? 4 : 2);
export const expanded = widget => span(widget) >= 4 && (Number(widget?.height) || 0) >= 4;

function link(l, cls, text = l.label) {
  const t = l.target || {};
  return `<button type="button" class="${cls}" data-action="inbox-open" data-kind="${esc(t.type || 'url')}" data-url="${esc(t.url || '')}" data-query="${esc(t.query || '')}" title="${esc('Ouvrir dans ' + l.label)}">${text}</button>`;
}
function row(item, now, full) {
  const links = item.links || [], main = links[0];
  const title = `<span class="upc-title">${esc(item.title)}</span>${item.code ? `<span class="upc-code">${esc(episodeLabel(item.code))}</span>` : ''}`;
  const sub = full ? [item.subtitle, item.status, timeLabel(item, now)].filter(Boolean).join(' · ') : '';
  const copy = `<span class="upc-line">${title}${item.late ? '<span class="upc-late">en retard</span>' : ''}</span>${sub ? `<small>${esc(sub)}</small>` : ''}`;
  return `<li class="upc-row${item.late ? ' is-late' : ''}"><span class="upc-date">${esc(dateLabel(item))}</span>`
    + `<span class="upc-kind k-${esc(item.kind)}" title="${esc(KIND[item.kind] || '')}">${icon(item.kind === 'movie' ? 'film' : 'monitor')}<span>${esc(KIND[item.kind] || '')}</span></span>`
    + (main ? link(main, 'upc-main', copy) : `<span class="upc-main">${copy}</span>`)
    + `<span class="upc-links">${links.map(l => link(l, 'upc-btn')).join('')}</span></li>`;
}

export function upcomingView(c, now = Date.now()) {
  if (!c.sources.demo) loadUpcoming(c.sources);
  const data = c.sources.data.upcoming, error = c.sources.errors?.upcoming, wid = esc(c.widget.id);
  const refresh = `<button type="button" class="inbox-refresh" data-action="upcoming-refresh" aria-label="Actualiser À venir" title="Actualiser">${icon('refresh')}</button>`;
  if (!data) return `<div class="upc-mod"><div class="inbox-empty">${error ? `${icon('link')}<strong>Calendrier indisponible</strong><span>${esc(error)}</span>${refresh}` : `<span class="inbox-spin"></span><span>Chargement…</span>`}</div></div>`;
  const items = Array.isArray(data.items) ? data.items : [], sources = data.sources || [];
  const broken = sources.filter(s => s.configured && !s.ok), none = !sources.some(s => s.configured);
  const late = items.filter(i => i.late).length;
  const full = c.detail || expanded(c.widget);
  const lateNote = late && !full ? `<span class="inbox-urgent">${late} en retard</span>` : '';
  const warnNote = broken.length ? `<button type="button" class="inbox-warn" data-action="media-settings" title="${esc(broken.map(s => s.label + ' : ' + s.error).join(' · '))} — ouvrir Paramètres › Médias">${broken.length} source${broken.length > 1 ? 's' : ''} en panne</button>` : '';
  // Pied : « Tout voir » ou les sources à gauche, retards et pannes, puis Actualiser à droite.
  const foot = left => `<div class="upc-foot">${left}${lateNote}${warnNote}<span class="inbox-grow"></span>${refresh}</div>`;
  const sourcesList = c.detail ? `<details class="inbox-sources"><summary>Sources</summary><ul>${sources.map(s => `<li><b>${esc(s.label)}</b><span>${s.ok ? `${s.count} élément${s.count > 1 ? 's' : ''}${s.note ? ' · ' + esc(s.note) : ''}` : s.configured ? 'en panne · ' + esc(s.error || '') : 'non configurée'}</span></li>`).join('')}</ul><p><button type="button" class="text-button" data-action="media-settings">Paramètres › Médias ${icon('arrow')}</button></p><p>Sonarr (tous les serveurs déclarés dans Seerr) : 30 jours à venir et épisodes manquants des 30 derniers jours. Seerr : demandes et watchlist dont la sortie est future.</p></details>` : '';
  if (none) return `<div class="upc-mod"><div class="inbox-empty">${icon('calendar')}<strong>Seerr non configuré</strong><span>Renseignez la clé de Seerr dans les Paramètres : ses serveurs Sonarr sont retrouvés automatiquement.</span><button type="button" class="text-button" data-action="media-settings">Configurer Seerr ${icon('arrow')}</button></div>${sourcesList}</div>`;
  if (!items.length) return `<div class="upc-mod${c.detail ? ' is-detail' : ''}"><div class="inbox-empty is-clear">${icon('calendar')}<strong>Rien de prévu</strong><span>Aucune sortie attendue dans les 30 prochains jours.</span></div>${foot(sourcesList)}</div>`;
  if (full) {
    const groups = GROUPS.map(g => [g, items.filter(i => groupOf(i, now) === g)]).filter(([, list]) => list.length);
    return `<div class="upc-mod is-full${c.detail ? ' is-detail' : ''}"><div class="upc-groups">${groups.map(([g, list]) => `<section class="upc-group"><h4>${esc(g)}<span>${list.length}</span></h4><ul class="upc-list">${list.map(i => row(i, now, true)).join('')}</ul></section>`).join('')}</div>${foot(sourcesList)}</div>`;
  }
  const shown = compactItems(items, compactRows(c.widget));
  return `<div class="upc-mod"><ul class="upc-list">${shown.map(i => row(i, now, false)).join('')}</ul>`
    + foot(`<button type="button" class="inbox-all" data-action="detail" data-id="${wid}">Tout voir (${items.length})${icon('arrow')}</button>`) + '</div>';
}
