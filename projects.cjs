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
const bootstrap = require('./project-bootstrap.cjs');
const prebuild = require('./prebuild.cjs');
const { createDeployerClient, DeployerError, HTTP: DEPLOY_HTTP } = require('./deployer-client.cjs');
const { createGithub, OWNER, NAME } = require('./github-repos.cjs');
const claudeUsage = require('./claude-usage.cjs');
const taskCheck = require('./task-check.cjs');
const kit = require('./task-kit.cjs');

const PROJECT_STATUS = ['prep', 'active', 'paused', 'done'];
const TASK_STATUS = ['todo', 'doing', 'blocked', 'review', 'done'];
const ENGINES = ['claude', 'codex', 'openclaw'];
const OPEN_RUN = ['pending', 'started'];
const EARLY = Symbol('réponse anticipée');
const MARKER = /^\s*\**\s*STATUT\s*:\s*(TERMIN[ÉE]E?|BLOQU[ÉE]E?|[ÉE]CHEC)\s*\**\s*$/im;
// La connexion OpenClaw actuelle n'expose aucune méthode d'arrêt (chat.abort n'est pas autorisé par Cockpit).
const CAPABILITIES = { interrupt: false, interruptReason: 'La connexion OpenClaw de Cockpit ne permet pas encore d’arrêter un agent. Fermer le suivi n’arrête pas son travail.' };

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const text = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
// CO-136 : taille maximale d'une réponse d'agent conservée (texte en direct, plan, résultat) : large, pour ne plus couper les longues réponses.
const REPLY_MAX = 200000;
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value);
class HttpError extends Error { constructor(status, message, code) { super(message); this.status = status; if (code) this.code = code; } }

function cleanLinks(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 40).map(link => {
    const url = text(typeof link === 'string' ? link : link?.url, 2000);
    try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) return null; } catch { return null; }
    return { url, label: text(link?.label, 160) };
  }).filter(Boolean);
}
function projectKey(name) {
  const words = String(name).normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const key = words.length > 1 ? words.slice(0, 3).map(w => w[0]).join('') : (words[0] || 'PR').slice(0, 2);
  return key.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'PR';
}
function urlsIn(value) {
  const found = String(value || '').match(/https?:\/\/[^\s<>()"'`\]]+/g) || [];
  return cleanLinks([...new Set(found.map(u => u.replace(/[.,;:!?]+$/, '')))].map(url => ({ url })));
}

function cleanAgent(a) {
  return a && typeof a === 'object' && /^[\w-]{1,100}$/.test(a.connectionId || '') && /^[a-zA-Z0-9_-]{1,100}$/.test(a.agentId || '')
    ? { connectionId: a.connectionId, agentId: a.agentId, name: text(a.name, 160) || a.agentId } : null;
}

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
  // « Clore la tâche » : accepte le dernier résultat s'il attend une validation, puis passe la tâche en Terminé.
  // Une tâche sans résultat (manuelle, question restée ouverte…) peut aussi être close.
  // Si la tâche a des commits dans sa branche, ils sont d'abord fusionnés dans la branche de production de la copie locale puis poussés sur GitHub
  // (un programme, sans agent). Le déploiement suit ensuite les réglages du projet : automatique, ou bouton « Déployer ».
  // { publish: false } : « Clore » sans fusion ni envoi (rien à livrer, ex. une simple question) ; la branche reste telle quelle.
  async function accept(tid, body = {}) {
    const task = findTask(tid);
    if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours : attendez son résultat.');
    if (PR_KINDS.has(task.kind)) body = { ...body, publish: false }; // livrée par sa PR, jamais fusionnée par Cockpit
    if (body.publish !== false) { checkGuard(task); if (task.direct?.branch) await restartGuard(projectOfTask(task), body, tid); }
    const published = body.publish === false ? null : await publishTask(task);
    const run = task.runs.findLast(r => !r.aux);
    if (run?.status === 'succeeded' && run.outcome === 'result' && !run.accepted) run.accepted = now();
    // Ordre des colonnes : … À valider → Déployé (pour essai) → Terminé. Clore est la dernière étape.
    Object.assign(task, { status: 'done', acceptedAt: now(), question: '', updatedAt: now() });
    if (published) { task.published = published; if (published.recipeError) task.deployError = published.recipeError; else delete task.deployError; delete task.deployCheck; }
    save(); return task;
  }
  // File d'attente par copie locale : plusieurs tâches closes coup sur coup sont publiées l'une après l'autre,
  // chacune fusionnée par-dessus la précédente (jamais deux fusions, annulations ou push en même temps dans le même dépôt).
  const publishQueue = new Map();
  function inQueue(task, work) {
    const project = store.projects.find(p => p.id === task.projectId);
    const key = project?.workspace?.path || '';
    const next = (publishQueue.get(key) || Promise.resolve()).catch(() => {}).then(work);
    const tail = next.catch(() => {});
    publishQueue.set(key, tail);
    tail.then(() => { if (publishQueue.get(key) === tail) publishQueue.delete(key); });
    return next;
  }
  const publishTask = task => inQueue(task, () => publishNow(task));
  // Copie locale de production d'une tâche : vérifications communes à la publication et à l'annulation, récupération de GitHub, envoi.
  async function prodRepo(task, { what = 'rien n’a été publié', keepOpen = ' La tâche reste ouverte.' } = {}) {
    const project = store.projects.find(p => p.id === task.projectId);
    const dir = project?.workspace?.status === 'ready' ? project.workspace.path : '', prod = deploy.settingsOf(project).branch;
    if (!dir || !workspaces.git) return null;
    const git = (...args) => workspaces.git(['-C', dir, ...args]).then(out => String(out).trim());
    const fail = message => { throw new HttpError(409, message + keepOpen); };
    // Identité Git des commits de fusion : celle de la copie locale, sinon « Cockpit ».
    const who = (await git('config', 'user.email').catch(() => '')) ? [] : ['-c', 'user.name=Cockpit', '-c', 'user.email=cockpit@localhost'];
    const gitAs = (...args) => workspaces.git(['-C', dir, ...who, ...args]);
    const check = async () => {
      if (await git('rev-parse', '--abbrev-ref', 'HEAD') !== prod) fail(`La copie locale ${dir} n’est pas sur la branche ${prod}.`);
      if (await git('status', '--porcelain', '--untracked-files=no')) fail(`La copie locale ${dir} contient des modifications non committées : ${what}.`);
    };
    // Récupère GitHub dans la branche de production locale. Si elle porte déjà des fusions pas encore poussées
    // (push précédent refusé) et que GitHub a avancé entre-temps, les deux historiques sont fusionnés : rien n'est écrasé.
    const syncOrigin = async () => {
      try { await git('fetch', '-q', 'origin', prod); }
      catch (error) { fail(`La récupération de ${prod} depuis GitHub a échoué (${text(String(error.message || ''), 200)}) : ${what}.`); }
      // CLAUDE.md désormais suivi par le dépôt (kit CO-129) : la version générée par Cockpit, ignorée localement, bloquerait la fusion.
      const local = path.join(dir, claudemd.FILE);
      if (fs.existsSync(local) && fs.readFileSync(local, 'utf8').startsWith(claudemd.MARK) && !await git('ls-files', claudemd.FILE) && await git('cat-file', '-e', 'origin/' + prod + ':' + claudemd.FILE).then(() => true, () => false)) fs.rmSync(local);
      if (await git('merge', '-q', '--ff-only', 'origin/' + prod).then(() => true, () => false)) return;
      try { await gitAs('merge', '-q', '--no-ff', '-m', `Fusion de origin/${prod}`, 'origin/' + prod); }
      catch {
        await git('merge', '--abort').catch(() => {});
        fail(`La branche ${prod} de la copie locale et celle de GitHub ont divergé et entrent en conflit : ${what}.`);
      }
    };
    // GitHub a avancé entre la récupération et l'envoi (autre poste, push manuel) : on récupère et on renvoie, sans forcer.
    const push = async done => {
      const once = () => git('push', '-q', 'origin', prod);
      try { await once().catch(async error => { if (!/rejected|non-fast-forward|fetch first/i.test(String(error.message || '') + String(error.stderr || ''))) throw error; await syncOrigin(); await once(); }); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, `${done} en local, mais l’envoi sur GitHub a échoué (${text(String(error.message || ''), 200)}).${keepOpen} Recommencez une fois l’accès rétabli.`); }
    };
    return { project, dir, prod, git, gitAs, fail, check, syncOrigin, push };
  }
  // Fusions de la tâche dans la branche de production : commits « CODE · … » dont le second parent appartient à sa branche.
  async function taskMerges(task, r) {
    const branch = task.direct?.branch; if (!branch) return [];
    const lines = (await r.git('log', '--first-parent', '--merges', '--format=%H %P%x09%s', r.prod).catch(() => '')).split('\n').filter(Boolean);
    const found = [];
    for (const line of lines) {
      const [ids, subject = ''] = line.split('\t'), [sha, , second] = ids.split(' ');
      if (!second || !subject.startsWith(task.code + ' · ')) continue;
      if (await r.git('merge-base', '--is-ancestor', second, 'refs/heads/' + branch).then(() => true, () => false)) found.push(sha);
    }
    return found; // du plus récent au plus ancien
  }
  // Avant l'envoi sur GitHub : la version fusionnée est construite comme Deployer la construira (voir prebuild.cjs).
  // Échec : la branche de production locale revient à son état d'avant la fusion, rien n'est publié, l'erreur est rendue à la tâche.
  async function verifyBuild(task, r, base) {
    const plan = prebuild.planFor(deploy.settingsOf(r.project));
    if (!plan) return;
    const commit = await r.git('rev-parse', 'HEAD');
    if (commit === await r.git('rev-parse', 'refs/remotes/origin/' + r.prod).catch(() => '')) return;
    task.publishing = { at: now(), step: 'build', commit, base }; task.updatedAt = now(); save();
    let result;
    try { result = await prebuilder.build({ repoDir: r.dir, commit, ...plan }); }
    catch (error) { result = { ok: false, seconds: 0, lines: [text(error.message, 300)] }; }
    task.updatedAt = now();
    if (result.ok) { delete task.buildFailure; delete task.publishing; save(); log(`Tâche ${task.code} : version fusionnée construite en ${result.seconds} s${result.skipped ? ' (image externe, non vérifiée)' : ''}`); return; }
    await r.git('reset', '-q', '--hard', base).catch(() => {});
    task.buildFailure = { at: now(), branch: r.prod, commit, seconds: result.seconds, lines: result.lines.slice(-40) };
    delete task.publishing; save();
    log(`Tâche ${task.code} : la version fusionnée ne se construit pas, rien n’a été publié`);
    throw new HttpError(422, `La version fusionnée avec ${r.prod} ne se construit pas : rien n’a été publié, la production est inchangée. L’erreur est affichée dans la conversation de la tâche.`, 'build-failed');
  }
  async function publishNow(task) {
    const branch = task.direct?.branch, cwd = task.direct?.cwd;
    const r = branch && await prodRepo(task);
    if (!r) return null;
    const { dir, prod, git, gitAs, fail } = r;
    if (!(await git('rev-parse', '--verify', '--quiet', 'refs/heads/' + branch).then(() => true, () => false))) return null;
    // Tâche annulée puis redéployée : son annulation est elle-même annulée (sinon Git considère son travail comme déjà fusionné).
    const undo = task.rolledBack?.commit && await git('merge-base', '--is-ancestor', task.rolledBack.commit, prod).then(() => true, () => false) ? task.rolledBack.commit : '';
    const pending = Number(await git('rev-list', '--count', prod + '..' + branch)) > 0;
    // Rien à fusionner : déjà publié, sauf si une fusion précédente n'a pas pu être poussée sur GitHub.
    if (!pending && !undo && await git('merge-base', '--is-ancestor', branch, 'refs/remotes/origin/' + prod).then(() => true, () => false)) return null;
    // Ce qui n'est pas committé dans le worktree ne part pas (souvent un fichier réécrit par les tests) : signalé, sans bloquer.
    const leftOut = cwd ? (await workspaces.git(['-C', cwd, 'status', '--porcelain', '--untracked-files=no']).then(String, () => '')).split('\n').map(l => l.slice(3).trim()).filter(Boolean).slice(0, 20) : [];
    await r.check();
    await r.syncOrigin();
    const base = await git('rev-parse', 'HEAD');
    if (undo) try { await gitAs('revert', '--no-edit', undo); }
    catch { await git('revert', '--abort').catch(() => {}); fail(`L’annulation précédente de la tâche ne peut pas être défaite sans conflit dans ${prod} : rien n’a été publié.`); }
    if (pending) try { await gitAs('merge', '-q', '--no-ff', '-m', `${task.code} · ${task.title}`.slice(0, 200), branch); }
    catch (error) {
      const conflict = await git('diff', '--name-only', '--diff-filter=U').catch(() => '');
      await git('merge', '--abort').catch(() => {});
      if (undo) await git('reset', '-q', '--hard', 'HEAD~1').catch(() => {});
      if (!conflict) fail(`La fusion dans ${prod} a échoué (${text(String(error.message || ''), 200)}) : rien n’a été publié.`);
      // Noté sur la tâche : la conversation l'affiche avec un bouton pour demander à l'agent de récupérer la branche de production.
      task.mergeConflict = { at: now(), branch: prod, files: String(conflict).split('\n').map(f => f.trim()).filter(Boolean).slice(0, 20) };
      save();
      throw new HttpError(409, `La branche de la tâche entre en conflit avec ${prod} : rien n’a été publié. Demandez à l’agent de récupérer ${prod} dans sa branche. La tâche reste ouverte.`, 'merge-conflict');
    }
    delete task.mergeConflict;
    await verifyBuild(task, r, base);
    await r.push(`La tâche est fusionnée dans ${prod}`);
    if (undo) { const back = new Set(task.rolledBack.merges || []); task.revertedMerges = (task.revertedMerges || []).filter(m => !back.has(m)); delete task.rolledBack; }
    const project = r.project;
    const commit = await git('rev-parse', 'HEAD');
    let recipeError = '';
    // A task can deliver its first Compose recipe. Adopt only the accepted main
    // copy, after the push: never let a worktree reconfigure a live deployment.
    if (process.env.COCKPIT_APPLICATIONS === '1') {
      const manifest = path.join(dir, 'deploy', 'application.json');
      if (fs.existsSync(manifest) && !deploy.settingsOf(project).type) {
        try {
          if (fs.statSync(manifest).size > 65536) throw new Error('recette trop volumineuse');
          const body = JSON.parse(fs.readFileSync(manifest, 'utf8'));
          if (!body.compose || !/^http:\/\/(127\.0\.0\.1|192\.168\.1\.236):\d{2,5}\//.test(body.healthUrl || '')) throw new Error('compose et healthUrl local obligatoires');
          const d = deploy.settingsOf(project), key = await claimSlug(project);
          const payload = require('./scripts/applicationctl.cjs').recipe(key, body, { repo: githubRepo(project.context.repository).owner + '/' + githubRepo(project.context.repository).name, branch: d.branch, auto: d.auto, public_url: d.url });
          // Nom public : celui de l'URL saisie, s'il est dans le domaine géré ; adresse interne donnée par la recette (ou tirée de healthUrl).
          const host = d.url ? new URL(d.url).hostname : '', suffix = deploy.PUBLIC_SUFFIX();
          const upstream = body.upstream || new URL(body.healthUrl).origin.replace('//127.0.0.1:', '//192.168.1.236:');
          const pub = host.endsWith(suffix) && !d.publicDomain ? { publicDomain: host, publicUpstream: upstream } : {};
          project.deployment = deploy.cleanSettings({ type: 'custom', config: payload.deploy, health: payload.health, ...pub }, project.deployment);
          const registered = await queueRegistration(project);
          if (registered?.status !== 'ok') throw new Error(registered?.error || 'enregistrement impossible');
          if (deploy.settingsOf(project).auto) await goLive(project);
        } catch (error) { recipeError = 'Recette Applications : ' + text(error.message, 300); log(recipeError); }
      }
    }
    log(`Tâche ${task.code} publiée sur GitHub (${prod} · ${commit.slice(0, 7)})`);
    const head = await git('rev-parse', 'refs/heads/' + branch).catch(() => '');
    return { at: now(), branch: prod, commit, head, ...(leftOut.length ? { leftOut } : {}), ...(recipeError ? { recipeError } : {}) };
  }
  // « Déployer » : publie la branche de la tâche (fusion, GitHub) sans la clore, pour vérifier le résultat en production.
  // La tâche passe en « Déployé » quand un déploiement réussi la contient ; « Clore » la passe ensuite en Terminé, « Annuler » retire son travail.
  // Chaque envoi est noté dans la conversation (task.deploys) : repère « déployé ici », point de retour possible (« Revenir ici »).
  // CO-147 : publier Cockpit lui-même redémarre ce service, donc coupe les exécutions en cours des autres tâches.
  // On refuse en les nommant ; { force: true } (confirmation de l'utilisateur) passe outre.
  let ownRepository = selfRepository;
  async function restartGuard(project, body = {}, own = '') {
    if (body?.force === true) return;
    // Un agent détaché n'est pas coupé : seules comptent les exécutions restées dans le service.
    const busy = store.tasks.filter(t => t.id !== own && openRun(t) && !engines[openRun(t).engine]?.active.get(openRun(t).id)?.detached); if (!busy.length || !project?.context?.repository) return;
    if (ownRepository === null) ownRepository = workspaces.git ? String(await workspaces.git(['-C', __dirname, 'remote', 'get-url', 'origin']).catch(() => '')).trim() : '';
    if (!ownRepository || !sameRepo(ownRepository, project.context.repository)) return;
    const names = busy.map(t => t.code || t.title).slice(0, 6).join(', ');
    throw new HttpError(409, `Publier Cockpit le redémarre et couperait ${busy.length > 1 ? busy.length + ' tâches en cours' : 'une tâche en cours'} (${names}). Attendez la fin, puis relancez.`, 'would-interrupt');
  }
  const projectOfTask = task => store.projects.find(p => p.id === task.projectId);
  async function deployTask(tid, body = {}) {
    const task = findTask(tid);
    if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours : attendez son résultat.');
    if (!task.direct?.branch) throw new HttpError(409, 'Cette tâche n’a pas de branche de travail à déployer.');
    if (task.publishing) throw new HttpError(409, 'La version fusionnée est en cours de construction : attendez son résultat.');
    if (task.checking) throw new HttpError(409, 'Le check est en cours : attendez son résultat.');
    if (PR_KINDS.has(task.kind)) throw new HttpError(409, 'Cette tâche est livrée par une PR : relisez-la et fusionnez-la sur GitHub.');
    checkGuard(task);
    await restartGuard(projectOfTask(task), body, tid);
    const saved = await commitPending(task);
    delete task.buildFailure; delete task.deployAfter;
    // La construction préalable peut durer quelques minutes : au-delà de publishWait, la réponse part tout de suite
    // (la tâche affiche « construction en cours ») et la suite est notée sur la tâche quand elle aboutit.
    const work = publishTask(task).finally(() => { delete task.publishing; }).then(published => finishDeploy(task, published, saved));
    let timer;
    const early = new Promise(resolve => { timer = setTimeout(resolve, publishWait, EARLY); });
    const first = await Promise.race([work, early]).finally(() => clearTimeout(timer));
    if (first !== EARLY) return first;
    task.publishing ||= { at: now(), step: 'send' };
    work.catch(error => {
      if (error?.code !== 'build-failed' && error?.code !== 'merge-conflict') task.deployError = { at: now(), message: text(error.message, 400) };
      task.updatedAt = now(); save();
    });
    return task;
  }
  // CO-147 : déploiement automatique de Cockpit retenu par une autre tâche : envoyé dès que plus rien ne tourne.
  async function waitingDeployTick() {
    for (const task of store.tasks.filter(t => t.deployAfter)) {
      if (openRun(task) || task.status !== 'review') { delete task.deployAfter; save(); continue; } // relancée, close ou déjà déployée
      try { await deployTask(task.id); }
      catch (error) {
        if (error?.code === 'would-interrupt') continue;
        if (!['build-failed', 'merge-conflict'].includes(error?.code)) task.deployError = { at: now(), message: text(error.message, 400) };
      }
      delete task.deployAfter; task.updatedAt = now(); save();
    }
  }
  function finishDeploy(task, published, saved) {
    if (published && saved) published.committed = saved;
    if (published) {
      task.published = published; delete task.deployCheck; delete task.deployment; delete task.deployedAt;
      if (task.status === 'deployed') { task.status = 'review'; task.movedAt = now(); } // nouvelle version en route : « Déployé » quand elle est en ligne
      if (published.recipeError) task.deployError = published.recipeError; else delete task.deployError;
      const runId = task.runs.findLast(r => !r.rewound)?.id || '';
      (task.deploys ||= []).push({ id: id(), at: published.at, commit: published.commit, head: published.head || '', runId, status: 'sent' });
      if (task.deploys.length > 30) task.deploys.splice(0, task.deploys.length - 30);
    } else if (!task.published?.commit) throw new HttpError(409, 'Rien à déployer : la branche de la tâche n’a aucun commit nouveau.');
    task.updatedAt = now(); save(); return task;
  }
  // Avant « Déployer » : ce que l'agent a laissé sans commit dans le dossier de la tâche (c'est ce que l'utilisateur a vu et veut
  // vérifier) est commité dans sa branche. Les fichiers ignorés par Git (dont le CLAUDE.md de Cockpit) restent dehors.
  async function commitPending(task) {
    const cwd = task.direct?.cwd, branch = task.direct?.branch;
    if (!cwd || !fs.existsSync(cwd) || !workspaces.git) return 0;
    const wt = (...args) => workspaces.git(['-C', cwd, ...args]).then(out => String(out).trim());
    if (await wt('rev-parse', '--abbrev-ref', 'HEAD').catch(() => '') !== branch) return 0;
    const files = (await wt('status', '--porcelain').catch(() => '')).split('\n').filter(Boolean);
    if (!files.length) return 0;
    const who = (await wt('config', 'user.email').catch(() => '')) ? [] : ['-c', 'user.name=Cockpit', '-c', 'user.email=cockpit@localhost'];
    try {
      await wt('add', '-A');
      await workspaces.git(['-C', cwd, ...who, 'commit', '-q', '-m', `${task.code} · ${task.title}`.slice(0, 200), '-m', 'Changements laissés sans commit par l’agent, commités par Cockpit au moment de « Déployer ».']);
    } catch (error) { throw new HttpError(409, `Les changements non commités de la tâche n’ont pas pu être commités (${text(String(error.message || ''), 200)}) : rien n’a été déployé.`); }
    log(`Tâche ${task.code} : ${files.length} changement(s) non commité(s) commités avant le déploiement`);
    return files.length;
  }
  // Retire des fusions de la branche de production par un seul commit (jamais de réécriture d'historique) ; rien n'est touché en cas de conflit.
  async function revertIn(r, task, merges, subject, nothing) {
    const before = await r.git('rev-parse', 'HEAD');
    try {
      await r.gitAs('revert', '--no-commit', '-m', '1', ...merges);
      await r.gitAs('commit', '-q', '-m', subject.slice(0, 200), '-m', 'Fusions annulées : ' + merges.map(m => m.slice(0, 7)).join(', '));
    } catch {
      await r.git('revert', '--abort').catch(() => {}); await r.git('reset', '-q', '--hard', before).catch(() => {});
      throw new HttpError(409, `Le travail de ${task.code} ne peut pas être retiré de ${r.prod} sans conflit (des tâches plus récentes modifient les mêmes lignes) : ${nothing}.`);
    }
    await r.push(`${subject.split(' · ')[0]} est enregistré dans ${r.prod}`);
    return r.git('rev-parse', 'HEAD');
  }
  // Fusions de la tâche encore actives en production (celles déjà retirées par une annulation ou un retour sont écartées).
  const activeMerges = async (task, r) => (await taskMerges(task, r)).filter(m => !(task.revertedMerges || []).includes(m));
  // « Annuler la tâche » : retire de la branche de production tout ce que la tâche y a fusionné, l'envoie sur GitHub,
  // et remet la tâche « À faire ». Sa branche de travail est conservée : la redéployer plus tard rétablit son travail.
  async function rollbackTask(tid, body = {}) {
    const task = findTask(tid);
    if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours : attendez son résultat.');
    if (!task.published?.commit) throw new HttpError(409, 'Cette tâche n’a jamais été déployée : il n’y a rien à annuler.');
    await restartGuard(projectOfTask(task), body, tid);
    const reverted = await inQueue(task, async () => {
      const r = await prodRepo(task, { what: 'rien n’a été annulé', keepOpen: '' });
      if (!r) throw new HttpError(409, 'La copie locale du dépôt n’est pas prête : rien n’a été annulé.');
      await r.check(); await r.syncOrigin();
      const merges = await activeMerges(task, r);
      if (!merges.length) throw new HttpError(409, `Aucune fusion de ${task.code} n’a été trouvée dans ${r.prod} : rien n’a été annulé.`);
      const commit = await revertIn(r, task, merges, `Annulation de ${task.code} · ${task.title}`, 'rien n’a été annulé');
      log(`Tâche ${task.code} annulée sur GitHub (${r.prod} · ${commit.slice(0, 7)})`);
      return { at: now(), branch: r.prod, commit, merges };
    });
    for (const key of ['published', 'deployCheck', 'deployment', 'deployedAt', 'deployError', 'acceptedAt']) delete task[key];
    for (const x of task.deploys || []) x.undone = true;
    task.revertedMerges = [...(task.revertedMerges || []), ...reverted.merges];
    Object.assign(task, { status: 'todo', rolledBack: reverted, movedAt: now(), updatedAt: now() });
    save(); return task;
  }
  const frDate = at => new Date(at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // « Revenir ici » (repère de déploiement dans la conversation) : la tâche revient à ce déploiement, partout.
  // Production : les fusions de la tâche postérieures à ce déploiement sont retirées (un commit d'annulation, poussé sur GitHub).
  // Code : la branche de la tâche revient au commit déployé ; l'état abandonné reste récupérable (référence refs/cockpit/retours/…).
  // Conversation : les échanges suivants sont marqués annulés, et l'agent repart d'une nouvelle session qui l'apprend.
  async function rewindTask(tid, body = {}) {
    const task = findTask(tid);
    if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours : attendez son résultat.');
    const entry = (task.deploys || []).find(x => x.id === body.deployId && !x.rewound && !x.undone);
    if (!entry || !entry.head) throw new HttpError(404, 'Ce point de déploiement n’est plus disponible.');
    if (!task.published?.commit) throw new HttpError(409, 'Le travail de cette tâche n’est plus en production : redéployez-la d’abord.');
    const cwd = task.direct?.cwd, branch = task.direct?.branch;
    if (!cwd || !branch || !fs.existsSync(cwd) || !workspaces.git) throw new HttpError(409, 'Le dossier de travail de la tâche est introuvable : rien n’a été modifié.');
    const wt = (...args) => workspaces.git(['-C', cwd, ...args]).then(out => String(out).trim());
    if (await wt('rev-parse', '--abbrev-ref', 'HEAD').catch(() => '') !== branch) throw new HttpError(409, `Le dossier de travail n’est pas sur la branche ${branch} : rien n’a été modifié.`);
    const index = task.runs.findIndex(r => r.id === entry.runId);
    const later = task.runs.slice(index + 1).filter(r => !r.rewound), laterDeploys = task.deploys.filter(x => x.at > entry.at && !x.rewound);
    if (!later.length && !laterDeploys.length) throw new HttpError(409, 'Rien n’a changé depuis ce déploiement.');
    const label = frDate(entry.at);
    const done = await inQueue(task, async () => {
      const r = await prodRepo(task, { what: 'rien n’a été modifié', keepOpen: '' });
      if (!r) throw new HttpError(409, 'La copie locale du dépôt n’est pas prête : rien n’a été modifié.');
      await r.check(); await r.syncOrigin();
      const after = [];
      for (const m of await activeMerges(task, r)) if (!(await r.git('merge-base', '--is-ancestor', m, entry.commit).then(() => true, () => false))) after.push(m);
      const commit = after.length ? await revertIn(r, task, after, `Retour de ${task.code} au déploiement du ${label} · ${task.title}`, 'rien n’a été modifié') : '';
      // Sauvegarde de l'état abandonné (commits et modifications non committées), puis retour de la branche au commit déployé.
      const head = await wt('rev-parse', 'HEAD'), dirty = await wt('stash', 'create').catch(() => '');
      const backup = `refs/cockpit/retours/${task.code}-${Date.now()}`;
      await wt('update-ref', backup, dirty || head);
      await wt('reset', '-q', '--hard', entry.head);
      log(`Tâche ${task.code} ramenée au déploiement du ${label}${commit ? ` (${r.prod} · ${commit.slice(0, 7)})` : ''}`);
      return { commit, merges: after, backup, from: head };
    });
    for (const run of later) run.rewound = entry.id;
    for (const x of laterDeploys) x.rewound = true;
    if (done.commit) { Object.assign(entry, { commit: done.commit, status: 'sent' }); delete entry.message; delete entry.deployedAt; for (const k of ['deployCheck', 'deployment', 'deployedAt', 'deployError']) delete task[k]; }
    task.published = { ...task.published, at: now(), commit: entry.commit };
    task.revertedMerges = [...(task.revertedMerges || []), ...done.merges];
    (task.rewinds ||= []).push({ at: now(), deployId: entry.id, afterRunId: later.at(-1)?.id || entry.runId, backup: done.backup, from: done.from, reverted: done.merges, commit: done.commit });
    // L'agent ne doit pas se souvenir des échanges annulés : nouvelle session, prévenue du retour.
    const d = task.direct; delete d.sessionId; delete d.planPending;
    d.rewind = { reason: `retour au déploiement du ${label}`, result: task.runs[index]?.result || '' };
    if (['done', 'deployed'].includes(task.status)) { task.status = 'review'; delete task.acceptedAt; task.movedAt = now(); }
    task.updatedAt = now(); save(); return task;
  }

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
    run.summary = await engine.summary({ cwd: d.cwd, baseSha: d.baseSha }).catch(() => null);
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
  async function runCheck(task, run, s, { deploy: autoDeploy = true } = {}) {
    const cwd = task.direct?.cwd;
    if (!checker.has(cwd)) { event(run, 'check', 'Pas de scripts/check.sh dans ce dépôt : aucun contrôle automatique (« Préparer le repo » l’ajoutera)'); save(); return null; }
    const sum = run.summary || await engines[run.engine]?.summary({ cwd, baseSha: task.direct.baseSha }).catch(() => null);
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
  // ----- CO-129 · Boutons manuels : ils ne consomment des jetons que sur votre clic -----------------------------------------
  // Tâches livrées par une PR (jamais fusionnée par Cockpit) au lieu d'un déploiement.
  const PR_KINDS = new Set(['kit', 'retro']);
  // Session Claude Code neuve et jetable (Sonnet), rattachée à la tâche pour l'affichage et le compteur, sans toucher à sa session,
  // à sa colonne ni à son check. mode « plan » : lecture seule ; « work » : peut lancer l'application (Verify).
  function auxRun(task, project, { kind, label, prompt, mode = 'plan', cwd, capture = false }) {
    const engine = engines.claude;
    if (!engine.enabled) throw new HttpError(403, 'Claude Code direct est désactivé sur ce PC (COCKPIT_DIRECT=0).');
    if (openRun(task) || launching.has(task.id) || task.checking) throw new HttpError(409, 'Une exécution ou un check est déjà en cours sur cette tâche.');
    const s = harness.directSettings(project.direct);
    const run = { id: id(), engine: 'claude', aux: kind, kind, mode, agent: { name: label }, sessionId: id(), fresh: true, model: 'sonnet', status: 'pending', createdAt: now(), events: [], prompt: text(prompt, 60000) };
    event(run, 'requested', label + ' · nouvelle session Claude Code (Sonnet)');
    task.runs.push(run);
    if (task.runs.length > 30) task.runs.splice(0, task.runs.length - 30);
    task.updatedAt = now(); save();
    const job = (async () => {
      const visualDir = capture ? fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-visual-')) : '';
      const env = visualDir ? { COCKPIT_VISUAL_DIR: visualDir, COCKPIT_VISUAL_CHECK: claude.VISUAL_CHECK, ...(process.env.COCKPIT_CHROMIUM ? { COCKPIT_CHROMIUM: process.env.COCKPIT_CHROMIUM } : {}) } : {};
      const args = engine.buildArgs({ mode, sessionId: run.sessionId, fresh: true, settings: s, model: 'sonnet', flags: await engine.flags() });
      run.tracking = 'live';
      const result = await engine.run({ runId: run.id, args, cwd, detach: false, prompt: run.prompt, env, onEvent: (ev, collector) => {
        if (ev.kind === 'init') { run.status = 'started'; run.startedAt = now(); event(run, 'started', label + ' a démarré'); save(); }
        else if (ev.kind === 'interaction') {
          // Personne n'attend devant l'écran : pas de question ; une autorisation passe, sauf sur un projet sensible.
          const allow = !s.sensitive && ev.request?.subtype === 'can_use_tool' && !['AskUserQuestion', 'ExitPlanMode'].includes(ev.request.tool_name);
          engine.respond(run.id, ev.requestId, allow ? { behavior: 'allow', updatedInput: ev.request.input || {} } : { behavior: 'deny', message: 'Personne ne peut répondre pendant cette exécution : continue au mieux sans, et signale-le.' });
        }
        else if (ev.kind === 'tool') { event(run, 'tool', ev.text); saveSoon(); }
        else if (ev.kind === 'text') { run.liveText = harness.redact(collector.state.text).slice(0, REPLY_MAX); saveSoon(); }
      } });
      if (visualDir) attachCaptures(task, run, visualDir);
      run.metrics = result.collector.metrics({}); run.durationMs = result.durationMs;
      const out = result.collector.outcome({ code: result.code, stderr: result.stderr });
      delete run.liveText; delete run.tracking; run.endedAt = now(); run.startedAt ||= run.endedAt;
      if (closing || run.stopRequested) { Object.assign(run, { status: 'interrupted', error: closing ? 'Cockpit s’est arrêté pendant l’exécution.' : 'Arrêtée à votre demande.' }); save(); return null; }
      if (result.spawnError || !out.ok) { Object.assign(run, { status: 'failed', error: harness.redact(text(result.spawnError || out.error, 2000)) }); event(run, 'failed', 'Échec'); save(); return null; }
      const reply = harness.redact(out.text || result.collector.state.plan || '');
      Object.assign(run, { status: 'succeeded', outcome: 'result', result: text(reply, REPLY_MAX) }); task.updatedAt = now(); save();
      return reply;
    })().catch(error => { Object.assign(run, { status: 'failed', error: 'Erreur interne de Cockpit : ' + text(error.message, 300), endedAt: now() }); delete run.tracking; save(); return null; })
      .finally(() => setImmediate(() => drainQueue(project.id)));
    return { run, job };
  }
  function workingDir(task) {
    const d = task.direct;
    if (!d?.cwd || !fs.existsSync(d.cwd)) throw new HttpError(409, 'Cette tâche n’a pas encore de dossier de travail : lancez-la d’abord.');
    return d.cwd;
  }
  const changes = async (task, ...args) => String(await workspaces.git(['-C', task.direct.cwd, 'diff', ...args, task.direct.baseSha || 'HEAD']).catch(() => ''));
  // « Review » : relecteur neuf (n'a pas vu le travail), en lecture seule, selon le REVIEW.md du dépôt. Il ne corrige jamais :
  // s'il relève un problème important, l'agent de la tâche reçoit la liste et corrige (une seule ronde).
  async function reviewTask(tid) {
    const task = findTask(tid), project = findProject(task.projectId), cwd = workingDir(task);
    const [stat, diff] = await Promise.all([changes(task, '--stat'), changes(task)]);
    if (!diff.trim()) throw new HttpError(409, 'Aucune modification à relire dans cette tâche.');
    let rules = ''; try { rules = fs.readFileSync(path.join(cwd, 'REVIEW.md'), 'utf8'); } catch { /* critères par défaut */ }
    const { run, job } = auxRun(task, project, { kind: 'review', label: 'Relecteur', prompt: kit.reviewPrompt({ stat, diff, rules }), mode: 'plan', cwd });
    job.then(reply => {
      if (reply == null) return;
      const r = kit.parseReview(reply);
      run.review = { ok: r.ok, findings: r.findings.length, important: r.important.length };
      if (r.ok) { event(run, 'review', `Relecture : aucun problème important${r.findings.length ? ' (' + r.findings.length + ' remarque' + (r.findings.length > 1 ? 's' : '') + ' mineure' + (r.findings.length > 1 ? 's' : '') + ')' : ''}`); return save(); }
      event(run, 'review', `Relecture : ${r.important.length} problème${r.important.length > 1 ? 's' : ''} important${r.important.length > 1 ? 's' : ''} · l’agent de la tâche corrige`); save();
      return launch(task.id, { launchKey: 'review-' + run.id, kind: 'reprise', note: kit.fixFromReview(r.findings) })
        .catch(error => { event(run, 'review', 'Correction non lancée : ' + text(error.message, 300)); save(); });
    });
    return task;
  }
  // « Verify » : le skill verify du dépôt, dans le dossier de la tâche ; texte par défaut, captures jointes si demandées.
  async function verifyTask(tid, body = {}) {
    const task = findTask(tid), project = findProject(task.projectId), cwd = workingDir(task);
    if (!fs.existsSync(path.join(cwd, '.claude', 'skills', 'verify', 'SKILL.md'))) throw new HttpError(409, 'Ce dépôt n’a pas de skill verify : « Préparer le repo » l’ajoute.');
    const before = await engines.claude.gitState(cwd), stat = await changes(task, '--stat'), capture = body.capture === true;
    const { run, job } = auxRun(task, project, { kind: 'verify', label: 'Vérification', prompt: kit.verifyPrompt({ stat, capture }), mode: 'work', cwd, capture });
    job.then(async reply => {
      if (reply == null) return;
      const v = kit.verifyVerdict(reply), after = await engines.claude.gitState(cwd);
      run.verified = v;
      event(run, 'verify', v === 'OUI' ? 'Vérifié : le changement marche' : v === 'NON' ? 'Vérification : le changement ne marche pas' : 'Vérification sans conclusion nette');
      // Un fichier modifié pendant la vérification n'a pas été contrôlé : la publication attend un nouveau check.
      if (before && after && (before.head !== after.head || before.status !== after.status)) { task.checkStale = true; event(run, 'verify', 'La vérification a modifié le dossier de la tâche : relancez le check avant de publier'); }
      save();
    });
    return task;
  }
  // « Découper » : un brouillon devient une proposition de sous-tâches ; rien n'est créé ni lancé avant votre validation.
  async function splitTask(tid) {
    const task = findTask(tid), project = findProject(task.projectId);
    if (task.status !== 'todo' || task.runs.some(r => !r.aux)) throw new HttpError(409, 'Seul un brouillon jamais lancé peut être découpé.');
    if (!task.title || !task.instructions) throw new HttpError(400, 'Écrivez d’abord le titre et les consignes de la tâche.');
    const repo = await engines.claude.repository(project).catch(error => { throw asHttp(error); });
    const { run, job } = auxRun(task, project, { kind: 'split', label: 'Découpage', prompt: kit.splitPrompt(task), mode: 'plan', cwd: repo });
    job.then(reply => {
      if (reply == null) return;
      const items = kit.parseSplit(reply);
      task.split = { at: now(), runId: run.id, items };
      event(run, 'split', items.length ? items.length + ' sous-tâches proposées · à valider' : 'Aucune proposition exploitable'); task.updatedAt = now(); save();
    });
    return task;
  }
  function acceptSplit(tid, body = {}) {
    const task = findTask(tid);
    if (!task.split) throw new HttpError(409, 'Aucune proposition de découpage en attente.');
    const items = (Array.isArray(body.items) ? body.items : []).map(x => ({ title: text(x?.title, 200), instructions: text(x?.instructions, 8000) })).filter(x => x.title).slice(0, 8);
    if (!items.length) throw new HttpError(400, 'Choisissez au moins une sous-tâche.');
    const created = items.map(x => createTask({ projectId: task.projectId, title: x.title, instructions: x.instructions || x.title, status: 'todo', ...(task.model ? { model: task.model } : {}) }));
    delete task.split;
    Object.assign(task, { status: 'done', splitInto: created.map(t => t.code), movedAt: now(), updatedAt: now() });
    save(); return { task, created };
  }
  function dismissSplit(tid) { const task = findTask(tid); delete task.split; task.updatedAt = now(); save(); return task; }
  // « Préparer le repo » et « Rétro » : une tâche visible du projet, livrée par une PR que vous fusionnez vous-même sur GitHub.
  async function prTask(project, kind, title, instructions) {
    if (!githubRepo(project.context?.repository || '')) throw new HttpError(409, 'Ce projet n’a pas de dépôt GitHub.');
    if (store.tasks.some(t => t.projectId === project.id && t.kind === kind && t.status !== 'done')) throw new HttpError(409, 'Une tâche « ' + title + ' » est déjà ouverte dans ce projet.');
    const task = createTask({ projectId: project.id, title, instructions });
    task.kind = kind; save();
    await launch(task.id, { launchKey: kind + '-' + task.id, kind: 'initial' });
    return findTask(task.id);
  }
  const prepareRepo = pid => prTask(findProject(pid), 'kit', 'Préparer le repo (check, verify, REVIEW.md, CLAUDE.md)', kit.KIT);
  async function retro(pid) {
    const project = findProject(pid), gh = githubRepo(project.context?.repository || ''), dir = project.workspace?.status === 'ready' ? project.workspace.path : '';
    const prod = deploy.settingsOf(project).branch || 'main';
    const g = (...a) => dir ? workspaces.git(['-C', dir, ...a]).then(String, () => '') : Promise.resolve('');
    const prs = gh ? await github.mergedPrs({ owner: gh.owner, name: gh.name, limit: 20 }).catch(() => []) : [];
    const merges = (await g('log', '--merges', '-n', '20', '--format=%h %ad %s', '--date=short', prod)).trim();
    const fixes = (await g('log', '-n', '20', '--regexp-ignore-case', '--grep=fix', '--grep=corrig', '--grep=annul', '--grep=retour', '--grep=revert', '--format=%h %ad %s', '--date=short', prod)).trim();
    const failures = store.tasks.filter(t => t.projectId === pid).flatMap(t => (t.checks || []).filter(c => !c.ok).map(c => `- ${t.code} « ${text(t.title, 80)} » : ${c.lines.slice(-4).join(' / ')}`)).slice(-30);
    const reviews = store.tasks.filter(t => t.projectId === pid).flatMap(t => archive.full(t).runs.filter(r => r.aux === 'review' && r.result).flatMap(r => kit.parseReview(r.result).important.map(l => `- ${t.code} ${l.replace(/^[-*]\s*/, '')}`))).slice(-30);
    const digest = [prs.length ? '## PR fusionnées\n' + prs.map(p => `- #${p.number} ${p.title} (${(p.files || []).slice(0, 8).map(f => f.path).join(', ')})`).join('\n') : '',
      merges ? '## Fusions de tâches dans ' + prod + '\n' + merges : '', fixes ? '## Corrections, annulations et retours\n' + fixes : '',
      failures.length ? '## Checks rouges des tâches Cockpit\n' + failures.join('\n') : '', reviews.length ? '## Problèmes relevés en relecture\n' + reviews.join('\n') : ''].filter(Boolean).join('\n\n');
    if (!digest) throw new HttpError(409, 'Rien à analyser : aucune PR ni fusion trouvée dans ce dépôt.');
    return prTask(project, 'retro', 'Rétro : transformer les bugs récurrents en tests, règles de lint ou REVIEW.md', kit.RETRO(digest));
  }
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

  // ----- Déploiement : service dédié (CT 113), nouveau projet --------------------------------------
  // Cockpit enregistre le projet auprès du service (PUT), déclenche un déploiement manuel à la demande et affiche l'état.
  // Le service clone lui-même depuis GitHub et sonde la branche de production quand le déploiement automatique est actif.
  // Jeton : uniquement dans la configuration du serveur Cockpit ; rien d'identifiant ne passe par l'interface ni par project.deployState.
  const ACTIVE = ['pending', 'running'];
  const sha = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
  const deployState = project => project.deployState ||= {};
  const deployActive = project => ACTIVE.includes(project.deployState?.last?.status);
  const asDeployHttp = error => error instanceof DeployerError ? new HttpError(DEPLOY_HTTP[error.code] || 502, error.message) : error;
  let ticks = 0;

  // Identifiant du projet dans le service ([a-z0-9-], 40 caractères) : tiré du nom, figé à la première réussite, jamais réutilisé
  // pour un autre dépôt (un projet inconnu de ce nom est créé, un projet du même dépôt est repris, un autre dépôt fait passer au nom suivant).
  async function claimSlug(project) {
    const state = deployState(project);
    if (state.slugClaimed && state.slug) return state.slug;
    const repo = githubRepo(project.context?.repository).web;
    const taken = new Set(store.projects.filter(p => p !== project).map(p => p.deployState?.slug).filter(Boolean));
    const base = slug(project.name);
    for (let n = 1; n <= 6; n++) {
      const candidate = n === 1 ? base : base.slice(0, 38) + '-' + n;
      if (taken.has(candidate)) continue;
      const existing = await deployer.getProject(candidate);
      if (!existing || deploy.sameRepoName(existing.repo, repo)) { state.slug = candidate; state.slugClaimed = true; return candidate; }
    }
    throw new DeployerError('conflict', 'Aucun identifiant libre pour ce projet dans le service de déploiement (plusieurs projets portent un nom proche).');
  }
  // Enregistre (ou met à jour) le projet auprès du service. Ne lève jamais pour une panne du service : le résultat est dans deployState.registered.
  async function registerNow(project, { force = false } = {}) {
    const d = deploy.settingsOf(project), state = deployState(project);
    if (project.archived) return state.registered;
    if (!d.url && !d.type && !state.slug) { if (!Object.keys(state).length) delete project.deployState; return null; } // projet sans déploiement : rien à faire
    if (!d.type && deployer.configured && githubRepo(project.context?.repository)) await adoptRemoteRecipe(project);
    const lacking = deploy.missing(project);
    if (lacking.length) {
      state.registered = { status: 'pending', at: now(), error: 'À compléter : ' + lacking.join(', ') + '.' }; save();
      ensureSetup(project).catch(error => log('Mise en ligne automatique : ' + error.message));
      return state.registered;
    }
    if (!deployer.configured) { state.registered = { status: 'failed', retry: false, at: now(), error: deployer.reason }; save(); return state.registered; }
    const body = deploy.payload(project), hash = sha(JSON.stringify(body));
    if (!force && state.registered?.status === 'ok' && state.registered.hash === hash) return state.registered;
    try {
      const result = await deployer.putProject(await claimSlug(project), body);
      state.registered = { status: 'ok', hash, at: now(), error: '' };
      if (d.publicDomain) state.subdomain = { name: d.publicDomain, status: result.subdomainStatus || state.subdomain?.status || '', detail: '' };
      else delete state.subdomain;
    } catch (error) {
      if (!(error instanceof DeployerError)) throw error;
      state.registered = { status: 'failed', retry: ['unreachable', 'timeout'].includes(error.code), at: now(), error: text(error.message, 400) };
    }
    save(); return state.registered;
  }
  // Mise en ligne automatique : l'utilisateur ne renseigne que l'URL. S'il ne manque que la recette, Cockpit crée (une fois par URL)
  // une tâche Claude qui la prépare et la teste ; son résultat est clos automatiquement, ce qui publie la recette sur la branche de
  // production, l'enregistre, valide le nom public demandé (celui de l'URL) et lance le premier déploiement (voir publishNow).
  const SETUP_NEED = /^la recette de déploiement/;
  function setupWanted(project) {
    const d = deploy.settingsOf(project), lacking = deploy.missing(project);
    return process.env.COCKPIT_APPLICATIONS === '1' && directEnabled && engines.claude.enabled && !project.archived && !!d.url && d.auto
      && project.workspace?.status === 'ready' && lacking.length === 1 && SETUP_NEED.test(lacking[0]);
  }
  function setupInstructions(project) {
    const d = deploy.settingsOf(project), host = new URL(d.url).hostname, slugName = deployState(project).slug || '';
    return [
      `L’utilisateur a renseigné l’URL ${d.url} pour ce projet et demande sa mise en ligne de bout en bout, sans intervention manuelle. Le projet n’a pas encore de recette de déploiement : prépare-la et teste-la.`,
      '',
      '1. Lis /home/openclaw/services/cockpit/docs/APPLICATIONS.md et inspire-toi d’une recette existante (deploy/application.json, compose.yaml) si besoin.',
      '2. Ajoute au dépôt ce qu’il faut pour construire et lancer l’application en production avec Docker : Dockerfile (si nécessaire), compose.yaml (port publié sur 192.168.1.236, restart, limite mémoire et journaux, volumes nommés pour toutes les données persistantes : base, fichiers envoyés…), .dockerignore.',
      `3. Écris deploy/application.json : {"compose": "compose.yaml", "healthUrl": "http://192.168.1.236:<port>/", "expect": "<texte présent sur la page>", "upstream": "http://192.168.1.236:<port>"}. Choisis un port libre (vérifie avec ss -ltn et docker ps) et utilise-le partout.${slugName ? ` Identifiant Deployer du projet : ${slugName}.` : ''}`,
      '4. Secrets (clé de session, PAYLOAD_SECRET, etc.) : jamais dans le dépôt. Génère-les au premier démarrage dans un volume (script d’entrée qui crée le fichier s’il manque) ou lis-les depuis un fichier hors dépôt ; documente le choix dans le README.',
      '5. Teste réellement : construis l’image et démarre-la avec un nom de projet Compose temporaire contenant le code de cette tâche, sur un port libre ; vérifie la page d’accueil (et l’administration s’il y en a une) avec curl, puis arrête et supprime ces ressources temporaires (conteneurs, volumes de test).',
      '6. Commite le tout dans la branche de cette tâche. Ne pousse pas, ne lance ni Deployer ni applicationctl, ne touche pas aux conteneurs en ligne : dès ton résultat, Cockpit publie la branche, enregistre la recette, publie ' + host + ' et lance le déploiement.',
      '',
      'Si l’application ne peut pas être hébergée ainsi (information ou accès manquant), explique précisément ce qui bloque.',
    ].join('\n');
  }
  const setupStarting = new Set();
  async function ensureSetup(project) {
    if (!setupWanted(project) || setupStarting.has(project.id)) return;
    const state = deployState(project), url = deploy.settingsOf(project).url;
    let task = state.setup?.url === url ? store.tasks.find(t => t.id === state.setup.taskId) : null;
    if (state.setup?.url === url && !task) return; // tâche supprimée par l'utilisateur : on ne la recrée pas pour la même URL
    if (task && (task.runs.length || openRun(task))) return; // déjà lancée : la suite (échec, question) reste entre les mains de l'utilisateur
    setupStarting.add(project.id);
    try {
      if (!task) {
        task = createTask({ projectId: project.id, title: 'Mise en ligne automatique de ' + new URL(url).hostname, instructions: setupInstructions(project),
          expected: 'Recette Docker testée et commitée dans la branche de la tâche (deploy/application.json, compose.yaml…).', engine: 'claude', priority: 2 });
        task.setup = true; state.setup = { url, taskId: task.id, at: now() }; save();
        log('Mise en ligne automatique : tâche ' + task.code + ' créée pour ' + url);
      }
      await launchDirect(task, project, 'claude', { launchKey: 'setup-' + task.id, kind: 'initial', note: '' });
      delete state.setup.error; save();
    } catch (error) { state.setup.error = text(error.message, 300); save(); } // nouvelle tentative au prochain passage (ex. trop d'exécutions en cours)
    finally { setupStarting.delete(project.id); }
  }
  // Résultat de la tâche de mise en ligne : clos automatiquement (publication de la branche, puis enregistrement et déploiement).
  // Ce que l'interface affiche à la place de « Pour déployer, renseignez… » pendant la préparation automatique.
  function setupNote(project) {
    const s = project.deployState?.setup, task = s && store.tasks.find(t => t.id === s.taskId);
    if (!task || deploy.settingsOf(project).type || s.url !== deploy.settingsOf(project).url) return '';
    return `Mise en ligne automatique en préparation par Claude : tâche ${task.code}.` + (s.error ? ' Lancement en attente : ' + s.error : '');
  }
  async function closeSetup(task) {
    if (!task.setup || task.status !== 'review' || !task.direct?.cwd || !workspaces.git) return;
    // Sans recette commitée, rien n'est clos : l'explication de Claude reste à lire (« À valider »).
    if (!(await workspaces.git(['-C', task.direct.cwd, 'cat-file', '-e', 'HEAD:deploy/application.json']).then(() => true, () => false))) return;
    await accept(task.id).catch(error => { task.deployError = { at: now(), message: 'Clôture automatique impossible : ' + text(error.message, 300) }; save(); });
  }
  // Après publication d'une recette sur un projet en mode automatique : nom public de l'URL validé (c'est celui que l'utilisateur
  // a saisi) puis premier déploiement. Les échecs restent visibles sur le projet.
  async function goLive(project) {
    const d = deploy.settingsOf(project), state = deployState(project);
    if (d.publicDomain) {
      const sub = await deployer.getSubdomain(state.slug);
      if (sub && sub.name === d.publicDomain && sub.name === new URL(d.url).hostname && sub.status === 'awaiting_validation') {
        await deployer.approveSubdomain(state.slug); log('Nom public validé (URL saisie par l’utilisateur) : ' + d.publicDomain);
      }
    }
    if (!deployActive(project)) await deployNow(project.id);
  }
  // Le type n'est plus demandé : si le service connaît déjà ce projet (même dépôt), sa recette est reprise. Une panne du service laisse le projet « à compléter ».
  async function adoptRemoteRecipe(project) {
    try {
      const remote = await deployer.getProject(await claimSlug(project));
      if (!remote || !deploy.sameRepoName(remote.repo, githubRepo(project.context.repository).web)) return;
      const adopted = deploy.adoptRecipe(project.deployment, remote.recipe);
      if (adopted) { project.deployment = adopted; log('Recette de déploiement reprise du service : ' + project.key + ' (' + adopted.type + ')'); save(); }
    } catch (error) { if (!(error instanceof DeployerError) && !(error instanceof deploy.InputError)) throw error; }
  }
  // Une seule inscription à la fois par projet (créer puis modifier vite ne produit pas deux PUT concurrents).
  const registrations = new Map();
  function queueRegistration(project, options) {
    const next = (registrations.get(project.id) || Promise.resolve()).catch(() => {}).then(() => registerNow(project, options));
    registrations.set(project.id, next);
    next.catch(() => {}).finally(() => { if (registrations.get(project.id) === next) registrations.delete(project.id); });
    return next;
  }
  // Tâches publiées et pas encore closes : « Déployé » quand un déploiement réussi contient leur dernière version envoyée ; sinon l'erreur reste visible.
  // Un même déploiement n'est examiné qu'une fois par tâche.
  async function syncDeployed(project, last) {
    if (!['succeeded', 'failed', 'rolled_back'].includes(last.status) || !last.commit) return;
    const dir = project.workspace?.status === 'ready' ? project.workspace.path : '';
    const contains = async commit => commit === last.commit || (!!dir && !!workspaces.git && await workspaces.git(['-C', dir, 'merge-base', '--is-ancestor', commit, last.commit]).then(() => true, () => false));
    let changed = false;
    // Une tâche encore ouverte mais déjà déployée (« Déployer » sans clore) garde sa colonne : seul son déploiement est noté.
    for (const task of store.tasks.filter(t => t.projectId === project.id && t.status !== 'done' && t.published?.commit && t.deployCheck !== last.id)) {
      if (!(await contains(task.published.commit))) continue;
      task.deployCheck = last.id; changed = true;
      // Un envoi marqué en échec (déploiement revenu en arrière) passe à « déployé » dès qu'un déploiement réussi plus tard le contient.
      for (const x of task.deploys || []) if ((x.status === 'sent' || (x.status === 'failed' && last.status === 'succeeded')) && !x.rewound && !x.undone && await contains(x.commit)) {
        if (last.status === 'succeeded') { Object.assign(x, { status: 'deployed', deployedAt: last.finishedAt || now() }); delete x.message; }
        else Object.assign(x, { status: 'failed', message: text(last.message || 'Le déploiement a échoué.', 300) });
      }
      // Colonne « Déployé » seulement si ce qui est en ligne est la dernière version de la conversation, et qu'aucun agent n'y travaille.
      const entries = (task.deploys || []).filter(x => !x.rewound && !x.undone), latest = entries.at(-1), runs = task.runs.filter(r => !r.rewound);
      const current = !latest || (latest.status === 'deployed' && (!runs.length || runs.at(-1).id === latest.runId));
      if (last.status === 'succeeded') {
        Object.assign(task, { deployedAt: last.finishedAt || now(), deployment: { id: last.id, commit: last.commit } }); delete task.deployError;
        if (current && !openRun(task) && !['deployed', 'doing'].includes(task.status)) Object.assign(task, { status: 'deployed', movedAt: now() });
      }
      else task.deployError = { id: last.id, at: last.finishedAt || now(), message: text(last.message || (last.status === 'rolled_back' ? 'Déploiement annulé : retour à la version précédente.' : 'Le déploiement a échoué.'), 300) };
    }
    if (changed) save();
  }
  // Relit l'état côté service (dernier déploiement, journal court, nom public). Une panne du service est notée sans effacer l'état connu.
  async function refreshDeploy(project) {
    const state = deployState(project);
    if (!state.slug || state.registered?.status !== 'ok') return project;
    try {
      const remote = await deployer.getProject(state.slug);
      if (!remote) state.registered = { status: 'failed', retry: false, at: now(), error: 'Le service de déploiement ne connaît plus ce projet : utilisez « Réenregistrer ».' };
      else {
        if (remote.latest) { state.last = remote.latest; await syncDeployed(project, remote.latest); }
        if (deploy.settingsOf(project).publicDomain) {
          const sub = await deployer.getSubdomain(state.slug);
          if (sub) { state.subdomain = { name: sub.name, status: sub.status, detail: sub.detail }; adoptUpstream(project, sub); }
        }
        state.error = '';
      }
    } catch (error) { if (!(error instanceof DeployerError)) throw error; state.error = text(error.message, 300); }
    state.checkedAt = now(); save(); return project;
  }
  // Adresse interne du nom public : celle que le service publie réellement fait foi. Une valeur périmée côté Cockpit
  // (ex. ancien port d'une recette) serait renvoyée au prochain enregistrement et pointerait le nom vers une autre application.
  function adoptUpstream(project, sub) {
    const d = deploy.settingsOf(project), state = deployState(project);
    if (sub.status !== 'published' || sub.name !== d.publicDomain || !/^http:\/\/[\w.-]+:\d{2,5}$/.test(sub.upstream || '') || sub.upstream === d.publicUpstream) return;
    log(`${project.name} : adresse interne du nom public réalignée sur le service (${d.publicUpstream || 'vide'} → ${sub.upstream})`);
    project.deployment = deploy.cleanSettings({ publicUpstream: sub.upstream }, project.deployment);
    if (state.registered?.status === 'ok') state.registered.hash = sha(JSON.stringify(deploy.payload(project)));
  }
  async function unpushedWarning(project) {
    const dir = project.workspace?.status === 'ready' ? project.workspace.path : '', branch = deploy.settingsOf(project).branch;
    if (!dir || !workspaces.git) return '';
    try {
      const count = Number((await workspaces.git(['-C', dir, 'rev-list', '--count', `origin/${branch}..${branch}`])).trim());
      return count > 0 ? `${count} commit${count > 1 ? 's' : ''} de la copie locale ${count > 1 ? 'ne sont' : 'n’est'} pas encore sur GitHub (branche ${branch}) : le service déploie la version de GitHub.` : '';
    } catch { return ''; }
  }
  // Bouton « Déployer » : déploiement manuel (aussi quand le déploiement automatique est actif).
  async function deployNow(pid, body = {}) {
    const project = findProject(pid), d = deploy.settingsOf(project), state = deployState(project);
    const lacking = deploy.missingText(project);
    if (lacking) throw new HttpError(409, lacking);
    if (!deployer.configured) throw new HttpError(503, deployer.reason);
    if (deployActive(project)) throw new HttpError(409, 'Un déploiement est déjà en cours pour ce projet.');
    await restartGuard(project, body);
    const registered = await queueRegistration(project);
    if (registered?.status !== 'ok') throw new HttpError(registered?.status === 'pending' ? 409 : 502, registered?.error || 'Le projet n’est pas enregistré auprès du service de déploiement.');
    const warning = await unpushedWarning(project);
    try {
      const started = await deployer.deploy(state.slug);
      state.last = { id: started.deploymentId, status: started.status, trigger: 'manual', commit: '', previousCommit: '', createdAt: now(), startedAt: '', finishedAt: '', step: '', message: '', log: [] };
      state.error = ''; save();
    } catch (error) {
      if (error instanceof DeployerError && error.service === 'deploy_in_progress') { await refreshDeploy(project); throw new HttpError(409, 'Un déploiement est déjà en cours pour ce projet.'); }
      throw asDeployHttp(error);
    }
    await refreshDeploy(project);
    log('Déploiement lancé : ' + project.key + ' (' + d.branch + ')');
    return { project, warnings: warning ? [warning] : [] };
  }
  async function reregister(pid) {
    const project = findProject(pid), lacking = deploy.missingText(project);
    if (lacking) throw new HttpError(409, lacking);
    const registered = await queueRegistration(project, { force: true });
    if (registered?.status !== 'ok') throw new HttpError(502, registered?.error || 'Enregistrement impossible.');
    return refreshDeploy(project);
  }
  // Nom public : le service n'agit qu'après l'accord de l'utilisateur sur CE nom. Cette route est la seule à appeler l'approbation.
  async function validatePublic(pid, body) {
    const project = findProject(pid), d = deploy.settingsOf(project), state = deployState(project);
    if (!d.publicDomain) throw new HttpError(409, 'Ce projet n’a pas de nom public à valider.');
    if (text(body.name, 120).toLowerCase() !== d.publicDomain) throw new HttpError(400, 'Le nom confirmé ne correspond pas au nom public du projet : rechargez la page.');
    if (state.registered?.status !== 'ok') throw new HttpError(409, 'Le projet n’est pas encore enregistré auprès du service de déploiement.');
    const sub = await deployer.getSubdomain(state.slug);
    if (!sub || sub.name !== d.publicDomain) throw new HttpError(409, 'Le service de déploiement n’a pas de demande en attente pour ' + d.publicDomain + '. Utilisez « Réenregistrer » puis réessayez.');
    if (sub.status !== 'awaiting_validation') throw new HttpError(409, 'Rien à valider : l’état du nom public est « ' + sub.status + ' ».');
    await deployer.approveSubdomain(state.slug);
    log('Mise en ligne publique validée par l’utilisateur : ' + d.publicDomain);
    await refreshDeploy(project); return project;
  }
  // Tâche déployée depuis peu (« Déployer ») et pas encore vue en ligne : le service est relu à chaque passage (15 s), pas toutes les minutes.
  const awaitingTask = project => store.tasks.some(t => t.projectId === project.id && (t.deploys || []).some(x => x.status === 'sent' && !x.rewound && !x.undone && Date.now() - Date.parse(x.at) < 30 * 60000));
  async function deployTick() {
    ticks++;
    for (const project of store.projects) {
      const state = project.deployState; if (project.archived || !state?.registered) continue;
      if (state.registered.status === 'failed' && state.registered.retry && Date.now() - Date.parse(state.registered.at) > 60000) { await queueRegistration(project).catch(() => {}); continue; }
      if (state.registered.status === 'pending' && !deploy.settingsOf(project).type && ticks % 4 === 1) { await queueRegistration(project).catch(() => {}); continue; } // recette préparée entre-temps dans le service
      if (state.registered.status === 'ok' && (deployActive(project) || awaitingTask(project) || (deploy.settingsOf(project).auto && ticks % 4 === 0))) await refreshDeploy(project).catch(() => {});
    }
  }
  // Ce que l'interface de création doit savoir : service configuré, GitHub utilisable.
  async function deployConfig() {
    const service = deployer.describe();
    if (service.configured) { try { await deployer.health(); service.reachable = true; } catch (error) { service.reachable = !['unreachable', 'timeout'].includes(error.code); if (!service.reachable) service.error = error.message; } }
    return { service, github: await github.status().catch(() => ({ available: false, reason: 'Contrôle de GitHub impossible.' })), publicSuffix: deploy.PUBLIC_SUFFIX() };
  }

  // Projet nouveau : dépôt GitHub créé, copie locale, squelette, premier push, enregistrement. Chaque étape est reprenable.
  function newRepositoryPlan(body, project) {
    const request = body.newRepository;
    if (request === undefined || request === null || request === false) return null;
    if (typeof request !== 'object' || Array.isArray(request)) throw new HttpError(400, 'Nouveau dépôt : réglages invalides.');
    if (githubRepo(project.context?.repository)) throw new HttpError(400, 'Choisissez un dépôt existant OU un nouveau dépôt, pas les deux.');
    const name = text(request.name, 100) || slug(project.name), owner = text(request.owner, 39);
    if (!NAME.test(name) || /\.git$/i.test(name)) throw new HttpError(400, 'Nom de dépôt non valide (lettres, chiffres, « . _ - », 100 caractères au plus).');
    if (owner && !OWNER.test(owner)) throw new HttpError(400, 'Compte GitHub non valide.');
    const folder = workspaces.target('https://github.com/x/' + name);
    if (folder && fs.existsSync(folder)) throw new HttpError(409, 'Le dossier ' + folder + ' existe déjà : rien n’a été créé. Choisissez un autre nom de dépôt.');
    return { name, owner, isPrivate: request.private !== false };
  }
  const bootstrapping = new Set();
  async function runBootstrap(project) {
    const b = project.bootstrap; if (!b || b.status === 'done' || bootstrapping.has(project.id)) return;
    bootstrapping.add(project.id); Object.assign(b, { status: 'running', error: '', at: now() }); save();
    const step = name => { b.step = name; b.at = now(); save(); };
    try {
      if (!githubRepo(project.context?.repository)) {
        step('repo');
        const info = await github.status();
        if (!info.available) throw new Error(info.reason);
        const owner = b.request.owner || info.account;
        if (!owner) throw new Error('Compte GitHub inconnu : indiquez le propriétaire du nouveau dépôt.');
        const created = await github.createRepo({ owner, name: b.request.name, isPrivate: b.request.isPrivate });
        project.context = { ...(project.context || {}), repository: created.web }; b.created = created.web; save();
      }
      const repo = githubRepo(project.context.repository);
      if (project.workspace?.status !== 'ready' || !sameRepo(project.workspace.repo, repo.web)) {
        step('clone');
        const cloned = await workspaces.clone(repo.web);
        project.workspace = { repo: repo.web, path: cloned.path, status: 'ready', reused: cloned.reused, error: '', at: now() }; save();
      }
      step('push');
      await bootstrap.seed({ project, dir: project.workspace.path, branch: deploy.settingsOf(project).branch, git: workspaces.git });
      step('claudemd');
      if (directEnabled) await prepareClaudeMd(project).catch(error => log('CLAUDE.md : ' + error.message));
      step('register');
      await registerNow(project);
      Object.assign(b, { status: 'done', step: '', error: '', at: now() });
    } catch (error) {
      Object.assign(b, { status: 'failed', error: text(error.message, 500), at: now() });
    } finally { bootstrapping.delete(project.id); save(); }
  }
  function retryBootstrap(project) {
    const b = project.bootstrap;
    if (!b) throw new HttpError(409, 'Ce projet n’a pas été créé avec un nouveau dépôt.');
    if (b.status === 'running' || bootstrapping.has(project.id)) throw new HttpError(409, 'La création est déjà en cours.');
    if (b.status === 'done') throw new HttpError(409, 'La création est déjà terminée.');
    runBootstrap(project); return project;
  }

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
    if (!run.aux && task.direct && engines[run.engine].detached?.has(run.id)) {
      delete run.interactions; event(run, 'resumed', 'Cockpit a redémarré : l’exécution continue, son suivi reprend');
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

  // ----- Accès des agents (Claude, Codex, OpenClaw…) -------------------------------------
  // Un agent peut organiser le travail : créer et modifier projets et tâches, archiver un projet.
  // Il ne peut pas lancer une exécution, valider un résultat ni supprimer : ces gestes restent ceux de l'utilisateur.
  const fold = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const TASK_WORDS = { 'a faire': 'todo', 'en cours': 'doing', bloque: 'blocked', bloquee: 'blocked', 'a valider': 'review', termine: 'done', terminee: 'done' };
  const PROJECT_WORDS = { 'a preparer': 'prep', actif: 'active', 'en pause': 'paused', termine: 'done' };
  const PRIORITY_WORDS = { aucune: 0, 'sans priorite': 0, basse: 1, moyenne: 2, haute: 3, urgent: 4, urgente: 4 };
  const word = (value, map, list) => value === undefined ? undefined : list.includes(value) ? value : map[fold(value)] ?? value;
  function agentProject(ref) {
    const key = fold(ref); if (!key) throw new HttpError(400, 'Indiquez le projet (nom, code ou identifiant).');
    const hits = store.projects.filter(p => p.id === ref || fold(p.key) === key || fold(p.name) === key);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new HttpError(400, 'Plusieurs projets correspondent : utilisez le code ou l’identifiant (' + hits.map(p => p.key + ' = ' + p.name).join(', ') + ').');
    throw new HttpError(404, 'Projet introuvable : « ' + text(ref, 80) + ' ». Projets existants : ' + (store.projects.filter(p => !p.archived).map(p => p.key + ' (' + p.name + ')').join(', ') || 'aucun') + '.');
  }
  function agentTask(ref) {
    const key = fold(ref);
    return store.tasks.find(t => t.id === ref || fold(t.code) === key) || (() => { throw new HttpError(404, 'Tâche introuvable : « ' + text(ref, 80) + ' ». Utilisez son code (ex. ' + (store.tasks[0]?.code || 'PR-1') + ').'); })();
  }
  async function agentAssignee(value) {
    if (value === null || value === '' || fold(value) === 'manuelle' || fold(value) === 'aucun') return null;
    const key = fold(typeof value === 'object' ? value.agentId || value.name : value);
    const match = list => list.filter(a => a.agentId && (fold(a.agentId) === key || fold(a.name) === key));
    let list = await agents(), hits = match(list);
    // Agent tout juste créé sur OpenClaw : on relit le catalogue de la passerelle avant de refuser.
    if (!hits.length) { list = await agents({ fresh: true }); hits = match(list); }
    if (hits.length !== 1) throw new HttpError(400, (hits.length ? 'Plusieurs agents s’appellent ainsi' : 'Agent OpenClaw inconnu : « ' + text(key, 60) + ' »') + '. Agents disponibles : ' + list.filter(a => a.agentId).map(a => a.agentId + ' (' + a.name + ')').join(', ') + '.');
    return { connectionId: hits[0].connectionId, agentId: hits[0].agentId, name: hits[0].name };
  }
  const pick = (body, keys) => Object.fromEntries(keys.filter(k => k in body).map(k => [k, body[k]]));
  // Déploiement vu par un agent : lecture seule (url, mode, dernier état). Déployer, activer l'automatique et valider un nom public restent à l'utilisateur.
  function deployView(p) {
    const d = deploy.settingsOf(p), st = p.deployState || {};
    if (!d.url && !d.type && !st.slug) return null;
    return { url: d.url, auto: d.auto, branch: d.branch, type: d.type, registered: st.registered?.status || 'none', last: st.last ? { status: st.last.status, trigger: st.last.trigger, commit: st.last.commit, at: st.last.finishedAt || st.last.createdAt } : null, ...(d.publicDomain ? { publicDomain: d.publicDomain, publicDomainStatus: st.subdomain?.status || '' } : {}) };
  }
  function viewProject(p) {
    const tasks = store.tasks.filter(t => t.projectId === p.id && !t.hidden), count = s => tasks.filter(t => t.status === s).length;
    return { id: p.id, key: p.key, name: p.name, status: p.status, priority: p.priority, due: p.due || '', description: p.description || '', archived: !!p.archived, context: p.context || {},
      agent: p.agent ? p.agent.agentId + ' (' + p.agent.name + ')' : null, engine: p.engine || 'openclaw',
      claudeMd: p.claudeMd ? { status: p.claudeMd.status, chars: p.claudeMd.chars } : null,
      ...(p.agentRequest && !p.agent ? { agentRequest: { status: p.agentRequest.status, agentId: p.agentRequest.agentId, ...(p.agentRequest.error ? { error: p.agentRequest.error } : {}) } } : {}),
      localFolder: p.workspace ? { status: p.workspace.status, path: p.workspace.path, ...(p.workspace.error ? { error: p.workspace.error } : {}) } : null,
      deploy: deployView(p),
      ...(p.bootstrap ? { newRepository: { status: p.bootstrap.status, step: p.bootstrap.step, ...(p.bootstrap.error ? { error: p.bootstrap.error } : {}) } } : {}),
      tasks: { total: tasks.length, todo: count('todo'), doing: count('doing'), blocked: count('blocked'), review: count('review'), done: count('done'), deployed: count('deployed') }, createdBy: p.createdBy || '' };
  }
  function viewTask(t) {
    const run = t.runs.at(-1), p = store.projects.find(x => x.id === t.projectId);
    return { id: t.id, code: t.code, project: p ? p.key + ' · ' + p.name : '', title: t.title, status: t.status, priority: t.priority, due: t.due || '', agent: t.agent ? t.agent.agentId + ' (' + t.agent.name + ')' : 'manuelle', engine: engineOf(t, p),
      instructions: t.instructions, expected: t.expected, criteria: t.criteria, resources: t.resources, links: t.links, question: t.question || '', lastRun: run ? { status: run.status, outcome: run.outcome || '', at: run.endedAt || run.createdAt } : null, scheduledAt: t.schedule?.at || '', createdBy: t.createdBy || '',
      attachments: (t.attachments || []).map(a => ({ id: a.id, name: a.name, type: a.type.split(';')[0], size: a.size, by: a.by || '', download: 'tasks/' + t.code + '/attachments/' + a.id, localPath: files.localPath(t.id, a) })),
      localFolder: p?.workspace?.status === 'ready' ? p.workspace.path : '' };
  }
  // Une colonne « En cours » sans exécution confirmée induirait en erreur pour une tâche confiée à OpenClaw.
  function agentStatusGuard(task, status, assignee) {
    if (status === undefined || status === task.status) return;
    if (status === 'doing' && assignee) throw new HttpError(400, 'Une tâche confiée à un agent OpenClaw passe « En cours » seulement quand l’utilisateur la lance. Laissez-la « À faire ».');
    if (status === 'done' && task.status === 'review' && task.runs.at(-1)?.outcome === 'result') throw new HttpError(403, 'Le résultat de l’agent attend la validation de l’utilisateur : seule l’interface Projets peut le valider.');
  }
  async function agentCall(method, parts, query, body, client) {
    const route = method + ' ' + parts.map((p, i) => i % 2 ? ':ref' : p).join('/');
    const ref = parts[1] ? decodeURIComponent(parts[1]) : '';
    switch (route) {
      case 'GET state': {
        const includeArchived = query.get('archived') === '1';
        const project = query.get('project') ? agentProject(query.get('project')) : null;
        return { projects: store.projects.filter(p => (includeArchived || !p.archived) && (!project || p === project)).map(viewProject),
          tasks: store.tasks.filter(t => !t.hidden && (!project || t.projectId === project.id) && (query.get('status') ? t.status === word(query.get('status'), TASK_WORDS, TASK_STATUS) : true)).map(viewTask) };
      }
      case 'GET agents': return { agents: (await agents()).map(a => ({ agentId: a.agentId, name: a.name, available: a.available, connection: a.connectionName, ...(a.reason ? { reason: a.reason } : {}) })) };
      case 'GET tasks/:ref': return viewTask(agentTask(ref));
      case 'GET tasks/:ref/attachments/:ref': { const task = agentTask(ref); files.find(task, decodeURIComponent(parts[3])); return { file: task, attachment: decodeURIComponent(parts[3]) }; }
      case 'GET workspace': {
        // « Où suis-je ? » : retrouve le projet dont le dossier local contient ce chemin (pour Claude Code).
        const norm = value => path.resolve(String(value || '')).replace(/[\\/]+$/, '').toLowerCase();
        const here = norm(query.get('path'));
        const project = store.projects.filter(p => p.workspace?.path && (here === norm(p.workspace.path) || here.startsWith(norm(p.workspace.path) + path.sep))).sort((a, b) => b.workspace.path.length - a.workspace.path.length)[0];
        if (!project) throw new HttpError(404, 'Aucun projet Cockpit n’a ce dossier. Projets avec un dossier local : ' + (store.projects.filter(p => p.workspace?.path && !p.archived).map(p => p.key + ' → ' + p.workspace.path).join(', ') || 'aucun') + '.');
        return { project: viewProject(project), tasks: store.tasks.filter(t => !t.hidden && t.projectId === project.id && t.status !== 'done').map(viewTask) };
      }
      case 'POST projects': {
        const input = pick(body, ['name', 'description', 'status', 'priority', 'due', 'key', 'context', 'engine']);
        input.context = { ...(input.context && typeof input.context === 'object' ? input.context : {}), ...('repository' in body ? { repository: body.repository } : {}) };
        delete input.context.autoPublish; // autoriser la publication automatique reste un choix de l'utilisateur
        const repo = githubRepo(input.context.repository);
        if (!repo) throw new HttpError(400, 'Un dépôt GitHub est obligatoire pour un projet créé par un agent : context.repository = "https://github.com/<compte>/<dépôt>". Crée d’abord le dépôt s’il n’existe pas.');
        const twin = store.projects.find(p => !p.archived && sameRepo(p.context?.repository, repo.web));
        if (twin) throw new HttpError(409, 'Ce dépôt est déjà celui du projet ' + twin.key + ' (' + twin.name + ').');
        input.status = word(input.status, PROJECT_WORDS, PROJECT_STATUS) ?? 'prep'; if ('priority' in input) input.priority = word(input.priority, PRIORITY_WORDS, []);
        if ('agent' in body) input.agent = await agentAssignee(body.agent);
        // Un agent OpenClaw donné à la création sans moteur précisé garde le comportement d'avant : le projet reste sur OpenClaw.
        if (input.agent && !('engine' in body)) input.engine = 'openclaw';
        const project = createProject(input); project.createdBy = client; save(); return viewProject(project);
      }
      case 'PATCH projects/:ref': {
        const project = agentProject(ref), input = pick(body, ['name', 'description', 'status', 'priority', 'due', 'archived', 'context', 'engine']);
        if ('repository' in body) input.context = { ...(input.context || {}), repository: body.repository };
        if (input.context && typeof input.context === 'object') { input.context = { ...input.context }; delete input.context.autoPublish; }
        if (input.context && 'repository' in input.context && !githubRepo(input.context.repository)) throw new HttpError(400, 'Le dépôt doit rester une adresse GitHub : https://github.com/<compte>/<dépôt>.');
        if ('status' in input) input.status = word(input.status, PROJECT_WORDS, PROJECT_STATUS); if ('priority' in input) input.priority = word(input.priority, PRIORITY_WORDS, []);
        if ('agent' in body) input.agent = await agentAssignee(body.agent);
        const updated = updateProject(project.id, input); updated.updatedBy = client; save(); return viewProject(updated);
      }
      case 'POST projects/:ref/clone': return viewProject(retryWorkspace(agentProject(ref)));
      case 'POST tasks': {
        const project = agentProject(body.project ?? body.projectId);
        if (project.archived) throw new HttpError(409, 'Ce projet est archivé : restaurez-le avant d’y ajouter une tâche.');
        const input = pick(body, ['title', 'instructions', 'expected', 'criteria', 'resources', 'links', 'priority', 'due', 'includeContext', 'engine']);
        if ('priority' in input) input.priority = word(input.priority, PRIORITY_WORDS, []);
        const assignee = 'agent' in body ? await agentAssignee(body.agent) : project.agent || null;
        if (assignee && 'agent' in body && !('engine' in body)) input.engine = 'openclaw'; // agent OpenClaw choisi explicitement pour cette tâche
        const status = word(body.status, TASK_WORDS, TASK_STATUS) ?? 'todo';
        if (!TASK_STATUS.includes(status)) throw new HttpError(400, 'Colonne inconnue : utilisez À faire, Bloqué, À valider ou Terminé.');
        agentStatusGuard({ status: 'todo', runs: [] }, status, assignee);
        const task = createTask({ ...input, projectId: project.id, agent: assignee, status }); task.createdBy = client; save(); return viewTask(task);
      }
      case 'PATCH tasks/:ref': {
        const task = agentTask(ref);
        if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours sur ' + task.code + ' : attendez son résultat avant de modifier la tâche.');
        const input = pick(body, ['title', 'instructions', 'expected', 'criteria', 'resources', 'links', 'priority', 'due', 'includeContext', 'engine']);
        if ('priority' in input) input.priority = word(input.priority, PRIORITY_WORDS, []);
        if ('agent' in body) input.agent = await agentAssignee(body.agent);
        if (input.agent && !('engine' in body) && !task.runs.length) input.engine = 'openclaw';
        if ('status' in body) { input.status = word(body.status, TASK_WORDS, TASK_STATUS); agentStatusGuard(task, input.status, 'agent' in input ? input.agent : task.agent); }
        if (body.project ?? body.projectId) { const project = agentProject(body.project ?? body.projectId); if (project.id !== task.projectId) throw new HttpError(400, 'Déplacer une tâche vers un autre projet n’est pas possible : créez-la dans le bon projet.'); }
        const updated = updateTask(task.id, input); updated.updatedBy = client; save(); return viewTask(updated);
      }
      case 'POST tasks/:ref/attachments': {
        const task = agentTask(ref);
        if (openRun(task)) throw new HttpError(409, 'Une exécution est en cours sur ' + task.code + ' : attendez son résultat avant d’ajouter un fichier.');
        const data = typeof body.data === 'string' && /^[A-Za-z0-9+/=\s_-]+$/.test(body.data) ? Buffer.from(body.data, 'base64') : null;
        if (!data?.length) throw new HttpError(400, 'Envoyez {"name": "capture.png", "data": "<contenu en base64>"}.');
        addAttachment(task.id, body.name, data, client); return viewTask(task);
      }
      default:
        if (/launch|accept|deploy|rollback|rewind|bootstrap|schedule|abandon|check|review|verify|split|kit|retro/.test(route) || method === 'DELETE') throw new HttpError(403, 'Lancer une exécution, valider un résultat, déployer ou supprimer reste réservé à l’utilisateur, dans l’interface Projets.');
        throw new HttpError(404, 'Opération inconnue. Disponibles : GET state, GET agents, GET workspace?path=, GET tasks/<code>, GET tasks/<code>/attachments/<id>, POST projects, PATCH projects/<projet>, POST projects/<projet>/clone, POST tasks, PATCH tasks/<code>, POST tasks/<code>/attachments.');
    }
  }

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
