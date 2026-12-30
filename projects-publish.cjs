'use strict';
// Publication d’une tâche : clôture, fusion dans la branche de production, déploiement, annulation et retour en arrière.
// Partie de projects.cjs (CO-147), qui lui passe son état et ses fonctions.
const fs = require('node:fs');
const path = require('node:path');
const { githubRepo, sameRepo } = require('./workspace.cjs');
const claudemd = require('./project-claudemd.cjs');
const deploy = require('./project-deploy.cjs');
const prebuild = require('./prebuild.cjs');
const { EARLY, now, id, text, HttpError, PR_KINDS } = require('./projects-common.cjs');

module.exports = function createPublish({
  log, workspaces, selfRepository, prebuilder, publishWait, engines, store, save, findTask, openRun, checkGuard, claimSlug, goLive,
  queueRegistration
}) {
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
  // La tâche passe en « Déployé » quand un déploiement réussi la contient ; « Clore » la passe ensuite en Terminé, « Retirer de la production » retire son travail.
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

  return { accept, inQueue, restartGuard, deployTask, waitingDeployTick, commitPending, rollbackTask, rewindTask };
};
