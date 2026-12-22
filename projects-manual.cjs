'use strict';
// Boutons manuels (CO-129) : relecture, vérification, découpage, préparation du dépôt et rétrospective.
// Partie de projects.cjs (CO-147), qui lui passe son état et ses fonctions.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { githubRepo } = require('./workspace.cjs');
const claude = require('./claude-direct.cjs');
const harness = require('./direct-harness.cjs');
const deploy = require('./project-deploy.cjs');
const kit = require('./task-kit.cjs');
const { now, id, text, REPLY_MAX, HttpError } = require('./projects-common.cjs');

module.exports = function createManual({
  workspaces, github, engines, isClosing, store, launching, save, saveSoon, findProject, archive, findTask, openRun, event, createTask, launch, asHttp,
  drainQueue, attachCaptures
}) {
  // ----- CO-129 · Boutons manuels : ils ne consomment des jetons que sur votre clic -----------------------------------------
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
      if (isClosing() || run.stopRequested) { Object.assign(run, { status: 'interrupted', error: isClosing() ? 'Cockpit s’est arrêté pendant l’exécution.' : 'Arrêtée à votre demande.' }); save(); return null; }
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

  return { reviewTask, verifyTask, splitTask, acceptSplit, dismissSplit, prepareRepo, retro };
};
