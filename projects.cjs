'use strict';
// Projets personnels et exécutions d'agents.
// Moteur d'un projet : Claude Code (par défaut), Codex, ou OpenClaw (moteur historique). Claude Code et Codex partent directement
// du PC dans une seule session par tâche, sans OpenClaw (voir « Moteurs directs » plus bas, docs/DIRECT-ENGINES.md).
// Les exécutions OpenClaw passent par la connexion OpenClaw de Cockpit (aucune seconde connexion).
// Le serveur Cockpit suit lui-même chaque exécution : un rafraîchissement de la page
// ne la coupe pas, et après un redémarrage l'état est relu dans l'historique de la passerelle
// sans jamais renvoyer la demande.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createWorkspaces, githubRepo, sameRepo } = require('./workspace.cjs');
const { createArchive } = require('./task-archive.cjs');
const { createAttachments, AttachmentError } = require('./attachments.cjs');
const { RULES, agentSettings, configCommand, workspaceFiles } = require('./project-agent.cjs');
const claude = require('./claude-direct.cjs');
const codex = require('./codex-direct.cjs');
const harness = require('./direct-harness.cjs');
const taskEnvironment = require('./task-env.cjs');
const claudemd = require('./project-claudemd.cjs');
const projectDocs = require('./project-docs.cjs');
const deploy = require('./project-deploy.cjs');
const prebuild = require('./prebuild.cjs');
const { createDeployerClient } = require('./deployer-client.cjs');
const { createGithub } = require('./github-repos.cjs');
const claudeUsage = require('./claude-usage.cjs');
const taskCheck = require('./task-check.cjs');
const kit = require('./task-kit.cjs');

const { PROJECT_STATUS, TASK_STATUS, ENGINES, OPEN_RUN, MARKER, CAPABILITIES, now, id, text, REPLY_MAX, isDate, HttpError, cleanLinks, projectKey, urlsIn, cleanAgent, PR_KINDS } = require('./projects-common.cjs');

function createProjects({ dataDir = path.join(__dirname, 'data'), discover, fetchImpl = fetch, reconcileEvery = 15000, log = () => {}, workspaces = createWorkspaces(),
  directEnabled = process.env.COCKPIT_DIRECT !== '0', openclawEnabled = process.env.COCKPIT_SERVER_MODE !== '1', claudeEngine, codexEngine, deployer = createDeployerClient({ fetchImpl }), github = createGithub(), taskEnv = taskEnvironment.createTaskEnv(), usage = null,
  selfRepository = null, detachAgents = false, prebuilder = null, publishWait = 8000, checker = taskCheck, checkGate = process.env.COCKPIT_CHECK_GATE !== '0', engineSettings = null } = {}) {
  prebuilder ||= prebuild.createPrebuilder({ git: args => workspaces.git(args), log });
  usage ||= claudeUsage.createUsage({ cacheFile: path.join(dataDir, 'claude-usage.json') });
  // Moteurs directs actifs par défaut ; COCKPIT_DIRECT=0 les coupe tous (retour à OpenClaw seul). Le même worktree sert aux deux moteurs.
  // CO-142 : exécutables, jeton de Claude et CODEX_HOME réglés dans Paramètres › Moteurs (engine-settings.cjs), sinon l'environnement.
  const configured = engineSettings?.engineOptions() || { claude: {}, codex: {} };
  // CO-147 : agents hors du service Cockpit (agent-runner.cjs) : un redémarrage ne les coupe plus, leur suivi reprend.
  const detached = claudeEngine ? claudeEngine.detached : detachAgents ? require('./agent-runner.cjs').create({ root: path.join(dataDir, 'agent-runs'), log }) : null;
  const claudeRun = claudeEngine || claude.createEngine({ ...configured.claude, detached, enabled: directEnabled, workspacesRoot: workspaces.root });
  const engines = { claude: claudeRun, codex: codexEngine || codex.createEngine({ ...configured.codex, detached, enabled: directEnabled && process.env.COCKPIT_CODEX_DIRECT !== '0', workspacesRoot: workspaces.root, worktreeRoot: claudeRun.worktreeRoot }) };
  void engines.claude.refreshModels?.(); // native metadata only; no model turn
  let closing = false;
  const file = path.join(dataDir, 'projects.json');
  const files = createAttachments({ dir: path.join(dataDir, 'attachments') });
  let store = { version: 1, projects: [], tasks: [] };
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(saved.projects) && Array.isArray(saved.tasks)) store = saved; }
  catch (error) { if (error.code !== 'ENOENT') log('Projets : fichier illisible, une copie est conservée.'), fs.copyFileSync(file, file + '.' + Date.now() + '.bak'); }
  // Version 2 : « Déployé » passe avant « Terminé » (on déploie pour vérifier, puis on clôt). Les tâches déjà « Déployé »
  // selon l'ancien ordre étaient closes : elles vont en « Terminé », une seule fois.
  if ((store.version || 1) < 2) {
    for (const t of store.tasks) if (t.status === 'deployed') t.status = 'done';
    store.version = 2;
  }
  const streams = new Map(); // run id -> AbortController (suivi direct en cours)
  const launching = new Set(); // task id : verrou synchrone contre les doubles lancements
  const misses = new Map();
  let saveTimer;

  function save() {
    clearTimeout(saveTimer); saveTimer = null;
    fs.mkdirSync(dataDir, { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(store));
    fs.renameSync(temp, file);
    for (const fn of watchers) { try { fn(); } catch {} } // CO-135 : centre de notifications (relit l'état, sans IA)
  }
  const watchers = new Set();
  const saveSoon = () => { saveTimer ||= setTimeout(save, 1500); };
  const findProject = pid => store.projects.find(p => p.id === pid) || (() => { throw new HttpError(404, 'Projet introuvable.'); })();
  // CO-147 : échanges des tâches terminées rangés dans data/archive (task-archive.cjs). readTask les relit sans rien changer ;
  // findTask, appelé avant toute modification, les remet en place.
  const archive = createArchive({ dir: path.join(dataDir, 'archive'), log });
  const readTask = tid => { const task = store.tasks.find(t => t.id === tid); if (!task) throw new HttpError(404, 'Tâche introuvable.'); return archive.full(task); };
  const findTask = tid => archive.restore(store.tasks.find(t => t.id === tid) || (() => { throw new HttpError(404, 'Tâche introuvable.'); })());
  let archivedAt = 0;
  function archiveTick(at = Date.now()) {
    if (at - archivedAt < 3600000) return 0;
    const old = store.tasks.filter(t => archive.eligible(t, at)).slice(0, 25); // par petits lots : l'interface ne ralentit pas
    if (old.length < 25) archivedAt = at;
    if (!old.length) return 0;
    try {
      if (!archive.started() && fs.existsSync(file)) fs.copyFileSync(file, file + '.avant-archive'); // une seule copie, avant le premier rangement
      for (const task of old) archive.store(task);
    } catch (error) { archivedAt = at; log('Archivage : ' + error.message); }
    save(); return old.length;
  }
  const openRun = task => task.runs.find(r => OPEN_RUN.includes(r.status));
  const event = (run, type, message) => { run.events.push({ at: now(), type, text: message }); if (run.events.length > 200) run.events.splice(1, run.events.length - 200); };

  async function feedme(route, options = {}) {
    const origin = await discover();
    if (!origin) throw new HttpError(503, 'Cockpit n’est pas lancé sur ce PC : la connexion OpenClaw est indisponible.');
    const response = await fetchImpl(origin + '/api/' + route, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers }, redirect: 'error', signal: options.signal || AbortSignal.timeout(45000) });
    if (options.raw) return response;
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new HttpError(response.status === 409 ? 409 : 502, body.error || 'Cockpit a refusé la demande.');
    return body;
  }

  async function agents({ fresh = false } = {}) {
    if (!openclawEnabled) return [];
    const overview = await feedme('agents/');
    const list = [];
    for (const connection of (overview.connections || []).filter(c => c.kind === 'openclaw')) {
      const connected = connection.gateway?.state === 'connected';
      let catalog = connection.catalog;
      // fresh : relit la passerelle (agent tout juste créé) ; en cas d'échec, l'ancien catalogue reste valable.
      if ((fresh || !catalog) && connected) catalog = await feedme('agents/connections/' + encodeURIComponent(connection.id) + '/agents').catch(() => null) || catalog;
      for (const agent of catalog?.agents || []) list.push({ connectionId: connection.id, connectionName: connection.name, agentId: agent.id, name: agent.name, emoji: agent.emoji || '', available: connected });
      if (!catalog) list.push({ connectionId: connection.id, connectionName: connection.name, agentId: '', name: connection.name, available: false, reason: connected ? 'Catalogue indisponible' : 'Passerelle ' + (connection.gateway?.state || 'déconnectée') });
    }
    return list;
  }

  // ----- Projets et tâches ---------------------------------------------------------------
  function projectInput(body, project = {}) {
    const out = { ...project };
    if ('name' in body) { out.name = text(body.name, 120); if (!out.name) throw new HttpError(400, 'Donnez un nom au projet.'); }
    if ('description' in body) out.description = text(body.description, 600);
    if ('status' in body) { if (!PROJECT_STATUS.includes(body.status)) throw new HttpError(400, 'Statut de projet invalide.'); out.status = body.status; }
    if ('priority' in body) out.priority = [0, 1, 2, 3, 4].includes(Number(body.priority)) ? Number(body.priority) : 0;
    if ('due' in body) out.due = isDate(body.due) ? body.due : '';
    if ('color' in body) out.color = /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : out.color || '#3dd68c';
    if ('archived' in body) out.archived = !!body.archived;
    if ('agent' in body) out.agent = cleanAgent(body.agent);
    if ('engine' in body) { if (ENGINES.includes(body.engine)) out.engine = body.engine; else delete out.engine; }
    if (body.direct && typeof body.direct === 'object') out.direct = harness.directSettings(body.direct, out.direct);
    // Déploiement : réglages validés (project.deployment) ; l'état du service vit à part (project.deployState).
    if (body.deployment && typeof body.deployment === 'object' && !Array.isArray(body.deployment)) {
      try { out.deployment = deploy.cleanSettings(body.deployment, out.deployment); } catch (error) { throw error instanceof deploy.InputError ? new HttpError(400, error.message) : error; }
    }
    if ('key' in body && text(body.key, 6)) out.key = text(body.key, 6).toUpperCase().replace(/[^A-Z0-9]/g, '') || out.key;
    if (body.context && typeof body.context === 'object') {
      const c = { ...(out.context || {}) };
      for (const [k, max] of [['objective', 4000], ['instructions', 12000], ['resources', 12000], ['repository', 600], ['environment', 2000], ['publishing', 4000]]) if (k in body.context) c[k] = text(body.context[k], max);
      if ('autoPublish' in body.context) c.autoPublish = body.context.autoPublish === true;
      if ('links' in body.context) c.links = cleanLinks(body.context.links);
      if (c.repository && githubRepo(c.repository)) c.repository = githubRepo(c.repository).web;
      out.context = c;
    }
    return out;
  }
  function taskInput(body, task = {}) {
    const out = { ...task };
    if ('title' in body) { out.title = text(body.title, 200); if (!out.title) throw new HttpError(400, 'Donnez un titre à la tâche.'); }
    for (const [k, max] of [['instructions', 20000], ['expected', 4000], ['criteria', 4000], ['resources', 12000]]) if (k in body) out[k] = text(body[k], max);
    if ('links' in body) out.links = cleanLinks(body.links);
    if ('priority' in body) out.priority = [0, 1, 2, 3, 4].includes(Number(body.priority)) ? Number(body.priority) : 0;
    if ('due' in body) out.due = isDate(body.due) ? body.due : '';
    if ('includeContext' in body) out.includeContext = body.includeContext !== false;
    if ('agent' in body) out.agent = cleanAgent(body.agent);
    if ('engine' in body) { if (ENGINES.includes(body.engine)) out.engine = body.engine; else delete out.engine; }
    if ('model' in body) out.model = /^(?!-)[\w.:\[\]-]{1,80}$/.test(body.model || '') ? body.model : '';
    if ('effort' in body) out.effort = harness.TASK_EFFORTS.includes(body.effort) ? body.effort : '';
    if ('planFirst' in body) out.planFirst = body.planFirst === true;
    // Par défaut Claude autorise tout ; cocher l'option réactive les demandes d'autorisation pour cette tâche.
    if ('askPermissions' in body) out.askPermissions = body.askPermissions === true;
    // « Déployé » n'est posé que par Cockpit, après un déploiement réussi qui contient le travail de la tâche (avant « Terminé »).
    if ('status' in body && body.status !== task.status) { if (body.status === 'deployed') throw new HttpError(400, 'La colonne « Déployé » se remplit seule après un déploiement réussi.'); if (!TASK_STATUS.includes(body.status)) throw new HttpError(400, 'Colonne inconnue.'); out.status = body.status; }
    if ('order' in body && Number.isFinite(Number(body.order))) out.order = Number(body.order);
    return out;
  }
  function createProject(body) {
    // Un nouveau projet travaille avec le moteur par défaut de Paramètres › Moteurs (Claude Code sinon), si les moteurs directs
    // sont actifs ; OpenClaw reste un choix explicite.
    const project = projectInput({ status: 'prep', priority: 0, due: '', description: '', color: '#3dd68c', ...(directEnabled ? { engine: engineSettings?.defaultEngine() || 'claude' } : {}), ...body, context: body.context || {} }, { id: id(), createdAt: now(), seq: 0, archived: false });
    project.key ||= projectKey(project.name);
    const plan = newRepositoryPlan(body, project);
    if (plan) project.bootstrap = { status: 'pending', step: '', error: '', at: now(), request: plan };
    store.projects.push(project); syncWorkspace(project); save();
    if (plan) runBootstrap(project); else queueRegistration(project).catch(error => log('Déploiement : ' + error.message));
    return project;
  }
  function updateProject(pid, body) {
    const index = store.projects.findIndex(p => p.id === pid); if (index < 0) throw new HttpError(404, 'Projet introuvable.');
    // Mise à jour sur place : les suivis en arrière-plan (création, déploiement) gardent le même objet projet.
    const project = store.projects[index], next = { ...projectInput(body, project), updatedAt: now() };
    for (const key of Object.keys(project)) if (!(key in next)) delete project[key];
    Object.assign(project, next); syncWorkspace(project); save();
    queueRegistration(project).catch(error => log('Déploiement : ' + error.message));
    return store.projects[index];
  }

  // ----- Dossier local (clone GitHub sur ce PC) ------------------------------------------
  // Le clone démarre dès qu'un projet reçoit une adresse GitHub ; un dossier existant n'est jamais écrasé.
  function syncWorkspace(project, { retry = false } = {}) {
    const repo = githubRepo(project.context?.repository), w = project.workspace;
    if (!repo || (project.bootstrap && project.bootstrap.status !== 'done')) return; // projet neuf : le clonage fait partie de sa création
    // Même dépôt déjà traité : on ne recommence que sur demande explicite (« Réessayer »).
    if (w && sameRepo(w.repo, repo.web) && (w.status === 'cloning' || !retry)) return;
    const workspace = { repo: repo.web, path: workspaces.target(repo.web), status: 'cloning', at: now() };
    project.workspace = workspace;
    workspaces.clone(repo.web).then(async result => {
      Object.assign(workspace, { status: 'ready', path: result.path, reused: result.reused, error: '', at: now() });
      // Dossier prêt : le CLAUDE.md du projet est préparé tout de suite (sans effet sur un fichier déjà présent).
      if (directEnabled) await prepareClaudeMd(project).catch(error => log('CLAUDE.md : ' + error.message));
    }, error => Object.assign(workspace, { status: 'failed', error: text(error.message, 400), at: now() }))
      .finally(() => { if (project.workspace === workspace) save(); });
  }
  // CLAUDE.md du dossier du projet : généré s'il n'existe pas, jamais écrasé s'il existe ou a été retouché.
  async function prepareClaudeMd(project, { regenerate = false } = {}) {
    const dir = project.workspace?.path;
    if (!dir || project.workspace?.status !== 'ready') throw new HttpError(409, 'La copie locale du dépôt n’est pas prête : le CLAUDE.md sera préparé après le clonage.');
    try { project.claudeMd = await claudemd.prepare(project, dir, project.claudeMd, { regenerate }); }
    catch (error) { throw error.status ? new HttpError(error.status, error.message) : error; }
    return project.claudeMd;
  }
  // Moteur d'une tâche : celui de la tâche, sinon celui du projet. Un projet ou une tâche d'avant les moteurs directs (aucun moteur
  // enregistré, conversation déjà engagée) reste sur OpenClaw : rien ne bascule sans choix explicite.
  function engineOf(task, project) {
    if (!directEnabled) return 'openclaw';
    if (task.engine) return task.engine;
    if (task.runs?.length) return 'openclaw';
    return project?.engine || 'openclaw';
  }
  function retryWorkspace(project) {
    if (!githubRepo(project.context?.repository)) throw new HttpError(400, 'Ce projet n’a pas d’adresse GitHub à cloner.');
    if (project.workspace?.status === 'cloning') throw new HttpError(409, 'Le clonage est déjà en cours.');
    syncWorkspace(project, { retry: true }); save(); return project;
  }
  function createTask(body) {
    const project = findProject(body.projectId);
    project.seq = (project.seq || 0) + 1;
    const status = TASK_STATUS.includes(body.status) ? body.status : 'todo';
    const task = taskInput({ instructions: '', expected: '', criteria: '', resources: '', links: [], priority: 0, due: '', agent: project.agent || null, includeContext: true, ...body, status },
      { id: id(), projectId: project.id, code: project.key + '-' + project.seq, createdAt: now(), runs: [], order: Date.now() });
    store.tasks.push(task); save(); return task;
  }
  // CO-76 · « Documenter sur GitHub » : un clic (confirmé dans l'interface) lance directement la rédaction de la documentation, sans
  // tâche visible au tableau ; dès que l'agent rend un résultat, Cockpit le publie tout seul (fusion dans la branche de production puis
  // envoi sur GitHub, exactement comme « Clore »), puis note la date. Une seule rédaction à la fois par projet.
  const docsTaskOf = project => store.tasks.find(t => t.hidden === 'docs' && t.id === project.docs?.taskId) || null;
  const docsBusy = task => !!task && (!!openRun(task) || launching.has(task.id) || !!task.docsPublishing);
  function docsView(project) {
    const d = project.docs; if (!d) return null;
    const task = docsTaskOf(project);
    return { ...(d.last ? { last: d.last } : {}), running: docsBusy(task), ...(d.error ? { error: d.error } : {}), ...(d.startedAt ? { startedAt: d.startedAt } : {}) };
  }
  async function requestDocs(pid) {
    const project = findProject(pid);
    if (!githubRepo(project.context?.repository)) throw new HttpError(400, 'Ce projet n’a pas de dépôt GitHub à documenter.');
    if (project.workspace?.status !== 'ready') throw new HttpError(409, 'La copie locale du dépôt n’est pas prête : réessayez après le clonage.');
    const previous = docsTaskOf(project);
    if (docsBusy(previous)) throw new HttpError(409, 'La documentation est déjà en cours de rédaction.');
    // Une tentative précédente (terminée ou échouée) ne sert plus : seule la date de la dernière publication est gardée.
    store.tasks = store.tasks.filter(t => !(t.hidden === 'docs' && t.projectId === project.id));
    const last = project.docs?.last;
    project.docsSeq = (project.docsSeq || 0) + 1;
    const task = taskInput({ links: [], priority: 0, due: '', resources: '', ...projectDocs.docsTask(project, last || {}, { today: now().slice(0, 10) }) },
      { id: id(), projectId: project.id, code: project.key + '-DOC' + project.docsSeq, hidden: 'docs', status: 'todo', agent: project.agent || null, createdAt: now(), runs: [], order: Date.now() });
    store.tasks.push(task);
    const head = workspaces.git ? await workspaces.git(['-C', project.workspace.path, 'rev-parse', 'HEAD']).then(out => String(out).trim(), () => '') : '';
    project.docs = { ...(last ? { last } : {}), taskId: task.id, startedAt: now(), ...(/^[0-9a-f]{7,40}$/i.test(head) ? { base: head } : {}) };
    project.updatedAt = now(); save();
    try { await launch(task.id, { launchKey: 'docs-' + task.id, kind: 'initial' }); }
    catch (error) {
      store.tasks = store.tasks.filter(t => t !== task);
      project.docs = { ...(last ? { last } : {}), error: text(error.message, 400) }; save();
      throw error;
    }
    return { project: { id: project.id, docs: docsView(project) } };
  }
  // Fin d'exécution d'une rédaction : résultat → publication automatique ; question ou échec → message sur le projet.
  function docsSettled(task) {
    if (task.hidden !== 'docs') return;
    const project = store.projects.find(p => p.id === task.projectId);
    if (!project || project.docs?.taskId !== task.id) return;
    const run = task.runs.at(-1), last = project.docs.last;
    const stopWith = error => { project.docs = { ...(last ? { last } : {}), taskId: task.id, error: text(error, 600) }; project.updatedAt = now(); save(); };
    if (run?.status !== 'succeeded' || run.outcome !== 'result')
      return stopWith(run?.outcome === 'question' ? 'L’agent a besoin d’une précision : ' + (run.result || '') : 'Rédaction interrompue : ' + (run?.error || 'erreur inconnue'));
    task.docsPublishing = true; save();
    setImmediate(() => accept(task.id).then(done => {
      delete task.docsPublishing;
      const commit = done.published?.commit || project.docs?.base || '';
      project.docs = { last: { at: now(), code: task.code, ...(commit ? { commit } : {}) }, taskId: task.id };
      project.updatedAt = now(); save();
    }, error => { delete task.docsPublishing; stopWith('Publication sur GitHub impossible : ' + error.message); }));
  }
  // Un changement de colonne reste un geste manuel : il ne lance, n'arrête et ne modifie aucune exécution.
  function updateTask(tid, body) {
    const task = findTask(tid);
    const next = taskInput(body, task);
    if (body.status && body.status !== task.status) next.movedAt = now();
    Object.assign(task, next, { updatedAt: now() }); save(); return task;
  }
  function deleteTask(tid) {
    const task = findTask(tid);
    if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours : la tâche ne peut pas être supprimée.');
    store.tasks = store.tasks.filter(t => t !== task); save(); files.removeAll(task); archive.remove(task);
  }
  function addAttachment(tid, name, data, by) {
    const task = findTask(tid);
    try { const meta = files.add(task, { name, data, by }); task.updatedAt = now(); save(); return meta; }
    catch (error) { if (error instanceof AttachmentError) throw new HttpError(error.status, error.message); throw error; }
  }
  function removeAttachment(tid, aid) {
    const task = findTask(tid);
    try { files.remove(task, aid); } catch (error) { if (error instanceof AttachmentError) throw new HttpError(error.status, error.message); throw error; }
    task.updatedAt = now(); save(); return task;
  }
  const attachmentLines = task => (task.attachments || []).map(a => `- ${a.name} (${a.type.split(';')[0]}, ${Math.max(1, Math.round(a.size / 1024))} Ko) — sur le PC : ${files.localPath(task.id, a)} — via l’accès agents Cockpit : GET tasks/${task.code}/attachments/${a.id}`);
  // Publication d’une tâche : clôture, fusion dans la branche de production, déploiement, annulation et retour en arrière.
  const { accept, inQueue, restartGuard, deployTask, waitingDeployTick, commitPending, rollbackTask, rewindTask } = require('./projects-publish.cjs')({
    log, workspaces, selfRepository, prebuilder, publishWait, engines, store, save, findTask, openRun, checkGuard, 
    claimSlug: (...a) => claimSlug(...a), goLive: (...a) => goLive(...a), queueRegistration: (...a) => queueRegistration(...a)
  });

  // ----- Lancement explicite ----------------------------------------------------------------
  // Empreinte de ce que l'agent a reçu : consignes de la tâche et contexte du projet.
  const basis = (task, project) => crypto.createHash('sha256').update(JSON.stringify([task.title, task.instructions, task.expected, task.criteria, task.resources, task.links, (task.attachments || []).map(a => a.id), task.includeContext, project.name, project.description, project.context])).digest('hex').slice(0, 16);
  // Suite d'une conversation déjà engagée : un message court suffit, l'agent a déjà les consignes.
  // Si la tâche ou le projet ont été modifiés depuis le dernier envoi, les consignes complètes sont renvoyées.
  function followUp(task, project, run) {
    const previous = task.runs.findLast(r => r !== run && r.conversationId === run.conversationId && r.prompt);
    if (!previous || !['reprise', 'answer'].includes(run.kind)) return '';
    if (previous.basis !== basis(task, project)) return '';
    const c = project.context || {}, lines = [`Tâche ${task.code} — « ${task.title} » : suite.`, '', run.note];
    if (c.autoPublish && c.publishing) lines.push('', 'Rappel : la publication de ce projet est autorisée selon la procédure déjà transmise ; publie quand le travail est terminé et vérifié.');
    lines.push('', 'Termine ta réponse par une ligne seule : STATUT: TERMINÉ, STATUT: BLOQUÉ (question au-dessus) ou STATUT: ÉCHEC.');
    return lines.join('\n').slice(0, 31000);
  }
  function brief(task, project, run) {
    const short = followUp(task, project, run); if (short) return short;
    const c = project.context || {}, lines = [];
    lines.push(`Tâche ${task.code} — « ${task.title} »`, `Projet : ${project.name}${project.description ? ' — ' + project.description : ''}`, '');
    if (run.kind === 'answer') lines.push('Réponse à ta question précédente :', run.note, '');
    if (run.kind === 'reprise') lines.push('Reprise demandée sur ton résultat précédent. Instructions de reprise :', run.note, '');
    if (run.kind === 'retry') lines.push('Nouvelle tentative après l’échec ou l’interruption précédente.' + (run.note ? ' Précisions : ' + run.note : ''), '');
    lines.push('## Consignes', task.instructions);
    if (task.expected) lines.push('', '## Résultat attendu', task.expected);
    if (task.criteria) lines.push('', '## Critères de réussite', task.criteria);
    if (task.resources || task.links?.length) lines.push('', '## Ressources de la tâche', task.resources, ...task.links.map(l => '- ' + (l.label ? l.label + ' : ' : '') + l.url));
    if (task.attachments?.length) lines.push('', '## Pièces jointes', ...attachmentLines(task));
    if (task.includeContext !== false) {
      const ctx = [];
      if (c.objective) ctx.push('Objectif : ' + c.objective);
      if (c.instructions) ctx.push('Instructions générales :\n' + c.instructions);
      if (c.repository) ctx.push('Dépôt de code : ' + c.repository);
      if (project.workspace?.status === 'ready') ctx.push('Copie locale sur le PC de l’utilisateur : ' + project.workspace.path);
      if (c.environment) ctx.push('Environnement de travail : ' + c.environment);
      if (c.resources) ctx.push('Ressources et documents :\n' + c.resources);
      if (c.links?.length) ctx.push('Liens :\n' + c.links.map(l => '- ' + (l.label ? l.label + ' : ' : '') + l.url).join('\n'));
      if (ctx.length) lines.push('', '## Contexte du projet', ...ctx);
    }
    const publish = c.autoPublish && c.publishing;
    if (c.publishing) lines.push('', publish ? '## Publication (autorisée par l’utilisateur pour ce projet)' : '## Publication (procédure du projet)', c.publishing);
    lines.push('', '## Cadre',
      ...(publish ? ['Quand le travail est terminé et vérifié, publie-le toi-même en suivant exactement la procédure « Publication » ci-dessus, sans me demander d’accord, puis indique ce qui a été publié et où. Si une étape échoue, arrête-toi et explique.'] : c.publishing ? ['La procédure « Publication » ci-dessus n’est pas autorisée automatiquement : prépare tout, puis demande mon accord avant de publier.'] : []),
      'Respecte les autorisations déjà en place. Pour une publication, un envoi externe, une suppression destructive, un déploiement ou une dépense qui ne sont pas explicitement prévus par ces consignes, ne les exécute pas : décris l’action concrète et demande mon accord.',
      'Indique les fichiers, liens et livrables produits avec leur chemin ou leur adresse complète.',
      'Termine ta réponse par une ligne seule :',
      'STATUT: TERMINÉ — le travail est fait (résumé du résultat au-dessus) ;',
      'STATUT: BLOQUÉ — il te manque une information ou un accord (ta question au-dessus) ;',
      'STATUT: ÉCHEC — la tâche ne peut pas être réalisée (explication au-dessus).');
    return lines.filter(l => l !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').slice(0, 31000);
  }

  async function launch(tid, body = {}) {
    const task = findTask(tid);
    const launchKey = text(body.launchKey, 100);
    if (!launchKey) throw new HttpError(400, 'Identifiant de lancement manquant.');
    const repeated = task.runs.find(r => r.launchKey === launchKey);
    if (repeated) return { task, run: repeated, repeated: true };
    if (task.queued?.launchKey === launchKey) return { task, queued: true, repeated: true };
    if (task.queued) throw new HttpError(409, 'Cette tâche attend déjà son tour dans la file du projet.');
    if (launching.has(task.id) || openRun(task)) throw new HttpError(409, 'Une exécution est déjà en cours pour cette tâche.');
    const kind = ['initial', 'reprise', 'answer', 'retry', 'execute'].includes(body.kind) ? body.kind : task.runs.length ? 'retry' : 'initial';
    const note = text(body.note, 8000);
    if ((kind === 'reprise' || kind === 'answer') && !note) throw new HttpError(400, kind === 'answer' ? 'Écrivez votre réponse avant de relancer.' : 'Ajoutez les instructions de reprise.');
    const project = findProject(task.projectId), engine = engineOf(task, project);
    // Relance forcée sur un modèle (boutons de « Bloqué ») : Sonnet par défaut, Opus seulement sur votre demande.
    const model = ({ sonnet: 'sonnet', opus: 'opus' })[body.model] || '';
    if (engine !== 'openclaw') return launchDirect(task, project, engine, { launchKey, kind, note, model });
    if (!openclawEnabled) throw new HttpError(403, 'OpenClaw n’est pas activé dans le mode serveur web. Choisissez Claude Code ou Codex.');
    if (kind === 'execute') throw new HttpError(400, 'Seul un plan rédigé par Claude Code ou Codex peut être exécuté.');
    const missing = [!task.title && 'un titre', !task.instructions && 'des consignes', !task.agent && 'un agent assigné'].filter(Boolean);
    if (missing.length) throw new HttpError(400, 'Avant de lancer, ajoutez ' + missing.join(', ') + '.');
    launching.add(task.id);
    try {
      const list = await agents();
      const agent = list.find(a => a.connectionId === task.agent.connectionId && a.agentId === task.agent.agentId);
      if (!agent) throw new HttpError(409, `L’agent « ${task.agent.name} » n’existe plus sur la passerelle OpenClaw. Choisissez un autre agent.`);
      if (!agent.available) throw new HttpError(409, `L’agent « ${agent.name} » est indisponible : la passerelle OpenClaw n’est pas connectée. Rien n’a été lancé.`);
      const conversation = task.conversation?.connectionId === agent.connectionId && task.conversation?.agentId === agent.agentId ? task.conversation : null;
      let conversationId = conversation?.id;
      if (!conversationId) {
        const created = await feedme('agents/conversations', { method: 'POST', body: JSON.stringify({ connectionId: agent.connectionId, agentId: agent.agentId }) });
        conversationId = created.id;
        task.conversation = { id: conversationId, connectionId: agent.connectionId, agentId: agent.agentId };
      }
      const run = { id: id(), launchKey, kind, note, agent: { ...task.agent, name: agent.name }, conversationId, status: 'pending', createdAt: now(), events: [] };
      run.prompt = brief(task, project, run);
      event(run, 'requested', 'Lancement demandé · transmission à ' + agent.name);
      task.runs.push(run);
      if (task.runs.length > 30) task.runs.splice(0, task.runs.length - 30);
      run.basis = basis(task, project);
      task.question = '';
      // Continuer une tâche terminée la remet en jeu : son prochain résultat sera de nouveau à valider.
      if (['done', 'deployed'].includes(task.status)) { task.status = 'todo'; delete task.acceptedAt; task.movedAt = now(); }
      save();
      follow(task, run);
      return { task, run };
    } finally { launching.delete(task.id); }
  }

  function finalize(task, run, content) {
    const reply = String(content || '');
    const match = run.engine === 'claude' ? null : [...reply.matchAll(new RegExp(MARKER.source, 'gim'))].at(-1);
    const verdict = match ? match[1].toUpperCase().normalize('NFD').replace(/[^A-Z]/g, '') : '';
    const body = (match ? reply.slice(0, match.index) + reply.slice(match.index + match[0].length) : reply).trim();
    run.endedAt = now(); run.startedAt ||= run.endedAt; delete run.liveText; delete run.tracking;
    if (verdict.startsWith('ECHEC')) {
      run.status = 'failed'; run.error = body || 'L’agent indique un échec sans explication.';
      event(run, 'failed', 'L’agent signale un échec');
      task.status = 'blocked';
    } else if (verdict.startsWith('BLOQU')) {
      run.status = 'succeeded'; run.outcome = 'question'; run.result = body;
      event(run, 'question', 'L’agent attend une réponse');
      task.status = 'blocked'; task.question = body;
    } else {
      run.status = 'succeeded'; run.outcome = 'result'; run.result = body; run.links = urlsIn(body);
      event(run, 'result', match ? 'Résultat reçu · à valider' : 'Résultat reçu (sans statut explicite de l’agent) · à valider');
      task.status = 'review';
    }
    task.updatedAt = now(); save(); docsSettled(task);
  }
  function fail(task, run, status, message) {
    run.status = status; run.error = message; run.endedAt = now(); delete run.liveText; delete run.tracking;
    event(run, status, status === 'interrupted' ? 'Exécution interrompue' : 'Échec'); task.status = 'blocked'; task.updatedAt = now(); save(); docsSettled(task);
  }
  function markStarted(task, run, message) {
    if (run.status !== 'pending') return;
    run.status = 'started'; run.startedAt = now(); event(run, 'started', message);
    if (task.status !== 'done') task.status = 'doing';
    save();
  }

  // Suivi direct : le serveur garde le flux, le navigateur ne fait que lire l'état.
  async function follow(task, run) {
    const controller = new AbortController(); streams.set(run.id, controller); run.tracking = 'live';
    let finished = false;
    try {
      const response = await feedme('agents/conversations/' + encodeURIComponent(run.conversationId) + '/messages', { method: 'POST', raw: true, body: JSON.stringify({ text: run.prompt }), signal: controller.signal });
      if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
        const body = await response.json().catch(() => ({}));
        if (/introuvable/i.test(body.error || '')) { delete task.conversation; save(); return fail(task, run, 'failed', 'La conversation de cette tâche n’existe plus dans Cockpit. Rien n’a été envoyé ; une nouvelle conversation sera créée à la relance.'); }
        return fail(task, run, 'failed', response.status === 409 ? 'L’agent traite déjà une autre demande dans cette conversation. Réessayez quand elle sera terminée.' : body.error || 'Cockpit a refusé la demande.');
      }
      const decoder = new TextDecoder(); let buffer = '';
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!name || data == null) continue;
          let payload = {}; try { payload = JSON.parse(data); } catch { continue; }
          if (name === 'start') { event(run, 'sent', 'Demande transmise à OpenClaw · en attente du démarrage'); save(); }
          else if (name === 'replace' || name === 'delta') { markStarted(task, run, 'Démarrage confirmé : l’agent répond'); run.liveText = name === 'replace' ? payload.text : (run.liveText || '') + payload.text; saveSoon(); }
          else if (name === 'done') { finished = true; finalize(task, run, run.liveText); }
          else if (name === 'error') {
            finished = true;
            // « Réception arrêtée » : seul le suivi est coupé, l'agent distant peut continuer.
            if (/Réception arrêtée|Connexion/i.test(payload.message || '')) { run.tracking = 'recovering'; event(run, 'tracking', 'Suivi direct perdu · relecture de l’historique OpenClaw'); save(); }
            else fail(task, run, 'failed', payload.message || 'L’agent n’a pas pu terminer.');
          }
        }
      }
      if (!finished && OPEN_RUN.includes(run.status)) { run.tracking = 'recovering'; event(run, 'tracking', 'Flux interrompu · relecture de l’historique OpenClaw'); save(); }
    } catch (error) {
      if (!OPEN_RUN.includes(run.status)) return;
      if (error.status && !run.events.some(e => e.type === 'sent')) return fail(task, run, 'failed', error.message);
      run.tracking = 'recovering'; event(run, 'tracking', 'Suivi direct perdu · relecture de l’historique OpenClaw'); save();
    } finally { streams.delete(run.id); }
  }

  // Après un redémarrage ou une coupure : relire la passerelle, ne jamais renvoyer la demande.
  async function reconcile() {
    for (const task of store.tasks) for (const run of task.runs) {
      if (!OPEN_RUN.includes(run.status) || streams.has(run.id) || isDirectRun(run)) continue;
      run.tracking = 'recovering';
      let conversation;
      try { conversation = await feedme('agents/conversations/' + encodeURIComponent(run.conversationId)); }
      catch (error) { run.trackingError = error.message; continue; }
      delete run.trackingError;
      const messages = conversation.messages || [];
      const head = run.prompt.slice(0, 300).trim();
      const at = messages.findLastIndex(m => m.role === 'user' && String(m.content || '').trim().startsWith(head));
      const reply = at >= 0 ? messages.slice(at + 1).findLast(m => m.role === 'assistant' && m.status !== 'streaming' && String(m.content || '').trim()) : null;
      if (conversation.active) {
        misses.delete(run.id);
        if (at >= 0) markStarted(task, run, 'Démarrage confirmé par l’historique OpenClaw');
        const live = messages.slice(at + 1).findLast(m => m.role === 'assistant');
        if (live?.content) run.liveText = live.content;
        continue;
      }
      if (reply) { misses.delete(run.id); event(run, 'tracking', 'Résultat retrouvé dans l’historique OpenClaw'); finalize(task, run, reply.content); continue; }
      const count = (misses.get(run.id) || 0) + 1; misses.set(run.id, count);
      if (count >= 4) {
        misses.delete(run.id);
        fail(task, run, at >= 0 ? 'interrupted' : 'failed', at >= 0
          ? 'L’exécution s’est arrêtée sans résultat dans l’historique OpenClaw. Vous pouvez relancer : l’historique est conservé.'
          : 'La demande n’apparaît pas dans l’historique de l’agent : elle n’a sans doute pas été reçue. Vous pouvez relancer.');
      }
    }
  }
  // ----- Moteurs directs : Claude Code et Codex ---------------------------------------------------
  // Une tâche = une session du moteur, ouverte dans le worktree de la tâche (branche cockpit/<code>) puis reprise à chaque message.
  // Aucune chaîne imposée : la demande part telle quelle, le moteur travaille, Cockpit relève les faits Git (branche, commits, fichiers).
  // Un plan préalable en lecture seule est une option de la tâche (planFirst), désactivée par défaut. Les consignes du projet vivent
  // dans le CLAUDE.md du dossier, pas dans chaque demande. Secours automatique (réglage du projet, désactivé par défaut) :
  // seulement si le moteur a échoué avant tout travail et sans rien modifier.
  const LABEL = harness.ENGINE_LABEL;
  const isDirectRun = run => harness.ENGINES.includes(run.engine);
  const directRuns = task => task.runs.filter(isDirectRun);
  const starting = new Set(); // tâches en cours de lancement : comptent dans la limite d'exécutions simultanées
  const preparing = new Map(); // run id -> AbortController (dépendances et tests de départ avant le moteur)
  const asHttp = error => error instanceof harness.DirectError ? new HttpError(error.status, error.message) : error;
  const modelFor = (name, task, s, fallback) => !fallback && task.model ? task.model : name === 'codex' ? s.codexModel : s.model;
  // Effort de la tâche (sinon celui du projet), traduit pour le moteur qui exécute — y compris un moteur de secours.
  const effortFor = (name, task, s) => harness.engineEffort(name, task.effort) || (name === 'codex' ? s.codexEffort : s.effort);

  // CO-129 · Une tâche à la fois par projet : un lancement pendant qu'une autre tâche du projet travaille (ou passe son check) attend son tour.
  // Les tâches cachées (documentation) ne bloquent ni n'attendent.
  const projectBusy = (pid, except) => store.tasks.some(t => t.projectId === pid && t.id !== except && !t.hidden && (openRun(t) || launching.has(t.id) || t.checking));
  function drainQueue(pid) {
    if (closing || projectBusy(pid)) return;
    const next = store.tasks.filter(t => t.projectId === pid && t.queued && !t.hidden).sort((a, b) => String(a.queued.at).localeCompare(String(b.queued.at)))[0];
    if (!next) return;
    const q = next.queued, project = store.projects.find(p => p.id === pid);
    delete next.queued; save();
    if (!project) return;
    launchDirect(next, project, engineOf(next, project), q).catch(error => {
      next.queueError = { at: now(), message: text(error.message, 400) }; next.updatedAt = now(); save(); log(`File ${project.key} : ${next.code} non lancée : ${error.message}`);
      setImmediate(() => drainQueue(pid));
    });
  }
  // Base d'un nouveau worktree : la branche de production de la copie locale, ou celle de GitHub si elle est en avance (récupérée juste avant).
  async function freshBase(project, repo) {
    if (!workspaces.git) return '';
    const prod = deploy.settingsOf(project).branch || 'main', g = (...a) => workspaces.git(['-C', repo, ...a]).then(o => String(o).trim());
    const ancestor = (a, b) => g('merge-base', '--is-ancestor', a, b).then(() => true, () => false);
    const local = await g('rev-parse', '--verify', '--quiet', 'refs/heads/' + prod).catch(() => '');
    if (!await g('remote', 'get-url', 'origin').catch(() => '')) return local;
    await g('fetch', '-q', 'origin', prod).catch(() => {});
    const remote = await g('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + prod).catch(() => '');
    if (!remote || !local) return local || remote;
    return await ancestor(local, remote) && !await ancestor(remote, local) ? remote : local; // divergence : la copie locale fait foi
  }
  // Avant chaque exécution : la branche de la tâche est poussée sur GitHub (par Cockpit, l'agent n'a pas le droit de pousser). Jamais bloquant.
  async function pushBranch(task, run) {
    const d = task.direct;
    if (!d?.cwd || !d.branch || !workspaces.git) return;
    const g = (...a) => workspaces.git(['-C', d.cwd, ...a]).then(o => String(o).trim());
    if (!await g('remote', 'get-url', 'origin').catch(() => '')) return;
    try { await g('push', '-q', '--force-with-lease', 'origin', 'HEAD:refs/heads/' + d.branch); event(run, 'push', 'Branche ' + d.branch + ' poussée sur GitHub'); }
    catch (error) { event(run, 'push', 'Branche non poussée sur GitHub : ' + harness.redact(text(error.stderr || error.message, 200))); }
    saveSoon();
  }
  async function launchDirect(task, project, name, { launchKey, kind, note, model = '' }) {
    const engine = engines[name], label = LABEL[name];
    if (!engine.enabled) throw new HttpError(403, label + ' direct est désactivé sur ce PC (COCKPIT_DIRECT=0).');
    const missing = [!task.title && 'un titre', !task.instructions && 'des consignes'].filter(Boolean);
    if (missing.length) throw new HttpError(400, 'Avant de lancer, ajoutez ' + missing.join(' et ') + '.');
    const s = harness.directSettings(project.direct), d = task.direct || {};
    if (kind === 'execute' && !d.planPending) throw new HttpError(409, 'Aucun plan en attente d’exécution.');
    const mode = kind !== 'execute' && (d.planPending || (task.planFirst && !d.workStarted)) ? 'plan' : 'work';
    if (checkGate && !task.hidden && projectBusy(project.id, task.id)) {
      task.queued = { at: now(), launchKey, kind, note, model }; delete task.queueError; task.updatedAt = now(); save();
      return { task, queued: true };
    }
    // Exécutions ouvertes (préparation et poussée de la branche comprises) et lancements en cours de création.
    const running = new Set([...store.tasks.filter(t => isDirectRun(openRun(t) || {})).map(t => t.id), ...starting]).size;
    if (running >= engines.claude.maxParallel) throw new HttpError(409, `Déjà ${running} exécutions en cours sur ce PC (limite : ${engines.claude.maxParallel}, réglable par COCKPIT_MAX_PARALLEL) : réessayez quand l’une d’elles sera terminée.`);
    launching.add(task.id); starting.add(task.id);
    try {
      const repo = await engine.repository(project);
      await prepareClaudeMd(project); // actualise uniquement les fichiers encore gérés par Cockpit
      const base = checkGate && !(d.cwd && fs.existsSync(d.cwd)) ? await freshBase(project, repo).catch(() => '') : '';
      const wt = await engine.worktree(project, task, repo, { base });
      await claudemd.seedWorktree(repo, wt.path, project.claudeMd);
      // Changement de moteur ou dossier différent : la session précédente n'est plus utilisable, une nouvelle s'ouvre avec les consignes complètes.
      const previous = d.sessionId && (d.engine !== name || d.cwd !== wt.path) ? { engine: d.engine, reason: d.engine !== name ? 'changement de moteur' : 'dossier de travail différent' } : null;
      if (previous) delete d.sessionId;
      const fresh = !d.sessionId;
      const handoff = fresh && d.rewind ? { engine: d.engine, ...d.rewind } : fresh && directRuns(task).length ? previous || { engine: d.engine, reason: 'session précédente introuvable' } : null;
      Object.assign(d, { engine: name, cwd: wt.path, branch: wt.branch, baseSha: d.baseSha || wt.baseSha || '' });
      task.direct = d; task.engine ||= name; // le moteur d'une tâche engagée ne change plus avec le projet
      const { run, attachmentIds } = prepareRun({ task, project, s, name, kind, mode, note, fresh, handoff, launchKey, model });
      delete d.rewind; if (attachmentIds.length) run.attachmentIds = attachmentIds;
      task.question = ''; delete task.blocked; delete task.queueError;
      if (['done', 'deployed'].includes(task.status)) { task.status = 'todo'; delete task.acceptedAt; task.movedAt = now(); }
      save();
      trackDirect(task, run, s, attachmentIds);
      return { task, run };
    } catch (error) { throw asHttp(error); }
    finally { launching.delete(task.id); starting.delete(task.id); }
  }
  function trackDirect(task, run, s, attachmentIds, options) {
    followDirect(task, run, s, attachmentIds, options).catch(error => { log(LABEL[run.engine] + ' : ' + error.message); for (const r of directRuns(task)) if (OPEN_RUN.includes(r.status)) fail(task, r, 'failed', 'Erreur interne de Cockpit : ' + text(error.message, 300)); })
      .finally(() => { engines[run.engine].detached?.forget(run.id); if (task.checking) { delete task.checking; save(); } setImmediate(() => drainQueue(task.projectId)); });
  }
  // Demande envoyée au moteur : la tâche seulement (le projet est dans CLAUDE.md). Messages suivants : la nouveauté seulement.
  function directBrief({ task, name, kind, mode, note, fresh, handoff, attachments, rules }) {
    const out = [], c = task.direct, last = directRuns(task).filter(r => !r.rewound && !r.aux).at(-1);
    const files = attachments.length ? ['', fresh ? '## Pièces jointes (à lire avec Read)' : '## Nouvelles pièces jointes', ...attachments.map(a => `- ${a.name} (${a.type}, ${a.kb} Ko) : ${a.path}`)] : [];
    if (fresh) {
      if (rules) out.push('## Consignes du projet', rules, '(Codex : le dépôt Git est hors de ton bac à sable. Ne fais pas de commit, laisse tes modifications dans ce dossier ; ne pousse rien. Le hook de fin de Claude Code ne tourne pas pour toi : si scripts/check.sh existe, lance-le une fois à la fin.)', '');
      out.push(`Tâche ${task.code} — « ${task.title} »`, '', task.instructions);
      if (task.expected) out.push('', '## Résultat attendu', task.expected);
      if (task.criteria) out.push('', '## Critères de réussite', task.criteria);
      if (task.resources || task.links?.length) out.push('', '## Ressources', task.resources, ...(task.links || []).map(l => '- ' + (l.label ? l.label + ' : ' : '') + l.url));
      out.push(...files);
      if (handoff?.reason?.startsWith('retour au déploiement')) out.push('', '## Reprise après un retour arrière', `Cette tâche a déjà été travaillée, puis l’utilisateur l’a ramenée à une version déployée (${handoff.reason}) : la conversation, le code (branche ${c.branch}) et la production ont été remis à ce point. Tout ce qui a suivi est abandonné : ne le refais pas sauf demande explicite. Regarde \`git log -3\` et \`git status\` avant de continuer.${handoff.result ? '\nRésultat à ce point :\n' + clip500(handoff.result) : ''}`);
      else if (handoff) out.push('', '## Reprise', `Cette tâche a déjà été travaillée${handoff.engine ? ' avec ' + (LABEL[handoff.engine] || handoff.engine) : ''} (${handoff.reason}). Tu ouvres une nouvelle session : des modifications peuvent déjà être dans ce dossier (branche ${c.branch}) — regarde \`git status\` et \`git diff --stat\` avant de continuer.${last?.result ? '\nDernier résultat connu :\n' + clip500(last.result) : ''}`);
      if (note) out.push('', '## Précisions', note);
    } else {
      out.push(`Suite (${task.code}) :`, note || (kind === 'execute' ? '' : 'Reprends où tu en étais.'), ...files);
    }
    if (mode === 'plan') out.push('', '## Phase : plan', 'Ne modifie rien. Lis seulement ce qui est utile, puis donne un plan court : fichiers à modifier, étapes, tests, risques.');
    else if (kind === 'execute') out.push('', 'Le plan est accepté : exécute-le (ma remarque éventuelle ci-dessus prévaut).');
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 40000);
  }
  const clip500 = value => String(value).slice(0, 500);
  function prepareRun({ task, project, s, name, kind, mode, note, fresh, handoff = null, launchKey, fallback = null, model = '' }) {
    const d = task.direct, sent = new Set(fresh ? [] : d.sent || []);
    const attachments = (task.attachments || []).filter(a => !sent.has(a.id)).map(a => ({ id: a.id, name: a.name, type: a.type.split(';')[0], kb: Math.max(1, Math.round(a.size / 1024)), path: files.localPath(task.id, a) }));
    // Claude reçoit l'identifiant de session choisi par Cockpit ; Codex donne le sien au démarrage (thread.started).
    const sessionId = fresh ? (name === 'claude' ? id() : '') : d.sessionId;
    // Codex ne lit pas CLAUDE.md : le contenu est joint à la première demande.
    const rules = name === 'codex' && fresh ? (() => { try { return fs.readFileSync(path.join(d.cwd, claudemd.FILE), 'utf8').slice(0, 6000); } catch { return ''; } })() : '';
    const run = { id: id(), engine: name, launchKey, kind, mode, note, agent: { name: LABEL[name] }, sessionId, fresh, model: (name === 'claude' && model) || modelFor(name, task, s, !!fallback), effort: effortFor(name, task, s), status: 'pending', createdAt: now(), events: [],
      ...(handoff ? { handoff } : {}), ...(fallback ? { fallback } : {}) };
    run.prompt = directBrief({ task, name, kind, mode, note, fresh, handoff, attachments, rules });
    event(run, 'requested', (fresh ? 'Nouvelle session ' : 'Reprise de la session ') + LABEL[name] + (mode === 'plan' ? ' · plan en lecture seule' : '') + (fallback ? ' · secours après ' + LABEL[fallback.from] : handoff ? ' · reprise (' + handoff.reason + ')' : ''));
    task.runs.push(run);
    if (task.runs.length > 30) task.runs.splice(0, task.runs.length - 30);
    if (name === 'claude') Object.assign(d, { sessionId, engine: 'claude' });
    return { run, attachmentIds: attachments.map(a => a.id) };
  }
  // Nouvelle session arrêtée avant le démarrage du moteur (préparation, redémarrage de Cockpit) : l'identifiant choisi
  // par Cockpit n'a jamais existé chez le moteur ; l'oublier, sinon « Relancer » tenterait de reprendre une session introuvable.
  function forgetUnstartedSession(task, run) {
    if (run.fresh && run.status === 'pending' && task.direct?.sessionId && task.direct.sessionId === run.sessionId) delete task.direct.sessionId;
  }
  // Avant le moteur, dans le suivi asynchrone (la réponse HTTP du lancement n'attend pas) : dépendances du worktree, puis tests de départ
  // une fois par commit de départ. Faux si l'exécution a été arrêtée entre-temps (arrêt demandé ou arrêt de Cockpit).
  async function prepareWorktree(task, run) {
    // Claude prépare et vérifie son environnement lui-même, comme en lancement direct.
    if (run.engine === 'claude') return true;
    const d = task.direct, controller = new AbortController(), signal = controller.signal;
    preparing.set(run.id, controller);
    let deps = null;
    try {
      const plan = taskEnv.plan(d.cwd);
      if (plan) {
        event(run, 'prepare', 'Préparation des dépendances… (' + plan.label + ')'); saveSoon();
        deps = await taskEnv.install(d.cwd, { signal });
        if (deps) { d.deps = { at: now(), status: deps.status, label: deps.label, summary: deps.summary }; event(run, 'prepare', taskEnvironment.describeInstall(deps)); saveSoon(); }
      }
      if (!signal.aborted && !closing && d.baseSha && d.baseline?.sha !== d.baseSha && taskEnv.testScript(d.cwd) && (await engines[run.engine].gitState(d.cwd))?.head === d.baseSha) {
        event(run, 'baseline', 'Tests de départ…'); saveSoon();
        const baseline = await taskEnv.baseline(d.cwd, d.baseSha, { signal });
        if (baseline) { d.baseline = baseline; event(run, 'baseline', taskEnvironment.describeBaseline(baseline)); saveSoon(); }
      }
    } catch (error) { log('Préparation du worktree : ' + error.message); event(run, 'prepare', 'Préparation incomplète : ' + harness.redact(text(error.message, 300))); }
    finally { preparing.delete(run.id); }
    if (closing || run.stopRequested || !OPEN_RUN.includes(run.status)) forgetUnstartedSession(task, run);
    if (closing) { if (OPEN_RUN.includes(run.status)) fail(task, run, 'interrupted', 'Cockpit s’est arrêté pendant la préparation du worktree : « Relancer » reprend.'); return false; }
    if (run.stopRequested || !OPEN_RUN.includes(run.status)) { if (OPEN_RUN.includes(run.status)) fail(task, run, 'interrupted', 'Arrêtée à votre demande avant le démarrage du moteur.'); return false; }
    // Nouvelle session : le brief dit ce qui est prêt et comment vérifier (avant la phase « plan » éventuelle).
    if (run.fresh) {
      const section = taskEnvironment.environmentBrief({ deps: deps || (d.deps?.status && d.deps.status !== 'installed' ? d.deps : null), baseline: d.baseline?.sha === d.baseSha ? d.baseline : null, testable: taskEnv.testScript(d.cwd), visual: run.engine === 'claude' ? claude.VISUAL_CHECK : '' });
      const at = run.prompt.indexOf('\n## Phase : plan');
      run.prompt = (at < 0 ? run.prompt + '\n\n' + section : run.prompt.slice(0, at) + '\n\n' + section + run.prompt.slice(at)).slice(0, 44000);
    }
    return true;
  }
  // Demande d'autorisation acceptée sans vous : tâche en mode auto, exécution de travail, hors question posée par Claude.
  const autoAllow = (task, run, request) => run.engine === 'claude' && run.mode === 'work' && task.askPermissions !== true
    && request?.subtype === 'can_use_tool' && !['AskUserQuestion', 'ExitPlanMode'].includes(request.tool_name);
  // attach : exécution détachée retrouvée au démarrage de Cockpit ; elle tourne déjà (ou vient de finir), seul le suivi reprend.
  async function followDirect(task, run, s, attachmentIds, { allowFallback = true, attach = false } = {}) {
    const d = task.direct, engine = engines[run.engine], label = LABEL[run.engine];
    if (!attach && !await prepareWorktree(task, run)) return;
    if (!attach && checkGate && run.mode === 'work') await pushBranch(task, run);
    const folder = path.dirname(files.localPath(task.id, { id: 'x', ext: 'x' }));
    // Pièces jointes : lisibles par Claude via --add-dir ; Codex les lit sans qu'on rende leur dossier inscriptible.
    const addDirs = run.engine === 'claude' && task.attachments?.length && fs.existsSync(folder) ? [folder] : [];
    // Une session reprise annonce un coût cumulé : la part déjà comptée est retirée des compteurs de cette exécution.
    const costBefore = run.fresh ? 0 : Number(d.costTotal) || 0;
    const flags = !attach && run.engine === 'claude' ? await engine.flags() : null;
    const args = attach ? undefined : engine.buildArgs({ mode: run.mode, askPermissions: task.askPermissions === true, sessionId: run.sessionId, fresh: run.fresh, settings: s, model: run.model, effort: run.effort, addDirs, flags });
    const fallbackTo = allowFallback && s.fallback && s.fallback !== run.engine ? s.fallback : '';
    const before = fallbackTo ? await engine.gitState(d.cwd) : null; // preuve qu'aucune modification n'a eu lieu avant un secours
    run.tracking = 'live';
    // Captures de scripts/visual-check.cjs : dossier propre à l'exécution, joint à la tâche puis supprimé.
    const visualDir = attach ? run.visualDir || '' : run.engine === 'claude' && run.mode === 'work' ? fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-visual-')) : '';
    const runEnv = visualDir ? { COCKPIT_VISUAL_DIR: visualDir, ...(process.env.COCKPIT_CHROMIUM ? { COCKPIT_CHROMIUM: process.env.COCKPIT_CHROMIUM } : {}) } : {};
    // Hook Stop du dépôt (kit CO-129) : actif seulement dans les tâches de Cockpit, avec le nombre d'essais de correction du projet.
    if (checkGate && run.mode === 'work') { Object.assign(runEnv, { COCKPIT_TASK: '1', COCKPIT_STOP_RETRIES: String(s.stopRetries) }); run.stopRetries = s.stopRetries; }
    if (visualDir && !attach) { run.visualDir = visualDir; save(); }
    const result = await engine.run({ runId: run.id, args, attach, startedAt: attach ? Date.parse(run.startedAt || run.createdAt) : 0, cwd: d.cwd, prompt: run.prompt, env: runEnv, onEvent: (ev, collector) => {
      if (ev.kind === 'init') {
        if (run.engine === 'codex' && collector.state.sessionId) { run.sessionId = collector.state.sessionId; Object.assign(d, { sessionId: run.sessionId, engine: 'codex' }); }
        d.sent = [...new Set([...(run.fresh ? [] : d.sent || []), ...attachmentIds])];
        if (run.mode === 'work') Object.assign(d, { workStarted: true, planPending: false });
        markStarted(task, run, label + ' a démarré' + (ev.model ? ' · ' + ev.model : '') + (run.effort ? ' · effort ' + run.effort : ''));
      }
      else if (ev.kind === 'interaction') {
        const request = JSON.parse(harness.redact(JSON.stringify(ev.request))), item = { requestId: ev.requestId, request, at: now() };
        // Mode auto (tâche sans « Demander les autorisations ») : bypassPermissions laisse encore passer les contrôles de sécurité
        // de Claude Code (ex. rm -rf du dossier courant du shell) ; Cockpit les accepte aussitôt. Les questions restent pour vous.
        // Projet sensible : une autorisation demandée en cours de route est refusée (rien n'attend votre présence) et la tâche finira en Bloqué.
        if (checkGate && s.sensitive && autoAllow(task, run, ev.request) && engines.claude.respond(run.id, ev.requestId, { behavior: 'deny', message: 'Refusé : projet sensible, cette action demande l’accord de l’utilisateur. Continue sans elle si possible, sinon termine et explique précisément ce qu’il faudrait faire.' })) {
          Object.assign(item, { response: 'deny', auto: true, answeredAt: now() });
          (run.interactionHistory ||= []).push(item); (run.autoDenied ||= []).push(text(request.tool_name + ' · ' + (request.input?.command || request.input?.file_path || request.decision_reason || ''), 160));
          event(run, 'tool', 'Refusé (projet sensible) · ' + text(request.decision_reason || request.description || request.tool_name, 160)); save();
          return;
        }
        if (autoAllow(task, run, ev.request) && engines.claude.respond(run.id, ev.requestId, { behavior: 'allow', updatedInput: ev.request.input || {} })) {
          Object.assign(item, { response: 'allow', auto: true, answeredAt: now() });
          (run.interactionHistory ||= []).push(item);
          event(run, 'tool', 'Autorisé automatiquement · ' + text(request.decision_reason || request.description || request.tool_name, 160)); save();
          return;
        }
        run.interactions ||= [];
        run.interactions.push(item); save();
      }
      else if (ev.kind === 'interaction_cancel') { run.interactions = (run.interactions || []).filter(x => x.requestId !== ev.requestId); save(); }
      else if (ev.kind === 'tool') { event(run, 'tool', ev.text); saveSoon(); }
      else if (ev.kind === 'text') { run.liveText = harness.redact(collector.state.text).slice(0, REPLY_MAX); saveSoon(); }
    } });
    delete run.interactions; delete run.attachmentIds; delete run.visualDir;
    if (visualDir) attachCaptures(task, run, visualDir);
    run.metrics = result.collector.metrics({ costBefore, usageBefore: run.fresh ? null : d.usage || null, durationMs: result.durationMs, model: run.model });
    run.durationMs = result.durationMs;
    if (run.engine === 'claude') { if (run.metrics.costTotal) d.costTotal = run.metrics.costTotal; if (run.metrics.usageTotal) d.usage = run.metrics.usageTotal; }
    const out = result.collector.outcome({ code: result.code, stderr: result.stderr });
    if (run.fresh && !result.collector.state.sessionId) delete d.sessionId; // session jamais créée : la prochaine demande repart de zéro
    if (closing) return fail(task, run, 'interrupted', `Cockpit s’est arrêté pendant l’exécution. La session ${label} et le worktree sont conservés : « Relancer » reprend.`);
    if (result.lost) return fail(task, run, 'interrupted', `L’exécution a été coupée (machine redémarrée ou processus arrêté). La session ${label} et le worktree sont conservés : « Relancer » reprend.`);
    if (run.stopRequested) return fail(task, run, 'interrupted', `Arrêtée à votre demande. La session ${label} et le worktree sont conservés : un message ou « Relancer » reprend.`);
    if (!result.spawnError && !out.ok && out.lostSession) { delete d.sessionId; return fail(task, run, 'failed', `La session ${label} de cette tâche est introuvable sur ce PC. Relancez : une nouvelle session sera ouverte avec les consignes complètes.`); }
    if (result.spawnError || !out.ok) {
      const why = result.spawnError || out.error;
      let refused = '';
      if (fallbackTo) {
        const decision = harness.fallbackDecision({ result, activity: result.collector.state.activity, errorText: result.spawnError || out.error, before, after: await engine.gitState(d.cwd) });
        refused = !decision.ok ? decision.why : !engines[fallbackTo].enabled ? LABEL[fallbackTo] + ' direct est désactivé sur ce PC' : '';
        if (!refused) return fallback(task, run, s, fallbackTo, decision, why);
        event(run, 'fallback', `Secours ${LABEL[fallbackTo]} non lancé : ${refused}`); run.fallbackRefused = refused;
      }
      const tail = refused ? `\n\nSecours ${LABEL[fallbackTo]} non lancé : ${refused}. Décision humaine requise : relancez, corrigez ou changez de moteur.` : '';
      return fail(task, run, 'failed', harness.redact(text(why, 2000)) + tail);
    }
    const reply = harness.redact(out.text);
    run.summary = await engine.summary(summaryOf(task)).catch(() => null);
    const { status, body } = run.engine === 'claude' ? { status: '', body: reply } : harness.verdict(reply);
    if (run.mode === 'plan' && !status) {
      const plan = text(harness.redact(result.collector.state.plan) || body, REPLY_MAX);
      Object.assign(run, { status: 'succeeded', outcome: 'plan', result: plan, endedAt: now() }); run.startedAt ||= run.endedAt; delete run.liveText; delete run.tracking;
      d.planPending = true; event(run, 'plan', 'Plan prêt · relisez-le, précisez si besoin, puis « Exécuter le plan »');
      task.status = 'review'; task.updatedAt = now(); return save();
    }
    finalize(task, run, reply);
    await gate(task, run, s);
    await closeSetup(task).catch(error => log('Mise en ligne automatique : ' + error.message));
  }
  // ----- CO-129 · Check : ce qui sort de « À valider » est décidé par scripts/check.sh, pas par l'agent -----------------
  function block(task, run, kind, message) {
    Object.assign(task, { status: 'blocked', blocked: { kind, at: now(), runId: run?.id || '', message: text(message, 1500) }, movedAt: now(), updatedAt: now() });
    if (run) event(run, 'blocked', text(message, 300));
    save();
  }
  async function gate(task, run, s) {
    if (!checkGate || task.hidden || run.mode !== 'work' || run.outcome !== 'result' || task.status !== 'review') return;
    const denied = [...(run.autoDenied || []), ...(s.sensitive ? run.metrics?.denied || [] : [])];
    if (denied.length) return block(task, run, 'denied', `Le mode auto a refusé ${denied.length} action${denied.length > 1 ? 's' : ''} : ${denied.slice(0, 5).join(' ; ')}`);
    if (task.kind === 'kit') {
      await kitFiles(task, run).catch(error => event(run, 'kit', 'Fichiers fixes non ajoutés : ' + text(error.message, 300)));
      if (!checker.has(task.direct?.cwd)) return block(task, run, 'check', 'La préparation n’a pas produit scripts/check.sh.');
    }
    if (s.check || PR_KINDS.has(task.kind)) await runCheck(task, run, s);
  }
  const summaryOf = task => ({ cwd: task.direct.cwd, baseSha: task.direct.baseSha, code: task.code, prod: deploy.settingsOf(store.projects.find(p => p.id === task.projectId)).branch || 'main' });
  async function runCheck(task, run, s, { deploy: autoDeploy = true } = {}) {
    const cwd = task.direct?.cwd;
    if (!checker.has(cwd)) { event(run, 'check', 'Pas de scripts/check.sh dans ce dépôt : aucun contrôle automatique (« Préparer le repo » l’ajoutera)'); save(); return null; }
    const sum = run.summary || await engines[run.engine]?.summary(summaryOf(task)).catch(() => null);
    if (sum && !sum.commits.length && !sum.files.length && !sum.uncommitted.length) { event(run, 'check', 'Aucune modification du code : rien à vérifier ni à déployer'); save(); return null; }
    task.checking = { at: now(), runId: run.id }; event(run, 'check', 'Check en cours · scripts/check.sh'); save();
    let r;
    try { r = await checker.run(cwd); } finally { delete task.checking; }
    const entry = { id: id(), at: now(), runId: run.id, ok: r.ok, code: r.code, seconds: r.seconds, ...(r.timedOut ? { timedOut: true } : {}), lines: r.lines };
    (task.checks ||= []).push(entry);
    if (task.checks.length > 20) task.checks.splice(0, task.checks.length - 20);
    task.updatedAt = now();
    if (!['review', 'blocked'].includes(task.status) || openRun(task)) { save(); return entry; } // déplacée ou relancée entre-temps
    if (!r.ok) {
      const tries = run.stopRetries && fs.existsSync(path.join(cwd, '.claude', 'hooks', 'on-stop.sh')) ? ` (après ${run.stopRetries} essai${run.stopRetries > 1 ? 's' : ''} de correction par le hook Stop)` : '';
      block(task, run, 'check', `scripts/check.sh a échoué${r.timedOut ? ' : délai dépassé' : ' (code ' + r.code + ')'}${tries}.`);
      return entry;
    }
    event(run, 'check', `Check vert en ${r.seconds} s`);
    delete task.blocked;
    if (task.status === 'blocked') { task.status = 'review'; task.movedAt = now(); }
    save();
    delete task.checkStale;
    if (!autoDeploy) return entry;
    if (PR_KINDS.has(task.kind)) { await openPr(task, run); return entry; }
    if (s.sensitive) { event(run, 'check', 'Projet sensible : le déploiement attend votre clic sur « Déployer »'); save(); return entry; }
    try { await deployTask(task.id); event(run, 'deploy', 'Déploiement automatique lancé (check vert)'); }
    catch (error) {
      if (error?.code === 'would-interrupt') { task.deployAfter = now(); event(run, 'deploy', 'Déploiement automatique en attente : une autre tâche est en cours, il partira à sa fin'); task.updatedAt = now(); save(); return entry; }
      if (!['build-failed', 'merge-conflict'].includes(error?.code)) task.deployError = { at: now(), message: text(error.message, 400) };
      event(run, 'deploy', 'Déploiement automatique non lancé : ' + text(error.message, 300));
    }
    task.updatedAt = now(); save(); return entry;
  }
  // « Relancer le check » : sans agent ni jeton, sur la dernière exécution (après une correction à la main, par exemple).
  function recheck(tid) {
    const task = findTask(tid), run = directRuns(task).filter(r => !r.rewound && !r.aux).at(-1);
    if (openRun(task) || task.checking) throw new HttpError(409, 'Une exécution ou un check est déjà en cours sur cette tâche.');
    if (!run || !task.direct?.cwd || !fs.existsSync(task.direct.cwd)) throw new HttpError(409, 'Cette tâche n’a pas de dossier de travail à vérifier.');
    if (!checker.has(task.direct.cwd)) throw new HttpError(409, 'Ce dépôt n’a pas de scripts/check.sh.');
    const project = findProject(task.projectId), s = harness.directSettings(project.direct);
    task.checking = { at: now(), runId: run.id }; save();
    runCheck(task, run, s, { deploy: task.status === 'review' || task.blocked?.kind === 'check' }).catch(error => log('Check : ' + error.message))
      .finally(() => { if (task.checking) delete task.checking; save(); setImmediate(() => drainQueue(task.projectId)); });
    return task;
  }
  // Le check doit valider la dernière version avant toute publication (Déployer, Clore avec publication).
  function checkGuard(task) {
    if (!checkGate || !task.direct?.branch || !task.direct.cwd || !checker.has(task.direct.cwd)) return;
    if (!harness.directSettings(findProject(task.projectId).direct).check) return;
    const last = task.checks?.at(-1), run = directRuns(task).filter(r => !r.rewound && !r.aux).at(-1);
    if (last?.ok && (!run || last.runId === run.id) && !task.checkStale) return;
    throw new HttpError(409, last && !last.ok && last.runId === run?.id ? 'Le check est rouge : rien n’est publié. Relancez la tâche, ou corrigez puis « Relancer le check ».' : 'Le check n’a pas encore validé la dernière version : cliquez sur « Relancer le check ».', 'check-required');
  }
  // « Abandonner » (Bloqué ou file d'attente) : la tâche est close sans rien publier ; sa branche et son worktree restent.
  function abandon(tid) {
    const task = findTask(tid);
    if (openRun(task) || task.checking) throw new HttpError(409, 'Une exécution ou un check est en cours : arrêtez-le d’abord.');
    delete task.queued; delete task.queueError;
    Object.assign(task, { status: 'done', abandonedAt: now(), question: '', movedAt: now(), updatedAt: now() });
    save(); setImmediate(() => drainQueue(task.projectId)); return task;
  }
  // Boutons manuels (CO-129) : relecture, vérification, découpage, préparation du dépôt et rétrospective.
  const { reviewTask, verifyTask, splitTask, acceptSplit, dismissSplit, prepareRepo, retro, resumeAux } = require('./projects-manual.cjs')({
    workspaces, github, engines, isClosing: () => closing, store, launching, save, saveSoon, findProject, archive, findTask, openRun, event, createTask,
    launch, asHttp, drainQueue, attachCaptures
  });

  // Fin d'une tâche « kit » : Cockpit ajoute lui-même les fichiers fixes (réglages Claude, hook Stop, CI), puis le check décide.
  async function kitFiles(task, run) {
    const cwd = task.direct?.cwd; if (!cwd) return;
    const written = kit.writeFixed(cwd);
    if (!written.length) return;
    const g = (...a) => workspaces.git(['-C', cwd, ...a]);
    const who = String(await g('config', 'user.email').catch(() => '')).trim() ? [] : ['-c', 'user.name=Cockpit', '-c', 'user.email=cockpit@localhost'];
    await g('add', '--', ...written);
    await workspaces.git(['-C', cwd, ...who, 'commit', '-q', '-m', `${task.code} · Réglages Claude, hook Stop et CI (écrits par Cockpit)`]);
    event(run, 'kit', 'Ajoutés par Cockpit : ' + written.join(', '));
  }
  async function openPr(task, run) {
    const project = findProject(task.projectId), d = task.direct, prod = deploy.settingsOf(project).branch || 'main', gh = githubRepo(project.context?.repository || '');
    try {
      if (!gh) throw new Error('ce projet n’a pas de dépôt GitHub');
      await commitPending(task);
      await workspaces.git(['-C', d.cwd, 'push', '-q', '--force-with-lease', 'origin', 'HEAD:refs/heads/' + d.branch]);
      const protectedMain = await github.branchProtected({ owner: gh.owner, name: gh.name, branch: prod });
      const warn = protectedMain === false ? `⚠️ La branche ${prod} de ${gh.owner}/${gh.name} n’est pas protégée : la CI prévient mais ne bloque pas une fusion.` : '';
      const body = [text(run.result || '', 8000), warn, `Ouverte par Cockpit (tâche ${task.code}). Cockpit ne fusionne jamais cette PR : relisez-la puis fusionnez-la sur GitHub.`].filter(Boolean).join('\n\n');
      const pr = await github.createPr({ owner: gh.owner, name: gh.name, base: prod, head: d.branch, title: `${task.code} · ${task.title}`, body });
      task.pr = { url: pr.url, at: now(), base: prod, ...(protectedMain === false ? { unprotected: true } : {}) }; delete task.prError;
      event(run, 'pr', 'PR ouverte : ' + pr.url + (warn ? ' · ' + prod + ' n’est pas protégée' : ''));
    } catch (error) { task.prError = { at: now(), message: text(harness.redact(error.stderr || error.message), 400) }; event(run, 'pr', 'PR non ouverte : ' + task.prError.message); }
    task.updatedAt = now(); save();
  }
  // PNG produits pendant l'exécution (les plus récents, nombre et taille bornés) : pièces jointes de la tâche, déjà connues de la session.
  const MAX_CAPTURES = 8, MAX_CAPTURE_BYTES = 5 * 1024 * 1024;
  function attachCaptures(task, run, dir) {
    try {
      const pngs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && /\.png$/i.test(e.name)).map(e => ({ file: path.join(dir, e.name), stat: fs.statSync(path.join(dir, e.name)) }))
        .filter(x => x.stat.size > 0 && x.stat.size <= MAX_CAPTURE_BYTES).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, MAX_CAPTURES).reverse();
      const added = [];
      for (const { file } of pngs) {
        try { added.push(files.add(task, { name: 'capture-' + path.basename(file), data: fs.readFileSync(file), by: LABEL[run.engine] })); }
        catch (error) { if (error instanceof AttachmentError) { event(run, 'visual', 'Captures non jointes : ' + error.message); break; } throw error; }
      }
      if (added.length) { task.direct.sent = [...new Set([...(task.direct.sent || []), ...added.map(a => a.id)])]; task.updatedAt = now(); event(run, 'visual', added.length + (added.length > 1 ? ' captures jointes' : ' capture jointe') + ' à la tâche'); }
    } catch (error) { log('Captures : ' + error.message); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Secours : l'exécution primaire est close en échec, puis l'autre moteur reçoit la même demande dans une nouvelle session,
  // dans le même worktree (resté propre). Un seul secours par demande : jamais de secours du secours.
  function fallback(task, run, s, to, decision, error) {
    const d = task.direct;
    Object.assign(run, { status: 'failed', error: harness.redact(text(error, 2000)), endedAt: now(), fallbackTo: to }); delete run.liveText; delete run.tracking;
    event(run, 'fallback', `${LABEL[run.engine]} indisponible (${decision.reason}) · secours automatique : ${LABEL[to]}, nouvelle session`);
    delete d.sessionId;
    const handoff = { engine: run.engine, reason: decision.reason };
    const next = prepareRun({ task, project: findProject(task.projectId), s, name: to, kind: run.kind, mode: run.mode, note: run.note, fresh: true, handoff,
      launchKey: run.launchKey + ':secours', fallback: { from: run.engine, runId: run.id, reason: decision.reason } });
    save();
    return followDirect(task, next.run, s, next.attachmentIds, { allowFallback: false });
  }
  // Arrêt demandé par l'utilisateur : le processus et ses enfants sont arrêtés, la session et le worktree restent.
  function respondInteraction(tid, body) {
    const task = findTask(tid), run = openRun(task);
    const item = run?.interactions?.find(x => x.requestId === body.requestId);
    if (!item || run.engine !== 'claude') throw new HttpError(409, 'Cette demande Claude n’est plus en attente.');
    if (!['allow', 'deny'].includes(body.behavior)) throw new HttpError(400, 'Choisissez autoriser ou refuser.');
    const input = item.request.input || {};
    let response = { behavior: 'deny', message: text(body.message, 8000) || 'Refusé par l’utilisateur.' };
    if (body.behavior === 'allow') {
      const updatedInput = { ...input };
      if (item.request.tool_name === 'AskUserQuestion') {
        const answers = {};
        for (const q of input.questions || []) {
          const answer = body.answers?.[q.question];
          if (typeof answer !== 'string' || !answer.trim() || answer.length > 8000) throw new HttpError(400, 'Répondez à chaque question.');
          answers[q.question] = answer;
        }
        updatedInput.answers = answers;
      }
      response = { behavior: 'allow', updatedInput };
    }
    if (!engines.claude.respond(run.id, body.requestId, response)) throw new HttpError(409, 'Le processus Claude n’attend plus cette réponse.');
    item.response = body.behavior; item.answeredAt = now();
    if (item.request.tool_name === 'AskUserQuestion' && response.behavior === 'allow') item.answers = JSON.parse(harness.redact(JSON.stringify(response.updatedInput.answers)));
    run.interactionHistory ||= []; run.interactionHistory.push(item);
    run.interactions = run.interactions.filter(x => x !== item);
    save(); return task;
  }
  function stop(tid) {
    const task = findTask(tid), run = openRun(task);
    if (!run && task.queued) { delete task.queued; task.updatedAt = now(); save(); return task; } // retirée de la file d'attente
    if (!run || !isDirectRun(run)) throw new HttpError(409, 'Aucune exécution Claude Code ou Codex à arrêter sur cette tâche.');
    run.stopRequested = true;
    const child = engines[run.engine].active.get(run.id);
    preparing.get(run.id)?.abort();
    if (child) harness.killTree(child); else { forgetUnstartedSession(task, run); fail(task, run, 'interrupted', 'Arrêtée à votre demande avant le démarrage du moteur.'); }
    return task;
  }
  // Régénère le CLAUDE.md d'un projet (seulement s'il a été généré par Cockpit et jamais retouché).
  async function regenerateClaudeMd(pid) { const project = findProject(pid); await prepareClaudeMd(project, { regenerate: true }); project.updatedAt = now(); save(); return project; }

  // Déploiement : enregistrement auprès du service dédié (CT 113), suivi de son état, création d’un nouveau projet.
  const { sha, deployActive, asDeployHttp, claimSlug, setupNote, closeSetup, goLive, queueRegistration, refreshDeploy, deployNow, reregister, validatePublic, deployTick, deployConfig, newRepositoryPlan, runBootstrap, retryBootstrap } = require('./projects-deployer.cjs')({
    log, workspaces, directEnabled, deployer, github, engines, store, save, findProject, openRun, prepareClaudeMd, createTask, accept, restartGuard,
    launchDirect, slug: (...a) => slug(...a)
  });

  // ----- Agent dédié à un projet ---------------------------------------------------------
  // Sur clic de l'utilisateur uniquement : Cockpit demande à l'agent principal d'OpenClaw de créer l'agent du projet,
  // puis l'associe au projet dès qu'il apparaît dans le catalogue de la passerelle. Cockpit ne crée aucun agent lui-même.
  const AGENT_WAIT = 30 * 60000;
  const slug = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'projet';
  function agentRequestText(project, agentId) {
    const c = project.context || {}, settings = agentSettings(project), files = workspaceFiles(agentId);
    const head = [
      `Bonjour, c'est Cockpit, à la demande de l'utilisateur (clic sur « Créer l'agent OpenClaw » du projet ${project.key}).`,
      `Crée un agent OpenClaw dédié à ce projet, avec l'identifiant exact « ${agentId} », en utilisant les commandes OpenClaw dont tu disposes (vérifie leur syntaxe avec openclaw agents --help). Donne-lui son propre espace de travail.`,
      'Configure son modèle primaire exact sur anthropic/claude-opus-5-6 et sa chaîne de secours sur [openai/gpt-5.6-sol]. Le secours doit être explicite dans la configuration propre à cet agent afin de prendre le relais en cas de limite, quota, indisponibilité ou autre erreur admissible au basculement.',
      (settings.kind === 'code'
        ? 'Réglages économes en jetons pour un agent de développement (fichiers, commandes, git et GitHub, web, navigateur, captures ; sans messagerie, automatisations, appareils, médias génératifs ni wiki).'
        : 'Réglages pour un agent généraliste (profil OpenClaw « coding » avec navigateur, toutes les compétences).')
        + ' Applique modèle, outils et compétences en une commande, puis vérifie l’entrée avec openclaw config get :',
      configCommand(agentId, settings),
      'Si le projet exige un outil ou une compétence absent de cette liste, ajoute-le explicitement à son entrée plutôt que de retirer le profil.',
      'Dans cet espace, écris dans AGENTS.md uniquement le contexte ci-dessous (il remplace le modèle générique d’OpenClaw)' + (c.repository ? ' et clone le dépôt du projet' : '') + '. Remplace aussi les modèles USER.md, IDENTITY.md et SOUL.md par les versions courtes données à la fin.',
      'Règles : aucun secret (clé, jeton, mot de passe) dans ce contexte ; ne crée pas de projet dans Cockpit (il existe déjà, Cockpit associera l’agent tout seul) ; ne crée ni ne modifie aucun dépôt.',
      '', '----- AGENTS.md -----', `## Projet ${project.key} — ${project.name}`];
    const context = [];
    if (project.description) context.push(project.description);
    if (c.objective) context.push('', 'Objectif : ' + c.objective);
    if (c.instructions) context.push('', 'Instructions générales :', c.instructions);
    if (c.repository) context.push('', 'Dépôt : ' + c.repository);
    if (c.environment) context.push('Environnement : ' + c.environment);
    if (c.resources) context.push('', 'Ressources :', c.resources);
    if (c.links?.length) context.push('', 'Liens :', ...c.links.map(l => '- ' + (l.label ? l.label + ' : ' : '') + l.url));
    const tail = ['', RULES, '----- fin d’AGENTS.md -----',
      ...Object.entries(files).flatMap(([name, body]) => ['', `----- ${name} -----`, body.trimEnd()]),
      '', 'Termine ta réponse par une ligne seule : STATUT: TERMINÉ si l’agent existe, ou STATUT: ÉCHEC avec la raison au-dessus.'].join('\n');
    const start = head.join('\n') + '\n';
    return start + context.join('\n').slice(0, Math.max(0, 30000 - start.length - tail.length - 1)) + '\n' + tail;
  }
  // Envoie un message dans une conversation Cockpit et attend la réponse complète.
  async function converse(conversationId, message) {
    const response = await feedme('agents/conversations/' + encodeURIComponent(conversationId) + '/messages', { method: 'POST', raw: true, body: JSON.stringify({ text: message }), signal: AbortSignal.timeout(AGENT_WAIT) });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) { const body = await response.json().catch(() => ({})); throw new HttpError(502, body.error || 'Cockpit a refusé la demande.'); }
    const decoder = new TextDecoder(); let buffer = '', reply = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true }); let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        const name = /^event: (.+)$/m.exec(block)?.[1]; let payload = {}; try { payload = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] || '{}'); } catch { continue; }
        if (name === 'replace') reply = payload.text || ''; else if (name === 'delta') reply += payload.text || '';
        else if (name === 'error') throw new HttpError(502, payload.message || 'L’agent n’a pas pu répondre.');
      }
    }
    return reply;
  }
  async function linkRequestedAgent(project) {
    const request = project.agentRequest; if (request?.status !== 'pending') return false;
    const found = (await agents({ fresh: true })).find(a => a.connectionId === request.connectionId && a.agentId === request.agentId);
    if (!found) return false;
    project.agent = { connectionId: found.connectionId, agentId: found.agentId, name: found.name };
    Object.assign(request, { status: 'done', endedAt: now(), error: '' }); project.updatedAt = now(); save(); return true;
  }
  async function requestAgent(pid) {
    const project = findProject(pid);
    if (project.agent) throw new HttpError(409, 'Ce projet a déjà un agent : ' + project.agent.name + '.');
    if (project.agentRequest?.status === 'pending') throw new HttpError(409, 'La création de l’agent est déjà demandée : attendez la réponse d’OpenClaw.');
    const overview = await feedme('agents/');
    const connection = (overview.connections || []).find(c => c.kind === 'openclaw' && c.gateway?.state === 'connected');
    if (!connection) throw new HttpError(409, 'Aucune passerelle OpenClaw connectée : rien n’a été demandé.');
    const catalog = await feedme('agents/connections/' + encodeURIComponent(connection.id) + '/agents');
    const known = new Set((catalog.agents || []).map(a => a.id));
    const main = known.has(catalog.defaultId) ? catalog.defaultId : known.has('main') ? 'main' : catalog.agents?.[0]?.id;
    if (!main) throw new HttpError(409, 'La passerelle OpenClaw ne présente aucun agent capable de traiter la demande.');
    let agentId = slug(project.name), n = 2;
    while (known.has(agentId)) agentId = slug(project.name).slice(0, 36) + '-' + n++;
    const conversation = await feedme('agents/conversations', { method: 'POST', body: JSON.stringify({ connectionId: connection.id, agentId: main }) });
    const request = { status: 'pending', agentId, connectionId: connection.id, via: (catalog.agents.find(a => a.id === main)?.name || main), conversationId: conversation.id, at: now() };
    project.agentRequest = request; save();
    converse(conversation.id, agentRequestText(project, agentId))
      .then(async reply => {
        // Le projet a pu être modifié entre-temps : on relit la version enregistrée.
        if (await linkRequestedAgent(store.projects.find(x => x.id === project.id) || project).catch(() => false)) return;
        if (/STATUT\s*:\s*[ÉE]CHEC/i.test(reply)) Object.assign(request, { status: 'failed', endedAt: now(), error: text(reply.replace(MARKER, ''), 600) || 'OpenClaw signale un échec.' });
        else request.reply = text(reply, 600); // en attente : l'agent apparaîtra peut-être un peu plus tard
        save();
      }, error => { if (request.status === 'pending') { Object.assign(request, { status: 'failed', endedAt: now(), error: text(error.message, 400) }); save(); } });
    return project;
  }
  // Demandes en attente (y compris après un redémarrage) : association dès que l'agent apparaît, abandon après 30 min.
  async function checkAgentRequests() {
    for (const project of store.projects) {
      const request = project.agentRequest; if (request?.status !== 'pending') continue;
      if (await linkRequestedAgent(project).catch(() => false)) continue;
      if (Date.now() - Date.parse(request.at) > AGENT_WAIT) { Object.assign(request, { status: 'failed', endedAt: now(), error: request.reply || 'L’agent « ' + request.agentId + ' » n’est pas apparu sur la passerelle OpenClaw dans les 30 minutes.' }); save(); }
    }
  }

  // ----- Lancements programmés (CO-78) -----------------------------------------------------
  // « Programmer » est un geste de l'utilisateur (interface Projets) : Cockpit lance la tâche à l'heure dite, au reset du quota
  // Claude (5 h ou semaine, + 2 min de marge) ou à une heure choisie (heure de Paris). Une seule échéance par tâche.
  const SCHEDULE_MODES = ['session', 'weekly', 'time'];
  const RESET_MARGIN = 2 * 60000, SCHEDULE_LATE = 6 * 3600000;
  async function scheduleTask(tid, body = {}) {
    const task = findTask(tid), mode = SCHEDULE_MODES.includes(body.mode) ? body.mode : null;
    if (!mode) throw new HttpError(400, 'Choisissez : au reset de la session, au reset hebdomadaire ou à une heure précise.');
    if (task.status === 'done') throw new HttpError(409, 'Cette tâche est terminée : rouvrez-la avant de la programmer.');
    let at;
    if (mode === 'time') {
      at = claudeUsage.parisToIso(body.at) || (Number.isFinite(Date.parse(body.at)) && /Z|[+-]\d{2}:\d{2}$/.test(body.at) ? new Date(body.at).toISOString() : null);
      if (!at) throw new HttpError(400, 'Heure invalide : choisissez une date et une heure.');
    } else {
      const reset = await usage.resetOf(mode);
      if (!reset.at) throw new HttpError(409, reset.error);
      at = new Date(Date.parse(reset.at) + RESET_MARGIN).toISOString();
    }
    if (Date.parse(at) < Date.now() + 30000) throw new HttpError(400, 'Cette heure est déjà passée : lancez la tâche directement ou choisissez une heure à venir.');
    if (Date.parse(at) > Date.now() + 30 * 86400000) throw new HttpError(400, 'Programmez au plus 30 jours à l’avance.');
    task.schedule = { mode, at, note: text(body.note, 8000), createdAt: now() };
    delete task.scheduleResult; task.updatedAt = now(); save(); return task;
  }
  function unscheduleTask(tid) {
    const task = findTask(tid);
    delete task.schedule; task.updatedAt = now(); save(); return task;
  }
  async function scheduleTick() {
    for (const task of store.tasks.filter(t => t.schedule && Date.parse(t.schedule.at) <= Date.now())) {
      const s = task.schedule; delete task.schedule;
      const late = Date.now() - Date.parse(s.at);
      const done = (ok, message) => { task.scheduleResult = { ok, at: s.at, firedAt: now(), mode: s.mode, message: text(message, 400) }; task.updatedAt = now(); save(); };
      if (late > SCHEDULE_LATE) { done(false, 'Lancement programmé manqué (Cockpit était arrêté à l’heure prévue). Relancez-le ou reprogrammez-le.'); continue; }
      try {
        const kind = s.note && task.runs.length ? 'reprise' : undefined;
        await launch(task.id, { launchKey: 'schedule-' + s.createdAt, ...(kind ? { kind } : {}), note: s.note });
        done(true, 'Lancée comme prévu');
      } catch (error) { done(false, 'Lancement programmé impossible : ' + (error instanceof HttpError ? error.message : 'erreur inattendue.')); if (!(error instanceof HttpError)) log('Programmation : ' + error.message); }
    }
  }

  let reconciling = false;
  const timer = setInterval(() => { if (reconciling) return; reconciling = true; Promise.all([reconcile(), checkAgentRequests(), deployTick(), waitingDeployTick(), scheduleTick()]).catch(() => {}).finally(() => { reconciling = false; }); archiveTick(); }, reconcileEvery);
  timer.unref?.();
  // Au démarrage, aucune exécution n'est suivie en direct : toutes passent par la relecture.
  // Moteur direct : une exécution détachée continue sans Cockpit, son suivi reprend ; sinon elle est marquée interrompue (session et worktree conservés).
  for (const task of store.tasks) for (const run of task.runs) if (OPEN_RUN.includes(run.status)) {
    if (!isDirectRun(run)) { run.tracking = 'recovering'; continue; }
    if ((run.aux || task.direct) && engines[run.engine].detached?.has(run.id)) {
      delete run.interactions; event(run, 'resumed', 'Cockpit a redémarré : l’exécution continue, son suivi reprend');
      if (run.aux) { setImmediate(() => resumeAux(task, run)); continue; } // relecture, vérification, découpage (CO-148)
      const project = store.projects.find(p => p.id === task.projectId);
      setImmediate(() => trackDirect(task, run, harness.directSettings(project?.direct), run.attachmentIds || [], { allowFallback: false, attach: true }));
      continue;
    }
    forgetUnstartedSession(task, run);
    Object.assign(run, { status: 'interrupted', error: `Cockpit a redémarré pendant l’exécution. La session ${LABEL[run.engine]} et le worktree sont conservés : « Relancer » reprend.`, endedAt: now() });
    delete run.interactions; delete run.tracking; delete run.liveText; event(run, 'interrupted', 'Exécution interrompue par un redémarrage de Cockpit'); if (!run.aux) task.status = 'blocked';
  }
  // Publication coupée par un redémarrage pendant la construction préalable : rien n'a été envoyé. La fusion locale non vérifiée
  // est retirée (seulement si la branche de production n'a pas bougé depuis), et la tâche le signale.
  for (const task of store.tasks.filter(t => t.publishing)) {
    const { commit, base } = task.publishing, project = store.projects.find(p => p.id === task.projectId);
    delete task.publishing;
    task.deployError = { at: now(), message: 'Cockpit a redémarré pendant la publication : rien n’a été envoyé sur GitHub. Relancez « Déployer ».' };
    const dir = project?.workspace?.status === 'ready' ? project.workspace.path : '', prod = deploy.settingsOf(project).branch;
    if (dir && commit && base && workspaces.git) inQueue(task, async () => {
      const head = String(await workspaces.git(['-C', dir, 'rev-parse', prod]).catch(() => '')).trim();
      const current = String(await workspaces.git(['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
      if (head === commit && current === prod) { await workspaces.git(['-C', dir, 'reset', '-q', '--hard', base]).catch(() => {}); log(`Tâche ${task.code} : fusion locale non vérifiée retirée après redémarrage`); }
    }).catch(() => {});
  }
  // Dossiers d'exécutions dont le résultat est déjà enregistré (Cockpit arrêté juste avant le ménage).
  for (const rid of detached?.list() || []) if (!store.tasks.some(t => t.runs.some(r => r.id === rid && OPEN_RUN.includes(r.status)))) { detached.stop(rid); setTimeout(() => detached.forget(rid), 8000).unref?.(); }
  // Tâche qui passait son check au moment de l'arrêt : relancé une fois tout seul, puis à la main (« Relancer le check »). Files d'attente reprises.
  for (const task of store.tasks.filter(t => t.checking)) {
    const again = detached && !task.checking.again; delete task.checking;
    if (again) setImmediate(() => { try { recheck(task.id); task.checking.again = true; save(); } catch (error) { log('Check non relancé : ' + error.message); } });
  }
  for (const pid of new Set(store.tasks.filter(t => t.queued).map(t => t.projectId))) setImmediate(() => drainQueue(pid));
  // Rédaction de documentation coupée par un redémarrage (exécution ou publication) : signalée sur le projet, le bouton reste utilisable.
  for (const project of store.projects) {
    const task = store.tasks.find(t => t.hidden === 'docs' && t.id === project.docs?.taskId);
    if (!task || (!task.docsPublishing && task.runs.at(-1)?.status !== 'interrupted')) continue;
    delete task.docsPublishing;
    if (!project.docs.error && !(project.docs.last?.code === task.code)) project.docs.error = 'Rédaction interrompue par un redémarrage de Cockpit : relancez la documentation.';
  }

  // Création interrompue par un redémarrage : reprenable (chaque étape sait ce qui est déjà fait).
  for (const project of store.projects) if (project.bootstrap?.status === 'running') Object.assign(project.bootstrap, { status: 'failed', error: 'Cockpit a redémarré pendant la création du projet. « Réessayer » reprend où elle s’était arrêtée.', at: now() });

  function snapshot() {
    const byId = new Map(store.projects.map(p => [p.id, p]));
    // engineByTask : moteur qui traitera chaque tâche (celui de la tâche, sinon celui du projet).
    const shown = store.tasks.some(t => t.hidden) ? store.tasks.filter(t => !t.hidden) : store.tasks; // rédactions de documentation : jamais au tableau
    return { projects: store.projects.map(p => p.docs ? { ...p, docs: docsView(p) } : p), tasks: shown.some(t => t.archived) ? shown.map(t => t.archived ? { ...t, slim: true } : t) : shown, deployInfo: Object.fromEntries(store.projects.map(p => [p.id, { missing: setupNote(p) || deploy.missingText(p), active: deployActive(p) }])), engineByTask: Object.fromEntries(shown.map(t => [t.id, engineOf(t, byId.get(t.projectId))])),
      capabilities: { ...CAPABILITIES, checkGate, deploy: { ...deployer.describe(), types: deploy.TYPES, publicSuffix: deploy.PUBLIC_SUFFIX() }, direct: directEnabled, engines: { claude: engines.claude.enabled, codex: engines.codex.enabled, ...(!openclawEnabled ? { openclaw: false } : {}) }, directDefaults: harness.directSettings({}), claudeModels: engines.claude.modelCatalog?.() || null }, now: now() };
  }

  // CO-147 : état allégé pour l'interface. Le contenu des échanges (consignes envoyées, réponses, journal) ne part que pour
  // les tâches ouvertes (« full ») ; les autres sont marquées « slim » et lues à l'ouverture par GET tasks/<id>.
  function slimTask(task) {
    if (!task.runs?.length) return task;
    return { ...task, slim: true, runs: task.runs.map(({ prompt, result, liveText, interactionHistory, events, ...run }) => ({ ...run, events: (events || []).slice(-1) })) };
  }
  function slimSnapshot(full) { const state = snapshot(); return { ...state, tasks: state.tasks.map(t => full.has(t.id) ? archive.full(t) : slimTask(t)) }; }

  // Accès des agents (Claude, Codex, OpenClaw…) : lecture et organisation des projets et des tâches.
  const { agentProject, agentTask, agentCall } = require('./projects-agent-api.cjs')({
    files, store, save, openRun, agents, createProject, updateProject, engineOf, retryWorkspace, createTask, updateTask, addAttachment
  });

  async function readRaw(req, max) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > max) throw new HttpError(413, 'Fichier trop lourd : 10 Mo au maximum.'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
  async function handle(req, res, url, json) {
    const parts = url.pathname.replace(/^\/api\/projects\/?/, '').split('/').filter(Boolean);
    // Pièces jointes : contenu brut, nom dans ?name=.
    if (parts[0] === 'tasks' && parts[2] === 'attachments') {
      try {
        if (req.method === 'POST' && parts.length === 3) { const meta = addAttachment(parts[1], url.searchParams.get('name'), await readRaw(req, 10 * 1024 * 1024 + 1)); return json(res, 200, { attachment: meta, task: findTask(parts[1]) }); }
        if (req.method === 'GET' && parts.length === 4) return files.send(res, findTask(parts[1]), parts[3]);
        if (req.method === 'DELETE' && parts.length === 4) return json(res, 200, removeAttachment(parts[1], parts[3]));
        return json(res, 405, { error: 'Opération indisponible.' });
      } catch (error) {
        const known = error instanceof HttpError || error instanceof AttachmentError;
        if (!known) log('Projets : ' + error.message);
        return json(res, error.status || 500, { error: known ? error.message : 'Une erreur est survenue.', ...(known && error.code ? { code: error.code } : {}) });
      }
    }
    let body = {};
    if (['POST', 'PATCH', 'DELETE'].includes(req.method)) {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 512 * 1024) return json(res, 413, { error: 'Contenu trop volumineux.' }); chunks.push(chunk); }
      if (chunks.length) try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'Requête invalide.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'Requête invalide.' });
    }
    try {
      const route = req.method + ' ' + parts.map((p, i) => i % 2 ? ':id' : p).join('/');
      const a = parts[1];
      switch (route) {
        case 'GET state': return json(res, 200, url.searchParams.get('slim') === '1' ? slimSnapshot(new Set((url.searchParams.get('full') || '').split(','))) : snapshot());
        case 'GET tasks/:id': return json(res, 200, readTask(a));
        case 'GET agents': return json(res, 200, { agents: await agents() });
        case 'GET deploy-config': return json(res, 200, await deployConfig());
        case 'GET usage': return json(res, 200, await usage.read({ force: url.searchParams.get('refresh') === '1' }));
        case 'POST tasks/:id/schedule': return json(res, 200, await scheduleTask(a, body));
        case 'DELETE tasks/:id/schedule': return json(res, 200, unscheduleTask(a));
        case 'GET projects/:id/deploy': return json(res, 200, await refreshDeploy(findProject(a)));
        case 'POST projects/:id/deploy': return json(res, 202, await deployNow(a, body));
        case 'POST projects/:id/deploy-register': return json(res, 200, await reregister(a));
        case 'POST projects/:id/deploy-public': return json(res, 200, await validatePublic(a, body));
        case 'POST projects/:id/bootstrap': return json(res, 202, retryBootstrap(findProject(a)));
        case 'POST projects': return json(res, 200, createProject(body));
        case 'PATCH projects/:id': return json(res, 200, updateProject(a, body));
        case 'POST projects/:id/clone': return json(res, 200, retryWorkspace(findProject(a)));
        case 'POST projects/:id/claude-md': return json(res, 200, await regenerateClaudeMd(a));
        case 'POST projects/:id/docs': return json(res, 202, await requestDocs(a));
        case 'POST tasks/:id/respond': return json(res, 200, respondInteraction(a, body));
        case 'POST tasks/:id/stop': return json(res, 200, stop(a));
        case 'POST projects/:id/agent-request': return json(res, 202, await requestAgent(a));
        case 'POST tasks': return json(res, 200, createTask(body));
        case 'PATCH tasks/:id': return json(res, 200, updateTask(a, body));
        case 'DELETE tasks/:id': deleteTask(a); return json(res, 200, { ok: true });
        case 'POST tasks/:id/launch': { const result = await launch(a, body); return json(res, result.repeated ? 200 : 202, result); }
        case 'POST tasks/:id/accept': return json(res, 200, await accept(a, body || {}));
        case 'POST tasks/:id/deploy': return json(res, 200, await deployTask(a, body));
        case 'POST tasks/:id/rollback': return json(res, 200, await rollbackTask(a, body));
        case 'POST tasks/:id/rewind': return json(res, 200, await rewindTask(a, body || {}));
        case 'POST tasks/:id/check': return json(res, 202, recheck(a));
        case 'POST tasks/:id/abandon': return json(res, 200, abandon(a));
        case 'POST tasks/:id/review': return json(res, 202, await reviewTask(a));
        case 'POST tasks/:id/verify': return json(res, 202, await verifyTask(a, body || {}));
        case 'POST tasks/:id/split': return json(res, 202, await splitTask(a));
        case 'POST tasks/:id/split-accept': return json(res, 200, acceptSplit(a, body || {}));
        case 'POST tasks/:id/split-dismiss': return json(res, 200, dismissSplit(a));
        case 'POST projects/:id/kit': return json(res, 202, await prepareRepo(a));
        case 'POST projects/:id/retro': return json(res, 202, await retro(a));
        default: return json(res, 405, { error: 'Opération indisponible.' });
      }
    } catch (error) {
      error = asDeployHttp(error);
      if (!(error instanceof HttpError)) log('Projets : ' + error.message);
      return json(res, error.status || 500, { error: error instanceof HttpError ? error.message : 'Une erreur est survenue.', ...(error instanceof HttpError && error.code ? { code: error.code } : {}) });
    }
  }
  const allowedRoute = (method, pathname) => /^\/api\/projects\/(state|agents|deploy-config|usage)$/.test(pathname) ? method === 'GET'
    : /^\/api\/projects\/projects\/[\w-]+\/deploy$/.test(pathname) ? ['GET', 'POST'].includes(method)
    : /^\/api\/projects\/(projects|tasks)$/.test(pathname) ? method === 'POST'
    : /^\/api\/projects\/projects\/[\w-]+$/.test(pathname) ? method === 'PATCH'
    : /^\/api\/projects\/projects\/[\w-]+\/(clone|agent-request|claude-md|docs|bootstrap|deploy-register|deploy-public|kit|retro)$/.test(pathname) ? method === 'POST'
    : /^\/api\/projects\/tasks\/[\w-]+\/attachments$/.test(pathname) ? method === 'POST'
    : /^\/api\/projects\/tasks\/[\w-]+\/attachments\/[\w-]+$/.test(pathname) ? ['GET', 'DELETE'].includes(method)
    : /^\/api\/projects\/tasks\/[\w-]+$/.test(pathname) ? ['GET', 'PATCH', 'DELETE'].includes(method)
    : /^\/api\/projects\/tasks\/[\w-]+\/schedule$/.test(pathname) ? ['POST', 'DELETE'].includes(method)
    : /^\/api\/projects\/tasks\/[\w-]+\/(launch|accept|deploy|rollback|rewind|stop|respond|check|abandon|review|verify|split|split-accept|split-dismiss)$/.test(pathname) ? method === 'POST' : false;
  function close() { closing = true; clearInterval(timer); for (const c of streams.values()) c.abort(); for (const c of preparing.values()) c.abort(); engines.claude.close(); engines.codex.close(); if (saveTimer) save(); }
  async function agentHandle(req, res, url, json, client) {
    const parts = url.pathname.replace(/^\/agent\/v1\/?/, '').split('/').filter(Boolean);
    let body = {};
    if (['POST', 'PATCH'].includes(req.method)) {
      // Une pièce jointe arrive en base64 (10 Mo de fichier ≈ 13,4 Mo de texte).
      const limit = parts[2] === 'attachments' ? 14 * 1024 * 1024 : 256 * 1024;
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > limit) return json(res, 413, { error: limit > 256 * 1024 ? 'Fichier trop lourd : 10 Mo au maximum.' : 'Contenu trop volumineux.' }); chunks.push(chunk); }
      if (chunks.length) try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'JSON invalide.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'JSON invalide : un objet est attendu.' });
    }
    try {
      const result = await agentCall(req.method, parts, url.searchParams, body, client);
      if (result?.file) return files.send(res, result.file, result.attachment);
      return json(res, req.method === 'POST' && !parts.includes('clone') ? 201 : 200, result);
    } catch (error) {
      const known = error instanceof HttpError || error instanceof AttachmentError;
      if (!known) log('Projets (agent) : ' + error.message);
      return json(res, error.status || 500, { error: known ? error.message : 'Une erreur est survenue.', ...(known && error.code ? { code: error.code } : {}) });
    }
  }
  // CO-134 · Contexte lu par la proposition de découpage de l'agent Cockpit : projet, CLAUDE.md, README et fichiers suivis
  // de la copie locale (lecture seule, tailles bornées), plus les tâches ouvertes pour ne pas proposer un doublon.
  async function proposalContext(ref) {
    const project = agentProject(ref);
    if (project.archived) throw new HttpError(409, 'Ce projet est archivé : restaurez-le avant d’y ajouter des tâches.');
    const c = project.context || {}, dir = project.workspace?.status === 'ready' ? project.workspace.path : '';
    const readText = (name, max) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').slice(0, max); } catch { return ''; } };
    const parts = ['Projet : ' + project.key + ' · ' + project.name];
    if (project.description) parts.push('Description : ' + text(project.description, 1000));
    if (c.objective) parts.push('Objectif : ' + text(c.objective, 1000));
    if (c.instructions) parts.push('Instructions générales :\n' + text(c.instructions, 3000));
    if (c.repository) parts.push('Dépôt : ' + c.repository);
    if (dir) {
      const claude = readText('CLAUDE.md', 8000), readme = readText('README.md', 4000);
      if (claude) parts.push('## CLAUDE.md\n' + claude);
      if (readme) parts.push('## README.md\n' + readme);
      let list = '';
      if (workspaces.git) list = String(await workspaces.git(['-C', dir, 'ls-files']).catch(() => ''));
      const filesList = list.split('\n').filter(Boolean);
      if (filesList.length) parts.push('## Fichiers suivis (' + filesList.length + ')\n' + filesList.slice(0, 400).join('\n'));
    }
    const open = store.tasks.filter(t => t.projectId === project.id && !t.hidden && !['done', 'deployed'].includes(t.status));
    if (open.length) parts.push('## Tâches déjà ouvertes (ne pas les reproposer)\n' + open.slice(0, 40).map(t => '- ' + t.code + ' · ' + t.title).join('\n'));
    return { project: { key: project.key, name: project.name, engine: engineOf({ runs: [] }, project), queues: checkGate && engineOf({ runs: [] }, project) !== 'openclaw', sensitive: harness.directSettings(project.direct).sensitive, deployUrl: deploy.settingsOf(project).url || '' }, context: parts.join('\n\n') };
  }
  // CO-56 : l'assistant vocal réutilise l'API agents (lecture, création) et, après confirmation orale, les gestes de l'interface.
  const voice = { call: (method, parts, query = {}, body = {}, client = 'Assistant vocal') => agentCall(method, parts, new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')), body, client),
    taskId: ref => agentTask(ref).id, launch, accept, deleteTask, deployTask, proposalContext };
  return { handle, agentHandle, allowedRoute, voice, close, reconcile, subscribe: fn => { watchers.add(fn); return () => watchers.delete(fn); }, checkAgentRequests, deployTick, waitingDeployTick, scheduleTick, archiveTick, snapshot, brief, finalize: (tid, rid, content) => { const t = findTask(tid); finalize(t, t.runs.find(r => r.id === rid), content); } };
}

module.exports = { createProjects, projectKey, CAPABILITIES };
