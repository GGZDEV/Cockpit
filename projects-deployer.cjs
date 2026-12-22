'use strict';
// Déploiement : enregistrement auprès du service dédié (CT 113), suivi de son état, création d’un nouveau projet.
// Partie de projects.cjs (CO-147), qui lui passe son état et ses fonctions.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { githubRepo, sameRepo } = require('./workspace.cjs');
const deploy = require('./project-deploy.cjs');
const bootstrap = require('./project-bootstrap.cjs');
const { DeployerError, HTTP: DEPLOY_HTTP } = require('./deployer-client.cjs');
const { OWNER, NAME } = require('./github-repos.cjs');
const { now, text, HttpError } = require('./projects-common.cjs');

module.exports = function createDeployer({
  log, workspaces, directEnabled, deployer, github, engines, store, save, findProject, openRun, prepareClaudeMd, createTask, accept, restartGuard,
  launchDirect, slug
}) {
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

  return { sha, deployActive, asDeployHttp, claimSlug, setupNote, closeSetup, goLive, queueRegistration, refreshDeploy, deployNow, reregister, validatePublic, deployTick, deployConfig, newRepositoryPlan, runBootstrap, retryBootstrap };
};
