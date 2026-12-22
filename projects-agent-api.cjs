'use strict';
// Accès des agents (Claude, Codex, OpenClaw…) : lecture et organisation des projets et des tâches.
// Partie de projects.cjs (CO-147), qui lui passe son état et ses fonctions.
const path = require('node:path');
const { githubRepo, sameRepo } = require('./workspace.cjs');
const deploy = require('./project-deploy.cjs');
const { PROJECT_STATUS, TASK_STATUS, text, HttpError } = require('./projects-common.cjs');

module.exports = function createAgentApi({
  files, store, save, openRun, agents, createProject, updateProject, engineOf, retryWorkspace, createTask, updateTask, addAttachment
}) {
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

  return { agentProject, agentTask, agentCall };
};
