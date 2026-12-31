// Onglet Projets : projets personnels, tableau Kanban et tâches confiées à Claude Code, Codex ou aux agents OpenClaw.
// L'état réel (projets, tâches, exécutions) vit sur le serveur Cockpit : /api/projects/*.
import { CHAT_GROUPS, needsYou, fmtAge, liveSince, VIEWS, ENGINE, G, TZ, parisWhen, parisTime, openRun, awaitingDeploy, lastRun, OPEN, isClosed, today, fmtDay, deployFailed, fmtTime, PROJECT_STATUS, COLUMNS, colOf, COL_LIMIT, parisLocalInput, fmtSize, MAX_FILE, ACCEPT, TASK_EFFORTS, PALETTE, linksText, parseLinks, DROPPABLE, sideWidth, SIDE_W, onPhone } from './projects-common.js';
import { read, esc, icon, timeoutSignal, uid, write } from './core.js';
import { openLayer, closeLayer } from './layers.js';
import { windowsAppApi, windowsBuildCard } from './windows-app.js';
import { projectChatUI } from './projects-chat.js';
import { projectDeployUI } from './projects-deploy.js';
import { projectThreadUI } from './projects-thread.js';
import { blockedNote, buildFailureNote, conflictNote } from './task-chat.js';

export function createProjectsUI({ sources, modal, showModal, toast, render, isActive }) {
  const st = { loaded: false, loading: false, error: '', projects: [], tasks: [], engines: {}, capabilities: {}, agents: null, agentsError: '',
    view: VIEWS.includes(read('mb.projects.mode', 'chat')) ? read('mb.projects.mode', 'chat') : 'chat', project: read('mb.projects.filter', 'all'), search: '',
    deployInfo: {}, deployConfig: null, deployChecked: new Set(), projectStatus: 'all', archived: false, drawer: false, quickAdd: null, expanded: new Set(), panel: null, launching: new Set(), dragging: null,
    chat: null, drafts: {}, newFiles: [], chatFiles: {}, allOf: new Set(), folded: new Set(read('mb.projects.folded', [])), menu: null, usage: null, usageOpen: false, winapp: null };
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
  // CO-163 : ce qui change ici pendant une lecture de l'état est plus récent qu'elle : elle est refaite, sinon la carte reculait.
  let changes = 0; const moving = new Map(), sending = new WeakSet();
  function upsert(task) { changes++; if (task.engine) delete st.engines[task.id]; const i = st.tasks.findIndex(t => t.id === task.id); if (i >= 0) st.tasks[i] = task; else st.tasks.push(task); }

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
    try {
      let data, seen; do { seen = changes; data = await api('state?slim=1&full=' + openIds().join(',')); } while (seen !== changes);
      Object.assign(st, { projects: data.projects, tasks: data.tasks.map(keepFull).map(t => moving.has(t.id) ? { ...t, status: moving.get(t.id) } : t), deployInfo: data.deployInfo || {}, engines: data.engineByTask || {}, capabilities: data.capabilities || {}, error: '', loaded: true });
    } catch (e) { st.error = e.message; if (!quiet) toast(e.message); }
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
  function weekHTML(p, brief = false) {
    const u = weekUsage(p.id); if (!u.runs) return '';
    const all = usageText(u) + ' · ' + u.runs + ' exécution' + (u.runs > 1 ? 's' : '');
    return `<p class="pj-help pj-week" ${brief ? `title="${esc(all)}"` : ''}>Cette semaine : ${esc(brief ? usageText({ ...u, cache: 0 }) : all)}</p>`;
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
      <input id="pj-quick-title" name="title" maxlength="200" placeholder="Titre de la tâche…" autocomplete="off">
      ${choose ? `<select name="projectId" aria-label="Projet">${projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>` : `<input type="hidden" name="projectId" value="${esc(st.project)}">`}
      <div class="pj-quick-actions"><button class="button primary" type="submit">Ajouter</button><button class="button" type="button" data-pj="quick-cancel">Annuler</button></div>
    </form>`;
  }
  function board() {
    const list = st.tasks.filter(matches).sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    const project = st.project !== 'all' && st.projects.find(p => p.id === st.project);
    // Contexte du projet : identité et dépôt à gauche, déploiement dans son propre panneau à droite.
    const deploy = project ? deployHTML(project) : '';
    const foot = project ? weekHTML(project) + (isCockpitProject(project) ? windowsBuildCard(st.winapp) : '') : '';
    // CO-163 · Téléphone : la fiche (boutons, semaine, déploiement) repoussait le tableau sous l'écran. Elle tient sur une ligne, un appui
    // l'ouvre ; un déploiement en cours ou raté se voit sans l'ouvrir.
    const fold = onPhone(), last = project?.deployState?.last, tag = fold ? 'details' : 'section';
    const title = project ? `<h2>${esc(project.name)}</h2>${fold && last && last.status !== 'succeeded' ? deployPill(last) : `<span class="pj-status s-${project.status}">${PROJECT_STATUS[project.status]}</span>`}` : '';
    const context = project ? `<${tag} class="pj-context ${deploy ? 'has-deploy' : ''}" ${fold ? `data-key="fiche-${esc(project.id)}"` : 'aria-label="Contexte du projet"'}>${fold ? `<summary>${title}${icon('down')}</summary>` : ''}
        <div class="pj-ctx-main"><header class="pj-ctx-head">${fold ? '' : title}${project.context?.repository ? `<span class="pj-repo pj-ctx-repo">${repoLink(project)}</span>` : ''}<span class="pj-grow"></span>
          ${deploy ? '' : docsButton(project)}${repoTools(project)}<button class="button" data-pj="edit-project" data-id="${esc(project.id)}">${icon('edit')} Projet et contexte</button></header>
        ${project.description ? `<p>${esc(project.description)}</p>` : ''}${project.context?.objective ? `<p class="muted"><b>Objectif :</b> ${esc(project.context.objective)}</p>` : ''}
        ${project.agent || project.agentRequest ? agentLine(project) : ''}
        <div class="pj-ctx-facts">${workspaceHTML(project, true)}${bootstrapHTML(project)}${foot ? `<div class="pj-ctx-foot">${foot}</div>` : ''}</div></div>
        ${deploy ? `<div class="pj-ctx-deploy">${deploy}</div>` : ''}</${tag}>` : '';
    // Colonnes vides repliées en bandeau vertical (on peut toujours y déposer une carte) ; « Terminé » en liste compacte.
    // CO-81 : en-tête fixe, seules les cartes défilent (.pj-col-body), comme les lignes de « Terminé » (.pj-rows).
    const row = t => `<button type="button" class="pj-row" data-pj="open-task" data-id="${esc(t.id)}" draggable="true" data-pj-task="${esc(t.id)}"><span class="pj-code">${esc(t.code)}</span><span class="pj-row-title">${esc(t.title)}</span><span class="pj-row-date" title="${fmtTime(t.updatedAt || t.createdAt)}">${new Date(t.updatedAt || t.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span></button>`;
    const ROW_LIMIT = onPhone() ? 12 : 40; // la colonne défile dans sa hauteur ; au-delà, lien « Voir les N tâches »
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
    const count = (s, one, many = one, cls = '') => { const n = tasks.filter(t => t.status === s).length; return n ? `<span class="${cls}">${n} ${n > 1 ? many : one}</span>` : ''; };
    const due = dueChip(p.due, p.status === 'done');
    return `<article class="pj-pcard ${p.archived ? 'is-archived' : ''}" style="--pc:${esc(p.color || '#3dd68c')}">
      <header><span class="pj-pdot"></span><h3><button class="pj-link" data-pj="open-project" data-id="${esc(p.id)}">${esc(p.name)}</button></h3><span class="pj-status s-${p.status}">${PROJECT_STATUS[p.status]}</span></header>
      ${p.description ? `<p class="pj-pdesc">${esc(p.description)}</p>` : ''}
      ${due ? `<div class="pj-pmeta">${due}</div>` : ''}
      ${deploySummary(p)}
      ${tasks.length ? `<div class="pj-progress" role="progressbar" aria-label="Progression" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div class="pj-pstats"><span>${done}/${tasks.length} terminée${tasks.length > 1 ? 's' : ''} · ${pct} %</span><span class="pj-grow"></span>
        ${count('doing', 'en cours')}${count('blocked', 'bloquée', 'bloquées', 'is-bad')}${count('review', 'à valider', 'à valider', 'is-review')}</div>` : '<div class="pj-pstats">Aucune tâche</div>'}
      ${weekHTML(p, true)}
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
  const { renderChat, dotKind, metaHTML, chatHTML, claudeModels, projectModel } = projectChatUI({
    render, pendingAsk, assignee, askLabel, st, matches, visibleProjects, usageButton, usagePop, deployOf: (...a) => deployOf(...a),
    docsButton: (...a) => docsButton(...a), pendingHTML, attachmentsHTML,
    isDirect, projectOf, headerActions: (...a) => headerActions(...a), threadHTML: (...a) => threadHTML(...a), composerHTML: (...a) => composerHTML(...a)
  });

  async function taskDetails(taskId) {
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    await loadAgents();
    showModal(task.code + ' · ' + task.title, '', `<div class="pj-panel-bar"><label>Statut<select data-pj-move="${esc(task.id)}">${COLUMNS.map(c => `<option value="${c.id}" ${colOf(task) === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}</select></label>
        <span class="pj-help">Ni le statut ni « Enregistrer » ne lancent l’agent.</span></div>
      <form class="pj-form" data-pj-form="edit-task" data-id="${esc(task.id)}" data-project="${esc(task.projectId || '')}">${taskFields(task)}<p class="form-status pj-help" role="status"></p>
        <div class="pj-form-actions"><button class="button primary" type="submit">Enregistrer</button><button class="button pj-danger" type="button" data-pj="delete-task" data-id="${esc(task.id)}">Supprimer</button></div></form>`, 'pj-task-edit', true);
  }

  // CO-161 · Menu « ⋯ » de la tâche ouverte : ouvert ou fermé sans redessiner la page.
  function toggleMenu(taskId) {
    st.menu = taskId;
    const menu = document.querySelector('#pj-task-menu'); if (menu) menu.hidden = !taskId;
    document.querySelector('[data-pj=task-menu]')?.setAttribute('aria-expanded', String(!!taskId));
  }
  // Clore plusieurs tâches déployées d'un coup : celles en ligne depuis plus de 7 jours sont cochées, sauf si elles ont changé depuis.
  function bulkCloseDialog() {
    const group = CHAT_GROUPS.find(g => g.id === 'deployed'), since = liveSince;
    const list = st.tasks.filter(t => matches(t) && !needsYou(t) && !openRun(t) && group.has(t)).sort((a, b) => String(since(a)).localeCompare(String(since(b))));
    showModal('Clore des tâches déployées', 'Cochées d’avance : en ligne depuis plus de 7 jours. Une tâche close se rouvre à tout moment.', `<form class="pj-form" data-pj-form="bulk-close">
      <div class="pj-bulk">${list.map(t => { const { behind } = publication(t), old = Date.now() - Date.parse(since(t)) > 7 * 864e5;
        return `<label><input type="checkbox" name="task" value="${esc(t.id)}" ${old && !behind ? 'checked' : ''}><span><b>${esc(t.title)}</b><small>${esc(t.code)} · ${esc(projectOf(t)?.name || '')}${behind ? ' · modifiée depuis son déploiement' : ''}</small></span><time>${fmtAge(since(t))}</time></label>`; }).join('')}</div>
      <p class="form-status pj-help" role="status"></p>
      <div class="pj-form-actions"><button class="button primary" type="submit">${icon('check')} Clore les tâches cochées</button><button class="button" type="button" data-pj="bulk-all">Tout cocher ou décocher</button></div></form>`, 'pj-bulk-close');
  }

  // Programmer : au reset de la session de 5 h, au reset hebdomadaire, ou à une heure choisie (heure de Paris).
  async function scheduleDialog(taskId) {
    const task = st.tasks.find(t => t.id === taskId); if (!task) return;
    const u = await loadUsage(true), win = id => u?.windows?.find(w => w.id === id);
    const s = task.schedule, mode = s?.mode || (win('session')?.resetsAt ? 'session' : 'time');
    const next = new Date(Math.ceil((Date.now() + 3600000) / 3600000) * 3600000);
    const option = (id, label) => { const w = win(id), ok = !!w?.resetsAt;
      return `<label class="pj-sched-opt ${ok ? '' : 'is-off'}"><input type="radio" name="mode" value="${id}" ${mode === id && ok ? 'checked' : ''} ${ok ? '' : 'disabled'}><span><b>${label}</b><small>${ok ? `${Math.round(w.percent)} % utilisés · reset ${esc(parisWhen(w.resetsAt))} → lancement 2 min après` : esc(w ? 'Aucune fenêtre en cours : le quota est disponible.' : u?.error || 'Quota indisponible.')}</small></span></label>`; };
    showModal('Programmer ' + task.code, 'Cockpit la lancera tout seul, à l’heure de Paris.', `<form class="pj-form" data-pj-form="schedule" data-id="${esc(task.id)}">
        <fieldset class="pj-sched-opts"><legend class="sr-only">Quand lancer</legend>${option('session', 'Au reset de la session (5 h)')}${option('weekly', 'Au reset hebdomadaire')}
          <label class="pj-sched-opt"><input type="radio" name="mode" value="time" ${mode === 'time' ? 'checked' : ''}><span><b>À une heure précise</b>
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
    const doing = active.filter(t => t.status === 'doing').length, wide = !onPhone() && document.body?.dataset?.design === 'home';
    const visible = visibleProjects();
    // Les projets sans tâche se rangent dans un menu « N projets sans tâche » (sauf celui sélectionné).
    const countOf = p => st.tasks.filter(t => t.projectId === p.id).length;
    const idle = visible.filter(p => !countOf(p) && p.id !== st.project);
    const idleMenu = idle.length > 1 ? `<label class="pj-chip pj-chip-menu"><span>${idle.length} projets sans tâche</span>${icon('chevron')}<select data-pj-pick="project" aria-label="Projets sans tâche"><option value="" selected disabled>${idle.length} projets sans tâche</option>${idle.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>` : '';
    const chips = [{ id: 'all', name: 'Tous' }, ...visible.filter(p => !idleMenu || !idle.includes(p))].map(p => `<button class="pj-chip" data-pj="project" data-id="${esc(p.id)}" aria-pressed="${st.project === p.id}">${esc(p.name)}<span>${st.tasks.filter(t => (p.id === 'all' ? projectOf(t) && !projectOf(t).archived : t.projectId === p.id)).length}</span></button>`).join('');
    const error = st.error ? `<div class="pj-banner is-bad" role="alert">${G.alert}<span>${esc(st.error)}</span><button class="button" data-pj="reload">Réessayer</button></div>` : '';
    const body = st.view === 'grid' ? grid() : !visible.length ? `<div class="pj-empty"><h2>Commencez par un projet</h2><p>Créez un projet (avec son dépôt GitHub), écrivez une tâche puis cliquez sur « Lancer » : Claude Code la traite sur le serveur Cockpit. Rien ne démarre sans ce clic.</p><button class="button primary" data-pj="new-project">${icon('plus')} Créer un projet</button></div>`
      : `<div class="pj-filters"><div class="pj-chips" role="group" aria-label="Projet">${chips}${idleMenu}</div>${wide ? '' : usageHTML()}</div>${board()}`;
    return `<div class="pj-root" data-scroll="page:projects">
      <header class="pj-head"><div><h1>Projets</h1><p>${active.length ? `${active.length} tâche${active.length > 1 ? 's' : ''} ouverte${active.length > 1 ? 's' : ''}` : 'Aucune tâche ouverte'}${doing ? ` · ${doing} en cours` : ''}</p></div>
        ${wide && st.view !== 'grid' && visible.length ? usageHTML() : ''}<div class="pj-actions"><label class="pj-search">${icon('search')}<span class="sr-only">Rechercher</span><input type="search" id="pj-search" placeholder="Rechercher…" value="${esc(st.search)}" autocomplete="off"></label>
          <button class="pj-round" data-pj="view-set" data-id="chat" aria-label="Afficher les conversations" title="Conversations">${G.chat}</button>
          <button class="pj-round" data-pj="view" aria-label="${st.view === 'grid' ? 'Afficher le tableau' : 'Afficher les projets'}" title="${st.view === 'grid' ? 'Tableau des tâches' : 'Vue des projets'}">${st.view === 'grid' ? G.board : G.cards}</button>
          ${st.view === 'grid' || !visible.length ? `<button class="pj-cta" data-pj="new-project">${icon('plus')} Nouveau projet</button>` : `<button class="pj-round" data-pj="new-project" aria-label="Nouveau projet" title="Nouveau projet">${icon('folder')}</button><button class="pj-cta" data-pj="new-task">${icon('plus')} Nouvelle tâche</button>`}</div></header>
      ${error}${body}</div>`;
  }

  const { deployOf, refreshDeploys, deployActive, bootstrapBusy, deployHTML, deployPill, docsButton, agentLine, repoLink, workspaceHTML, bootstrapHTML, deploySummary, showGithubStatus, newRepoFields, deployFields, setProject } = projectDeployUI({
    st, api, modal, render
  });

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
      box.addEventListener('close', () => { closeLayer('apercu'); box.querySelector('img').removeAttribute('src'); });
      document.body.append(box);
    }
    const img = box.querySelector('img'); img.src = src; img.alt = name || 'Aperçu';
    box.showModal(); openLayer('apercu', () => box.close());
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
      <div class="pj-files"><span class="pj-files-head">${G.clip} Pièces jointes <small>captures<span class="pj-paste"> (collez-les avec Ctrl+V)</span>, PDF, zip, textes · 10 Mo max</small></span>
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
    showModal(p.id ? 'Modifier le projet' : 'Nouveau projet', 'Transmis aux agents avec chaque tâche : n’y mettez aucun secret.', `<form class="pj-form" data-pj-form="project" data-id="${esc(p.id || '')}">
      <label>Nom<input name="name" required maxlength="120" value="${esc(p.name || '')}"></label>
      <label>Courte description<input name="description" maxlength="600" value="${esc(p.description || '')}"></label>
      <label>Statut<select name="status">${Object.entries(PROJECT_STATUS).map(([v, l]) => `<option value="${v}" ${(p.status || 'prep') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <fieldset class="pj-colors"><legend>Couleur</legend>${PALETTE.map((col, i) => `<label><input type="radio" name="color" value="${col}" ${(p.color || PALETTE[st.projects.length % PALETTE.length]) === col ? 'checked' : ''}><span style="background:${col}" aria-label="Couleur ${i + 1}"></span></label>`).join('')}</fieldset>
      <h3>Contexte pour les agents</h3>
      <label>Instructions générales<textarea name="instructions" rows="4" maxlength="12000" placeholder="Conventions, ton, outils à utiliser ou à éviter…">${esc(c.instructions || '')}</textarea></label>
      <label>Liens (un par ligne, « libellé | adresse » possible)<textarea name="links" rows="3">${esc(linksText(c.links))}</textarea></label>
      ${p.id ? '' : newRepoFields()}
      <div class="pj-two"><label>Dépôt GitHub<input name="repository" maxlength="600" value="${esc(c.repository || '')}" placeholder="https://github.com/compte/depot"></label>${st.capabilities.engines?.openclaw !== false ? `<label>Agent du projet<select name="agent">${agentOptions(p.agent)}</select></label>` : ''}</div>
      <p class="pj-help">Le dépôt est cloné sur le serveur ; un dossier existant n’est jamais écrasé.</p>
      ${p.id ? (st.capabilities.engines?.openclaw !== false ? agentLine(p) : '') + workspaceHTML(p) + bootstrapHTML(p) : ''}
      <div class="pj-two"><label>Moteur des tâches<select name="engine">${Object.entries(ENGINE).map(([v, l]) => `<option value="${v}" ${(p.engine || 'claude') === v ? 'selected' : ''}${st.capabilities.engines?.[v] === false ? ' disabled' : ''}>${l}${st.capabilities.engines?.[v] === false ? ' (indisponible sur ce serveur)' : ''}${v === 'claude' && st.capabilities.engines?.[v] !== false ? ' · recommandé' : ''}</option>`).join('')}</select></label>
        <label>Modèle Claude Code<select name="model">${(() => { const selected=projectModel(p); const models=st.capabilities.claudeModels?.models || [{id:'claude-sonnet-5-6',name:'Sonnet 5.6'},{id:'claude-opus-5-6',name:'Opus 5.6'},{id:'claude-fable-5-2',name:'Fable 5.2'}]; return [...(models.some(m=>m.id===selected)?[]:[{id:selected,name:selected}]),...models].map(m=>`<option value="${esc(m.id)}" ${selected===m.id?'selected':''}>${esc(m.name)}${m.id==='claude-sonnet-5-6'?' · recommandé':''}</option>`).join(''); })()}</select></label>
        <label>Effort de réflexion<select name="effort">${[['','Défaut de Claude'],['low','Faible'],['medium','Moyen'],['high','Élevé'],['xhigh','Très élevé'],['max','Maximum']].map(([v,l]) => `<option value="${v}" ${(p.direct?.effort || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Secours automatique<select name="fallback"><option value="">Aucun</option>${['claude', 'codex'].map(v => `<option value="${v}" ${p.direct?.fallback === v ? 'selected' : ''}>${ENGINE[v]}</option>`).join('')}</select></label></div>
      <p class="pj-help">Le secours ne prend la main que si le moteur échoue avant d’avoir touché au dossier.</p>
      ${pipelineFields(p)}
      ${deployFields(p)}${p.id ? deployHTML(p, true) : ''}${isCockpitProject(p) ? windowsBuildCard(st.winapp) : ''}
      <p class="form-status pj-help" role="status"></p>
      <div class="pj-form-actions"><button class="button primary" type="submit">${p.id ? 'Enregistrer' : 'Créer le projet'}</button><button class="button" type="button" data-action="close-modal">Annuler</button></div></form>`, 'pj-project', true);
  }
  async function taskForm() {
    await loadAgents();
    const project = st.projects.find(p => p.id === st.project) || visibleProjects()[0];
    showModal('Nouvelle tâche', 'Rien ne démarre avant « Lancer ».', `<form class="pj-form" data-pj-form="task">${taskFields({ projectId: project?.id, agent: project?.agent || null }, { withProject: true })}
      <p class="form-status pj-help" role="status"></p><div class="pj-form-actions"><button class="button primary" type="submit">Créer la tâche</button><button class="button" type="button" data-action="close-modal">Annuler</button></div></form>`, 'pj-task-new', true);
  }

  // ----- Panneau de tâche : une conversation avec l'agent -----------------------------------
  const { taskUsage, usageText, fmtTokens, weekUsage, publication, headerActions, threadHTML, composerHTML, pipelineFields } = projectThreadUI({
    projectOf, deployOf, deployActive, st, assignee, loadTask, isDirect, pendingHTML
  });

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
    const picked = document.getSelection?.(); if (picked && !picked.isCollapsed && el.contains(picked.anchorNode)) return false; // texte en cours de sélection : au prochain rafraîchissement
    const kept = {}; el.querySelectorAll('[data-keep]').forEach(x => { kept[x.dataset.keep] = x.value; });
    const folds = new Map([...el.querySelectorAll('details[data-key]')].map(d => [d.dataset.key, d.open]));
    const focused = el.contains(document.activeElement) ? document.activeElement.dataset?.keep : undefined;
    el.innerHTML = next; el.dataset.html = next;
    el.querySelectorAll('[data-keep]').forEach(x => { if (kept[x.dataset.keep]) x.value = kept[x.dataset.keep]; if (focused && focused === x.dataset.keep) x.focus(); });
    el.querySelectorAll('details[data-key]').forEach(d => { if (folds.has(d.dataset.key)) d.open = folds.get(d.dataset.key); });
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
    const select = panel.querySelector('[data-pj-move]'); if (select && document.activeElement !== select) select.value = colOf(task);
    const subtitle = modal.querySelector('.dialog-heading p'); if (subtitle) subtitle.textContent = (projectOf(task)?.name || '') + ' · ' + ((task.status === 'blocked' ? 'Bloqué' : COLUMNS.find(c => c.id === task.status)?.label) || '');
  }

  // CO-163 · Téléphone : la tâche ouverte et la liste (☰) sont des couches ; le geste « retour » ramène à la liste, puis à la page.
  function drawer(on) {
    st.drawer = on; document.querySelector('.pj-root.is-chat')?.classList.toggle('is-drawer', on);
    if (on && onPhone()) openLayer('taches', () => drawer(false)); else closeLayer('taches');
  }
  function showTask(taskId) {
    st.chat = taskId; drawer(false); renderChat(true);
    if (onPhone()) openLayer('tache', () => drawer(true));
  }

  // CO-163 · Téléphone : le tableau a la hauteur de la colonne affichée, au moins le reste de l'écran. Sous une colonne courte, on ne
  // descend plus dans le vide laissé par la plus longue.
  function fitBoard() {
    const box = onPhone() && document.querySelector('.pj-board-scroll'); if (!box) return;
    const page = document.documentElement, { left, right, top, bottom } = box.getBoundingClientRect();
    const seen = [...box.querySelectorAll('.pj-col')].map(c => c.getBoundingClientRect()).filter(r => Math.min(r.right, right) - Math.max(r.left, left) > r.width / 2);
    const below = page.scrollHeight - bottom - scrollY; // ce qui suit le tableau : marge et dock
    box.style.height = Math.ceil(Math.max(innerHeight - below - top - scrollY, ...seen.map(r => r.height + 6))) + 'px';
  }
  let fitTimer;
  document.addEventListener('scroll', event => { if (event.target.classList?.contains('pj-board-scroll')) { clearTimeout(fitTimer); fitTimer = setTimeout(fitBoard, 120); } }, true);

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
    const previous = task.status; task.status = status; changes++; moving.set(taskId, status); render(); updatePanel();
    try { upsert(await api('tasks/' + taskId, 'PATCH', { status })); if (openRun(task)) toast('Carte déplacée. L’agent continue son exécution : son résultat replacera la tâche.'); }
    catch (e) { task.status = previous; toast(e.message); }
    finally { moving.delete(taskId); }
    render(); updatePanel();
  }

  document.addEventListener('click', async event => {
    // Clic en dehors du panneau d’utilisation : il se referme.
    if (st.usageOpen && !event.target.closest?.('.pj-usage-pop,[data-pj-usage-btn]')) toggleUsage(false);
    const el = event.target.closest('[data-pj]');
    if (st.menu && el?.dataset.pj !== 'task-menu') toggleMenu(null); // un choix ou un clic ailleurs referme le menu « ⋯ »
    if (!el || el.disabled) return;
    event.preventDefault();
    const idv = el.dataset.id;
    try {
      switch (el.dataset.pj) {
        case 'project': st.project = idv; write('mb.projects.filter', idv); st.quickAdd = null; render(); break;
        case 'view': st.view = st.view === 'grid' ? 'board' : 'grid'; write('mb.projects.mode', st.view); render(); break;
        case 'view-set': st.view = VIEWS.includes(idv) ? idv : 'chat'; drawer(false); closeLayer('tache'); write('mb.projects.mode', st.view); renderChat(true); break;
        case 'drawer': drawer(!st.drawer); break;
        case 'chat-new': st.chat = null; drawer(false); closeLayer('tache'); render(); globalThis.requestAnimationFrame?.(() => document.querySelector('#pj-new-input')?.focus()); break;
        case 'group-more': st.allOf.has(idv) ? st.allOf.delete(idv) : st.allOf.add(idv); render(); break;
        case 'group-fold': st.folded.has(idv) ? st.folded.delete(idv) : st.folded.add(idv); write('mb.projects.folded', [...st.folded]); render(); break;
        case 'task-menu': toggleMenu(st.menu === idv ? null : idv); break;
        case 'bulk-close': bulkCloseDialog(); break;
        case 'bulk-all': { const boxes = [...el.closest('form').querySelectorAll('[name=task]')], on = !boxes.every(b => b.checked); boxes.forEach(b => { b.checked = on; }); break; }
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
        case 'open-task': if (st.view === 'chat') showTask(idv); else await openPanel(idv); break;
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
          if (!t || !confirm(`Retirer « ${t.title} » de la production ?\n\nTout ce que cette tâche a fusionné dans ${dp.branch} sera retiré par un commit d’annulation, envoyé sur GitHub${dp.auto ? ' puis déployé automatiquement' : manual ? `, puis ${dp.url} sera redéployé` : ''}.\nLa tâche repasse « À faire », au statut « Annulé » ; sa branche ${t.direct?.branch} est conservée.`)) break;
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
        case 'verify': { const cap = el.dataset.capture === '1'; upsert(await api('tasks/' + idv + '/verify', 'POST', { capture: cap })); toast('Vérification lancée' + (cap ? ' avec captures.' : '.')); refresh(); break; }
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
      if (el.isConnected) el.disabled = false; // refus ou erreur : le bouton reste utilisable
      // Conflit de publication : noté dans la conversation de la tâche, avec le bouton pour relancer l'agent.
      if (e.code === 'merge-conflict') { toast('Conflit avec la branche de production : rien n’a été publié. Voir la conversation de la tâche.'); refresh(); }
      else if (e.code === 'build-failed') { toast('La version fusionnée ne se construit pas : rien n’a été publié, la production est inchangée. Voir la conversation de la tâche.'); refresh(); }
      else toast(e.message);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && st.menu) { toggleMenu(null); document.querySelector('[data-pj=task-menu]')?.focus(); return; }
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
    if (kind === 'quick' && !String(fd.get('title')).trim()) return form.elements.title.focus();
    if (sending.has(form)) return; sending.add(form); // un double clic ne crée ni deux tâches, ni deux exécutions
    if (submit) submit.disabled = true;
    try {
      if (kind === 'interaction') {
        const task = st.tasks.find(t => t.id === form.dataset.id);
        const item = openRun(task)?.interactions?.find(x => x.requestId === form.dataset.request);
        if (!item) throw new Error('Cette demande n’est plus en attente.');
        const answers = Object.fromEntries((item.request.input?.questions || []).map((q,i) => [q.question, [...fd.getAll('choice' + i).filter(Boolean), String(fd.get('answer' + i) || '').trim()].filter(Boolean).join(', ')]));
        upsert(await api('tasks/' + task.id + '/respond', 'POST', { requestId: item.requestId, behavior: event.submitter?.value === 'deny' ? 'deny' : 'allow', answers }));
        for (const key of Object.keys(st.drafts)) if (key.startsWith(item.requestId)) delete st.drafts[key];
        render(); updatePanel();
      } else if (kind === 'schedule') {
        const saved = await api('tasks/' + form.dataset.id + '/schedule', 'POST', { mode: fd.get('mode'), at: fd.get('at'), note: String(fd.get('note') || '') });
        upsert(saved); modal.close(); render();
        toast(`${saved.code} sera lancée ${parisWhen(saved.schedule.at)} (heure de Paris). Cockpit doit rester démarré.`);
      } else if (kind === 'bulk-close') {
        const ids = fd.getAll('task'), failed = []; if (!ids.length) throw new Error('Cochez au moins une tâche.');
        for (const [i, id] of ids.entries()) {
          if (status) status.textContent = `Clôture ${i + 1} sur ${ids.length}…`;
          try { upsert(await api('tasks/' + id + '/accept', 'POST', { publish: false })); } catch (e) { failed.push((st.tasks.find(t => t.id === id)?.code || id) + ' : ' + e.message); }
        }
        const done = ids.length - failed.length;
        modal.close(); render(); toast(`${done} tâche${done > 1 ? 's' : ''} close${done > 1 ? 's' : ''}.${failed.length ? ' Non closes — ' + failed.join(' ; ') : ''}`);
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
        // Fichier refusé : rien n'est lancé sans lui. La tâche s'ouvre en brouillon, avec les fichiers encore à envoyer.
        let refused = null;
        try { const withFiles = await uploadPending(form, task.id); if (withFiles) upsert(withFiles); }
        catch (e) { refused = e; st.chatFiles[task.id] = st.newFiles.splice(0); }
        for (const key of ['new', 'new-expected', 'new-links']) delete st.drafts[key];
        showTask(task.id);
        if (refused) throw new Error('Tâche enregistrée en brouillon, non lancée. ' + refused.message);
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
        const box = () => document.querySelector(`[data-pj-form=chat][data-id="${CSS.escape(taskId)}"] [name=note]`);
        if (box()) box().value = ''; delete st.drafts[taskId];
        // Deuxième bouton (ex. « Réviser le plan ») : son type de lancement remplace celui du formulaire, le message est alors obligatoire.
        const kind = event.submitter?.name === 'alt' ? event.submitter.value : form.dataset.kind;
        if (event.submitter?.name === 'alt' && !note) throw new Error('Écrivez ce qu’il faut changer.');
        if (!await launch(taskId, kind, sets ? '' : note, submit) && !sets && box() && !box().value) { box().value = note; st.drafts[taskId] = note; }
      }
    } catch (e) { if (status) status.textContent = e.message; toast(e.message); }
    finally { sending.delete(form); if (submit?.isConnected) submit.disabled = false; }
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
    if (st.view === 'chat') showTask(taskId); else await openPanel(taskId); // comme un clic sur la carte
  }
  async function showProject(projectId) {
    st.project = projectId; st.view = 'board'; write('mb.projects.filter', projectId); write('mb.projects.mode', 'board');
    await loaded(); render();
    document.querySelector('.pj-ctx-deploy')?.scrollIntoView({ block: 'nearest' });
  }
  return { html, drawn: fitBoard, enter: () => { refresh(); loadAgents(true); }, leave: () => { clearTimeout(pollTimer); drawer(false); closeLayer('tache'); }, openTask, showProject };
}
