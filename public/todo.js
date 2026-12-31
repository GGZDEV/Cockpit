// CO-67 : module « To-do » — vraies tâches (échéance, priorité, filtres), distinctes de la liste de courses (« todos »).
// Données conservées dans ce navigateur (mb.tasks.v1) et synchronisées avec le compte Home Assistant comme les notes.
import { esc, icon } from './core.js';

export const TASKS_KEY = 'mb.tasks.v1';
export const TASK_LIMIT = 1000;
export const taskFilters = ['active', 'today', 'done'];
const DUE = /^\d{4}-\d{2}-\d{2}$/;

export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const shift = (key, days) => { const [y, m, d] = key.split('-').map(Number); return dayKey(new Date(y, m - 1, d + days)); };

export function cleanTasks(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter(t => t && typeof t.id === 'string' && /^[\w-]{1,80}$/.test(t.id) && typeof t.title === 'string' && t.title.trim() && !seen.has(t.id) && seen.add(t.id))
    .slice(0, TASK_LIMIT).map(t => ({
      id: t.id, title: t.title.trim().slice(0, 200), done: !!t.done, important: !!t.important,
      due: typeof t.due === 'string' && DUE.test(t.due) ? t.due : '',
      created: Number.isFinite(t.created) ? t.created : 0, ...(t.done && Number.isFinite(t.doneAt) ? { doneAt: t.doneAt } : {}),
    }));
}

export function addTask(list, { title, due = '', important = false }, id, now = Date.now()) {
  const text = String(title ?? '').trim().slice(0, 200);
  if (!text || list.length >= TASK_LIMIT) return list;
  return [...list, { id, title: text, done: false, important: !!important, due: DUE.test(String(due)) ? String(due) : '', created: now }];
}
export function updateTask(list, id, change, now = Date.now()) {
  return list.map(t => {
    if (t.id !== id) return t;
    const next = { ...t, ...change };
    if ('done' in change) { if (change.done) next.doneAt = now; else delete next.doneAt; }
    return next;
  });
}
export const removeTask = (list, id) => list.filter(t => t.id !== id);
export const clearDoneTasks = list => list.filter(t => !t.done);

// À faire : importantes d'abord, puis par échéance (sans échéance à la fin), puis ordre de création.
// Terminées : les plus récemment cochées d'abord.
export function sortTasks(list) {
  return [...list].sort((a, b) => a.done !== b.done ? (a.done ? 1 : -1)
    : a.done ? (b.doneAt || 0) - (a.doneAt || 0)
    : a.important !== b.important ? (a.important ? -1 : 1)
    : (a.due || '9999') !== (b.due || '9999') ? ((a.due || '9999') < (b.due || '9999') ? -1 : 1)
    : (a.created || 0) - (b.created || 0));
}

export function filterTasks(list, filter, today = dayKey()) {
  if (filter === 'done') return list.filter(t => t.done);
  if (filter === 'today') return list.filter(t => !t.done && (t.important || (t.due && t.due <= today)));
  return list.filter(t => !t.done);
}

export function dueLabel(due, today = dayKey()) {
  if (!due) return '';
  if (due === today) return 'Aujourd’hui';
  if (due === shift(today, 1)) return 'Demain';
  if (due === shift(today, -1)) return 'Hier';
  const [y, m, d] = due.split('-').map(Number), date = new Date(y, m - 1, d);
  return date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', ...(y !== Number(today.slice(0, 4)) ? { year: 'numeric' } : {}) });
}

const empties = {
  active: ['Rien à faire', 'Ajoutez une tâche ci-dessous.'],
  today: ['Journée dégagée', 'Les tâches importantes ou à échéance apparaîtront ici.'],
  done: ['Aucune tâche terminée', 'Cochez une tâche pour la retrouver ici.'],
};

// Retards : à droite du titre du module (native-renderers.js) ; le nombre à faire se lit déjà sur le premier filtre.
export function tasksMeta(list, today = dayKey()) {
  const late = cleanTasks(list).filter(t => !t.done && t.due && t.due < today).length;
  return late ? `<span class="inbox-urgent">${late} en retard</span>` : '';
}
// Échéance d'une nouvelle tâche : un calendrier au bout du champ. Le champ natif, transparent, le recouvre pour ouvrir
// le sélecteur de l'appareil ; la date choisie s'écrit à côté (showDue, app.js). data-morph-keep : un rafraîchissement ne l'efface pas.
const dueField = (id, value, today) => `<span class="task-when${value ? ' is-set' : ''}" id="${id}" title="Échéance" data-morph-keep>${icon('calendar')}<span>${esc(dueLabel(value, today))}</span><input name="due" type="date" aria-label="Échéance (facultative)"${value ? ` value="${value}"` : ''}></span>`;
export function showDue(root, today = dayKey()) {
  root.querySelectorAll('.task-when').forEach(el => { const { value } = el.querySelector('input'); el.classList.toggle('is-set', !!value); el.querySelector('span').textContent = dueLabel(value, today); });
}

export function tasksView(c, today = dayKey()) {
  const all = cleanTasks(c.tasks), wid = esc(c.widget.id);
  const filter = taskFilters.includes(c.widget.options?.filter) ? c.widget.options.filter : 'active';
  const open = all.filter(t => !t.done);
  const counts = { active: open.length, today: filterTasks(all, 'today', today).length, done: all.length - open.length };
  const list = sortTasks(filterTasks(all, filter, today));
  const tab = (id, label) => `<button type="button" class="chip${filter === id ? ' active' : ''}" data-action="task-filter" data-widget-id="${wid}" data-id="${id}" aria-pressed="${filter === id}">${label}<span class="chip-count">${counts[id]}</span></button>`;
  const row = t => {
    const label = dueLabel(t.due, today), isLate = !t.done && t.due && t.due < today, isToday = !t.done && t.due === today;
    return `<li class="task-row${t.done ? ' done' : ''}"><input type="checkbox" data-action="task-check" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="${t.done ? 'Rouvrir' : 'Terminer'} « ${esc(t.title)} »"><span class="task-copy"><span class="task-title">${esc(t.title)}</span>${label ? `<small class="task-due${isLate ? ' is-late' : isToday ? ' is-today' : ''}">${isLate ? '<span>En retard · </span>' : ''}${esc(label)}</small>` : ''}</span><button type="button" class="task-btn task-star${t.important ? ' on' : ''}" data-action="task-star" data-id="${esc(t.id)}" aria-pressed="${t.important}" aria-label="${t.important ? 'Retirer la priorité' : 'Marquer comme importante'}" title="Importante">${icon('star')}</button><button type="button" class="task-btn task-del" data-action="task-delete" data-id="${esc(t.id)}" aria-label="Supprimer « ${esc(t.title)} »" title="Supprimer">${icon('trash')}</button></li>`;
  };
  const [emptyTitle, emptyText] = empties[filter];
  const clear = filter === 'done' && counts.done ? `<button type="button" class="text-button todo-clear" data-action="task-clear">${icon('trash')}Effacer les tâches terminées (${counts.done})</button>` : '';
  const due = filter === 'today' ? today : '';
  return `<div class="tasks-mod"><div class="tasks-filters filters" role="group" aria-label="Filtrer les tâches">${tab('active', 'À faire')}${tab('today', 'Aujourd’hui')}${tab('done', 'Terminées')}</div>${list.length ? `<ul class="tasks-list">${list.slice(0, c.detail ? TASK_LIMIT : 200).map(row).join('')}</ul>` : `<div class="tasks-empty">${icon('check')}<strong>${emptyTitle}</strong><span>${emptyText}</span></div>`}${clear}<form data-form="task" class="inline-add task-form"><div class="task-field"><input name="title" aria-label="Nouvelle tâche" placeholder="Nouvelle tâche…" maxlength="200" required autocomplete="off">${dueField(`due-${wid}${due ? '-j' : ''}`, due, today)}</div><button class="button primary" aria-label="Ajouter la tâche">${icon('plus')}</button></form></div>`;
}
