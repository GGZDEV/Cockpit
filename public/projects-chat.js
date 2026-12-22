// Onglet Projets : vue « conversations » (liste des tâches, nouvelle tâche, tâche ouverte).
// Partie de projects.js (CO-147), qui lui passe son état (st) et ses fonctions.
import { lastRun, openRun, deployFailed, isClosed, isCancelled, parisWhen, CHAT_GROUPS, COLUMNS, G, isGithub, WORKSPACE, TASK_EFFORTS, ENGINE, PROJECT_STATUS, ACCEPT, TASK_PILL, STEP_OF, STEPS, TZ, SCHEDULE_MODE, sideWidth, SIDE_W, SIDE_MIN, SIDE_MAX } from './projects-common.js';
import { esc, icon, safeUrl, read } from './core.js';
import { canClose } from './task-chat.js';

export function projectChatUI({
  render, pendingAsk, assignee, askLabel, st, matches, visibleProjects, usageButton, usagePop, deployOf, docsDate, docsButton, pendingHTML, closeButtons,
  attachmentsHTML, isDirect, projectOf, closeHTML, threadHTML, composerHTML
}) {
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

  return { renderChat, dotKind, metaHTML, chatHTML, claudeModels, projectModel };
}
