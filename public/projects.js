// Onglet Projets : projets personnels, tableau Kanban et tâches confiées à Claude Code, Codex ou aux agents OpenClaw.
// L'état réel (projets, tâches, exécutions) vit sur le serveur Cockpit : /api/projects/*.
import { esc, icon, read, write, uid, safeUrl, timeoutSignal } from './core.js';
import { windowsAppApi, windowsBuildCard } from './windows-app.js';
import { chatItems, composerMode, canClose, richText, conflictNote, buildFailureNote, blockedNote } from './task-chat.js';

const COLUMNS = [
  { id: 'todo', label: 'À faire', color: '#f5c542', ring: 'solid' },
  { id: 'doing', label: 'En cours', color: '#ff9f43', ring: 'half' },
  { id: 'review', label: 'À valider', color: '#b48cff', ring: 'solid' },
  { id: 'deployed', label: 'Déployé', color: '#34c77b', ring: 'fill' },
  { id: 'done', label: 'Terminé', color: '#4c9dff', ring: 'fill' },
];
const PROJECT_STATUS = { prep: 'À préparer', active: 'Actif', paused: 'En pause', done: 'Terminé' };
const RUN_STATUS = { pending: 'En attente de démarrage', started: 'Démarrée', succeeded: 'Réussie', failed: 'Échouée', interrupted: 'Interrompue' };
const RUN_KIND = { initial: 'Lancement', reprise: 'Reprise', answer: 'Réponse à une question', retry: 'Relance', execute: 'Exécution du plan' };
const ENGINE = { claude: 'Claude Code', codex: 'Codex', openclaw: 'OpenClaw' };
const PALETTE = ['#3dd68c', '#b48cff', '#4c9dff', '#ff9f43', '#ff6b8a', '#22d3ee', '#f5c542'];
const OPEN = ['pending', 'started'];
const ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.zip,.txt,.md,.csv,.json,.log,.html,.htm';
const MAX_FILE = 10 * 1024 * 1024;
const WORKSPACE = { cloning: 'Clonage en cours…', ready: 'Copie locale prête', failed: 'Clonage échoué' };
const DEPLOY_STATUS = { pending: ['En attente', 's-cloning'], running: ['En cours', 's-cloning'], succeeded: ['Réussi', 's-ready'], failed: ['Échoué', 's-failed'], rolled_back: ['Revenu en arrière', 's-warn'], unknown: ['État inconnu', 's-failed'] };
const DEPLOY_ACTIVE = ['pending', 'running'];
// Tâche envoyée sur GitHub (« Déployer ») depuis moins de 30 min et pas encore vue en ligne : suivi rapproché jusqu'au résultat.
const awaitingDeploy = t => (t.deploys || []).some(x => x.status === 'sent' && !x.rewound && !x.undone && Date.now() - Date.parse(x.at) < 30 * 60000);
const BOOTSTRAP_STEP = { repo: 'Création du dépôt GitHub…', clone: 'Copie locale du dépôt…', push: 'Premier commit et envoi sur GitHub…', claudemd: 'Préparation du CLAUDE.md…', register: 'Enregistrement auprès du service de déploiement…', '': 'Création en cours…' };
const fmtSize = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' Ko' : (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' Mo';
const isGithub = value => /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+?(\.git)?\/?$/i.test(String(value || '').trim());

const fmtDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const fmtTime = iso => iso ? new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const lastRun = task => task.runs?.findLast(r => !r.rewound && !r.aux); // les échanges annulés par un retour arrière ne comptent plus ; les sessions auxiliaires (CO-129) non plus
const openRun = task => task.runs?.find(r => OPEN.includes(r.status));
const linksText = links => (links || []).map(l => l.label ? l.label + ' | ' + l.url : l.url).join('\n');
const parseLinks = value => String(value || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => { const [a, b] = line.split('|').map(s => s.trim()); return b ? { label: a, url: b } : { url: a }; });
const glyph = d => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const G = {
  filter: glyph('<path d="M4 5h16l-6 7.5V19l-4 1.5v-8Z"/>'),
  menu: glyph('<path d="M4 7h16M4 12h11M4 17h16"/>'),
  compose: glyph('<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="m17 3 4 4-8 8H9v-4z"/>'),
  board: glyph('<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="16.5" y="4" width="4" height="7" rx="1.5"/>'),
  cards: glyph('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  launch: glyph('<path d="m8 5 11 7-11 7z"/>'),
  alert: glyph('<path d="M12 4 2.5 20h19Z"/><path d="M12 10v4m0 3h.01"/>'),
  archive: glyph('<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>'),
  clip: glyph('<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>'),
  trash: glyph('<path d="M4 7h16M9 7V4.5h6V7m-8.5 0 1 13h9l1-13"/>'),
  dots: '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  prompt: glyph('<path d="m5 8 4 4-4 4"/><path d="M12 16h7"/>'),
  up: glyph('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'),
  stop: '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  back: glyph('<path d="m15 6-6 6 6 6"/>'),
  chat: glyph('<path d="M5 5h14v10H9l-4 4z"/>'),
  done: glyph('<path d="m5 12 5 5 9-10"/>'),
  target: glyph('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
  links: glyph('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  clock: glyph('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  gauge: glyph('<path d="M4 17a8 8 0 1 1 16 0"/><path d="m12 17 3.5-5"/>'),
  repo: glyph('<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 8v8"/><path d="M18 10a6 6 0 0 1-6 6H8"/>'),
};
// Vue « conversations » : chaque tâche est un chat, regroupé par statut dans la barre latérale.
const VIEWS = ['chat', 'board', 'grid'];
// Tableau : chaque colonne montre les tâches les plus récentes d’abord, 10 au plus ; le bouton + affiche le reste.
const COL_LIMIT = 10;
// CO-89 : chaque groupe reprend la LED (couleur et forme) de sa colonne du tableau.
const CHAT_GROUPS = [
  { id: 'run', label: 'En cours', col: 'doing', drop: 'doing', has: t => ['doing', 'blocked'].includes(t.status) || (t.status === 'todo' && !!openRun(t)) },
  { id: 'review', label: 'À valider', col: 'review', drop: 'review', has: t => t.status === 'review' },
  { id: 'deployed', label: 'Déployés · à vérifier', col: 'deployed', has: t => t.status === 'deployed' && !openRun(t) },
  { id: 'todo', label: 'Brouillons', col: 'todo', drop: 'todo', has: t => t.status === 'todo' && !openRun(t) && !isCancelled(t) },
  { id: 'done', label: 'Terminés', col: 'done', drop: 'done', has: t => t.status === 'done' || isCancelled(t) },
];
// Glisser-déposer : « Déployé » se remplit seul après un déploiement réussi, on n'y dépose rien à la main.
const DROPPABLE = ['todo', 'doing', 'review', 'done'];
const TASK_PILL = { todo: ['Brouillon', 'is-draft'], doing: ['En cours', 'is-run'], blocked: ['Bloqué', 'is-block'], review: ['À valider', 'is-review'], done: ['Terminé', 'is-done'], deployed: ['Déployé', 'is-done'] };
const STEPS = ['Brouillon', 'En cours', 'À valider', 'Déployé', 'Terminé'];
const STEP_OF = { todo: 0, doing: 1, blocked: 1, review: 2, deployed: 3, done: 4 };
// Close : Terminé (dernière étape, après Déployé). Déploiement échoué : la tâche reste dans sa colonne, bordée de rouge.
const isClosed = t => t.status === 'done';
// Annulée (« Annuler » a retiré son travail de la production) : revenue « À faire », tant qu'aucun échange n'a été relancé depuis.
const isCancelled = t => t.status === 'todo' && !!t.rolledBack && !openRun(t) && !t.runs?.some(r => !r.rewound && String(r.createdAt || '') > String(t.rolledBack.at || ''));
// Largeur de la liste des tâches (vue conversations), réglable à la souris et mémorisée.
const SIDE_W = 272, SIDE_MIN = 200, SIDE_MAX = 560;
const sideWidth = w => Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, Number(w) || SIDE_W)));
const deployFailed = t => !!t.deployError?.message;
// Pas de colonne « Bloqué » : une tâche bloquée reste dans « En cours », bordée de rouge.
// CO-81 : une tâche annulée (retirée de la production) se range dans « Terminé ».
const colOf = t => t.status === 'blocked' ? 'doing' : isCancelled(t) ? 'done' : t.status;
// CO-78 : heures du quota Claude et des lancements programmés, toujours affichées à l'heure de Paris.
const TZ = 'Europe/Paris';
const parisParts = d => Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
const parisDay = d => { const p = parisParts(d); return p.year + '-' + p.month + '-' + p.day; };
const parisTime = iso => { const d = new Date(iso), p = parisParts(d); return p.hour + ':' + p.minute; };
// « 23:00 », « demain 05:00 » ou « jeu. 11 déc. 05:00 ».
function parisWhen(iso) {
  const d = new Date(iso); if (!Number.isFinite(d.getTime())) return '';
  const day = parisDay(d), today = parisDay(new Date()), tomorrow = parisDay(new Date(Date.now() + 86400000));
  return (day === today ? '' : day === tomorrow ? 'demain ' : d.toLocaleDateString('fr-FR', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }) + ' ') + parisTime(iso);
}
const parisLocalInput = d => { const p = parisParts(d); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };

export function createProjectsUI({ sources, modal, showModal, toast, render, isActive }) {
  const st = { loaded: false, loading: false, error: '', projects: [], tasks: [], engines: {}, capabilities: {}, agents: null, agentsError: '',
    view: VIEWS.includes(read('mb.projects.mode', 'chat')) ? read('mb.projects.mode', 'chat') : 'chat', project: read('mb.projects.filter', 'all'), search: '',
    deployInfo: {}, deployConfig: null, deployChecked: new Set(), projectStatus: 'all', archived: false, filters: false, drawer: false, quickAdd: null, expanded: new Set(), panel: null, launching: new Set(), dragging: null,
    chat: null, drafts: {}, newFiles: [], chatFiles: {}, allDone: false, usage: null, usageOpen: false, winapp: null };
  let pollTimer;
  const pending = new WeakMap(); // formulaire -> fichiers choisis ou collés, envoyés à l'enregistrement

  async function api(route, method = 'GET', body) {
    const response = await sources.feedmeFetch('/api/projects/' + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    let data = {}; try { data = await response.json(); } catch { /* réponse vide */ }
    if (!response.ok) throw Object.assign(new Error(data.error || (response.status === 404 ? 'Le service des projets n’est pas disponible. Relancez Cockpit.' : 'Service des projets indisponible.')), data.code ? { code: data.code } : {});
    return data;
  }
  const projectOf = task => st.projects.find(p => p.id === task.projectId);
  // Moteur qui traite la tâche (calculé par le serveur) ; Claude Code et Codex n'ont pas d'agent OpenClaw à choisir.
  // Tâche tout juste créée ou modifiée : pas encore dans engineByTask (relu au prochain rafraîchissement) ; même règle que le serveur.
  const engineOf = task => st.engines[task.id] || (st.capabilities.direct === false ? 'openclaw' : task.engine || (task.runs?.length ? 'openclaw' : st.projects.find(p => p.id === task.projectId)?.engine) || 'openclaw');
  const isDirect = task => engineOf(task) !== 'openclaw';
  const assignee = task => isDirect(task) ? { name: ENGINE[engineOf(task)] } : task.agent;
  const visibleProjects = () => st.projects.filter(p => !p.archived);
  function upsert(task) { if (task.engine) delete st.engines[task.id]; const i = st.tasks.findIndex(t => t.id === task.id); if (i >= 0) st.tasks[i] = task; else st.tasks.push(task); }

  // CO-147 : /state n'envoie le contenu des échanges que pour la conversation et le panneau ouverts ; une autre tâche est lue
  // en entier à son ouverture (threadHTML). Échec : nouvel essai au rafraîchissement suivant.
  const openIds = () => [...new Set([st.chat, st.panel].filter(Boolean))], reading = new Set();
  function keepFull(task) {
    if (!task.slim || !openIds().includes(task.id)) return task;
    const old = st.tasks.find(t => t.id === task.id); loadTask(task.id); // ouverte pendant la lecture de l'état
    return old && !old.slim ? old : task;
  }
  async function loadTask(tid) {
    if (reading.has(tid)) return; reading.add(tid);
    try { const task = await api('tasks/' + tid), i = st.tasks.findIndex(t => t.id === tid); if (i >= 0) st.tasks[i] = task; if (openIds().includes(tid)) { if (st.chat === tid) renderChat(true); updatePanel(); } }
    catch (e) { toast(e.message); }
    finally { reading.delete(tid); }
  }
  // Publier Cockpit coupe les tâches en cours : le serveur refuse en les nommant, l'utilisateur peut passer outre.
  async function publishing(route, body = {}) {
    try { return await api(route, 'POST', body); }
    catch (e) { if (e.code !== 'would-interrupt' || !confirm(e.message + '\n\nPublier quand même ?')) throw e; return api(route, 'POST', { ...body, force: true }); }
  }
  async function refresh(quiet = true) {
    if (st.loading) return; st.loading = true;
    const before = new Map(st.tasks.flatMap(t => (t.deploys || []).map(x => [x.id, x.status])));
    const publishing = new Set(st.tasks.filter(t => t.publishing).map(t => t.id));
    try { const data = await api('state?slim=1&full=' + openIds().join(',')); Object.assign(st, { projects: data.projects, tasks: data.tasks.map(keepFull), deployInfo: data.deployInfo || {}, engines: data.engineByTask || {}, capabilities: data.capabilities || {}, error: '', loaded: true }); }
    catch (e) { st.error = e.message; if (!quiet) toast(e.message); }
    finally { st.loading = false; }
    // Prévient quand un déploiement de tâche aboutit : réussi (avec l'adresse) ou échoué.
    for (const t of st.tasks) for (const x of t.deploys || []) if (before.get(x.id) === 'sent' && ['deployed', 'failed'].includes(x.status)) {
      const p = projectOf(t), url = p ? deployOf(p).url : '';
      toast(x.status === 'deployed' ? `${t.code} est en ligne${url ? ' sur ' + url.replace(/^https?:\/\//, '') : ''} (${x.commit.slice(0, 7)}).` : `Déploiement de ${t.code} échoué : ${x.message || ''}`);
    }
    // Publication terminée en arrière-plan (après la construction préalable) : envoyée, ou bloquée avec l'erreur dans la conversation.
    for (const t of st.tasks) if (publishing.has(t.id) && !t.publishing) {
      if (t.buildFailure && Date.now() - Date.parse(t.buildFailure.at) < 600000) toast(`${t.code} : la version fusionnée ne se construit pas, rien n’a été publié. Voir la conversation de la tâche.`);
      else if (t.mergeConflict) toast(`${t.code} : conflit avec la branche de production, rien n’a été publié.`);
      else if (t.published?.commit) toast(`${t.code} construite et envoyée sur GitHub (${t.published.branch} · ${t.published.commit.slice(0, 7)}) : déploiement en cours.`);
      else if (t.deployError?.message) toast(`${t.code} : ${t.deployError.message}`);
    }
    if (!st.projects.some(p => p.id === st.project)) st.project = 'all';
    renderChat(); updatePanel(); schedule();
    refreshDeploys().then(() => schedule());
    loadUsage(); loadWinapp();
  }
  // CO-114 : application Windows, construite depuis le projet Cockpit (le dépôt du serveur en service).
  let winappAt = 0;
  const repoKey = url => String(url || '').trim().toLowerCase().replace(/^git@github\.com:/, 'https://github.com/').replace(/(\.git)?\/*$/, '');
  const isCockpitProject = p => !!(p && st.winapp?.repository && repoKey(p.context?.repository) === st.winapp.repository);
  async function loadWinapp(force = false) {
    if (!force && !st.winapp?.building && Date.now() - winappAt < 60000) return;
    winappAt = Date.now();
    const before = st.winapp;
    try { st.winapp = await windowsAppApi(); } catch { return; }
    if (before?.building && !st.winapp.building) toast(st.winapp.error ? 'Application Windows : ' + st.winapp.error : `Application Windows ${st.winapp.latest?.version || ''} construite : les applications installées proposeront la mise à jour.`);
    const card = document.querySelector('[data-pj-winapp]'), project = st.projects.find(p => p.id === st.project);
    if (card) card.outerHTML = windowsBuildCard(st.winapp); else if (isCockpitProject(project) && isActive()) render();
    schedule();
  }
  // Quota Claude (lu par le serveur au plus une fois par minute) : seul le bandeau est redessiné.
  let usageAt = 0;
  async function loadUsage(force = false) {
    if (!force && Date.now() - usageAt < 55000) return st.usage;
    usageAt = Date.now();
    try { st.usage = await api('usage' + (force ? '?refresh=1' : '')); } catch (e) { st.usage = { windows: [], error: e.message }; }
    document.querySelectorAll('[data-pj-usage]').forEach(el => { el.outerHTML = usageHTML(); });
    document.querySelectorAll('[data-pj-usage-btn]').forEach(el => { el.outerHTML = usageButton(); });
    return st.usage;
  }
  // Vue « conversations » : le quota tient dans un petit bouton du pied de la liste, qui ouvre un panneau.
  function usageButton() {
    const ws = st.usage?.windows || [], max = ws.length ? Math.max(...ws.map(w => Math.round(w.percent))) : null;
    const tone = max == null ? '' : max >= 90 ? 'is-bad' : max >= 75 ? 'is-warn' : '';
    const label = 'Utilisation de Claude' + (max == null ? '' : ' : ' + ws.map(w => w.label + ' ' + Math.round(w.percent) + ' %').join(', '));
    return `<button type="button" class="pj-usage-btn ${tone} ${st.usageOpen ? 'is-open' : ''}" data-pj="usage-toggle" data-pj-usage-btn aria-expanded="${st.usageOpen ? 'true' : 'false'}" aria-controls="pj-usage-pop" aria-label="${esc(label)}" title="${esc(label)}">${G.gauge}${max == null ? '' : `<span>${max} %</span>`}</button>`;
  }
  const usagePop = () => `<div class="pj-usage-pop" id="pj-usage-pop" role="dialog" aria-label="Utilisation de Claude" ${st.usageOpen ? '' : 'hidden'}>${usageHTML()}</div>`;
  function toggleUsage(open = !st.usageOpen) {
    st.usageOpen = open;
    document.querySelectorAll('.pj-usage-pop').forEach(el => { el.hidden = !open; });
    document.querySelectorAll('[data-pj-usage-btn]').forEach(el => { el.classList.toggle('is-open', open); el.setAttribute('aria-expanded', String(open)); });
    if (open) loadUsage();
  }
  function usageHTML() {
    const u = st.usage;
    if (!u) return '<div class="pj-usage is-loading" data-pj-usage><span class="pj-usage-name">Claude</span><span class="pj-help">Lecture du quota…</span></div>';
    if (!u.windows?.length) return `<div class="pj-usage is-off" data-pj-usage title="${esc(u.error || '')}"><span class="pj-usage-top"><span class="pj-usage-name">Claude</span><button type="button" class="icon-button" data-pj="usage-refresh" aria-label="Relire le quota" title="Relire le quota">${icon('refresh')}</button></span><span class="pj-help">${esc(u.error || 'Quota indisponible.')}</span></div>`;
    const win = w => { const used = Math.round(w.percent), tone = used >= 90 ? 'is-bad' : used >= 75 ? 'is-warn' : '';
      const reset = w.resetsAt ? new Date(w.resetsAt).toLocaleString('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
      return `<div class="pj-usage-win ${tone}" title="${esc(w.label)} : ${used} % utilisés${reset ? ' · remise à zéro ' + reset + ' (heure de Paris)' : ''}"><span class="pj-usage-label">${esc(w.label)}</span><b>${used} %</b>
        <span class="pj-usage-meter" role="progressbar" aria-label="${esc(w.label)} : quota utilisé" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><i style="width:${used}%"></i></span>
        <span class="pj-usage-reset">${w.resetsAt ? 'reset ' + esc(parisWhen(w.resetsAt)) : 'disponible'}</span></div>`; };
    return `<div class="pj-usage ${u.stale ? 'is-stale' : ''}" data-pj-usage><span class="pj-usage-top"><span class="pj-usage-name" title="${esc((u.plan ? 'Abonnement ' + u.plan + ' · ' : '') + 'heures de Paris' + (u.stale ? ' · ' + (u.error || 'valeur ancienne') : ''))}">Claude${u.plan ? ' ' + esc(u.plan) : ''}</span>
      <button type="button" class="icon-button" data-pj="usage-refresh" aria-label="Relire le quota" title="Relire le quota${u.fetchedAt ? ' (lu à ' + esc(parisTime(u.fetchedAt)) + ')' : ''}">${icon('refresh')}</button></span>${u.windows.map(win).join('')}</div>`;
  }
  async function loadAgents(force = false) {
    if (st.agents && !force) return st.agents;
    try { st.agents = (await api('agents')).agents; st.agentsError = ''; }
    catch (e) { st.agents = []; st.agentsError = e.message; }
    return st.agents;
  }
  function schedule() {
    clearTimeout(pollTimer);
    const panelOpen = modal.open && modal.querySelector('[data-pj-panel]');
    if (!isActive() && !panelOpen) return;
    const running = !!st.winapp?.building || st.tasks.some(t => openRun(t) || awaitingDeploy(t) || t.publishing) || st.projects.some(p => deployActive(p) || bootstrapBusy(p) || p.docs?.running);
    pollTimer = setTimeout(() => { if (!document.hidden) refresh(); else schedule(); }, running ? 2500 : 20000);
  }

  // ----- Rendu de la page -----------------------------------------------------------------
  function matches(task) {
    const q = st.search.trim().toLowerCase(), p = projectOf(task);
    if (!p || p.archived) return false;
    if (st.project !== 'all' && task.projectId !== st.project) return false;
    return !q || [task.title, task.code, task.instructions, p.name, assignee(task)?.name].some(v => String(v || '').toLowerCase().includes(q));
  }
  // Claude attend une réponse (autorisation ou question) pendant son exécution.
  const pendingAsk = task => openRun(task)?.interactions?.[0] || null;
  const askLabel = item => item.request?.tool_name === 'AskUserQuestion' ? 'Question de l’agent' : 'Autorisation demandée';
  function needsMe(task) { const run = lastRun(task); return !!pendingAsk(task) || task.status === 'review' || task.status === 'deployed' || task.status === 'blocked' || (run && ['failed', 'interrupted'].includes(run.status) && task.status !== 'done'); }
  function runBadge(task) {
    if (task.checking) return '<span class="pj-tag is-live"><i></i>Check en cours</span>';
    if (task.queued) return '<span class="pj-tag is-wait"><i></i>En file d’attente</span>';
    if (task.abandonedAt && task.status === 'done') return '<span class="pj-tag d-done"><i></i>Abandonnée</span>';
    if (task.status === 'blocked' && task.blocked?.kind === 'check') return '<span class="pj-tag is-bad"><i></i>Check rouge</span>';
    if (task.status === 'blocked' && task.blocked?.kind === 'denied') return '<span class="pj-tag is-bad"><i></i>Action refusée</span>';
    const run = lastRun(task); if (!run) return '';
    if (pendingAsk(task)) return `<span class="pj-tag is-ask"><i></i>${askLabel(pendingAsk(task))}</span>`;
    if (OPEN.includes(run.status)) return `<span class="pj-tag ${run.status === 'started' ? 'is-live' : 'is-wait'}"><i></i>${run.status === 'started' ? 'Agent au travail' : 'En attente de démarrage'}</span>`;
    if (isClosed(task)) return '';
    if (run.status === 'failed') return '<span class="pj-tag is-bad"><i></i>Échec</span>';
    if (run.status === 'interrupted') return '<span class="pj-tag is-bad"><i></i>Interrompue</span>';
    if (run.outcome === 'question' && task.status === 'blocked') return '<span class="pj-tag is-ask"><i></i>Question de l’agent</span>';
    if (run.outcome === 'plan' && task.status === 'review') return '<span class="pj-tag is-ok"><i></i>Plan à relire</span>';
    if (run.outcome === 'result' && task.status === 'review' && !run.accepted) return '<span class="pj-tag is-ok"><i></i>Résultat à valider</span>';
    return '';
  }
  // CO-129 · « Préparer le repo » (PR du kit) et « Rétro » (PR de protections contre les bugs récurrents) : sur clic seulement.
  function repoTools(p) {
    if (!st.capabilities.checkGate || !p.context?.repository || p.workspace?.status !== 'ready') return '';
    const open = kind => st.tasks.some(t => t.projectId === p.id && t.kind === kind && t.status !== 'done');
    return `<button class="button" data-pj="prepare-repo" data-id="${esc(p.id)}" ${open('kit') ? 'disabled title="Une préparation est déjà ouverte"' : 'title="Ouvre une PR : check.sh, hook Stop, règles deny, skill verify, REVIEW.md, CLAUDE.md et CI"'}>Préparer le repo</button>
      <button class="button" data-pj="retro" data-id="${esc(p.id)}" ${open('retro') ? 'disabled title="Une rétro est déjà ouverte"' : 'title="Analyse les dernières fusions et les échecs, puis propose des protections par PR"'}>Rétro</button>`;
  }
  // CO-129 · Jetons consommés : par tâche (pastille) et par projet sur 7 jours.
  function tokensChip(task) {
    const u = taskUsage(task); if (!u.runs) return '';
    return `<span class="pj-tokens" title="${esc(usageText(u) + ' · ' + u.runs + ' exécution' + (u.runs > 1 ? 's' : ''))}">${fmtTokens(u.work)}</span>`;
  }
  function weekHTML(p) {
    const u = weekUsage(p.id); if (!u.runs) return '';
    return `<p class="pj-help pj-week">Cette semaine : ${esc(usageText(u))} · ${u.runs} exécution${u.runs > 1 ? 's' : ''}</p>`;
  }
  function dueChip(due, done) {
    if (!due) return '';
    const t = today(), state = done ? '' : due < t ? 'is-late' : due === t ? 'is-today' : '';
    return `<span class="pj-due ${state}">${icon('calendar')}${due === t ? 'Aujourd’hui' : fmtDay(due)}</span>`;
  }
  function card(task) {
    const p = projectOf(task), done = isClosed(task);
    return `<article class="pj-card ${needsMe(task) && !done ? 'needs-me' : ''} ${done ? 'is-done' : ''} ${deployFailed(task) ? 'is-deploy-failed' : ''} ${task.status === 'blocked' ? 'is-blocked' : ''}" ${task.status === 'blocked' ? 'title="Bloqué"' : ''} ${deployFailed(task) ? `title="Déploiement échoué : ${esc(task.deployError.message)}"` : ''} draggable="true" data-pj-task="${esc(task.id)}">
      <button class="pj-card-open" data-pj="open-task" data-id="${esc(task.id)}" aria-label="Ouvrir ${esc(task.code)} ${esc(task.title)}"></button>
      <div class="pj-card-top"><span class="pj-code">${esc(task.code)}</span><span class="pj-grow"></span>${st.project === 'all' ? `<span class="pj-proj">${esc(p?.name || '')}</span>` : ''}</div>
      <h3>${esc(task.title)}</h3>
      <div class="pj-tags">${runBadge(task) || `<span class="pj-tag d-${task.status === 'deployed' && !deployFailed(task) ? 'deployed' : dotKind(task)}"><i></i>${metaHTML(task)}</span>`}</div>
      <div class="pj-card-foot"><span class="pj-who">${fmtTime(task.updatedAt || task.createdAt)}</span><span class="pj-grow"></span>${tokensChip(task)}${dueChip(task.due, done)}</div>
    </article>`;
  }
  function quickAdd(colId) {
    const projects = visibleProjects();
    const choose = st.project === 'all' || !projects.some(p => p.id === st.project);
    return `<form class="pj-quick" data-pj-form="quick" data-status="${colId}">
      <label class="sr-only" for="pj-quick-title">Titre de la nouvelle tâche</label>
      <input id="pj-quick-title" name="title" maxlength="200" placeholder="Titre de la tâche…" required autocomplete="off">
      ${choose ? `<select name="projectId" aria-label="Projet">${projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>` : `<input type="hidden" name="projectId" value="${esc(st.project)}">`}
      <div class="pj-quick-actions"><button class="button primary" type="submit">Ajouter</button><button class="button" type="button" data-pj="quick-cancel">Annuler</button></div>
    </form>`;
  }
  function board() {
    const list = st.tasks.filter(matches).sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    const project = st.project !== 'all' && st.projects.find(p => p.id === st.project);
    // Contexte du projet : identité et dépôt à gauche, déploiement dans son propre panneau à droite.
    const deploy = project ? deployHTML(project) : '';
    const context = project ? `<section class="pj-context ${deploy ? 'has-deploy' : ''}" aria-label="Contexte du projet">
        <div class="pj-ctx-main"><header class="pj-ctx-head"><h2>${esc(project.name)}</h2><span class="pj-status s-${project.status}">${PROJECT_STATUS[project.status]}</span><span class="pj-grow"></span>
          ${deploy ? '' : docsButton(project)}${repoTools(project)}<button class="button" data-pj="edit-project" data-id="${esc(project.id)}">${icon('edit')} Projet et contexte</button></header>
        ${project.description ? `<p>${esc(project.description)}</p>` : ''}${project.context?.objective ? `<p class="muted"><b>Objectif :</b> ${esc(project.context.objective)}</p>` : ''}
        ${project.agent || project.agentRequest ? agentLine(project) : ''}
        <div class="pj-ctx-facts">${workspaceHTML(project)}${isCockpitProject(project) ? windowsBuildCard(st.winapp) : ''}${bootstrapHTML(project)}${weekHTML(project)}</div></div>
        ${deploy ? `<div class="pj-ctx-deploy">${deploy}</div>` : ''}</section>` : '';
    // Colonnes vides repliées en bandeau vertical (on peut toujours y déposer une carte) ; « Terminé » en liste compacte.
    // CO-81 : en-tête fixe, seules les cartes défilent (.pj-col-body), comme les lignes de « Terminé » (.pj-rows).
    const row = t => `<button type="button" class="pj-row" data-pj="open-task" data-id="${esc(t.id)}" draggable="true" data-pj-task="${esc(t.id)}"><span class="pj-code">${esc(t.code)}</span><span class="pj-row-title">${esc(t.title)}</span><span class="pj-row-date">${fmtTime(t.updatedAt || t.createdAt)}</span></button>`;
    const ROW_LIMIT = 40; // la colonne défile dans sa hauteur ; au-delà, lien « Voir les N tâches »
    return `${context}<div class="pj-board-scroll"><div class="pj-board">${COLUMNS.map(col => {
      const tasks = list.filter(t => colOf(t) === col.id), folded = !tasks.length && st.quickAdd !== col.id, rows = col.id === 'done';
      const limit = rows ? ROW_LIMIT : COL_LIMIT, shown = st.expanded.has(col.id) ? tasks : tasks.slice(0, limit);
      return `<section class="pj-col ${folded ? 'is-folded' : ''} ${rows ? 'is-rows' : ''}" data-pj-col="${col.id}" aria-label="${col.label}" style="--col:${col.color}">
        <header class="pj-col-head"><span class="pj-ring r-${col.ring}"></span><h2>${col.label}</h2><span class="pj-count">${tasks.length}</span><span class="pj-grow"></span>
          <button class="icon-button" data-pj="quick-add" data-id="${col.id}" aria-label="Ajouter une tâche dans ${col.label}" ${visibleProjects().length ? '' : 'disabled'}>${icon('plus')}</button></header>
        ${folded || rows ? '' : '<div class="pj-col-body">'}
        ${st.quickAdd === col.id ? quickAdd(col.id) : ''}
        ${folded ? '' : rows ? `<div class="pj-rows">${shown.map(row).join('')}</div>` : shown.map(card).join('') || `<div class="pj-empty-col">${col.id === 'review' ? 'Aucun résultat à valider' : 'Aucune tâche'}</div>`}
        ${tasks.length > limit && !st.expanded.has(col.id) ? `<button class="pj-col-more" data-pj="col-more" data-id="${col.id}" aria-label="Afficher les ${tasks.length - limit} autres tâches de ${col.label}">${rows ? `Voir les ${tasks.length} tâches ${col.label.toLowerCase()}es` : `${icon('plus')} ${tasks.length - limit}`}</button>` : ''}
        ${folded || rows ? '' : '</div>'}
      </section>`;
    }).join('')}</div></div>`;
  }
  function projectCard(p) {
    const tasks = st.tasks.filter(t => t.projectId === p.id), done = tasks.filter(isClosed).length;
    const pct = tasks.length ? Math.round(done / tasks.length * 100) : 0;
    const count = s => tasks.filter(t => t.status === s).length;
    return `<article class="pj-pcard ${p.archived ? 'is-archived' : ''}" style="--pc:${esc(p.color || '#3dd68c')}">
      <header><span class="pj-pdot"></span><h3><button class="pj-link" data-pj="open-project" data-id="${esc(p.id)}">${esc(p.name)}</button></h3><span class="pj-status s-${p.status}">${PROJECT_STATUS[p.status]}</span></header>
      <p class="pj-pdesc">${esc(p.description || 'Pas de description')}</p>
      <div class="pj-pmeta">${dueChip(p.due, p.status === 'done')}<span class="muted">${esc(p.key)}</span></div>
      ${deploySummary(p)}
      <div class="pj-progress" role="progressbar" aria-label="Progression" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div class="pj-pstats"><span>${done}/${tasks.length} terminées · ${pct} %</span><span class="pj-grow"></span>
        <span title="En cours">${count('doing')} en cours</span><span class="${count('blocked') ? 'is-bad' : ''}">${count('blocked')} bloquée${count('blocked') > 1 ? 's' : ''}</span><span class="${count('review') ? 'is-ok' : ''}">${count('review')} à valider</span></div>
      ${weekHTML(p)}
      <footer><button class="button" data-pj="open-project" data-id="${esc(p.id)}">${G.board} Tableau</button><button class="button" data-pj="edit-project" data-id="${esc(p.id)}">${icon('edit')} Modifier</button>
        <button class="button" data-pj="archive-project" data-id="${esc(p.id)}">${G.archive} ${p.archived ? 'Restaurer' : 'Archiver'}</button></footer>
    </article>`;
  }
  function grid() {
    const q = st.search.trim().toLowerCase();
    const list = st.projects.filter(p => !!p.archived === st.archived && (st.projectStatus === 'all' || p.status === st.projectStatus) &&
      (!q || [p.name, p.description, p.key].some(v => String(v || '').toLowerCase().includes(q))))
      .sort((a, b) => ['active', 'prep', 'paused', 'done'].indexOf(a.status) - ['active', 'prep', 'paused', 'done'].indexOf(b.status)); 
    const filters = `<div class="pj-chips" role="group" aria-label="Statut du projet">${[['all', 'Tous'], ...Object.entries(PROJECT_STATUS)].map(([id, label]) => `<button class="pj-chip" data-pj="project-status" data-id="${id}" aria-pressed="${st.projectStatus === id}">${label}</button>`).join('')}
      <button class="pj-chip" data-pj="toggle-archived" aria-pressed="${st.archived}">${G.archive} Archivés</button></div>`;
    if (!st.projects.length) return `<div class="pj-empty"><h2>Aucun projet pour l’instant</h2><p>Un projet regroupe vos tâches et le contexte que vos agents recevront : objectif, consignes, ressources, dépôt…</p><button class="button primary" data-pj="new-project">${icon('plus')} Créer un projet</button></div>`;
    return `${filters}<div class="pj-pgrid">${list.map(projectCard).join('') || `<div class="pj-empty"><p>${st.archived ? 'Aucun projet archivé.' : 'Aucun projet ne correspond à ces filtres.'}</p></div>`}</div>`;
  }
  // ----- Vue « conversations » ------------------------------------------------------------
  // Rendu qui garde le fil de la conversation ouverte collé en bas s'il l'était déjà.
  function renderChat(toEnd = false) {
    const thread = () => document.querySelector?.('.pj-chat-thread');
    const t = thread(), nearEnd = toEnd || (t && t.scrollHeight - t.scrollTop - t.clientHeight < 160);
    render();
    if (nearEnd) { const el = thread(); if (el) el.scrollTop = el.scrollHeight; }
  }
  const dotKind = t => { const run = lastRun(t); return pendingAsk(t) ? 'ask' : openRun(t) ? 'run' : deployFailed(t) ? 'block' : isClosed(t) ? 'done' : t.status === 'review' ? 'review' : t.status === 'blocked' || ['failed', 'interrupted'].includes(run?.status) ? 'block' : t.status === 'doing' ? 'run' : 'draft'; };
  function taskMeta(task) {
    const run = lastRun(task), who = assignee(task)?.name || 'Manuelle';
    if (pendingAsk(task)) return askLabel(pendingAsk(task)) + ' · en attente de vous';
    if (openRun(task)) return openRun(task).status === 'started' ? who + ' travaille…' : 'En attente de démarrage';
    if (task.checking) return 'Check en cours';
    if (task.queued) return 'En file d’attente';
    if (task.status === 'blocked' && task.blocked) return (task.blocked.kind === 'check' ? 'Check rouge' : 'Action refusée') + ' · à décider';
    if (task.status === 'done' && task.abandonedAt) return 'Abandonnée';
    if (task.status === 'done' && task.splitInto?.length) return 'Découpée';
    if (task.pr && task.status !== 'done') return 'PR ouverte · à fusionner sur GitHub';
    if (task.status === 'deployed') return 'Déployé · à vérifier';
    if (deployFailed(task)) return 'Déploiement échoué';
    if (task.status === 'done') return 'Validé';
    if (['failed', 'interrupted'].includes(run?.status)) return (run.status === 'failed' ? 'Échec' : 'Interrompue') + ' · à relancer';
    if (task.status === 'blocked') return run?.outcome === 'question' ? 'Bloqué · une question pour vous' : 'Bloqué';
    if (task.status === 'review') return run?.outcome === 'plan' ? 'Plan à relire' : 'Résultat prêt';
    if (isCancelled(task)) return 'Annulé · ' + who;
    if (task.schedule) return 'Programmée · ' + parisWhen(task.schedule.at);
    return (run ? 'En pause' : 'Non lancé') + ' · ' + who;
  }
  // État de la tâche en HTML : « Annulé » écrit en rouge.
  const metaHTML = task => isCancelled(task) ? esc(taskMeta(task)).replace(/^Annulé/, '<b class="pj-cancelled">Annulé</b>') : esc(taskMeta(task));
  function chatSide() {
    const list = st.tasks.filter(matches).sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    const visible = visibleProjects(), current = visible.find(p => p.id === st.project);
    const item = t => `<button type="button" class="pj-side-item ${st.chat === t.id ? 'is-active' : ''} ${deployFailed(t) ? 'is-deploy-failed' : ''} ${t.status === 'blocked' ? 'is-blocked' : ''}" ${deployFailed(t) ? `title="Déploiement échoué : ${esc(t.deployError.message)}"` : ''} data-pj="open-task" data-id="${esc(t.id)}" draggable="true" data-pj-task="${esc(t.id)}" ${st.chat === t.id ? 'aria-current="page"' : ''}>
      <span class="pj-dot d-${dotKind(t)}" aria-hidden="true"></span><span class="pj-side-text"><span class="pj-side-title">${esc(t.title)}</span><span class="pj-side-meta">${esc(t.code)} · ${metaHTML(t)}</span></span></button>`;
    const groups = CHAT_GROUPS.map(g => {
      const items = list.filter(g.has), shown = g.id === 'done' && !st.allDone ? items.slice(0, 5) : items;
      // Groupe vide : masqué, sauf pendant un glisser-déposer où il devient une zone de dépôt.
      if (!items.length && !g.drop) return '';
      const col = COLUMNS.find(c => c.id === g.col);
      return `<section class="pj-side-group ${items.length ? '' : 'is-empty'}" aria-label="${g.label}" ${g.drop ? `data-pj-col="${g.drop}"` : ''} style="--gc:${col.color};--col:${col.color}"><h2><span class="pj-ring r-${col.ring}" aria-hidden="true"></span>${g.label}<span class="pj-side-count">${items.length}</span></h2>${shown.map(item).join('')}
        ${items.length ? '' : '<p class="pj-side-drop">Déposer ici</p>'}
        ${shown.length < items.length ? '<button type="button" class="pj-side-more" data-pj="all-done">Voir toutes les tâches terminées</button>' : ''}</section>`;
    }).join('');
    return `<nav class="pj-side" aria-label="Tâches">
      <button type="button" class="pj-side-new ${st.chat ? '' : 'is-active'}" data-pj="chat-new" ${visible.length ? '' : 'disabled'}>${icon('plus')} Nouvelle tâche</button>
      <label class="pj-side-search">${icon('search')}<span class="sr-only">Rechercher une tâche</span><input type="search" id="pj-search" placeholder="Rechercher…" value="${esc(st.search)}" autocomplete="off"></label>
      <div class="pj-side-filters"><label class="pj-side-proj">${current ? `<i style="background:${esc(current.color || '#888')}"></i>` : ''}<span class="sr-only">Projet</span><select data-pj-pick="project">${[{ id: 'all', name: 'Tous les projets' }, ...visible].map(p => `<option value="${esc(p.id)}" ${st.project === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div>
      <div class="pj-side-list ${st.dragging ? 'is-drag' : ''}">${CHAT_GROUPS.some(g => list.some(g.has)) ? groups : `<p class="pj-help">${st.tasks.length ? 'Aucune tâche ne correspond.' : 'Aucune tâche pour l’instant.'}</p>`}</div>
      <footer class="pj-side-foot"><button type="button" class="icon-button" data-pj="view-set" data-id="board" aria-label="Afficher le tableau" title="Tableau des tâches">${G.board}</button>
        <button type="button" class="icon-button" data-pj="view-set" data-id="grid" aria-label="Afficher les projets" title="Vue des projets">${G.cards}</button>
        <span class="pj-grow"></span>${usageButton()}<button type="button" class="icon-button" data-pj="new-project" aria-label="Nouveau projet" title="Nouveau projet">${icon('folder')}</button>${usagePop()}</footer></nav>`;
  }
  function projectChips(p) {
    const repo = p.context?.repository, w = p.workspace, d = deployOf(p);
    return [repo ? `<span class="pj-mini">${G.repo}${esc(isGithub(repo) ? repo.replace(/^https:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, '') : repo)}</span>` : '<span class="pj-mini">Aucun dépôt</span>',
      w ? `<span class="pj-mini ${w.status === 'ready' ? 'is-ok' : w.status === 'failed' ? 'is-bad' : ''}"><i></i>${WORKSPACE[w.status] || ''}</span>` : '',
      p.claudeMd ? '<span class="pj-mini is-ok">CLAUDE.md à jour</span>' : '',
      p.docs?.running ? '<span class="pj-mini"><i></i>Documentation en cours</span>' : p.docs?.error ? `<span class="pj-mini is-bad" title="${esc(p.docs.error)}">Documentation non publiée</span>` : p.docs?.last ? `<span class="pj-mini is-ok">Doc à jour au ${esc(docsDate(p.docs.last.at))}</span>` : '',
      d.url ? `<span class="pj-mini">Déploiement ${d.auto ? 'auto' : 'manuel'} → ${esc(d.url.replace(/^https:\/\//, ''))}</span>` : ''].join('');
  }
  // Téléphone : la liste des tâches devient un tiroir ouvert par ce bouton (masqué sur grand écran, où la liste reste à gauche).
  const menuButton = `<button type="button" class="icon-button pj-chat-menu" data-pj="drawer" aria-label="Liste des tâches" title="Liste des tâches">${G.menu}</button>`;
  // Compositeur : modèle et effort de la tâche ; la première option rappelle le réglage du projet.
  const claudeModels = () => st.capabilities.claudeModels?.models || [{ id: 'claude-sonnet-5-6', name: 'Sonnet 5.6' }, { id: 'claude-opus-5-6', name: 'Opus 5.6' }];
  // Ancien identifiant enregistré : le serveur lance déjà son successeur (direct-harness.cjs), l'interface l'affiche aussi.
  const projectModel = p => {
    const id = p.direct?.model || st.capabilities.directDefaults?.model || 'claude-sonnet-5-6', models = claudeModels();
    if (models.some(m => m.id === id) || !/^claude-(opus|sonnet|haiku|fable|mythos)-/.test(id)) return id;
    return models.find(m => (/^claude-(opus|fable|mythos)-/.test(id) ? /opus/ : /sonnet/).test(m.id))?.id || id;
  };
  function composeModel(p) {
    const models = claudeModels(), current = projectModel(p);
    const label = models.find(m => m.id === current)?.name || current;
    return `<label class="pj-pick-chip pj-pick-model" title="Modèle (par défaut : celui du projet)"><span class="sr-only">Modèle</span><select name="model"><option value="">${esc(label)}</option>${models.filter(m => m.id !== current).map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></label>`;
  }
  function composeEffort(p) {
    const current = TASK_EFFORTS.find(([v]) => v && v === p.direct?.effort);
    return `<label class="pj-pick-chip pj-pick-effort" title="Effort de réflexion (par défaut : celui du projet)"><span class="sr-only">Effort de réflexion</span><select name="effort"><option value="">Effort : ${esc(current ? current[1].toLowerCase() : 'par défaut')}</option>${TASK_EFFORTS.filter(([v]) => v && v !== current?.[0]).map(([v, l]) => `<option value="${v}">Effort : ${esc(l.toLowerCase())}</option>`).join('')}</select></label>`;
  }
  // Nouvelle tâche = nouveau chat : le message devient les consignes, rien ne démarre sans « Lancer ».
  function chatNew() {
    const visible = visibleProjects();
    if (!visible.length) return `<div class="pj-chat-scroll"><div class="pj-empty"><h2>Commencez par un projet</h2><p>Créez un projet (avec son dépôt GitHub), écrivez une tâche puis cliquez sur « Lancer » : Claude Code la traite sur le serveur Cockpit. Rien ne démarre sans ce clic.</p><button class="button primary" data-pj="new-project">${icon('plus')} Créer un projet</button></div></div>`;
    const p = visible.find(x => x.id === st.project) || visible[0], engine = ENGINE[p.engine || 'claude'], caps = st.capabilities.engines || {};
    const drafts = st.tasks.filter(t => t.projectId === p.id && t.status === 'todo' && !t.runs?.length).slice(0, 4);
    return `<header class="pj-chat-head">${menuButton}<div class="pj-crumbs"><span>${esc(p.name)}</span><span class="pj-status s-${p.status}" title="Statut du projet">${PROJECT_STATUS[p.status] || PROJECT_STATUS.prep}</span><span aria-hidden="true">/</span><b>Nouvelle tâche</b><span class="pj-pill is-draft"><i></i>Brouillon</span></div>
        <span class="pj-head-actions">${docsButton(p, 'button pj-edit-project')}<button class="button pj-edit-project" data-pj="edit-project" data-id="${esc(p.id)}" title="Projet et contexte">${icon('edit')} <span>Projet et contexte</span></button></span></header>
      <div class="pj-chat-scroll"><div class="pj-new">
        <div class="pj-new-hero"><span class="pj-new-mark" aria-hidden="true">${G.prompt}</span><h1>Que doit faire ${esc(engine)} sur ${esc(p.name)} ?</h1>
          <p>Écrivez la tâche comme un message. Elle reste en brouillon tant que vous n’avez pas cliqué sur « Lancer ».</p></div>
        <form class="pj-compose" data-pj-form="new-chat" id="pj-new-chat">
          <div class="pj-compose-top"><label class="pj-pick-chip"><i style="background:${esc(p.color || '#888')}"></i><span class="sr-only">Projet</span><select name="projectId" data-pj-pick="project">${visible.map(x => `<option value="${esc(x.id)}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
            <label class="pj-pick-chip pj-pick-engine" title="Moteur (par défaut : celui du projet)"><span class="sr-only">Moteur</span><select name="engine"><option value="">${esc(engine)}</option>${Object.entries(ENGINE).filter(([v]) => v !== (p.engine || 'claude')).map(([v, l]) => `<option value="${v}" ${caps[v] === false ? 'disabled' : ''}>${l}</option>`).join('')}</select></label>
            ${composeModel(p)}${composeEffort(p)}</div>
          <label class="sr-only" for="pj-new-input">Message à ${esc(engine)}</label>
          <textarea id="pj-new-input" name="instructions" rows="5" maxlength="20000" data-pj-draft="new" placeholder="Décrivez ce qu’il faut faire… Le contexte du projet et son dépôt sont joints automatiquement. Collez des captures avec Ctrl+V.">${esc(st.drafts.new || '')}</textarea>
          <ul class="pj-atts pj-pending">${pendingHTML(st.newFiles)}</ul>
          <details class="pj-compose-more" data-key="new-expected" ${st.drafts['new-expected'] ? 'open' : ''}><summary>${G.target} Résultat attendu</summary><textarea name="expected" rows="2" maxlength="4000" data-pj-draft="new-expected" placeholder="Une PR, un rapport, un fichier…">${esc(st.drafts['new-expected'] || '')}</textarea></details>
          <details class="pj-compose-more" data-key="new-links" ${st.drafts['new-links'] ? 'open' : ''}><summary>${G.links} Adresses utiles</summary><textarea name="links" rows="2" data-pj-draft="new-links" placeholder="Une par ligne, « libellé | adresse » possible">${esc(st.drafts['new-links'] || '')}</textarea></details>
          <div class="pj-compose-foot"><label class="icon-button pj-attach" title="Joindre des fichiers (captures, PDF, zip, textes · 10 Mo max)">${G.clip}<span class="sr-only">Joindre des fichiers</span><input type="file" name="files" multiple accept="${ACCEPT}" class="sr-only"></label>
            <span class="pj-grow"></span><button class="button" type="submit" name="draft" value="1">Garder en brouillon</button><button class="button" type="submit" name="schedule" value="1" title="Lancer plus tard : au reset du quota Claude ou à une heure choisie">${G.clock} Programmer…</button><button class="button primary pj-launch" type="submit">Lancer ${G.up}</button></div>
        </form>
        <div class="pj-new-chips">${projectChips(p)}</div>
        ${drafts.length ? `<section class="pj-drafts" aria-label="Reprendre un brouillon"><h2>Reprendre un brouillon</h2><div>${drafts.map(t => `<button type="button" class="pj-draft-card" data-pj="open-task" data-id="${esc(t.id)}">
            <span class="pj-side-meta"><span class="pj-dot d-draft" aria-hidden="true"></span>Brouillon · ${esc(t.code)}</span><b>${esc(t.title)}</b>${t.instructions ? `<span>${esc(t.instructions.slice(0, 140))}${t.instructions.length > 140 ? '…' : ''}</span>` : ''}</button>`).join('')}</div></section>` : ''}
      </div></div>`;
  }
  function reviewBanner(task) {
    const run = lastRun(task);
    if (task.status !== 'review' || run?.status !== 'succeeded' || run.outcome !== 'result' || run.accepted) return '';
    return `<div class="pj-review"><p>${esc(assignee(task)?.name || 'L’agent')} a terminé. Validez pour passer la tâche en Terminé, ou répondez ci-dessous pour la relancer.</p>
      ${task.direct?.branch ? `<div class="pj-panel-actions">${closeButtons(task, 'button', 'button primary', 'Accepter le résultat et passer la tâche en Terminé')}</div>` : `<button class="button primary" data-pj="close-task" data-id="${esc(task.id)}" ${canClose(task) ? '' : 'disabled'}>${G.done} Valider et terminer</button>`}</div>`;
  }
  function contextHTML(task, p) {
    const repo = p?.context?.repository, d = p && deployOf(p), files = lastRun(task)?.summary?.files || [];
    const ext = (url, label) => `<a href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
    const row = (label, value) => value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '';
    return `<aside class="pj-chat-aside" aria-label="Contexte de la tâche"><h2>Contexte</h2><dl>
      ${row('Projet', `<span class="pj-dot" style="background:${esc(p?.color || '#888')}" aria-hidden="true"></span>${esc(p?.name || '')}`)}
      ${row('Dépôt', repo ? (isGithub(repo) ? ext(repo, repo.replace(/^https:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, '')) : esc(repo)) : '')}
      ${row('Branche', task.direct?.branch ? `<code>${esc(task.direct.branch)}</code>` : '')}
      ${row('Résultat attendu', esc(task.expected || ''))}
      ${row('Adresses utiles', (task.links || []).map(l => ext(l.url, l.label || l.url.replace(/^https?:\/\//, ''))).join('<br>'))}
      ${row('Moteur', esc(assignee(task)?.name || 'Tâche manuelle'))}</dl>
      ${task.attachments?.length ? `<section><h3>Pièces jointes</h3>${attachmentsHTML(task)}</section>` : ''}
      ${files.length ? `<section><h3>Fichiers modifiés</h3>${files.slice(0, 12).map(f => `<code class="pj-file">${esc(f)}</code>`).join('')}${files.length > 12 ? `<p class="pj-help">et ${files.length - 12} autres</p>` : ''}</section>` : ''}
      ${d && (d.url || d.auto) ? `<div class="pj-aside-card"><span>Déploiement</span><p>${d.auto ? `Automatique dès que la tâche est close (branche ${esc(d.branch)}).` : 'Manuel, avec le bouton « Déployer » du projet.'}</p>${d.url ? ext(d.url, d.url.replace(/^https:\/\//, '')) : ''}</div>` : ''}
      <button class="button" type="button" data-pj="task-details" data-id="${esc(task.id)}">${icon('edit')} Détails de la tâche</button></aside>`;
  }
  // CO-129 · Boutons manuels de la tâche : chacun lance une session Claude Code (Sonnet) seulement quand on clique.
  function toolsHTML(task) {
    if (!st.capabilities.checkGate || !isDirect(task) || isClosed(task)) return '';
    const busy = openRun(task) || st.launching.has(task.id) || task.checking ? 'disabled' : '', worked = !!task.direct?.cwd;
    const draft = task.status === 'todo' && !(task.runs || []).some(r => !r.aux);
    const btn = (action, label, title, extra = '') => `<button type="button" class="pj-chip" data-pj="${action}" data-id="${esc(task.id)}" title="${esc(title)}" ${busy} ${extra}>${label}</button>`;
    const items = [
      draft ? btn('split', 'Découper', 'Une session neuve propose plusieurs tâches ; rien n’est créé ni lancé sans votre validation. Consomme des jetons.') : '',
      worked ? btn('review', 'Review', 'Un relecteur neuf (qui n’a pas vu le travail) relit le diff selon REVIEW.md ; s’il trouve un problème important, l’agent de la tâche corrige. Consomme des jetons.') : '',
      worked ? `${btn('verify', 'Verify', 'Lance le skill verify du dépôt pour prouver que le changement marche. Consomme des jetons.')}<label class="pj-check pj-tool-opt"><input type="checkbox" data-pj-capture="${esc(task.id)}"> avec capture</label>` : '',
    ].filter(Boolean);
    return items.length ? `<div class="pj-task-tools" aria-label="Outils de la tâche">${items.join('')}</div>` : '';
  }
  // Tâche ouverte : en-tête (statut, avancement, actions), fil de messages, zone de saisie et contexte.
  function chatTask(task) {
    const p = projectOf(task), [label, tone] = isCancelled(task) ? ['Annulé', 'is-cancelled'] : TASK_PILL[task.status] || TASK_PILL.todo, step = STEP_OF[task.status] ?? 0, banner = reviewBanner(task);
    const steps = STEPS.map((s, i) => `${i ? '<li class="pj-step-sep" aria-hidden="true"></li>' : ''}<li class="${i < step ? 'is-past' : i === step ? 'is-now' : ''}" ${i === step ? 'aria-current="step"' : ''}>${i < step ? G.done : '<i aria-hidden="true"></i>'}${s}</li>`).join('');
    const stop = openRun(task) && isDirect(task) ? `<button class="button pj-stop" type="button" data-pj="stop-run" data-id="${esc(task.id)}">${G.stop} Arrêter</button>` : '';
    const planned = task.schedule ? `<span class="pj-sched" title="Lancement programmé ${esc(new Date(task.schedule.at).toLocaleString('fr-FR', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' }))} (heure de Paris)">${G.clock}<button type="button" class="pj-link" data-pj="schedule-task" data-id="${esc(task.id)}">${esc(SCHEDULE_MODE[task.schedule.mode] || 'Programmée')} · ${esc(parisWhen(task.schedule.at))}</button><button type="button" class="icon-button" data-pj="unschedule-task" data-id="${esc(task.id)}" aria-label="Annuler le lancement programmé" title="Annuler le lancement programmé">${icon('close')}</button></span>`
      : !openRun(task) && task.status !== 'done' ? `<button type="button" class="icon-button" data-pj="schedule-task" data-id="${esc(task.id)}" aria-label="Programmer le lancement" title="Programmer le lancement (reset du quota ou heure choisie)">${G.clock}</button>` : '';
    const missed = task.scheduleResult && !task.scheduleResult.ok && !task.schedule ? `<div class="pj-banner is-bad" role="alert">${G.alert}<span>${esc(task.scheduleResult.message)}</span></div>` : '';
    return `<header class="pj-chat-head">${menuButton}
        <div class="pj-chat-title"><div><h1>${esc(task.title)}</h1><span class="pj-pill ${tone}"><i></i>${label}</span><span class="pj-code">${esc(task.code)}</span></div><ol class="pj-steps ${tone}" aria-label="Avancement">${steps}</ol></div>
        <div class="pj-panel-actions">${stop}${planned}${banner ? '' : closeHTML(task)}<button type="button" class="icon-button" data-pj="task-details" data-id="${esc(task.id)}" aria-label="Détails de la tâche" title="Détails de la tâche">${G.dots}</button>
          <button type="button" class="icon-button pj-chat-newbtn" data-pj="chat-new" aria-label="Nouvelle tâche" title="Nouvelle tâche">${G.compose}</button></div></header>
      ${toolsHTML(task)}${missed}<div class="pj-chat-body"><div class="pj-chat-conv"><div class="pj-chat-thread"><div class="pj-thread" aria-live="polite">${threadHTML(task)}</div></div>
        <div class="pj-chat-composer">${banner}${composerHTML(task, true)}</div></div>${contextHTML(task, p)}</div>`;
  }
  function chatHTML(error) {
    if (st.chat && !st.tasks.some(t => t.id === st.chat)) st.chat = null;
    const task = st.chat && st.tasks.find(t => t.id === st.chat);
    return `<div class="pj-root is-chat ${task ? 'has-task' : ''} ${st.drawer ? 'is-drawer' : ''}" style="--pj-side-w:${sideWidth(read('mb.projects.side', SIDE_W))}px">${chatSide()}
      <button type="button" class="pj-scrim" data-pj="drawer" aria-label="Fermer la liste des tâches" tabindex="-1"></button>
      <div class="pj-resize" data-pj-resize role="separator" aria-orientation="vertical" aria-label="Largeur de la liste des tâches" aria-valuemin="${SIDE_MIN}" aria-valuemax="${SIDE_MAX}" aria-valuenow="${sideWidth(read('mb.projects.side', SIDE_W))}" tabindex="0" title="Glisser pour redimensionner · double-clic pour réinitialiser"></div><main class="pj-chat-main">${error}${task ? chatTask(task) : chatNew()}</main></div>`;
  }
  async function taskDetails(taskId) {
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    await loadAgents();
    showModal(task.code + ' · ' + task.title, 'Consignes, pièces jointes et moteur. Enregistrer ne lance rien.', `<div class="pj-panel-bar"><label>Statut<select data-pj-move="${esc(task.id)}">${COLUMNS.map(c => `<option value="${c.id}" ${colOf(task) === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}</select></label>
        <span class="pj-help">Changer le statut ne lance ni n’arrête aucun agent.</span></div>
      <form class="pj-form" data-pj-form="edit-task" data-id="${esc(task.id)}" data-project="${esc(task.projectId || '')}">${taskFields(task)}<p class="form-status pj-help" role="status"></p>
        <div class="pj-form-actions"><button class="button primary" type="submit">Enregistrer</button><button class="button pj-danger" type="button" data-pj="delete-task" data-id="${esc(task.id)}">Supprimer</button></div></form>`, 'pj-task-edit', true);
  }

  const SCHEDULE_MODE = { session: 'Reset 5 h', weekly: 'Reset semaine', time: 'Programmée' };
  // Programmer : au reset de la session de 5 h, au reset hebdomadaire, ou à une heure choisie (heure de Paris).
  async function scheduleDialog(taskId) {
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    const u = await loadUsage(true), win = id => u?.windows?.find(w => w.id === id);
    const s = task.schedule, mode = s?.mode || (win('session')?.resetsAt ? 'session' : 'time');
    const next = new Date(Math.ceil((Date.now() + 3600000) / 3600000) * 3600000);
    const option = (id, label) => { const w = win(id), ok = !!w?.resetsAt;
      return `<label class="pj-sched-opt ${ok ? '' : 'is-off'}"><input type="radio" name="mode" value="${id}" ${mode === id && ok ? 'checked' : ''} ${ok ? '' : 'disabled'}><span><b>${label}</b><small>${ok ? `${Math.round(w.percent)} % utilisés · reset ${esc(parisWhen(w.resetsAt))} → lancement 2 min après` : esc(w ? 'Aucune fenêtre en cours : le quota est disponible.' : u?.error || 'Quota indisponible.')}</small></span></label>`; };
    showModal('Programmer ' + task.code, 'Cockpit lancera la tâche lui-même à l’heure dite (heure de Paris), comme le bouton « Lancer ».', `<form class="pj-form" data-pj-form="schedule" data-id="${esc(task.id)}">
        <fieldset class="pj-sched-opts"><legend class="sr-only">Quand lancer</legend>${option('session', 'Au reset de la session (5 h)')}${option('weekly', 'Au reset hebdomadaire')}
          <label class="pj-sched-opt"><input type="radio" name="mode" value="time" ${mode === 'time' ? 'checked' : ''}><span><b>À une heure précise</b><small>Heure de Paris</small>
            <input type="datetime-local" name="at" value="${esc(s?.mode === 'time' ? parisLocalInput(new Date(s.at)) : parisLocalInput(next))}" min="${esc(parisLocalInput(new Date()))}"></span></label></fieldset>
        ${task.runs?.length ? `<label>Consigne de reprise (facultatif)<textarea name="note" rows="3" maxlength="8000" placeholder="Laisser vide pour relancer la tâche telle quelle">${esc(s?.note || '')}</textarea></label>` : ''}
        <p class="form-status pj-help" role="status"></p>
        <div class="pj-form-actions"><button class="button primary" type="submit">${G.clock} ${s ? 'Reprogrammer' : 'Programmer'}</button>${s ? `<button class="button pj-danger" type="button" data-pj="unschedule-task" data-id="${esc(task.id)}">Annuler la programmation</button>` : ''}</div></form>`, 'pj-schedule');
    modal.querySelector('[name=at]')?.addEventListener('focus', () => { const r = modal.querySelector('[name=mode][value=time]'); if (r) r.checked = true; });
  }

  function html() {
    if (!st.loaded && !st.error) { if (!st.loading) refresh(); return '<div class="pj-root"><p class="pj-loading" role="status">Chargement des projets…</p></div>'; }
    if (st.view === 'chat') return chatHTML(st.error ? `<div class="pj-banner is-bad" role="alert">${G.alert}<span>${esc(st.error)}</span><button class="button" data-pj="reload">Réessayer</button></div>` : '');
    const active = st.tasks.filter(t => matches(t) && t.status !== 'done');
    const date = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const visible = visibleProjects();
    // Les projets sans tâche se rangent dans un menu « N projets sans tâche » (sauf celui sélectionné).
    const countOf = p => st.tasks.filter(t => t.projectId === p.id).length;
    const idle = visible.filter(p => !countOf(p) && p.id !== st.project);
    const idleMenu = idle.length > 1 ? `<label class="pj-chip pj-chip-menu"><span>${idle.length} projets sans tâche</span>${icon('chevron')}<select data-pj-pick="project" aria-label="Projets sans tâche"><option value="" selected disabled>${idle.length} projets sans tâche</option>${idle.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>` : '';
    const chips = [{ id: 'all', name: 'Tous' }, ...visible.filter(p => !idleMenu || !idle.includes(p))].map(p => `<button class="pj-chip" data-pj="project" data-id="${esc(p.id)}" aria-pressed="${st.project === p.id}">${esc(p.name)}<span>${st.tasks.filter(t => (p.id === 'all' ? projectOf(t) && !projectOf(t).archived : t.projectId === p.id)).length}</span></button>`).join('');
    const error = st.error ? `<div class="pj-banner is-bad" role="alert">${G.alert}<span>${esc(st.error)}</span><button class="button" data-pj="reload">Réessayer</button></div>` : '';
    const body = st.view === 'grid' ? grid() : !visible.length ? `<div class="pj-empty"><h2>Commencez par un projet</h2><p>Créez un projet (avec son dépôt GitHub), écrivez une tâche puis cliquez sur « Lancer » : Claude Code la traite sur le serveur Cockpit. Rien ne démarre sans ce clic.</p><button class="button primary" data-pj="new-project">${icon('plus')} Créer un projet</button></div>`
      : `<div class="pj-filters"><div class="pj-chips" role="group" aria-label="Projet">${chips}${idleMenu}</div>${usageHTML()}</div>${board()}`;
    return `<div class="pj-root" data-scroll="page:projects">
      <header class="pj-head"><div><h1>Projets</h1><p>${esc(date.charAt(0).toUpperCase() + date.slice(1))} · ${active.length} tâche${active.length > 1 ? 's' : ''} · ${active.filter(t => t.status === 'doing').length} en cours</p></div>
        <div class="pj-actions"><label class="pj-search">${icon('search')}<span class="sr-only">Rechercher</span><input type="search" id="pj-search" placeholder="Rechercher…" value="${esc(st.search)}" autocomplete="off"></label>
          <button class="pj-round" data-pj="view-set" data-id="chat" aria-label="Afficher les conversations" title="Conversations">${G.chat}</button>
          <button class="pj-round" data-pj="view" aria-label="${st.view === 'grid' ? 'Afficher le tableau' : 'Afficher les projets'}" title="${st.view === 'grid' ? 'Tableau des tâches' : 'Vue des projets'}">${st.view === 'grid' ? G.board : G.cards}</button>
          ${st.view === 'grid' || !visible.length ? `<button class="pj-cta" data-pj="new-project">${icon('plus')} Nouveau projet</button>` : `<button class="pj-round" data-pj="new-project" aria-label="Nouveau projet" title="Nouveau projet">${icon('folder')}</button><button class="pj-cta" data-pj="new-task">${icon('plus')} Nouvelle tâche</button>`}</div></header>
      ${error}${body}</div>`;
  }

  function agentLine(p) {
    const r = p.agentRequest;
    if (p.agent) return `<p class="muted"><b>Agent du projet :</b> ${esc(p.agent.name)}</p>`;
    if (r?.status === 'pending') return `<p class="pj-repo"><span class="pj-ws s-cloning">Agent « ${esc(r.agentId)} » demandé à ${esc(r.via || 'OpenClaw')}…</span><span class="pj-help">Il sera associé au projet dès qu’il apparaît.</span></p>`;
    return `<p class="pj-repo">${r?.status === 'failed' ? `<span class="pj-ws s-failed">Agent non créé</span><span class="pj-help is-bad">${esc(r.error || '')}</span>` : '<span class="pj-help">Aucun agent dédié.</span>'}
      <button class="button" type="button" data-pj="request-agent" data-id="${esc(p.id)}">${icon('plus')} ${r?.status === 'failed' ? 'Redemander l’agent' : 'Créer l’agent OpenClaw'}</button></p>`;
  }
  // CO-76 · « Documenter sur GitHub » : visible dès que la copie locale d'un dépôt GitHub est prête. Un clic, une confirmation, et Cockpit
  // fait rédiger puis publie la documentation tout seul ; la date de la dernière publication s'affiche à côté.
  const canDocument = p => isGithub(p.context?.repository || '') && p.workspace?.status === 'ready';
  const docsDate = at => { const d = new Date(at); return isNaN(d) ? '' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); };
  const docsButton = (p, cls = 'button') => !canDocument(p) ? '' : p.docs?.running
    ? `<button class="${cls}" type="button" disabled title="La documentation est en cours de rédaction ; elle sera publiée sur GitHub automatiquement">${icon('refresh')} <span>Documentation en cours…</span></button>`
    : `<button class="${cls}" type="button" data-pj="docs-github" data-id="${esc(p.id)}" title="${p.docs?.last ? 'Documentation à jour au ' + esc(docsDate(p.docs.last.at)) + ' · ' : ''}Rédiger README, doc technique et captures, puis les publier sur GitHub">${icon('book')} <span>Documenter sur GitHub</span></button>`;
  // CO-81 : deux lignes — dépôt et chemin, puis les états (copie locale, CLAUDE.md, documentation).
  function workspaceHTML(p) {
    const repo = p.context?.repository, w = p.workspace;
    if (!repo) return '';
    const link = isGithub(repo) ? `<a href="${esc(safeUrl(repo))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(repo.replace('https://github.com/', ''))}</a>` : esc(repo);
    const where = `<div class="pj-repo pj-ctx-where">${link}${w?.status === 'ready' ? `<code>${esc(w.path)}</code>` : ''}</div>`;
    const ws = w ? `<span class="pj-ws s-${esc(w.status)}">${WORKSPACE[w.status] || ''}</span>${w.status === 'failed' ? `<span class="pj-help is-bad">${esc(w.error || '')}</span><button class="button" data-pj="retry-clone" data-id="${esc(p.id)}">${icon('refresh')} Réessayer</button>` : ''}` : '';
    const md = p.claudeMd, mdState = md ? `<span class="pj-ws s-ready" title="${md.status === 'generated' ? 'Généré par Cockpit' : 'Déjà présent dans le dépôt, laissé tel quel'} · ${md.chars} caractères">CLAUDE.md ${md.status === 'generated' ? 'généré' : 'présent'}</span>${md.status === 'generated' ? `<button class="button" type="button" data-pj="regen-claude-md" data-id="${esc(p.id)}">${icon('refresh')} Régénérer</button>` : ''}` : '';
    const d = p.docs || {};
    const docState = !canDocument(p) ? '' : d.running ? '<span class="pj-ws s-cloning">Documentation en cours · publication automatique sur GitHub</span>'
      : d.error ? `<span class="pj-ws s-failed" title="${esc(d.error)}">Documentation non publiée</span><span class="pj-help is-bad">${esc(d.error)}</span>`
      : d.last ? `<span class="pj-ws s-ready">Documentation à jour au ${esc(docsDate(d.last.at))}</span>` : '<span class="pj-ws">Pas de documentation</span>';
    const states = [ws, mdState, docState].filter(Boolean).map(x => `<span class="pj-ctx-state">${x}</span>`).join('');
    return where + (states ? `<div class="pj-repo pj-ctx-states">${states}</div>` : '');
  }
  // ----- Déploiement et création d'un projet neuf ---------------------------------------------
  const deployOf = p => ({ url: '', auto: false, branch: 'main', type: '', config: {}, buildCmd: '', testCmd: '', publicDomain: '', publicUpstream: '', ...(p.deployment || {}) });
  const deployActive = p => DEPLOY_ACTIVE.includes(p.deployState?.last?.status);
  const bootstrapBusy = p => ['pending', 'running'].includes(p.bootstrap?.status);
  const TRIGGER = { auto: 'automatique', manual: 'manuel', rollback: 'retour arrière' };
  function bootstrapHTML(p) {
    const b = p.bootstrap; if (!b || b.status === 'done') return '';
    if (b.status === 'failed') return `<div class="pj-repo"><span class="pj-ws s-failed">Création interrompue</span><span class="pj-help is-bad">${esc(b.error || '')}</span><button class="button" type="button" data-pj="retry-bootstrap" data-id="${esc(p.id)}">${icon('refresh')} Réessayer</button></div>`;
    return `<div class="pj-repo"><span class="pj-ws s-cloning">${esc(BOOTSTRAP_STEP[b.step] || BOOTSTRAP_STEP[''])}</span></div>`;
  }
  function deployPill(last) {
    const [label, tone] = DEPLOY_STATUS[last.status] || DEPLOY_STATUS.unknown;
    return `<span class="pj-ws ${tone}">${label}</span>`;
  }
  // Bloc « Déploiement » d'un projet : lien, mode, dernier déploiement et journal court, boutons. Le jeton n'apparaît nulle part ici.
  function deployHTML(p) {
    if (!p.context?.repository && !p.deployment) return '';
    const d = deployOf(p), s = p.deployState || {}, last = s.last, info = st.deployInfo[p.id] || {}, service = st.capabilities.deploy || {};
    const link = d.url ? `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(d.url.replace(/^https:\/\//, ''))}</a>` : '<span class="muted">Aucune URL de déploiement</span>';
    const busy = deployActive(p) || bootstrapBusy(p);
    const why = bootstrapBusy(p) ? 'La création du projet est en cours.' : info.missing || (service.configured === false ? service.reason : '') || (busy ? 'Un déploiement est en cours.' : '');
    const ok = last?.status === 'succeeded';
    const line = last ? `<div class="pj-repo">${deployPill(last)}<span class="pj-help">Dernier déploiement${last.trigger ? ' (' + TRIGGER[last.trigger] + ')' : ''} · ${fmtTime(last.finishedAt || last.startedAt || last.createdAt)}${last.commit ? ' · ' + esc(String(last.commit).slice(0, 7)) : ''}${last.step && busy ? ' · étape : ' + esc(last.step) : ''}</span></div>${last.message && !ok ? `<p class="pj-help">${esc(last.message)}</p>` : ''}${last.log?.length && !ok ? `<details class="pj-more" data-key="deploy-log-${esc(p.id)}"><summary>Journal court (${last.log.length} ligne${last.log.length > 1 ? 's' : ''})</summary><pre class="pj-deploy-log">${esc(last.log.join('\n'))}</pre></details>` : ''}`
      : s.registered?.status === 'ok' ? '<p class="pj-help">Enregistré auprès du service de déploiement. Jamais déployé.</p>' : '';
    const reg = s.registered, problem = reg?.status === 'failed' ? `<div class="pj-repo"><span class="pj-ws s-failed">Non enregistré auprès du service</span><span class="pj-help is-bad">${esc(reg.error || '')}</span><button class="button" type="button" data-pj="deploy-register" data-id="${esc(p.id)}">${icon('refresh')} Réenregistrer</button></div>`
      : reg?.status === 'pending' && d.url ? `<p class="pj-help">${esc(reg.error || '')}</p>` : '';
    const poll = s.error ? `<p class="pj-help is-warn">Le service de déploiement ne répond pas : dernier état connu affiché. ${esc(s.error)}</p>` : '';
    const sub = s.subdomain;
    const pub = !d.publicDomain ? '' : sub?.status === 'awaiting_validation'
      ? `<div class="pj-repo"><button class="button primary" type="button" data-pj="deploy-public" data-id="${esc(p.id)}" data-name="${esc(d.publicDomain)}">Valider la mise en ligne publique de ${esc(d.publicDomain)}</button><span class="pj-help">Le service ne publie rien sur Internet sans votre accord.</span></div>`
      : sub?.status === 'published' ? `<div class="pj-repo"><span class="pj-ws s-ready">En ligne publiquement</span><code>${esc(d.publicDomain)}</code></div>`
      : sub?.status === 'failed' ? `<div class="pj-repo"><span class="pj-ws s-failed">Mise en ligne publique échouée</span><span class="pj-help is-bad">${esc(sub.detail || '')}</span></div>`
      : sub?.status === 'approved' ? `<div class="pj-repo"><span class="pj-ws s-cloning">Mise en ligne publique validée, en cours</span><code>${esc(d.publicDomain)}</code></div>`
      : `<p class="pj-help">Nom public ${esc(d.publicDomain)} : demande de validation pas encore enregistrée.</p>`;
    return `<div class="pj-deploy" data-pj-deploy="${esc(p.id)}"><div class="pj-repo"><b>Déploiement</b><span class="pj-ws ${d.auto ? 's-ready' : ''}">${d.auto ? 'Automatique' : 'Manuel'}</span>${link}</div>
      ${line}${problem}${poll}${pub}
      <div class="pj-repo"><button class="button ${d.auto ? '' : 'primary'}" type="button" data-pj="deploy" data-id="${esc(p.id)}" ${why ? 'disabled' : ''} title="${esc(why || (d.auto ? 'Redéployer maintenant, sans attendre le service' : 'Déployer maintenant'))}">${G.launch} ${d.auto ? 'Redéployer' : 'Déployer'}</button>
        ${s.registered?.status === 'ok' ? `<button class="button" type="button" data-pj="deploy-refresh" data-id="${esc(p.id)}">${icon('refresh')} Actualiser</button>` : ''}${docsButton(p)}
        ${why ? `<span class="pj-help ${info.missing ? 'is-warn' : ''}">${esc(why)}</span>` : ''}</div></div>`;
  }
  // Ligne courte pour la vue en cartes des projets.
  function deploySummary(p) {
    const d = deployOf(p), last = p.deployState?.last; if (!d.url && !last) return '';
    return `<div class="pj-repo">${last ? deployPill(last) : '<span class="pj-ws">Pas déployé</span>'}${d.url ? `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(d.url.replace(/^https:\/\//, ''))}</a>` : ''}</div>`;
  }
  function deployFields(p) {
    const d = deployOf(p);
    return `<details class="pj-more" data-key="deploy-fields" ${d.url || !p.id ? 'open' : ''}><summary>Déploiement <span class="muted">· ${d.url ? esc(d.url.replace(/^https:\/\//, '')) : 'non configuré'}</span></summary><div class="pj-form">
      <p class="pj-help">Cockpit centralise le déploiement dans Deployer. Vous ne renseignez plus les détails techniques ici.</p>
      <label>URL de déploiement<input type="url" name="deployUrl" maxlength="300" value="${esc(d.url)}" placeholder="https://mon-site.ggz.ovh" autocomplete="off"></label>
      <label class="pj-check"><input type="checkbox" name="deployAuto" ${d.auto ? 'checked' : ''}> Déploiement automatique</label>
      <p class="pj-help">Sans cette case, utilisez le bouton « Déployer ». Avec elle, Deployer publie chaque nouveau commit de la branche de production.</p>
      <label>Branche de production<input name="deployBranch" maxlength="100" value="${esc(d.branch || 'main')}"></label>
    </div></details>`;
  }
  function newRepoFields() {
    return `<fieldset class="pj-repomode"><legend>Dépôt GitHub</legend>
      <label class="pj-check"><input type="radio" name="repoMode" value="existing" checked> À partir d’un dépôt existant (copie locale automatique)</label>
      <label class="pj-check"><input type="radio" name="repoMode" value="new"> Projet neuf : créer le dépôt GitHub, le squelette et le premier envoi</label>
      <div data-pj-newrepo hidden class="pj-form"><div class="pj-three"><label>Nom du dépôt<input name="newRepoName" maxlength="100" placeholder="Automatique, d’après le nom du projet"></label><label>Compte GitHub<input name="newRepoOwner" maxlength="39" placeholder="Compte GitHub connecté"></label>
        <label class="pj-check"><input type="checkbox" name="newRepoPublic"> Dépôt public</label></div>
        <p class="pj-help" data-pj-ghstatus>Vérification de GitHub…</p></div></fieldset>`;
  }
  async function loadDeployConfig() {
    if (st.deployConfig && Date.now() - st.deployConfig.at < 30000) return st.deployConfig;
    try { st.deployConfig = { ...(await api('deploy-config')), at: Date.now() }; } catch (e) { st.deployConfig = { error: e.message, at: Date.now() }; }
    return st.deployConfig;
  }
  function showGithubStatus() {
    loadDeployConfig().then(cfg => {
      const el = modal.querySelector('[data-pj-ghstatus]'); if (!el) return;
      const g = cfg.github;
      el.className = 'pj-help ' + (g?.available ? '' : 'is-warn');
      el.textContent = cfg.error ? cfg.error : g?.available ? `GitHub est prêt${g.account ? ' (compte ' + g.account + ')' : ''}. Le dépôt est créé privé, sauf si vous cochez « Dépôt public ».`
        : (g?.reason || 'GitHub n’est pas utilisable.') + ' Le projet sera créé quand même ; la création du dépôt se relancera avec « Réessayer ».';
    });
  }
  const setProject = saved => {
    const project = saved.project || saved, i = st.projects.findIndex(x => x.id === project.id);
    if (i >= 0) st.projects[i] = project; else st.projects.push(project);
    render();
    const box = modal.open && modal.querySelector(`[data-pj-deploy="${CSS.escape(project.id)}"]`); if (box) box.outerHTML = deployHTML(project);
    return project;
  };
  async function refreshDeploys() {
    // Déploiements en cours : relus auprès du service à chaque passage ; les autres une fois à l'ouverture de l'onglet.
    for (const p of st.projects) {
      const waiting = st.tasks.some(t => t.projectId === p.id && awaitingDeploy(t));
      if (p.archived || p.deployState?.registered?.status !== 'ok' || !(deployActive(p) || waiting || !st.deployChecked.has(p.id))) continue;
      st.deployChecked.add(p.id);
      try { setProject(await api('projects/' + p.id + '/deploy')); } catch { /* le dernier état connu reste affiché */ }
    }
  }

  function attachmentsHTML(task) {
    const list = task.attachments || [];
    return list.length ? `<ul class="pj-atts">${list.map(a => `<li><button type="button" class="pj-att" data-pj="open-attachment" data-id="${esc(task.id)}" data-att="${esc(a.id)}" data-name="${esc(a.name)}">${G.clip}<span>${esc(a.name)}</span><small>${fmtSize(a.size)}${a.by ? ' · ' + esc(a.by) : ''}</small></button>
      <button type="button" class="icon-button" data-pj="delete-attachment" data-id="${esc(task.id)}" data-att="${esc(a.id)}" aria-label="Retirer ${esc(a.name)}">${G.trash}</button></li>`).join('')}</ul>` : '';
  }
  // Zone de réponse d'une tâche : fichiers gardés par tâche, car la zone est redessinée à chaque rafraîchissement.
  const filesOf = form => form.dataset.pjForm === 'new-chat' ? st.newFiles : form.dataset.pjForm === 'chat' ? (st.chatFiles[form.dataset.id] ||= []) : (pending.get(form) || []);
  // Captures en attente : miniature (comme dans Claude), clic pour agrandir, croix pour retirer.
  const previews = new WeakMap(); // fichier -> URL locale de l'aperçu
  const previewOf = f => { let url = previews.get(f); if (!url) previews.set(f, url = URL.createObjectURL(f)); return url; };
  const forgetPreview = f => { const url = f && previews.get(f); if (url) { URL.revokeObjectURL(url); previews.delete(f); } };
  const isImage = f => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(f.type || '');
  function showImage(src, name) {
    let box = document.getElementById('pj-lightbox');
    if (!box) {
      box = document.createElement('dialog'); box.id = 'pj-lightbox'; box.className = 'pj-lightbox';
      box.innerHTML = '<button type="button" class="pj-lightbox-close" aria-label="Fermer l’aperçu">×</button><img alt="">';
      box.addEventListener('click', () => box.close());
      box.addEventListener('close', () => { box.querySelector('img').removeAttribute('src'); });
      document.body.append(box);
    }
    const img = box.querySelector('img'); img.src = src; img.alt = name || 'Aperçu';
    box.showModal();
  }
  function pendingHTML(list) {
    return list.map((f, i) => isImage(f) ? `<li class="pj-thumb"><button type="button" class="pj-thumb-img" data-pj="view-file" data-id="${i}" title="${esc(f.name)} · ${fmtSize(f.size)} · cliquer pour agrandir"><img src="${previewOf(f)}" alt="${esc(f.name)}"></button><button type="button" class="pj-thumb-x" data-pj="drop-file" data-id="${i}" aria-label="Ne pas joindre ${esc(f.name)}">×</button></li>` : `<li><span class="pj-att is-new">${G.clip}<span>${esc(f.name)}</span><small>${fmtSize(f.size)} · à envoyer</small></span><button type="button" class="icon-button" data-pj="drop-file" data-id="${i}" aria-label="Ne pas joindre ${esc(f.name)}">${G.trash}</button></li>`).join('');
  }
  function addFiles(form, files) {
    const list = filesOf(form);
    for (const file of files) {
      if (file.size > MAX_FILE) { toast(file.name + ' dépasse 10 Mo.'); continue; }
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!ACCEPT.split(',').includes('.' + ext)) { toast(file.name + ' : type refusé (captures, PDF, zip, textes).'); continue; }
      list.push(file);
    }
    if (form.dataset.pjForm === 'new-chat') return render();
    if (form.dataset.pjForm !== 'chat') pending.set(form, list);
    const box = form.querySelector('.pj-pending'); if (box) box.innerHTML = pendingHTML(list);
  }
  async function uploadPending(form, taskId) {
    const list = filesOf(form); let task = null;
    while (list.length) {
      const file = list[0];
      const response = await sources.feedmeFetch('/api/projects/tasks/' + taskId + '/attachments?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file, signal: timeoutSignal(180000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(file.name + ' : ' + (data.error || 'envoi impossible.'));
      task = data.task; forgetPreview(list.shift());
      const box = form.querySelector('.pj-pending'); if (box) box.innerHTML = pendingHTML(list);
    }
    return task;
  }
  async function openAttachment(taskId, attId, name) {
    const response = await sources.feedmeFetch('/api/projects/tasks/' + taskId + '/attachments/' + attId, { signal: timeoutSignal(120000) });
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || 'Pièce jointe indisponible.'); }
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function refreshAttachments(task) {
    const box = modal.querySelector(`[data-pj-atts="${CSS.escape(task.id)}"]`); if (box) box.innerHTML = attachmentsHTML(task);
  }

  // ----- Formulaires --------------------------------------------------------------------
  function agentOptions(selected) {
    const list = st.agents || [];
    const key = a => a.connectionId + '|' + a.agentId;
    const known = selected && !list.some(a => key(a) === key(selected));
    return `<option value="">Aucun : tâche manuelle</option>${list.filter(a => a.agentId).map(a => `<option value="${esc(key(a))}" data-name="${esc(a.name)}" ${selected && key(a) === key(selected) ? 'selected' : ''}>${esc(a.name)}${a.available ? '' : ' · indisponible'}${list.some(b => b !== a && b.connectionId !== a.connectionId) ? ' (' + esc(a.connectionName) + ')' : ''}</option>`).join('')}
      ${known ? `<option value="${esc(key(selected))}" data-name="${esc(selected.name)}" selected>${esc(selected.name)} · introuvable</option>` : ''}`;
  }
  const agentHelp = () => st.agentsError ? `<p class="pj-help is-bad">${esc(st.agentsError)}</p>` : !(st.agents || []).some(a => a.agentId) ? '<p class="pj-help">Aucun agent OpenClaw trouvé. Les connexions se règlent dans les réglages des agents Cockpit.</p>' : '';
  function engineSelect(task) {
    return `<label>Moteur<select name="engine"><option value="">Celui du projet</option>${Object.entries(ENGINE).map(([v, l]) => `<option value="${v}" ${task.engine === v ? 'selected' : ''}${st.capabilities.engines?.[v] === false ? ' disabled' : ''}>${l}${st.capabilities.engines?.[v] === false ? ' (indisponible sur ce serveur)' : ''}</option>`).join('')}</select></label>`;
  }
  // Adresses utiles, priorité, échéance, critères et ressources ne sont plus saisis ici :
  // absents du formulaire, ils ne sont pas envoyés et gardent leur valeur côté serveur.
  // Effort par tâche : prioritaire sur celui du projet ; « Minimal » (Codex) devient « Faible » pour Claude, « Maximum » (Claude) devient « Très élevé » pour Codex.
  const TASK_EFFORTS = [['', 'Celui du projet'], ['minimal', 'Minimal'], ['low', 'Faible'], ['medium', 'Moyen'], ['high', 'Élevé'], ['xhigh', 'Très élevé'], ['max', 'Maximum']];
  const effortSelect = task => `<label>Effort de réflexion<select name="effort">${TASK_EFFORTS.map(([v, l]) => `<option value="${v}" ${(task.effort || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  // Modèle de la tâche : la liste de Claude Code (lue sur le poste) ; un nom saisi auparavant reste proposé.
  function modelSelect(task) {
    const models = claudeModels();
    const list = task.model && !models.some(m => m.id === task.model) ? [...models, { id: task.model, name: task.model }] : models;
    return `<label>Modèle<select name="model"><option value="">Celui du projet</option>${list.map(m => `<option value="${esc(m.id)}" ${task.model === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>`;
  }
  // L'agent OpenClaw ne sert qu'au moteur OpenClaw (choisi sur la tâche, ou celui du projet).
  const usesOpenclaw = (engine, projectId) => (engine || st.projects.find(p => p.id === projectId)?.engine || 'openclaw') === 'openclaw';
  function syncOpenclaw(form) {
    const box = form.querySelector('[data-pj-openclaw]'); if (!box) return;
    box.hidden = !usesOpenclaw(form.elements.engine?.value, form.elements.projectId?.value || form.dataset.project);
  }
  function taskFields(task = {}, { withProject = false } = {}) {
    const openclaw = st.capabilities.engines?.openclaw !== false;
    const projectId = task.projectId || (st.project !== 'all' ? st.project : '');
    return `<div class="pj-picks">${withProject ? `<label>Projet<select name="projectId" required>${visibleProjects().map(p => `<option value="${esc(p.id)}" ${p.id === projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}${engineSelect(task)}${modelSelect(task)}${effortSelect(task)}</div>
      <label>Titre<input name="title" maxlength="200" required value="${esc(task.title || '')}"></label>
      <label>Description de la tâche<textarea name="instructions" rows="5" maxlength="20000" placeholder="Ce qu’il faut faire. Le contexte du projet et son dépôt sont joints automatiquement.">${esc(task.instructions || '')}</textarea></label>
      <label>Résultat attendu<textarea name="expected" rows="2" maxlength="4000" placeholder="Une PR, un rapport, un fichier…">${esc(task.expected || '')}</textarea></label>
      <div class="pj-files"><span class="pj-files-head">${G.clip} Pièces jointes <small>captures (collez-les avec Ctrl+V), PDF, zip, textes · 10 Mo max</small></span>
        <div data-pj-atts="${esc(task.id || '')}">${task.id ? attachmentsHTML(task) : ''}</div><ul class="pj-atts pj-pending"></ul>
        <label class="button pj-pick">${icon('plus')} Ajouter des fichiers<input type="file" name="files" multiple accept="${ACCEPT}" class="sr-only"></label></div>
      <label class="pj-check"><input type="checkbox" name="planFirst" ${task.planFirst ? 'checked' : ''}> Plan d’abord (lecture seule)</label>
      <label class="pj-check"><input type="checkbox" name="askPermissions" ${task.askPermissions ? 'checked' : ''}> Demander les autorisations (Claude autorise tout sinon)</label>
      ${openclaw ? `<div class="pj-form" data-pj-openclaw ${usesOpenclaw(task.engine, projectId) ? '' : 'hidden'}><label>Agent OpenClaw<select name="agent">${agentOptions(task.agent)}</select></label>${agentHelp()}
        <label class="pj-check"><input type="checkbox" name="includeContext" ${task.includeContext === false ? '' : 'checked'}> Transmettre le contexte du projet à l’agent OpenClaw</label></div>` : ''}`;
  }
  function readTask(form) {
    const fd = new FormData(form), value = String(fd.get('agent') || '');
    const option = form.elements.agent?.selectedOptions?.[0];
    const [connectionId, agentId] = value.split('|');
    return { title: fd.get('title'), instructions: fd.get('instructions'), expected: fd.get('expected'),
      includeContext: fd.has('includeContext'), engine: fd.get('engine') || '', model: String(fd.get('model') || '').trim(), effort: fd.get('effort') || '', planFirst: fd.has('planFirst'), askPermissions: fd.has('askPermissions'), agent: value ? { connectionId, agentId, name: option?.dataset.name || agentId } : null,
      ...(fd.has('projectId') ? { projectId: fd.get('projectId') } : {}) };
  }
  async function projectForm(p = {}) {
    await loadAgents();
    if (!p.id) showGithubStatus();
    const c = p.context || {};
    showModal(p.id ? 'Modifier le projet' : 'Nouveau projet', 'Le contexte est transmis aux agents lorsqu’une tâche le demande. Les secrets n’ont rien à faire ici.', `<form class="pj-form" data-pj-form="project" data-id="${esc(p.id || '')}">
      <label>Nom<input name="name" required maxlength="120" value="${esc(p.name || '')}"></label>
      <label>Courte description<input name="description" maxlength="600" value="${esc(p.description || '')}"></label>
      <label>Statut<select name="status">${Object.entries(PROJECT_STATUS).map(([v, l]) => `<option value="${v}" ${(p.status || 'prep') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <fieldset class="pj-colors"><legend>Couleur</legend>${PALETTE.map((col, i) => `<label><input type="radio" name="color" value="${col}" ${(p.color || PALETTE[st.projects.length % PALETTE.length]) === col ? 'checked' : ''}><span style="background:${col}" aria-label="Couleur ${i + 1}"></span></label>`).join('')}</fieldset>
      <h3>Contexte pour les agents</h3>
      <label>Instructions générales<textarea name="instructions" rows="4" maxlength="12000" placeholder="Conventions, ton, outils à utiliser ou à éviter…">${esc(c.instructions || '')}</textarea></label>
      <label>Liens (un par ligne, « libellé | adresse » possible)<textarea name="links" rows="3">${esc(linksText(c.links))}</textarea></label>
      ${p.id ? '' : newRepoFields()}
      <div class="pj-two"><label>Dépôt GitHub<input name="repository" maxlength="600" value="${esc(c.repository || '')}" placeholder="https://github.com/compte/depot"></label>${st.capabilities.engines?.openclaw !== false ? `<label>Agent du projet<select name="agent">${agentOptions(p.agent)}</select></label>` : ''}</div>
      <p class="pj-help">Une adresse GitHub est clonée dans l’espace de travail du serveur Cockpit : Claude Code peut y travailler tout de suite. Un dossier existant n’est jamais écrasé.</p>
      ${p.id ? (st.capabilities.engines?.openclaw !== false ? agentLine(p) : '') + workspaceHTML(p) + bootstrapHTML(p) : ''}
      <div class="pj-three"><label>Moteur des tâches<select name="engine">${Object.entries(ENGINE).map(([v, l]) => `<option value="${v}" ${(p.engine || 'claude') === v ? 'selected' : ''}${st.capabilities.engines?.[v] === false ? ' disabled' : ''}>${l}${st.capabilities.engines?.[v] === false ? ' (indisponible sur ce serveur)' : ''}${v === 'claude' ? ' · recommandé' : ''}</option>`).join('')}</select></label>
        <label>Modèle Claude Code<select name="model">${(() => { const selected=projectModel(p); const models=st.capabilities.claudeModels?.models || [{id:'claude-sonnet-5-6',name:'Sonnet 5.6'},{id:'claude-opus-5-6',name:'Opus 5.6'}]; return [...(models.some(m=>m.id===selected)?[]:[{id:selected,name:selected}]),...models].map(m=>`<option value="${esc(m.id)}" ${selected===m.id?'selected':''}>${esc(m.name)}${m.id==='claude-sonnet-5-6'?' · recommandé':''}</option>`).join(''); })()}</select></label>
        <label>Secours automatique<select name="fallback"><option value="">Aucun</option>${['claude', 'codex'].map(v => `<option value="${v}" ${p.direct?.fallback === v ? 'selected' : ''}>${ENGINE[v]}</option>`).join('')}</select></label></div>
      <p class="pj-help">Claude Code (ou Codex) reçoit chaque tâche directement, dans une seule session reprise à chaque message. ${st.capabilities.engines?.openclaw === false ? 'Le moteur OpenClaw desktop est désactivé dans ce mode serveur.' : 'OpenClaw reste possible : il garde son agent et sa conversation.'} Le secours ne se déclenche que si le moteur échoue avant d’avoir touché au dossier.</p>
      ${pipelineFields(p)}
      <label>Effort de réflexion<select name="effort">${[['','Défaut de Claude'],['low','Faible'],['medium','Moyen'],['high','Élevé'],['xhigh','Très élevé'],['max','Maximum']].map(([v,l]) => `<option value="${v}" ${(p.direct?.effort || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${deployFields(p)}${p.id ? deployHTML(p) : ''}${isCockpitProject(p) ? windowsBuildCard(st.winapp) : ''}
      <p class="form-status pj-help" role="status"></p>
      <div class="pj-form-actions"><button class="button primary" type="submit">${p.id ? 'Enregistrer' : 'Créer le projet'}</button><button class="button" type="button" data-action="close-modal">Annuler</button></div></form>`, 'pj-project', true);
  }
  async function taskForm() {
    await loadAgents();
    const project = st.projects.find(p => p.id === st.project) || visibleProjects()[0];
    showModal('Nouvelle tâche', 'Créer ou assigner une tâche ne lance rien : l’agent démarre uniquement avec le bouton « Lancer ».', `<form class="pj-form" data-pj-form="task">${taskFields({ projectId: project?.id, agent: project?.agent || null }, { withProject: true })}
      <p class="form-status pj-help" role="status"></p><div class="pj-form-actions"><button class="button primary" type="submit">Créer la tâche</button><button class="button" type="button" data-action="close-modal">Annuler</button></div></form>`, 'pj-task-new', true);
  }

  // ----- Panneau de tâche : une conversation avec l'agent -----------------------------------
  function eventsHTML(run) {
    return `<ol class="pj-events">${run.events.map(e => `<li class="ev-${esc(e.type)}"><time>${fmtTime(e.at)}</time><span>${esc(e.text)}</span></li>`).join('')}</ol>`;
  }
  const initial = name => esc(String(name || '').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || 'A');
  function messageHTML(item, task) {
    const time = item.at ? `<time>${fmtTime(item.at)}</time>` : '';
    if (item.type === 'deploy') {
      const p = projectOf(task), url = p ? deployOf(p).url : '', x = item.deploy, online = x.status === 'deployed' && !x.undone;
      const text = x.status === 'sent' && !x.undone && p && deployActive(p) ? item.text.replace('déploiement en attente', 'déploiement en cours' + (p.deployState.last.step ? ' (' + p.deployState.last.step + ')' : '') + '…') : item.text;
      return `<p class="pj-sys pj-sys-deploy is-${esc(x.undone ? 'undone' : x.status)}${item.behind ? ' is-behind' : ''}"><span>${online ? G.launch : ''}${esc(text)}</span>${time}${online && url ? `<a class="pj-chip" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">Ouvrir</a>` : ''}${item.canRewind ? `<button type="button" class="pj-chip" data-pj="rewind-task" data-id="${esc(task.id)}" data-deploy="${esc(item.deploy.id)}" ${openRun(task) ? 'disabled' : ''} title="Revenir à ce déploiement : conversation, code de la tâche et production">Revenir ici</button>` : ''}</p>`;
    }
    if (item.type === 'build-failed') return `<div class="pj-sys pj-sys-conflict pj-sys-build"><span>${esc(item.text)}</span>${time}${item.lines.length ? `<pre>${esc(item.lines.join('\n'))}</pre>` : ''}<button type="button" class="pj-chip" data-pj="fix-build" data-id="${esc(task.id)}" ${openRun(task) || st.launching.has(task.id) ? 'disabled' : ''}>${G.launch} Demander à l’agent de corriger</button></div>`;
    if (item.type === 'check') { const c = item.check; return `<details class="pj-sys pj-sys-check ${c.ok ? 'is-ok' : 'is-bad'}" ${c.ok ? '' : 'open'}><summary><span>${esc(item.text)}</span>${time}</summary>${c.lines?.length ? `<pre>${esc(c.lines.join('\n'))}</pre>` : ''}</details>`; }
    if (item.type === 'checking' || item.type === 'queued') return `<p class="pj-sys pj-sys-publishing" role="status"><span>${esc(item.text)}</span>${time}${item.type === 'queued' ? `<button type="button" class="pj-chip" data-pj="unqueue" data-id="${esc(task.id)}">Retirer de la file</button>` : ''}</p>`;
    if (item.type === 'split') return `<div class="pj-sys pj-sys-split" data-pj-split="${esc(task.id)}"><span><b>Découpage proposé</b> · cochez et renommez, rien n’est lancé</span>${time}
      <ol>${item.items.map((x, i) => `<li data-split-item="${i}"><label><input type="checkbox" checked aria-label="Garder"> <input type="text" maxlength="200" value="${esc(x.title)}" aria-label="Titre"></label><small>${esc(x.instructions)}</small></li>`).join('')}</ol>
      <div class="pj-blocked-actions"><button type="button" class="pj-chip" data-pj="split-accept" data-id="${esc(task.id)}">Créer les tâches</button><button type="button" class="pj-chip" data-pj="split-dismiss" data-id="${esc(task.id)}">Ignorer</button></div></div>`;
    if (item.type === 'pr') return `<p class="pj-sys pj-sys-deploy"><span>${esc(item.text)}</span>${time}${item.url ? `<a class="pj-chip" href="${esc(safeUrl(item.url))}" target="_blank" rel="noopener">Ouvrir la PR</a>` : ''}</p>`;
    if (item.type === 'blocked') {
      const busy = openRun(task) || st.launching.has(task.id) || task.checking ? 'disabled' : '', history = (task.checks || []).slice(-6);
      return `<div class="pj-sys pj-sys-conflict pj-sys-blocked" role="alert"><span><b>Bloqué</b> · ${esc(item.text)}${history.length > 1 ? `<small>Derniers checks : ${history.map(c => (c.ok ? '✓' : '✗') + ' ' + fmtTime(c.at)).join(' · ')}</small>` : ''}</span>${time}
        <div class="pj-blocked-actions"><button type="button" class="pj-chip" data-pj="relaunch" data-model="sonnet" data-id="${esc(task.id)}" ${busy}>${G.launch} Relancer en Sonnet</button><button type="button" class="pj-chip" data-pj="relaunch" data-model="opus" data-id="${esc(task.id)}" ${busy}>${G.launch} Relancer en Opus</button>${item.kind === 'check' ? `<button type="button" class="pj-chip" data-pj="recheck" data-id="${esc(task.id)}" ${busy}>Relancer le check</button>` : ''}<button type="button" class="pj-chip" data-pj="abandon" data-id="${esc(task.id)}" ${busy}>Abandonner</button></div></div>`;
    }
    if (item.type === 'publishing') return `<p class="pj-sys pj-sys-publishing" role="status"><span>${esc(item.text)}</span>${time}</p>`;
    if (item.type === 'conflict') return `<div class="pj-sys pj-sys-conflict"><span>${esc(item.text)}${item.files.length ? `<small>Fichiers : ${esc(item.files.join(', '))}</small>` : ''}</span>${time}<button type="button" class="pj-chip" data-pj="fix-conflict" data-id="${esc(task.id)}" ${openRun(task) || st.launching.has(task.id) ? 'disabled' : ''}>${G.launch} Demander à l’agent de récupérer ${esc(item.branch)}</button></div>`;
    if (item.role === 'system') return `<p class="pj-sys${item.rewound ? ' is-rewound' : ''}"><span>${esc(item.text)}</span>${time}</p>`;
    if (item.rewound) return `<div class="is-rewound" title="Annulé par un retour à un déploiement précédent">${messageHTML({ ...item, rewound: false }, task)}</div>`;
    if (item.role === 'user') {
      const label = item.waiting ? 'Vous · fichiers joints, transmis avec le prochain message'
        : { brief: 'Consignes', answer: 'Vous · réponse à sa question', retry: 'Vous · précisions pour la relance', execute: 'Vous · exécution du plan', files: 'Vous · fichiers joints' }[item.type] || 'Vous';
      const files = item.attachments?.length ? `<div class="pj-msg-files">${item.attachments.map(a => `<button type="button" class="pj-att" data-pj="open-attachment" data-id="${esc(task.id)}" data-att="${esc(a.id)}" data-name="${esc(a.name)}">${G.clip}<span>${esc(a.name)}</span><small>${fmtSize(a.size)}</small></button>`).join('')}</div>` : '';
      return `<div class="pj-msg is-user"><div class="pj-msg-meta"><span>${label}</span>${time}</div>
        <div class="pj-bubble">${item.text ? richText(item.text) : item.type === 'brief' ? '<p class="pj-help">Pas encore de consignes : écrivez-les ci-dessous.</p>' : ''}${files}</div></div>`;
    }
    const run = item.run, name = run.agent?.name || assignee(task)?.name || 'Agent';
    const head = extra => `<div class="pj-msg-meta"><span class="pj-av" aria-hidden="true">${initial(name)}</span><b>${esc(name)}</b>${extra}</div>`;
    const more = `<details class="pj-msg-more" data-key="run-${esc(run.id)}"><summary>Détails de l’exécution · ${RUN_KIND[run.kind] || ''}</summary>${eventsHTML(run)}${runFacts(run, task)}
      <details class="pj-prompt" data-key="prompt-${esc(run.id)}"><summary>Consignes envoyées</summary><div class="pj-result">${esc(run.prompt || '')}</div></details></details>`;
    if (item.type === 'live') {
      return `<div class="pj-msg is-agent is-live">${head(`<span class="pj-msg-tag">${RUN_STATUS[run.status]}</span>`)}
        <div class="pj-bubble">${item.text ? `<div class="pj-draft" title="Réponse en cours de rédaction (non définitive)">${richText(item.text)}</div>` : ''}
          <p class="pj-typing" role="status"><span class="pj-dots" aria-hidden="true"><i></i><i></i><i></i></span>${esc(run.events.at(-1)?.text || RUN_STATUS[run.status])}</p>
          ${run.tracking === 'recovering' ? `<p class="pj-help">Suivi direct indisponible : l’état est relu dans l’historique OpenClaw${run.trackingError ? ' (' + esc(run.trackingError) + ')' : ''}. Rien n’est renvoyé à l’agent.</p>` : ''}
          ${task.updatedAt && task.updatedAt > run.createdAt ? '<p class="pj-help is-warn">La tâche a été modifiée après ce lancement : l’agent travaille sur la version envoyée. Les modifications serviront au prochain message.</p>' : ''}</div>${more}</div>`;
    }
    const tone = { question: 'is-ask', error: 'is-bad', result: 'is-ok', plan: 'is-ok' }[item.type];
    const tag = item.type === 'question' ? 'attend votre réponse' : item.type === 'plan' ? 'plan, rien n’a été modifié' : item.type === 'error' ? (run.status === 'failed' ? 'Échec' : 'Interrompue') : '';
    return `<div class="pj-msg is-agent ${tone}">${head(`${tag ? `<span class="pj-msg-tag">${tag}</span>` : ''}${time}`)}
      <div class="pj-bubble">${item.text ? richText(item.text) : `<p class="pj-help">${item.type === 'error' ? 'Aucune explication.' : 'Réponse vide.'}</p>`}${runSummary(run)}</div>${more}</div>`;
  }
  // Moteurs directs : ce que Cockpit a relevé dans le dossier de la tâche (aucun jeton), en une ligne sous la réponse.
  function runSummary(run) {
    const s = run.summary; if (!s || run.mode === 'plan') return '';
    const n = (count, one, many) => count + ' ' + (count > 1 ? many : one);
    return `<p class="pj-help pj-run-summary">Branche <code>${esc(s.branch)}</code> · ${n(s.files.length, 'fichier modifié', 'fichiers modifiés')} · ${n(s.commits.length, 'commit', 'commits')}${s.uncommitted.length ? ' · <b>' + n(s.uncommitted.length, 'changement non commité', 'changements non commités') + '</b>' : ''}</p>`;
  }
  const fmtTokens = n => n >= 1e6 ? Math.round(n / 1e5) / 10 + ' M' : n >= 1000 ? Math.round(n / 100) / 10 + ' k' : String(n);
  // CO-129 · Réglages du contrôle des tâches (check, projet sensible, essais du hook Stop).
  function pipelineFields(p) {
    if (!st.capabilities.checkGate) return '';
    const d = { ...(st.capabilities.directDefaults || {}), ...(p.direct || {}) }, on = d.check !== false, retries = d.stopRetries ?? 2;
    return `<div class="pj-two"><label class="pj-check"><input type="checkbox" name="checkGate" ${on ? 'checked' : ''}> Check obligatoire : une tâche ne quitte « À valider » que si <code>scripts/check.sh</code> passe</label>
      <label class="pj-check"><input type="checkbox" name="sensitive" ${d.sensitive ? 'checked' : ''}> Projet sensible (prod, homelab) : mode auto de Claude Code et déploiement sur votre clic</label></div>
      <label>Essais de correction avant Bloqué (hook Stop du dépôt)<select name="stopRetries">${[[0, 'Aucun · aucun jeton de plus'], [1, '1 essai'], [2, '2 essais']].map(([v, l]) => `<option value="${v}" ${retries === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="pj-help">Le check est lancé par Cockpit, sans agent ni jeton. Le mode auto et chaque essai de correction consomment des jetons : comparez avec le compteur de chaque tâche.</p>`;
  }
  // Jetons d'une exécution : entrée + sortie + écriture de cache ; la relecture du cache, bien moins chère, est comptée à part.
  const runTokens = r => { const m = r.metrics; return m ? { work: (m.input || 0) + (m.output || 0) + (m.cacheWrite || 0), cache: m.cacheRead || 0, cost: Number(m.costUsd) || 0 } : null; };
  function usageOf(runs) {
    const u = { work: 0, cache: 0, cost: 0, runs: 0 };
    for (const r of runs) { const x = runTokens(r); if (!x) continue; u.work += x.work; u.cache += x.cache; u.cost += x.cost; u.runs++; }
    return u;
  }
  const usageText = u => fmtTokens(u.work) + ' jetons' + (u.cache ? ' + ' + fmtTokens(u.cache) + ' relus en cache' : '') + (u.cost ? ' · ≈ ' + u.cost.toFixed(2) + ' $' : '');
  const taskUsage = task => usageOf(task.runs || []);
  // Total d'un projet sur 7 jours glissants (toutes les exécutions enregistrées, anciennes comprises).
  function weekUsage(pid) {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    return usageOf(st.tasks.filter(t => t.projectId === pid).flatMap(t => (t.runs || []).filter(r => (r.endedAt || r.createdAt || '') >= since)));
  }
  function runFacts(run, task) {
    if (!run.engine) return '';
    const m = run.metrics, d = task.direct || {};
    const used = m ? [m.model, run.effort ? 'effort ' + run.effort : '', m.totalTokens != null ? fmtTokens(m.totalTokens) + ' jetons' : '', m.calls ? m.calls + ' appels' : '', run.durationMs ? Math.round(run.durationMs / 1000) + ' s' : ''].filter(Boolean).join(' · ') : '';
    const resume = d.engine === 'claude' && d.sessionId && d.cwd ? `<p class="pj-help">Reprendre à la main : dans <code>${esc(d.cwd)}</code>, lancer <code>claude --resume ${esc(d.sessionId)}</code></p>` : '';
    return `${used ? `<p class="pj-help">${esc(used)}</p>` : ''}${resume}`;
  }
  const threadHTML = task => task.slim ? (loadTask(task.id), '<p class="pj-help" role="status">Lecture de la conversation…</p>') : chatItems(task).map(item => messageHTML(item, task)).join('');
  // inline : zone de saisie de la vue « conversations » (Clore et Arrêter sont dans l'en-tête, le brouillon survit aux rafraîchissements).
  function composerHTML(task, inline = false) {
    const direct = isDirect(task), m = composerMode(task, { busy: st.launching.has(task.id), direct }), agent = esc(assignee(task)?.name || 'l’agent');
    // « Clore la tâche » reste sous la zone de saisie : visible quelle que soit la longueur du fil.
    // Panneau : une seule ligne de boutons, sans texte d'aide (les états passent dans les infobulles).
    const foot = (left = '') => `<div class="pj-chatbox-foot${inline ? '' : ' is-row'}">${left}<span class="pj-grow"></span>${inline ? '' : `<div class="pj-panel-actions">${closeHTML(task, true)}</div>`}</div>`;
    if (m.mode === 'manual') return foot('<p class="pj-help">Tâche manuelle : aucun agent ne répond ici. Choisissez un agent dans « Détails de la tâche » pour lui confier le travail.</p>');
    const interaction = openRun(task)?.interactions?.[0];
    if (interaction) {
      const r = interaction.request, qs = r.input?.questions || [];
      return `<form class="pj-form" data-pj-form="interaction" data-id="${esc(task.id)}" data-request="${esc(interaction.requestId)}">
        <h3>${r.tool_name === 'AskUserQuestion' ? 'Claude attend votre réponse' : 'Claude demande une autorisation'}</h3>
        ${r.tool_name === 'AskUserQuestion' ? qs.map((q,i) => `<label>${esc(q.question)}${(q.options || []).length ? `<span class="pj-help">${q.options.map(o => esc(o.label) + (o.description ? ' — ' + esc(o.description) : '')).join('<br>')}</span>` : ''}<select name="choice${i}" ${q.multiSelect ? 'multiple' : ''} data-keep="${esc(interaction.requestId)}-choice-${i}"><option value="">Réponse libre ou choix ci-dessous</option>${(q.options || []).map(o => `<option value="${esc(o.label)}">${esc(o.label)}</option>`).join('')}</select><textarea name="answer${i}" data-keep="${esc(interaction.requestId)}-${i}" maxlength="8000" placeholder="Votre réponse${q.multiSelect ? ' (plusieurs choix possibles)' : ''}"></textarea></label>`).join('') : `<p>${esc(r.description || r.title || r.tool_name)}</p><pre>${esc(JSON.stringify(r.input || {}, null, 2))}</pre>`}
        <p class="pj-help">La même exécution reprendra après votre réponse. L’autorisation vaut uniquement pour cette action.</p>
        <div class="pj-form-actions"><button class="button primary" type="submit" name="decision" value="allow">${r.tool_name === 'AskUserQuestion' ? 'Répondre' : 'Autoriser cette action'}</button><button class="button" type="submit" name="decision" value="deny" formnovalidate>Refuser</button></div><p class="form-status" role="status"></p></form>`;
    }
    const busy = m.mode === 'busy';
    if (!busy && m.kind === 'initial' && !m.needsText) return `<form class="pj-chatbox is-launch" data-pj-form="chat" data-id="${esc(task.id)}" data-kind="initial">
      <button class="button primary pj-send" type="submit">${G.launch} Lancer</button></form>${foot()}`;
    return `<form class="pj-chatbox" data-pj-form="chat" data-id="${esc(task.id)}" data-kind="${esc(m.kind || '')}" ${m.setsInstructions ? 'data-sets="1"' : ''}>
      <ul class="pj-atts pj-pending">${pendingHTML(st.chatFiles[task.id] || [])}</ul>
      <label class="icon-button pj-attach" title="Joindre des fichiers au message (captures, PDF, zip, textes · 10 Mo max)">${G.clip}<span class="sr-only">Joindre des fichiers</span><input type="file" name="files" multiple accept="${ACCEPT}" class="sr-only"></label>
      <label class="sr-only" for="pj-chat-input">Message à ${agent}</label>
      <textarea id="pj-chat-input" name="note" rows="${inline ? 1 : 2}" maxlength="8000" data-keep="chat" ${inline ? `data-pj-draft="${esc(task.id)}"` : ''} placeholder="${busy ? `${agent} travaille : vous pourrez envoyer dès sa réponse…` : esc(m.placeholder)}" ${m.needsText ? 'required' : ''}>${inline ? esc(st.drafts[task.id] || '') : ''}</textarea>
      <button class="button primary pj-send" type="submit" ${busy ? 'disabled' : ''}>${inline ? G.up : G.launch} ${busy ? (st.launching.has(task.id) ? 'Envoi…' : 'En cours') : m.label}</button>
      ${m.alt ? `<button class="button pj-send" type="submit" name="alt" value="${esc(m.alt.kind)}">${m.alt.label}</button>` : ''}</form>
      ${foot(`${m.quick ? `<button class="pj-chip" type="button" data-pj="quick-continue" data-id="${esc(task.id)}">${G.launch} Oui, continue</button>` : ''}
        ${busy && direct && openRun(task) && !inline ? `<button class="button" type="button" data-pj="stop-run" data-id="${esc(task.id)}" title="${agent} travaille : la session et le dossier sont conservés si vous l’arrêtez.">Arrêter</button>` : ''}${inline ? `<span class="pj-help">${busy ? (direct ? `${agent} travaille : la session et le dossier sont conservés si vous l’arrêtez.` : esc(st.capabilities.interruptReason || 'L’arrêt n’est pas disponible avec cette connexion.')) : `Ctrl+Entrée pour envoyer · ${agent} garde le fil de la tâche${isClosed(task) ? ' · la tâche sera rouverte' : ''}`}</span>` : ''}`)}`;
  }
  // quiet : boutons seuls (pied du panneau) ; l'état de la tâche et du déploiement passe dans l'infobulle.
  function closeHTML(task, quiet = false) {
    if (isClosed(task)) {
      const failed = deployFailed(task) ? `Déploiement échoué : ${task.deployError.message}` : '';
      if (quiet) return `<button class="button" data-pj="reopen" data-id="${esc(task.id)}" title="${esc(['Tâche close', failed].filter(Boolean).join(' · '))}">Rouvrir</button>${rollbackButton(task)}`;
      return `${failed ? `<span class="pj-help is-bad">${esc(failed)}</span>` : ''}<span class="pj-closed">${icon('check')} Tâche close</span><button class="button" data-pj="reopen" data-id="${esc(task.id)}">Rouvrir</button>${rollbackButton(task)}`;
    }
    const run = lastRun(task), pendingResult = run?.status === 'succeeded' && run.outcome === 'result' && !run.accepted;
    const title = !canClose(task) ? 'Attendez la réponse de l’agent' : pendingResult ? 'Accepter le résultat de l’agent et passer la tâche en Terminé' : 'Passer la tâche en Terminé';
    if (!task.direct?.branch) return `<button class="button pj-close" data-pj="close-task" data-id="${esc(task.id)}" ${canClose(task) ? '' : 'disabled'} title="${title}">${icon('check')} Clore la tâche</button>`;
    return closeButtons(task, 'button', 'button pj-close', title, quiet);
  }
  // Tâche avec une branche de travail : « Déployer » (fusion, GitHub, déploiement) sans clore, pour vérifier en production ;
  // « Clore » ensuite (ne publie rien de plus) ; « Annuler » retire de la production tout ce que la tâche y a apporté.
  function closeButtons(task, plain, main, title = '', quiet = false) {
    const off = canClose(task) && !task.publishing ? '' : 'disabled', id = esc(task.id), live = !!task.published?.commit;
    if (task.publishing) return `${quiet ? '' : '<span class="pj-help" role="status">Construction de la version fusionnée…</span>'}<button class="button pj-ship" disabled title="La version fusionnée est construite comme en production : elle part sur GitHub seulement si la construction réussit.">${G.launch} Construction…</button>${rollbackButton(task)}`;
    // « Déployée pour essai » seulement si un déploiement a réellement réussi ; un échange ultérieur non déployé est signalé.
    const last = (task.deploys || []).filter(x => !x.rewound && !x.undone).at(-1), runs = (task.runs || []).filter(r => !r.rewound);
    const behind = last && runs.findIndex(r => r.id === last.runId) < runs.length - 1;
    const state = !last ? (task.deployment ? 'Déployée pour essai' : task.deployError ? 'Déploiement échoué' : 'Envoyée, déploiement en attente')
      : behind ? 'Modifiée depuis le dernier déploiement' : last.status === 'deployed' ? 'Déployée pour essai' : last.status === 'failed' ? 'Déploiement échoué' : projectOf(task) && deployActive(projectOf(task)) ? 'Déploiement en cours…' : 'Envoyée, déploiement en attente';
    const note = live ? `<span class="pj-help${behind ? ' is-warn' : ''}" title="${esc(task.published.branch + ' · ' + task.published.commit.slice(0, 7))}">${state}</span>` : task.rolledBack ? '<span class="pj-help">Travail retiré de la production</span>' : '';
    const status = live ? `${state} (${task.published.branch} · ${task.published.commit.slice(0, 7)})` : task.rolledBack ? 'Travail retiré de la production' : '';
    const tip = (canClose(task) ? 'Fusionner la branche, l’envoyer sur GitHub et déployer, sans clore la tâche' : title) + (quiet && status ? ' · ' + status : '');
    return `${quiet ? '' : note}<button class="button pj-ship${quiet && behind ? ' is-behind' : ''}" data-pj="deploy-task" data-id="${id}" ${off} title="${esc(tip)}">${G.launch} ${live ? 'Redéployer' : 'Déployer'}</button>
      <button class="${live ? main : plain}" data-pj="close-task" data-publish="0" data-id="${id}" ${off} title="${esc(canClose(task) ? title + (live ? ' : la version déployée est conservée' : ', sans fusionner ni déployer sa branche') : title)}">${icon('check')} Clore</button>${rollbackButton(task)}`;
  }
  // « Annuler » : seulement pour une tâche dont le travail a été envoyé sur la branche de production.
  function rollbackButton(task) {
    if (!task.published?.commit || !task.direct?.branch) return '';
    return `<button class="button pj-undo" data-pj="rollback-task" data-id="${esc(task.id)}" ${openRun(task) ? 'disabled' : ''} title="Retirer de la production tout ce que cette tâche a apporté et la remettre « À faire » au statut Annulé">Annuler</button>`;
  }
  async function openPanel(taskId) {
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    st.panel = taskId; loadAgents().then(() => { const sel = modal.querySelector('[data-pj-panel] select[name=agent]'); if (sel && !sel.matches(':focus')) sel.innerHTML = agentOptions(st.tasks.find(t => t.id === taskId)?.agent); });
    const p = projectOf(task), parts = { thread: threadHTML(task), composer: composerHTML(task) };
    showModal(task.code + ' · ' + task.title, (p?.name || '') + ' · ' + ((task.status === 'blocked' ? 'Bloqué' : COLUMNS.find(c => c.id === task.status)?.label) || '') + (task.createdBy ? ' · créée par ' + task.createdBy : ''),`<div class="pj-panel" data-pj-panel="${esc(task.id)}">
      <div class="pj-panel-bar"><label>Colonne<select data-pj-move="${esc(task.id)}">${COLUMNS.map(c => `<option value="${c.id}" ${colOf(task) === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}</select></label>
        <span class="pj-help">Déplacer la carte ne lance ni n’arrête aucun agent.</span></div>
      <details class="pj-details" ${task.agent ? '' : 'open'}><summary>Détails de la tâche <span class="muted">· consignes, pièces jointes, agent</span></summary>
        <form class="pj-form" data-pj-form="edit-task" data-id="${esc(task.id)}" data-project="${esc(task.projectId || '')}">${taskFields(task)}
        <div class="pj-form-actions"><button class="button primary" type="submit">Enregistrer</button><button class="button pj-danger" type="button" data-pj="delete-task" data-id="${esc(task.id)}">Supprimer</button></div></form></details>
      <div class="pj-thread" data-pj-part="thread" aria-live="polite">${parts.thread}</div>
      <div class="pj-composer" data-pj-part="composer">${parts.composer}</div></div>`, 'pj-task', true);
    modal.classList.add('pj-drawer');
    for (const [name, html] of Object.entries(parts)) { const el = modal.querySelector(`[data-pj-part="${name}"]`); if (el) el.dataset.html = html; }
    requestAnimationFrame(() => { modal.scrollTop = modal.scrollHeight; });
    schedule();
  }
  // Remplace une partie du panneau sans perdre la saisie en cours, le focus ni les détails ouverts.
  function patch(el, next) {
    if (!el || el.dataset.html === next) return false;
    const kept = {}; el.querySelectorAll('[data-keep]').forEach(x => { kept[x.dataset.keep] = x.value; });
    const open = new Set([...el.querySelectorAll('details[open]')].map(d => d.dataset.key || ''));
    const focused = el.contains(document.activeElement) ? document.activeElement.dataset?.keep : undefined;
    el.innerHTML = next; el.dataset.html = next;
    el.querySelectorAll('[data-keep]').forEach(x => { if (kept[x.dataset.keep]) x.value = kept[x.dataset.keep]; if (focused && focused === x.dataset.keep) x.focus(); });
    el.querySelectorAll('details').forEach(d => { if (open.has(d.dataset.key || '')) d.open = true; });
    return true;
  }
  function updatePanel() {
    const panel = modal.open && modal.querySelector('[data-pj-panel]'); if (!panel) return;
    const task = st.tasks.find(t => t.id === panel.dataset.pjPanel); if (!task) return;
    const part = name => panel.querySelector(`[data-pj-part="${name}"]`);
    const nearEnd = modal.scrollHeight - modal.scrollTop - modal.clientHeight < 160;
    const grew = patch(part('thread'), threadHTML(task));
    patch(part('composer'), composerHTML(task));
    if (grew && nearEnd) modal.scrollTop = modal.scrollHeight;
    const select = panel.querySelector('[data-pj-move]'); if (select && document.activeElement !== select) select.value = task.status;
    const subtitle = modal.querySelector('.dialog-heading p'); if (subtitle) subtitle.textContent = (projectOf(task)?.name || '') + ' · ' + ((task.status === 'blocked' ? 'Bloqué' : COLUMNS.find(c => c.id === task.status)?.label) || '');
  }

  // ----- Actions ------------------------------------------------------------------------
  async function launch(taskId, kind, note, button, extra = {}) {
    if (st.launching.has(taskId)) return; // un double clic ne crée qu'un lancement
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    const key = uid(); st.launching.add(taskId); if (button) button.disabled = true; updatePanel();
    let sent = false;
    try {
      // La même clé est renvoyée en cas de nouvelle tentative réseau : le serveur ne crée pas de doublon.
      let result, attempt = 0;
      for (;;) {
        try { result = await api('tasks/' + taskId + '/launch', 'POST', { launchKey: key, kind, note, ...extra }); break; }
        catch (e) { if (!/fetch|network|réseau|timeout|abort/i.test(e.message) || ++attempt > 1) throw e; }
      }
      upsert(result.task); sent = true; toast(result.queued ? 'Une autre tâche du projet travaille : celle-ci partira à son tour.' : result.repeated ? 'Ce lancement était déjà enregistré.' : 'Message transmis. La tâche passera en cours dès que l’agent confirme son démarrage.');
    } catch (e) { toast(e.message); }
    finally { st.launching.delete(taskId); render(); updatePanel(); refresh(); }
    return sent;
  }
  async function move(taskId, status) {
    // Une tâche bloquée est affichée « En cours » : l'y redéposer ne la débloque pas.
    const task = st.tasks.find(t => t.id === taskId); if (!task || colOf(task) === status) return;
    const previous = task.status; task.status = status; render(); updatePanel();
    try { upsert(await api('tasks/' + taskId, 'PATCH', { status })); if (openRun(task)) toast('Carte déplacée. L’agent continue son exécution : son résultat replacera la tâche.'); }
    catch (e) { task.status = previous; toast(e.message); }
    render(); updatePanel();
  }

  document.addEventListener('click', async event => {
    // Clic en dehors du panneau d’utilisation : il se referme.
    if (st.usageOpen && !event.target.closest?.('.pj-usage-pop,[data-pj-usage-btn]')) toggleUsage(false);
    const el = event.target.closest('[data-pj]'); if (!el || el.disabled) return;
    event.preventDefault();
    const idv = el.dataset.id;
    try {
      switch (el.dataset.pj) {
        case 'project': st.project = idv; write('mb.projects.filter', idv); st.quickAdd = null; render(); break;
        case 'view': st.view = st.view === 'grid' ? 'board' : 'grid'; write('mb.projects.mode', st.view); render(); break;
        case 'view-set': st.view = VIEWS.includes(idv) ? idv : 'chat'; st.drawer = false; write('mb.projects.mode', st.view); renderChat(true); break;
        case 'drawer': st.drawer = !st.drawer; document.querySelector('.pj-root.is-chat')?.classList.toggle('is-drawer', st.drawer); break;
        case 'chat-new': st.chat = null; st.drawer = false; render(); globalThis.requestAnimationFrame?.(() => document.querySelector('#pj-new-input')?.focus()); break;
        case 'all-done': st.allDone = true; render(); break;
        case 'usage-refresh': await loadUsage(true); break;
        case 'usage-toggle': toggleUsage(); break;
        case 'schedule-task': await scheduleDialog(idv); break;
        case 'unschedule-task': upsert(await api('tasks/' + idv + '/schedule', 'DELETE')); if (modal.open && modal.querySelector('[data-pj-form=schedule]')) modal.close(); toast('Lancement programmé annulé.'); render(); break;
        case 'task-details': await taskDetails(idv); break;
        case 'project-status': st.projectStatus = idv; render(); break;
        case 'toggle-archived': st.archived = !st.archived; render(); break;
        case 'reload': st.error = ''; await refresh(false); break;
        case 'open-project': st.project = idv; st.view = 'board'; write('mb.projects.filter', idv); write('mb.projects.mode', 'board'); render(); break;
        case 'new-project': await projectForm(); break;
        case 'edit-project': await projectForm(st.projects.find(p => p.id === idv)); break;
        case 'archive-project': { const p = st.projects.find(p => p.id === idv); if (!p) break; const saved = await api('projects/' + p.id, 'PATCH', { archived: !p.archived }); Object.assign(p, saved); if (st.project === p.id) st.project = 'all'; toast(saved.archived ? 'Projet archivé. Retrouvez-le avec le filtre « Archivés ».' : 'Projet restauré.'); render(); break; }
        case 'new-task': await taskForm(); break;
        case 'quick-add': st.quickAdd = idv; render(); requestAnimationFrame(() => document.querySelector('#pj-quick-title')?.focus()); break;
        case 'quick-cancel': st.quickAdd = null; render(); break;
        case 'col-more': st.expanded.add(idv); render(); break;
        case 'open-task': if (st.view === 'chat') { st.chat = idv; st.drawer = false; renderChat(true); } else await openPanel(idv); break;
        // Clore : accepte le résultat en attente s'il y en a un, puis passe la tâche en Terminé.
        // Une tâche avec une branche de travail est fusionnée dans la branche de production et poussée sur GitHub par Cockpit (sans agent).
        // « Clore » (data-publish="0") : ni fusion, ni envoi, ni déploiement ; le déploiement se fait avant, avec « Déployer » (deploy-task).
        case 'close-task': {
          const t = st.tasks.find(x => x.id === idv), p = t && st.projects.find(x => x.id === t.projectId), dp = p ? deployOf(p) : { branch: 'main' };
          const publish = el.dataset.publish !== '0', manual = publish && t?.direct?.branch && p && !dp.auto && dp.url;
          if (publish && t?.direct?.branch && !confirm(`Clore et déployer « ${t.title} » ?\n\nSon travail (branche ${t.direct.branch}) sera fusionné dans ${dp.branch} et envoyé sur GitHub.${dp.auto ? `\nLe déploiement automatique publiera ensuite ${dp.url}.` : manual ? `\n${dp.url} sera ensuite déployé en production.` : ''}`)) break;
          const before = t?.published?.commit; el.disabled = true;
          const saved = await publishing('tasks/' + idv + '/accept', publish ? {} : { publish: false }); upsert(saved);
          const pushed = saved.published?.commit && saved.published.commit !== before;
          toast(pushed ? `Tâche close et envoyée sur GitHub (${saved.published.branch} · ${saved.published.commit.slice(0, 7)}).${dp.auto ? ' Déploiement automatique d’ici une minute.' : manual ? ' Déploiement lancé.' : ''}${saved.published.leftOut?.length ? ` Non committé, laissé de côté : ${saved.published.leftOut.join(', ')}.` : ''}` : manual ? 'Tâche close. Déploiement lancé.' : 'Tâche close.');
          render(); updatePanel();
          if (manual) { setProject(await publishing('projects/' + p.id + '/deploy')); refresh(); }
          break;
        }
        // « Déployer » : la tâche reste ouverte ; elle sera close (ou annulée) une fois le résultat vérifié en production.
        case 'deploy-task': {
          const t = st.tasks.find(x => x.id === idv), p = t && st.projects.find(x => x.id === t.projectId), dp = p ? deployOf(p) : { branch: 'main' };
          const manual = p && !dp.auto && dp.url;
          if (!t || !confirm(`Déployer « ${t.title} » sans clore la tâche ?\n\nSon travail (branche ${t.direct?.branch}) sera fusionné dans ${dp.branch} et envoyé sur GitHub.${dp.auto ? `\nLe déploiement automatique publiera ensuite ${dp.url}.` : manual ? `\n${dp.url} sera ensuite déployé en production.` : ''}\n\nVous pourrez ensuite clore la tâche, ou l’annuler pour retirer son travail.`)) break;
          const before = t.published?.commit; el.disabled = true;
          const saved = await publishing('tasks/' + idv + '/deploy'); upsert(saved);
          if (saved.publishing) {
            toast('Construction de la version fusionnée, comme en production (quelques minutes). Rien ne part sur GitHub tant qu’elle n’a pas réussi ; le suivi s’affiche dans la tâche.');
            render(); updatePanel(); refresh(); break;
          }
          const pushed = saved.published?.commit && saved.published.commit !== before;
          toast((pushed ? `Envoyée sur GitHub (${saved.published.branch} · ${saved.published.commit.slice(0, 7)}).` : 'Déjà sur GitHub.') + (saved.published?.committed && pushed ? ` ${saved.published.committed} changement${saved.published.committed > 1 ? 's' : ''} laissé${saved.published.committed > 1 ? 's' : ''} sans commit par l’agent ${saved.published.committed > 1 ? 'ont été commités' : 'a été commité'} avant l’envoi.` : '') + (dp.auto ? (pushed ? ' Déploiement automatique d’ici une minute.' : '') : manual ? ' Déploiement lancé.' : '') + ' La tâche reste ouverte : closez-la une fois vérifiée.' + (saved.published?.leftOut?.length ? ` Non committé, laissé de côté : ${saved.published.leftOut.join(', ')}.` : ''));
          render(); updatePanel();
          // La fenêtre du ticket se referme d'elle-même : le déploiement se suit ensuite depuis la carte et le toast.
          if (modal.open && modal.querySelector(`[data-pj-panel="${CSS.escape(idv)}"]`)) modal.close();
          if (manual) { setProject(await publishing('projects/' + p.id + '/deploy')); refresh(); }
          break;
        }
        case 'rollback-task': {
          const t = st.tasks.find(x => x.id === idv), p = t && st.projects.find(x => x.id === t.projectId), dp = p ? deployOf(p) : { branch: 'main' };
          const manual = p && !dp.auto && dp.url;
          if (!t || !confirm(`Annuler « ${t.title} » ?\n\nTout ce que cette tâche a fusionné dans ${dp.branch} sera retiré par un commit d’annulation, envoyé sur GitHub${dp.auto ? ' puis déployé automatiquement' : manual ? `, puis ${dp.url} sera redéployé` : ''}.\nLa tâche repasse « À faire », au statut « Annulé » ; sa branche ${t.direct?.branch} est conservée.`)) break;
          el.disabled = true;
          const saved = await publishing('tasks/' + idv + '/rollback'); upsert(saved);
          toast(`Tâche annulée : son travail est retiré de ${saved.rolledBack.branch} (${saved.rolledBack.commit.slice(0, 7)}).${dp.auto ? ' Déploiement automatique d’ici une minute.' : manual ? ' Déploiement lancé.' : ''}`);
          render(); updatePanel();
          if (manual) { setProject(await publishing('projects/' + p.id + '/deploy')); refresh(); }
          break;
        }
        // « Revenir ici » sur un repère de déploiement : conversation, branche de la tâche et production reviennent à ce point.
        case 'rewind-task': {
          const t = st.tasks.find(x => x.id === idv), p = t && st.projects.find(x => x.id === t.projectId), dp = p ? deployOf(p) : { branch: 'main' };
          const x = t?.deploys?.find(y => y.id === el.dataset.deploy), manual = p && !dp.auto && dp.url;
          if (!t || !x || !confirm(`Revenir au déploiement ${x.commit.slice(0, 7)} de « ${t.title} » ?\n\n• Conversation : les échanges suivants sont marqués annulés ; l’agent repart d’une nouvelle session prévenue du retour.\n• Code : la branche ${t.direct?.branch} revient à ce commit (l’état abandonné reste sauvegardé dans Git).\n• Production : ce qui a été déployé depuis est retiré de ${dp.branch}${dp.auto ? ' puis redéployé automatiquement' : manual ? `, puis ${dp.url} est redéployé` : ''}.`)) break;
          el.disabled = true;
          const saved = await api('tasks/' + idv + '/rewind', 'POST', { deployId: x.id }); upsert(saved);
          const prod = saved.rewinds?.at(-1)?.reverted?.length;
          toast(`Retour effectué au déploiement ${x.commit.slice(0, 7)}.${prod ? (dp.auto ? ' Production : redéploiement automatique d’ici une minute.' : manual ? ' Production : déploiement lancé.' : '') : ' Rien à changer en production.'}`);
          render(); updatePanel();
          if (manual && prod) { setProject(await publishing('projects/' + p.id + '/deploy')); refresh(); }
          break;
        }
        case 'reopen': await move(idv, 'todo'); break;
        case 'stop-run': { el.disabled = true; upsert(await api('tasks/' + idv + '/stop', 'POST', {})); toast('Arrêt demandé : la session et le dossier de travail sont conservés.'); updatePanel(); break; }
        case 'docs-github': {
          const p = st.projects.find(x => x.id === idv); if (!p) break;
          if (!confirm(`Documenter « ${p.name} » sur GitHub ?\n\nL’agent rédige ou met à jour le README, la documentation technique, les captures d’écran et le CHANGELOG, puis Cockpit publie tout seul sur GitHub (branche ${deployOf(p).branch}).`)) break;
          el.disabled = true;
          const { project } = await api('projects/' + idv + '/docs', 'POST', {});
          p.docs = project.docs; render(); schedule();
          toast('Documentation lancée : elle sera publiée sur GitHub automatiquement, avec sa date.');
          break;
        }
        case 'regen-claude-md': { const saved = await api('projects/' + idv + '/claude-md', 'POST', {}); const i = st.projects.findIndex(x => x.id === saved.id); if (i >= 0) st.projects[i] = saved; toast('CLAUDE.md régénéré.'); render(); break; }
        case 'retry-clone': { const saved = await api('projects/' + idv + '/clone', 'POST', {}); const i = st.projects.findIndex(p => p.id === saved.id); if (i >= 0) st.projects[i] = saved; toast('Nouveau clonage lancé.'); render(); setTimeout(refresh, 4000); break; }
        case 'deploy': {
          const p = st.projects.find(x => x.id === idv); if (!p) break;
          if (!confirm(`Déployer « ${p.name} » en production sur ${deployOf(p).url} ?\n\nLe service de déploiement prend la version qui est sur GitHub (branche ${deployOf(p).branch}).`)) break;
          el.disabled = true;
          const result = await publishing('projects/' + idv + '/deploy'); setProject(result);
          toast(result.warnings?.length ? 'Déploiement lancé. Attention : ' + result.warnings[0] : 'Déploiement lancé : le suivi s’affiche dans le projet.'); refresh(); break;
        }
        case 'winapp-build': {
          el.disabled = true;
          st.winapp = await windowsAppApi('build', 'POST'); winappAt = Date.now();
          document.querySelectorAll('[data-pj-winapp]').forEach(c => { c.outerHTML = windowsBuildCard(st.winapp); });
          toast('Construction de l’application Windows lancée (quelques minutes).'); schedule(); break;
        }
        case 'deploy-refresh': setProject(await api('projects/' + idv + '/deploy')); break;
        case 'deploy-register': el.disabled = true; setProject(await api('projects/' + idv + '/deploy-register', 'POST', {})); toast('Projet réenregistré auprès du service de déploiement.'); break;
        case 'deploy-public': {
          const name = el.dataset.name;
          if (!confirm(`Valider la mise en ligne publique de ${name} ?\n\nLe service de déploiement publiera ce site sur Internet à cette adresse. Sans votre accord, rien n’est publié.`)) break;
          el.disabled = true; setProject(await api('projects/' + idv + '/deploy-public', 'POST', { name })); toast('Accord enregistré pour ' + name + '. Le service s’occupe de la mise en ligne.'); break;
        }
        case 'retry-bootstrap': { setProject(await api('projects/' + idv + '/bootstrap', 'POST', {})); toast('Création relancée.'); setTimeout(refresh, 2000); break; }
        case 'quick-continue': await launch(idv, 'reprise', 'Oui, continue.', el); break;
        case 'split': { upsert(await api('tasks/' + idv + '/split', 'POST', {})); toast('Découpage demandé : la proposition s’affichera dans la conversation.'); refresh(); break; }
        case 'review': { upsert(await api('tasks/' + idv + '/review', 'POST', {})); toast('Relecture lancée dans une nouvelle session.'); refresh(); break; }
        case 'verify': { const cap = !!document.querySelector(`[data-pj-capture="${CSS.escape(idv)}"]`)?.checked; upsert(await api('tasks/' + idv + '/verify', 'POST', { capture: cap })); toast('Vérification lancée' + (cap ? ' avec captures.' : '.')); refresh(); break; }
        case 'split-accept': {
          const box = el.closest('[data-pj-split]'), t = st.tasks.find(x => x.id === idv); if (!box || !t?.split) break;
          const items = [...box.querySelectorAll('[data-split-item]')].filter(r => r.querySelector('input[type=checkbox]').checked).map(r => ({ title: r.querySelector('input[type=text]').value, instructions: t.split.items[Number(r.dataset.splitItem)]?.instructions || '' }));
          if (!items.length) { toast('Cochez au moins une sous-tâche.'); break; }
          const out = await api('tasks/' + idv + '/split-accept', 'POST', { items }); upsert(out.task); out.created.forEach(upsert); toast(out.created.length + ' tâche(s) créée(s) dans « À faire » : rien n’est lancé.'); refresh(); break;
        }
        case 'split-dismiss': { upsert(await api('tasks/' + idv + '/split-dismiss', 'POST', {})); refresh(); break; }
        case 'prepare-repo': { if (!confirm('Préparer le dépôt ?\n\nUne tâche Claude Code (Sonnet) lit le dépôt et écrit check.sh, le skill verify, REVIEW.md et CLAUDE.md ; Cockpit ajoute les réglages, le hook et la CI, lance le check, puis ouvre une PR. Rien n’est fusionné sans vous. Consomme des jetons.')) break; const t = await api('projects/' + idv + '/kit', 'POST', {}); upsert(t); toast('Préparation lancée : ' + t.code); refresh(); break; }
        case 'retro': { if (!confirm('Lancer une rétro ?\n\nCockpit rassemble les dernières fusions et les échecs (sans jeton), puis une tâche Claude Code (Sonnet) propose des tests, règles de lint ou lignes de REVIEW.md par une PR. Consomme des jetons.')) break; const t = await api('projects/' + idv + '/retro', 'POST', {}); upsert(t); toast('Rétro lancée : ' + t.code); refresh(); break; }
        case 'relaunch': { const t = st.tasks.find(x => x.id === idv); if (t) await launch(idv, 'reprise', blockedNote(t), el, { model: el.dataset.model }); break; }
        case 'recheck': { upsert(await api('tasks/' + idv + '/check', 'POST', {})); toast('Check relancé : Cockpit exécute scripts/check.sh, sans agent.'); refresh(); break; }
        case 'abandon': { if (!confirm('Abandonner cette tâche ? Rien n’est publié ; sa branche et son dossier de travail restent.')) break; upsert(await api('tasks/' + idv + '/abandon', 'POST', {})); refresh(); break; }
        case 'unqueue': { upsert(await api('tasks/' + idv + '/stop', 'POST', {})); refresh(); break; }
        case 'fix-build': { const t = st.tasks.find(x => x.id === idv); if (t?.buildFailure) await launch(idv, 'reprise', buildFailureNote(t.buildFailure), el); break; }
        case 'fix-conflict': { const t = st.tasks.find(x => x.id === idv); if (t?.mergeConflict) await launch(idv, 'reprise', conflictNote(t.mergeConflict), el); break; }
        case 'request-agent': {
          const p = st.projects.find(x => x.id === idv); if (!p) break;
          if (!confirm(`Demander à OpenClaw de créer un agent dédié à « ${p.name} » ?

Son agent principal recevra le contexte du projet (objectif, consignes, dépôt) et créera l’agent avec son propre espace de travail. Cockpit l’associera au projet dès qu’il apparaît.`)) break;
          el.disabled = true;
          const saved = await api('projects/' + idv + '/agent-request', 'POST', {}); const i = st.projects.findIndex(x => x.id === saved.id); if (i >= 0) st.projects[i] = saved;
          toast('Demande envoyée à OpenClaw. L’agent sera associé au projet dès qu’il apparaît.'); render(); if (modal.open && modal.querySelector('[data-pj-form=project]')) modal.close(); break;
        }
        case 'open-attachment': await openAttachment(idv, el.dataset.att, el.dataset.name); break;
        case 'delete-attachment': { const t = st.tasks.find(t => t.id === idv), a = t?.attachments?.find(a => a.id === el.dataset.att); if (!a || !confirm(`Retirer « ${a.name} » de la tâche ?`)) break; const saved = await api('tasks/' + idv + '/attachments/' + a.id, 'DELETE'); upsert(saved); refreshAttachments(saved); break; }
        case 'view-file': { const f = filesOf(el.closest('form'))[Number(idv)]; if (f) showImage(previewOf(f), f.name); break; }
        case 'drop-file': { const form = el.closest('form'); filesOf(form).splice(Number(idv), 1).forEach(forgetPreview); if (form.dataset.pjForm === 'new-chat') render(); else form.querySelector('.pj-pending').innerHTML = pendingHTML(filesOf(form)); break; }
        case 'delete-task': { const t = st.tasks.find(t => t.id === idv); if (!t || !confirm(`Supprimer définitivement « ${t.title} » et son historique ?`)) break; await api('tasks/' + idv, 'DELETE'); st.tasks = st.tasks.filter(x => x.id !== idv); if (st.chat === idv) st.chat = null; modal.close(); render(); break; }
      }
    } catch (e) {
      // Conflit de publication : noté dans la conversation de la tâche, avec le bouton pour relancer l'agent.
      if (e.code === 'merge-conflict') { toast('Conflit avec la branche de production : rien n’a été publié. Voir la conversation de la tâche.'); refresh(); }
      else if (e.code === 'build-failed') { toast('La version fusionnée ne se construit pas : rien n’a été publié, la production est inchangée. Voir la conversation de la tâche.'); refresh(); }
      else toast(e.message);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !st.usageOpen) return;
    toggleUsage(false); document.querySelector('[data-pj-usage-btn]')?.focus();
  });
  // Ctrl+Entrée (ou Cmd+Entrée) envoie le message ; Entrée seule passe à la ligne.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    const form = event.target.closest?.('[data-pj-form=chat],[data-pj-form=new-chat]'); if (!form) return;
    event.preventDefault(); const button = form.querySelector('.primary[type=submit]') || form.querySelector('[type=submit]'); if (button && !button.disabled) form.requestSubmit(button);
  });
  document.addEventListener('input', event => {
    // Saisie en cours de la vue « conversations » : gardée en mémoire pour survivre aux rafraîchissements.
    if (event.target.dataset?.pjDraft) { st.drafts[event.target.dataset.pjDraft] = event.target.value; return; }
    if (event.target.id !== 'pj-search') return;
    st.search = event.target.value; render();
  });
  document.addEventListener('change', event => {
    const el = event.target;
    if (el.matches('[data-pj-move]')) move(el.dataset.pjMove, el.value);
    if (el.matches('[data-pj-pick=project]')) { st.project = el.value; write('mb.projects.filter', el.value); render(); }
    if (el.matches('[data-pj-form] input[type=file][name=files]')) { addFiles(el.form, el.files); el.value = ''; }
    if (el.matches('select[name=deployType]')) { const box = el.form.querySelector('[data-pj-typefields]'); if (box) box.innerHTML = typeFields(el.value, {}); }
    if (el.matches('input[name=repoMode]')) { const fresh = el.form.elements.repoMode.value === 'new'; el.form.querySelector('[data-pj-newrepo]').hidden = !fresh; el.form.elements.repository.disabled = fresh; }
    // Nouvelle tâche : changer de projet reprend l'agent de ce projet.
    if (el.matches('[data-pj-form=task] select[name=projectId]')) { const p = st.projects.find(x => x.id === el.value); const sel = el.form.elements.agent; if (sel) sel.innerHTML = agentOptions(p?.agent || null); }
    if (el.matches('[data-pj-form=task] select[name=projectId], [data-pj-form$=task] select[name=engine]')) syncOpenclaw(el.form);
  });
  // Coller une capture d'écran dans une tâche l'ajoute aux pièces jointes.
  document.addEventListener('paste', event => {
    const form = event.target.closest?.('[data-pj-form=task],[data-pj-form=edit-task],[data-pj-form=new-chat],[data-pj-form=chat]'); if (!form) return;
    const images = [...(event.clipboardData?.files || [])].filter(f => f.type.startsWith('image/')); if (!images.length) return;
    event.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    addFiles(form, images.map((f, i) => new File([f], `capture-${stamp}${images.length > 1 ? '-' + (i + 1) : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })));
    toast(form.dataset.pjForm === 'chat' ? 'Capture ajoutée : elle partira avec votre message.' : 'Capture ajoutée : elle sera envoyée à l’enregistrement.');
  });
  document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-pj-form]'); if (!form) return;
    event.preventDefault();
    const fd = new FormData(form), kind = form.dataset.pjForm, submit = form.querySelector('[type=submit]');
    const status = form.querySelector('.form-status');
    if (submit) submit.disabled = true;
    try {
      if (kind === 'interaction') {
        const task = st.tasks.find(t => t.id === form.dataset.id);
        const item = openRun(task)?.interactions?.find(x => x.requestId === form.dataset.request);
        if (!item) throw new Error('Cette demande n’est plus en attente.');
        const answers = Object.fromEntries((item.request.input?.questions || []).map((q,i) => [q.question, [...fd.getAll('choice' + i).filter(Boolean), String(fd.get('answer' + i) || '').trim()].filter(Boolean).join(', ')]));
        upsert(await api('tasks/' + task.id + '/respond', 'POST', { requestId: item.requestId, behavior: event.submitter?.value === 'deny' ? 'deny' : 'allow', answers }));
        render(); updatePanel();
      } else if (kind === 'schedule') {
        const saved = await api('tasks/' + form.dataset.id + '/schedule', 'POST', { mode: fd.get('mode'), at: fd.get('at'), note: String(fd.get('note') || '') });
        upsert(saved); modal.close(); render();
        toast(`${saved.code} sera lancée ${parisWhen(saved.schedule.at)} (heure de Paris). Cockpit doit rester démarré.`);
      } else if (kind === 'quick') {
        const projectId = String(fd.get('projectId') || ''); if (!projectId) throw new Error('Créez d’abord un projet.');
        upsert(await api('tasks', 'POST', { projectId, title: fd.get('title'), status: form.dataset.status })); st.quickAdd = null; render();
      } else if (kind === 'task') {
        const task = await api('tasks', 'POST', readTask(form)); upsert(task);
        try { const withFiles = await uploadPending(form, task.id); if (withFiles) upsert(withFiles); }
        catch (e) { toast('Tâche créée, mais ' + e.message); }
        render(); await openPanel(task.id);
      } else if (kind === 'new-chat') {
        // Le message devient les consignes ; sa première ligne sert de titre.
        const instructions = String(fd.get('instructions') || '').trim(); if (!instructions) throw new Error('Écrivez d’abord ce qu’il faut faire.');
        const projectId = String(fd.get('projectId') || ''), project = st.projects.find(p => p.id === projectId); if (!project) throw new Error('Créez d’abord un projet.');
        const line = instructions.split('\n').find(l => l.trim()).trim().replace(/^#+\s*/, ''), title = line.length > 80 ? line.slice(0, 79).trimEnd() + '…' : line;
        const task = await api('tasks', 'POST', { projectId, title, instructions, expected: String(fd.get('expected') || ''), links: parseLinks(fd.get('links')), engine: fd.get('engine') || '', model: String(fd.get('model') || ''), effort: String(fd.get('effort') || ''), agent: project.agent || null }); upsert(task);
        try { const withFiles = await uploadPending(form, task.id); if (withFiles) upsert(withFiles); }
        catch (e) { toast('Tâche créée, mais ' + e.message); }
        for (const key of ['new', 'new-expected', 'new-links']) delete st.drafts[key];
        st.chat = task.id; renderChat(true);
        if (event.submitter?.name === 'draft') toast('Brouillon enregistré. Rien n’a été lancé.');
        else if (event.submitter?.name === 'schedule') await scheduleDialog(task.id);
        else await launch(task.id, 'initial', '');
      } else if (kind === 'edit-task') {
        let saved = await api('tasks/' + form.dataset.id, 'PATCH', readTask(form)); upsert(saved);
        const withFiles = await uploadPending(form, saved.id); if (withFiles) upsert(saved = withFiles);
        refreshAttachments(saved); toast('Tâche enregistrée. Rien n’a été lancé.'); render(); updatePanel();
      } else if (kind === 'project') {
        const agentValue = String(fd.get('agent') || ''), [agentConnection, agentId] = agentValue.split('|');
        const body = { name: fd.get('name'), description: fd.get('description'), status: fd.get('status'), color: fd.get('color'),
          agent: agentValue ? { connectionId: agentConnection, agentId, name: form.elements.agent.selectedOptions[0]?.dataset.name || agentId } : null,
          engine: fd.get('engine'), direct: { model: String(fd.get('model') || '').trim(), fallback: fd.get('fallback') || '', effort: fd.get('effort') || '',
            ...(form.elements.checkGate ? { check: fd.has('checkGate'), sensitive: fd.has('sensitive'), stopRetries: Number(fd.get('stopRetries')) } : {}) },
          context: { instructions: fd.get('instructions'), links: parseLinks(fd.get('links')), repository: fd.get('repository') },
          deployment: { url: String(fd.get('deployUrl') || '').trim(), auto: fd.has('deployAuto'), branch: String(fd.get('deployBranch') || '').trim() } };
        if (!form.dataset.id && fd.get('repoMode') === 'new') { delete body.context.repository; body.newRepository = { name: String(fd.get('newRepoName') || '').trim(), owner: String(fd.get('newRepoOwner') || '').trim(), private: !fd.has('newRepoPublic') }; }
        const saved = form.dataset.id ? await api('projects/' + form.dataset.id, 'PATCH', body) : await api('projects', 'POST', body);
        if (form.dataset.id) toast('Projet enregistré · ' + PROJECT_STATUS[saved.status] + '.');
        else if (body.newRepository) toast('Projet créé. Le dépôt GitHub, la copie locale et le premier envoi se préparent : suivez l’avancement dans le projet.');
        const i = st.projects.findIndex(p => p.id === saved.id); if (i >= 0) st.projects[i] = saved; else { st.projects.push(saved); st.project = saved.id; write('mb.projects.filter', saved.id); }
        modal.close(); render();
        refresh(); // « Ce qui manque pour déployer » est calculé par le serveur : relu après chaque enregistrement
        setTimeout(refresh, 3000); // la recette du service peut être reprise juste après l'enregistrement
      } else if (kind === 'chat') {
        const taskId = form.dataset.id, note = String(fd.get('note') || '').trim(), sets = !!form.dataset.sets;
        if (sets) {
          // Première demande d'une tâche sans consignes : le message devient ses consignes.
          if (!note) throw new Error('Écrivez d’abord ce que l’agent doit faire.');
          const saved = await api('tasks/' + taskId, 'PATCH', { instructions: note }); upsert(saved);
          const field = modal.querySelector('[data-pj-form=edit-task] [name=instructions]'); if (field && !field.value.trim()) field.value = saved.instructions;
        }
        // Fichiers joints au message : envoyés avant le lancement, pour que l'agent les reçoive avec lui. En cas d'échec, rien n'est lancé.
        if (filesOf(form).length && !(event.submitter?.name === 'alt' && !note)) {
          const withFiles = await uploadPending(form, taskId); if (withFiles) { upsert(withFiles); refreshAttachments(withFiles); }
          delete st.chatFiles[taskId];
        }
        // Le message quitte la zone de saisie dès l'envoi ; il y revient si l'envoi échoue.
        const box = () => (modal.open && modal.querySelector('[data-pj-form=chat] [name=note]')) || document.querySelector?.('.pj-chat-composer [name=note]');
        if (box()) box().value = ''; delete st.drafts[taskId];
        // Deuxième bouton (ex. « Réviser le plan ») : son type de lancement remplace celui du formulaire, le message est alors obligatoire.
        const kind = event.submitter?.name === 'alt' ? event.submitter.value : form.dataset.kind;
        if (event.submitter?.name === 'alt' && !note) throw new Error('Écrivez ce qu’il faut changer.');
        if (!await launch(taskId, kind, sets ? '' : note, submit) && !sets && box() && !box().value) { box().value = note; st.drafts[taskId] = note; }
      }
    } catch (e) { if (status) status.textContent = e.message; toast(e.message); }
    finally { if (submit?.isConnected) submit.disabled = false; }
  });

  // Glisser-déposer : change uniquement la colonne (tableau) ou la rubrique (liste des conversations).
  const dropTarget = event => { const col = event.target.closest?.('[data-pj-col]'); return col && DROPPABLE.includes(col.dataset.pjCol) ? col : null; };
  const endDrag = () => { st.dragging = null; document.querySelectorAll('[data-pj-col].is-over,.is-dragging,.pj-side-list.is-drag').forEach(c => c.classList.remove('is-over', 'is-dragging', 'is-drag')); };
  document.addEventListener('dragstart', event => { const cardEl = event.target.closest?.('[data-pj-task]'); if (!cardEl) return; st.dragging = cardEl.dataset.pjTask; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', st.dragging); cardEl.classList.add('is-dragging'); cardEl.closest('.pj-side-list')?.classList.add('is-drag'); });
  document.addEventListener('dragover', event => { if (!st.dragging) return; const col = dropTarget(event); document.querySelectorAll('[data-pj-col].is-over').forEach(c => c !== col && c.classList.remove('is-over')); if (!col) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; col.classList.add('is-over'); });
  document.addEventListener('drop', event => { if (!st.dragging) return; const col = dropTarget(event), taskId = st.dragging; event.preventDefault(); endDrag(); if (col) move(taskId, col.dataset.pjCol); });
  document.addEventListener('dragend', endDrag);
  modal.addEventListener('close', () => { if (modal.open) return; modal.classList.remove('pj-drawer'); st.panel = null; schedule(); });
  const setSide = (handle, w) => { w = sideWidth(w); handle.closest('.pj-root').style.setProperty('--pj-side-w', w + 'px'); handle.setAttribute('aria-valuenow', w); return w; };
  document.addEventListener('pointerdown', event => {
    const handle = event.target.closest?.('[data-pj-resize]'); if (!handle || event.button !== 0) return;
    event.preventDefault();
    const left = handle.closest('.pj-root').getBoundingClientRect().left;
    let w = sideWidth(read('mb.projects.side', SIDE_W));
    handle.setPointerCapture(event.pointerId); handle.classList.add('is-dragging'); document.body.classList.add('pj-resizing');
    const moveTo = e => { w = setSide(handle, e.clientX - left); };
    const stop = () => { handle.removeEventListener('pointermove', moveTo); handle.classList.remove('is-dragging'); document.body.classList.remove('pj-resizing'); write('mb.projects.side', w); };
    handle.addEventListener('pointermove', moveTo);
    handle.addEventListener('pointerup', stop, { once: true }); handle.addEventListener('pointercancel', stop, { once: true });
  });
  document.addEventListener('dblclick', event => { const handle = event.target.closest?.('[data-pj-resize]'); if (handle) write('mb.projects.side', setSide(handle, SIDE_W)); });
  document.addEventListener('keydown', event => {
    const handle = event.target.closest?.('[data-pj-resize]'); if (!handle || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    write('mb.projects.side', setSide(handle, sideWidth(read('mb.projects.side', SIDE_W)) + (event.key === 'ArrowRight' ? 16 : -16)));
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && isActive()) refresh(); });

  // CO-126 : liens profonds du module « À traiter » — une tâche précise, ou un projet avec son bloc Déploiement (journal).
  // L'entrée sur la page lance déjà un chargement : on attend qu'il aboutisse au lieu d'en ignorer un second.
  async function loaded() { await refresh(); while (st.loading) await new Promise(resolve => setTimeout(resolve, 80)); }
  async function openTask(taskId) {
    await loaded();
    if (!st.tasks.some(t => t.id === taskId)) return toast('Cette tâche n’est plus au tableau.');
    if (st.view === 'chat') { st.chat = taskId; st.drawer = false; renderChat(true); } else await openPanel(taskId); // comme un clic sur la carte
  }
  async function showProject(projectId) {
    st.project = projectId; st.view = 'board'; write('mb.projects.filter', projectId); write('mb.projects.mode', 'board');
    await loaded(); render();
    document.querySelector('.pj-ctx-deploy')?.scrollIntoView({ block: 'nearest' });
  }
  return { html, enter: () => { refresh(); loadAgents(true); }, leave: () => clearTimeout(pollTimer), openTask, showProject };
}
