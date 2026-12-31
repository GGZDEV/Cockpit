// Onglet Projets : fil d’une tâche (messages, résumé d’exécution, jetons, saisie, clôture).
// Partie de projects.js (CO-147), qui lui passe son état (st) et ses fonctions.
import { esc, safeUrl, icon } from './core.js';
import { fmtTime, timeTag, G, openRun, fmtSize, RUN_KIND, RUN_STATUS, ACCEPT, isClosed, deployFailed, lastRun } from './projects-common.js';
import { richText, chatItems, composerMode, canClose } from './task-chat.js';

export function projectThreadUI({
  projectOf, deployOf, deployActive, st, assignee, loadTask, isDirect, pendingHTML
}) {
  function eventsHTML(run) {
    return `<ol class="pj-events">${run.events.map(e => `<li class="ev-${esc(e.type)}"><time>${fmtTime(e.at)}</time><span>${esc(e.text)}</span></li>`).join('')}</ol>`;
  }
  const initial = name => esc(String(name || '').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || 'A');
  function messageHTML(item, task) {
    const time = timeTag(item.at);
    if (item.type === 'deploy') {
      const p = projectOf(task), url = p ? deployOf(p).url : '', x = item.deploy, online = x.status === 'deployed' && !x.undone;
      const text = x.status === 'sent' && !x.undone && p && deployActive(p) ? item.text.replace('déploiement en attente', 'déploiement en cours' + (p.deployState.last.step ? ' (' + p.deployState.last.step + ')' : '') + '…') : item.text;
      return `<p class="pj-sys pj-sys-deploy is-${esc(x.undone ? 'undone' : x.status)}${item.behind ? ' is-behind' : ''}"><span>${online ? G.launch : ''}${esc(text)}</span>${time}${online && url ? `<a class="pj-chip" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">Ouvrir</a>` : ''}${item.canRewind ? `<button type="button" class="pj-chip" data-pj="rewind-task" data-id="${esc(task.id)}" data-deploy="${esc(item.deploy.id)}" ${openRun(task) ? 'disabled' : ''} title="Revenir à ce déploiement : conversation, code de la tâche et production">Revenir ici</button>` : ''}</p>`;
    }
    if (item.type === 'build-failed') return `<div class="pj-sys pj-sys-conflict pj-sys-build"><span>${esc(item.text)}</span>${time}${item.lines.length ? `<pre>${esc(item.lines.join('\n'))}</pre>` : ''}<button type="button" class="pj-chip" data-pj="fix-build" data-id="${esc(task.id)}" ${openRun(task) || st.launching.has(task.id) ? 'disabled' : ''}>${G.launch} Demander à l’agent de corriger</button></div>`;
    if (item.type === 'check') { const c = item.check; return `<details class="pj-sys pj-sys-check ${c.ok ? 'is-ok' : 'is-bad'}" data-key="check-${esc(item.at)}" ${c.ok ? '' : 'open'}><summary><span>${esc(item.text)}</span>${time}</summary>${c.lines?.length ? `<pre>${esc(c.lines.join('\n'))}</pre>` : ''}</details>`; }
    if (item.type === 'checking' || item.type === 'queued') return `<p class="pj-sys pj-sys-publishing" role="status"><span>${esc(item.text)}</span>${time}${item.type === 'queued' ? `<button type="button" class="pj-chip" data-pj="unqueue" data-id="${esc(task.id)}">Retirer de la file</button>` : ''}</p>`;
    if (item.type === 'split') return `<div class="pj-sys pj-sys-split" data-pj-split="${esc(task.id)}"><span><b>Découpage proposé</b> · cochez et renommez, rien n’est lancé</span>${time}
      <ol id="split-${esc(task.id + '-' + (Date.parse(item.at) || 0))}" data-morph-keep>${item.items.map((x, i) => `<li data-split-item="${i}"><label><input type="checkbox" checked aria-label="Garder"> <input type="text" maxlength="200" value="${esc(x.title)}" aria-label="Titre"></label><small>${esc(x.instructions)}</small></li>`).join('')}</ol>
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
    const more = `<details class="pj-msg-more" data-key="run-${esc(run.id)}"><summary>${G.chevron}Détails de l’exécution · ${RUN_KIND[run.kind] || ''}</summary>${eventsHTML(run)}${runFacts(run, task)}
      <details class="pj-prompt" data-key="prompt-${esc(run.id)}"><summary>${G.chevron}Consignes envoyées</summary><div class="pj-result">${esc(run.prompt || '')}</div></details></details>`;
    if (item.type === 'live') {
      return `<div class="pj-msg is-agent is-live">${head(`<span class="pj-msg-tag">${RUN_STATUS[run.status]}</span>`)}
        <div class="pj-bubble">${item.text ? `<div class="pj-draft" title="Réponse en cours de rédaction (non définitive)">${richText(item.text)}</div>` : ''}
          <p class="pj-typing" role="status"><span class="pj-dots" aria-hidden="true"><i></i><i></i><i></i></span>${esc(run.events.at(-1)?.text || RUN_STATUS[run.status])}</p>
          ${run.tracking === 'recovering' ? `<p class="pj-help">Suivi direct indisponible : l’état est relu dans l’historique OpenClaw${run.trackingError ? ' (' + esc(run.trackingError) + ')' : ''}. Rien n’est renvoyé à l’agent.</p>` : ''}
          ${task.updatedAt && task.updatedAt > run.createdAt ? '<p class="pj-help is-warn">La tâche a été modifiée après ce lancement : l’agent travaille sur la version envoyée. Les modifications serviront au prochain message.</p>' : ''}</div>${more}</div>`;
    }
    const tone = { question: 'is-ask', error: 'is-bad', result: 'is-ok', plan: 'is-ok' }[item.type];
    const tag = item.type === 'question' ? 'attend votre réponse' : item.type === 'plan' ? 'plan prêt' : item.type === 'error' ? (run.status === 'failed' ? 'Échec' : 'Interrompue') : '';
    return `<div class="pj-msg is-agent ${tone}">${head(`${tag ? `<span class="pj-msg-tag">${tag}</span>` : ''}${time}`)}
      <div class="pj-bubble">${item.text ? richText(item.text) : `<p class="pj-help">${item.type === 'error' ? 'Aucune explication.' : 'Réponse vide.'}</p>`}${runSummary(run)}</div>${more}</div>`;
  }
  // Moteurs directs : ce que Cockpit a relevé dans le dossier de la tâche (aucun jeton), en une ligne sous la réponse.
  function runSummary(run) {
    const s = run.summary; if (!s || run.mode === 'plan') return '';
    const n = (count, one, many) => count + ' ' + (count > 1 ? many : one);
    return `<p class="pj-help pj-run-summary" title="Branche ${esc(s.branch)}">${s.files.length || s.commits.length ? n(s.files.length, 'fichier modifié', 'fichiers modifiés') + ' · ' + n(s.commits.length, 'commit', 'commits') : 'Aucun fichier modifié'}${s.uncommitted.length ? ' · <b>' + n(s.uncommitted.length, 'changement non commité', 'changements non commités') + '</b>' : ''}</p>`;
  }
  const dec = v => String(Math.round(v * 10) / 10).replace('.', ',');
  const fmtTokens = n => n >= 1e6 ? dec(n / 1e6) + ' M' : n >= 1000 ? dec(n / 1000) + ' k' : String(n);
  // CO-129 · Réglages du contrôle des tâches (check, projet sensible, essais du hook Stop).
  function pipelineFields(p) {
    if (!st.capabilities.checkGate) return '';
    const d = { ...(st.capabilities.directDefaults || {}), ...(p.direct || {}) }, on = d.check !== false, retries = d.stopRetries ?? 2;
    return `<div class="pj-two"><label class="pj-check"><input type="checkbox" name="checkGate" ${on ? 'checked' : ''}><span>Check obligatoire : une tâche ne quitte « À valider » que si <code>scripts/check.sh</code> passe</span></label>
      <label class="pj-check"><input type="checkbox" name="sensitive" ${d.sensitive ? 'checked' : ''}> Projet sensible (prod, homelab) : mode auto de Claude Code et déploiement sur votre clic</label></div>
      <label>Essais de correction avant Bloqué (hook Stop du dépôt)<select name="stopRetries">${[[0, 'Aucun · aucun jeton de plus'], [1, '1 essai'], [2, '2 essais']].map(([v, l]) => `<option value="${v}" ${retries === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="pj-help">Le check ne consomme aucun jeton ; le mode auto et chaque essai de correction en consomment.</p>`;
  }
  // Jetons d'une exécution : entrée + sortie + écriture de cache ; la relecture du cache, bien moins chère, est comptée à part.
  const runTokens = r => { const m = r.metrics; return m ? { work: (m.input || 0) + (m.output || 0) + (m.cacheWrite || 0), cache: m.cacheRead || 0, cost: Number(m.costUsd) || 0 } : null; };
  function usageOf(runs) {
    const u = { work: 0, cache: 0, cost: 0, runs: 0 };
    for (const r of runs) { const x = runTokens(r); if (!x) continue; u.work += x.work; u.cache += x.cache; u.cost += x.cost; u.runs++; }
    return u;
  }
  const usageText = u => fmtTokens(u.work) + ' jetons' + (u.cache ? ' + ' + fmtTokens(u.cache) + ' relus en cache' : '') + (u.cost ? ' · ≈ ' + u.cost.toFixed(2).replace('.', ',') + ' $' : '');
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
  // CO-163 : brouillon, plan prêt, question ou échec : l'action qui fait avancer la tâche est sous le fil. Elle seule est en couleur
  // (.is-next) et garde son texte sur téléphone ; l'en-tête n'en propose pas une autre (headerActions).
  const NEXT = ['initial', 'execute', 'answer', 'retry'];
  // inline : zone de saisie de la vue « conversations » (Clore et Arrêter sont dans l'en-tête, le brouillon survit aux rafraîchissements).
  function composerHTML(task, inline = false) {
    const direct = isDirect(task), m = composerMode(task, { busy: st.launching.has(task.id), direct }), agent = esc(assignee(task)?.name || 'l’agent');
    // « Clore la tâche » reste sous la zone de saisie : visible quelle que soit la longueur du fil.
    // Panneau : une seule ligne de boutons, sans texte d'aide (les états passent dans les infobulles).
    const foot = (left = '') => inline && !left.trim() ? '' : `<div class="pj-chatbox-foot${inline ? '' : ' is-row'}">${left}<span class="pj-grow"></span>${inline ? '' : `<div class="pj-panel-actions">${closeHTML(task)}</div>`}</div>`;
    if (m.mode === 'manual') return foot('<p class="pj-help">Tâche manuelle : aucun agent ne répond ici. Choisissez-en un dans « Détails de la tâche ».</p>');
    const interaction = openRun(task)?.interactions?.[0];
    if (interaction) {
      const r = interaction.request, qs = r.input?.questions || [];
      return `<form class="pj-form" data-pj-form="interaction" data-id="${esc(task.id)}" data-request="${esc(interaction.requestId)}">
        <h3>${r.tool_name === 'AskUserQuestion' ? 'Claude attend votre réponse' : 'Claude demande une autorisation'}</h3>
        ${r.tool_name === 'AskUserQuestion' ? qs.map((q,i) => `<label>${esc(q.question)}${(q.options || []).length ? `<span class="pj-help">${q.options.map(o => esc(o.label) + (o.description ? ' — ' + esc(o.description) : '')).join('<br>')}</span>` : ''}<select name="choice${i}" ${q.multiSelect ? 'multiple' : ''} data-keep="${esc(interaction.requestId)}-choice-${i}"><option value="">Réponse libre ou choix ci-dessous</option>${(q.options || []).map(o => `<option value="${esc(o.label)}">${esc(o.label)}</option>`).join('')}</select><textarea name="answer${i}" data-keep="${esc(interaction.requestId)}-${i}" ${inline ? `data-pj-draft="${esc(interaction.requestId)}-${i}"` : ''} maxlength="8000" placeholder="Votre réponse${q.multiSelect ? ' (plusieurs choix possibles)' : ''}">${inline ? esc(st.drafts[interaction.requestId + '-' + i] || '') : ''}</textarea></label>`).join('') : `<p>${esc(r.description || r.title || r.tool_name)}</p><pre>${esc(JSON.stringify(r.input || {}, null, 2))}</pre>`}
        <p class="pj-help">La même exécution reprendra après votre réponse. L’autorisation vaut uniquement pour cette action.</p>
        <div class="pj-form-actions"><button class="button primary" type="submit" name="decision" value="allow">${r.tool_name === 'AskUserQuestion' ? 'Répondre' : 'Autoriser cette action'}</button><button class="button" type="submit" name="decision" value="deny" formnovalidate>Refuser</button></div><p class="form-status" role="status"></p></form>`;
    }
    const busy = m.mode === 'busy';
    if (!busy && m.kind === 'initial' && !m.needsText) return `<form class="pj-chatbox is-next is-launch" data-pj-form="chat" data-id="${esc(task.id)}" data-kind="initial">
      ${st.chatFiles[task.id]?.length ? `<ul class="pj-atts pj-pending">${pendingHTML(st.chatFiles[task.id])}</ul>` : ''}<button class="button primary pj-send" type="submit">${G.launch} Lancer</button></form>${foot()}`;
    return `<form class="pj-chatbox ${NEXT.includes(m.kind) ? 'is-next' : ''}" data-pj-form="chat" data-id="${esc(task.id)}" data-kind="${esc(m.kind || '')}" ${m.setsInstructions ? 'data-sets="1"' : ''}>
      <ul class="pj-atts pj-pending">${pendingHTML(st.chatFiles[task.id] || [])}</ul>
      <label class="icon-button pj-attach" title="Joindre des fichiers au message (captures, PDF, zip, textes · 10 Mo max)">${G.clip}<span class="sr-only">Joindre des fichiers</span><input type="file" name="files" multiple accept="${ACCEPT}" class="sr-only"></label>
      <label class="sr-only" for="pj-chat-input">Message à ${agent}</label>
      <textarea id="pj-chat-input" name="note" rows="${inline ? 1 : 2}" maxlength="8000" data-keep="chat" ${inline ? `data-pj-draft="${esc(task.id)}"` : ''} placeholder="${busy ? `${agent} travaille : vous pourrez envoyer dès sa réponse…` : esc(m.placeholder)}" ${m.needsText ? 'required' : ''}>${inline ? esc(st.drafts[task.id] || '') : ''}</textarea>
      <button class="button primary pj-send" type="submit" ${busy ? 'disabled' : ''}>${inline ? G.up : G.launch} ${busy ? (st.launching.has(task.id) ? 'Envoi…' : 'En cours') : m.label}</button>
      ${m.alt ? `<button class="button pj-send" type="submit" name="alt" value="${esc(m.alt.kind)}">${m.alt.label}</button>` : ''}</form>
      ${foot(`${m.quick ? `<button class="pj-chip" type="button" data-pj="quick-continue" data-id="${esc(task.id)}">${G.launch} Oui, continue</button>` : ''}
        ${busy && direct && openRun(task) && !inline ? `<button class="button" type="button" data-pj="stop-run" data-id="${esc(task.id)}" title="${agent} travaille : la session et le dossier sont conservés si vous l’arrêtez.">Arrêter</button>` : ''}${inline && (busy || isClosed(task)) ? `<span class="pj-help">${!busy ? 'Un message rouvre la tâche.' : direct ? 'L’arrêter conserve la session et le dossier.' : esc(st.capabilities.interruptReason || 'L’arrêt n’est pas disponible avec cette connexion.')}</span>` : ''}`)}`;
  }
  // Où en est la publication d'une tâche : jamais envoyée, en attente, en ligne, échouée, ou modifiée depuis.
  // « Déployée pour essai » seulement si un déploiement a réellement réussi ; un échange ultérieur non déployé est signalé.
  function publication(task) {
    const live = !!task.published?.commit, last = (task.deploys || []).filter(x => !x.rewound && !x.undone).at(-1), runs = (task.runs || []).filter(r => !r.rewound);
    const behind = !!(live && last && runs.findIndex(r => r.id === last.runId) < runs.length - 1);
    const state = !live ? '' : behind ? 'behind' : last ? { deployed: 'online', failed: 'failed' }[last.status] || 'pending' : task.deployment ? 'online' : task.deployError ? 'failed' : 'pending';
    const text = { behind: 'Modifiée depuis le dernier déploiement', online: 'Déployée pour essai', failed: 'Déploiement échoué',
      pending: projectOf(task) && deployActive(projectOf(task)) ? 'Déploiement en cours…' : 'Envoyée, déploiement en attente' }[state] || (task.rolledBack ? 'Travail retiré de la production' : '');
    return { live, behind, state, text, detail: live ? `${text} (${task.published.branch} · ${task.published.commit.slice(0, 7)})` : text };
  }
  const closeTitle = task => !canClose(task) ? 'Attendez la réponse de l’agent' : lastRun(task)?.status === 'succeeded' && lastRun(task).outcome === 'result' && !lastRun(task).accepted ? 'Accepter le résultat de l’agent et passer la tâche en Terminé' : 'Passer la tâche en Terminé';
  // Fenêtre d'une tâche (tableau et projets) : une ligne de boutons sous la zone de saisie, l'état passe dans les infobulles.
  function closeHTML(task) {
    const id = esc(task.id);
    if (isClosed(task)) return `<button class="button" data-pj="reopen" data-id="${id}" title="${esc(['Tâche close', deployFailed(task) ? `Déploiement échoué : ${task.deployError.message}` : ''].filter(Boolean).join(' · '))}">Rouvrir</button>${rollbackButton(task)}`;
    const title = closeTitle(task);
    if (!task.direct?.branch) return `<button class="button pj-close" data-pj="close-task" data-id="${id}" ${canClose(task) ? '' : 'disabled'} title="${title}">${icon('check')} Clore la tâche</button>`;
    // Tâche avec une branche de travail : « Déployer » (fusion, GitHub, déploiement) sans clore, pour vérifier en production ;
    // « Clore » ensuite (ne publie rien de plus) ; « Retirer » enlève de la production tout ce que la tâche y a apporté.
    if (task.publishing) return `<button class="button pj-ship" disabled title="${BUILDING}">${G.launch} Construction…</button>${rollbackButton(task)}`;
    const off = canClose(task) ? '' : 'disabled', { live, behind, detail } = publication(task);
    const tip = (canClose(task) ? 'Fusionner la branche, l’envoyer sur GitHub et déployer, sans clore la tâche' : title) + (detail ? ' · ' + detail : '');
    return `<button class="button pj-ship${behind ? ' is-behind' : ''}" data-pj="deploy-task" data-id="${id}" ${off} title="${esc(tip)}">${G.launch} ${live ? 'Redéployer' : 'Déployer'}</button>
      <button class="button${live ? ' pj-close' : ''}" data-pj="close-task" data-publish="0" data-id="${id}" ${off} title="${esc(canClose(task) ? title + (live ? ' : la version déployée est conservée' : ', sans fusionner ni déployer sa branche') : title)}">${icon('check')} Clore</button>${rollbackButton(task)}`;
  }
  const BUILDING = 'La version fusionnée est construite comme en production : elle part sur GitHub seulement si la construction réussit.';
  // Seulement pour une tâche dont le travail a été envoyé sur la branche de production.
  const canRollback = task => !!(task.published?.commit && task.direct?.branch);
  const rollbackButton = task => canRollback(task) ? `<button class="button pj-undo" data-pj="rollback-task" data-id="${esc(task.id)}" ${openRun(task) ? 'disabled' : ''} title="${UNDO}">Retirer</button>` : '';
  const UNDO = 'Retirer de la production tout ce que cette tâche a apporté et la remettre « À faire » au statut Annulé';
  // CO-161 · En-tête de la conversation : une seule action mise en avant, celle qui fait avancer la tâche ; toutes les autres dans le menu « ⋯ ».
  function headerActions(task) {
    const id = esc(task.id), branch = !!task.direct?.branch, pub = publication(task), run = lastRun(task), sum = run?.summary;
    const ready = canClose(task) && !task.publishing, off = ready ? '' : 'disabled', title = closeTitle(task);
    const primary = (action, label, glyph, tip, extra = '') => `<button type="button" class="button primary" data-pj="${action}" data-id="${id}" ${extra} title="${esc(tip)}">${glyph} ${label}</button>`;
    const item = (action, label, glyph, hint, extra = '', tone = '') => `<button type="button" class="pj-menu-item ${tone}" data-pj="${action}" data-id="${id}" ${extra}>${glyph}<span>${label}${hint ? `<small>${hint}</small>` : ''}</span></button>`;
    const noWork = sum && !sum.commits.length && !sum.files.length && !sum.uncommitted.length;
    let main = '', step = '';
    if (isClosed(task)) main = `<button type="button" class="button" data-pj="reopen" data-id="${id}">Rouvrir</button>`;
    else if (openRun(task)) main = isDirect(task) ? `<button class="button pj-stop" type="button" data-pj="stop-run" data-id="${id}">${G.stop} Arrêter</button>` : '';
    else if (task.publishing) main = `<button type="button" class="button primary" disabled title="${BUILDING}">${G.launch} Construction…</button>`;
    else if (!run) main = ''; // brouillon : « Lancer » est sous le fil
    else if (pub.state === 'online') { step = 'close'; main = primary('close-task', 'Ça marche, clore', icon('check'), title + ' : la version déployée est conservée', `data-publish="0" ${off}`); }
    else if (pub.state === 'pending') main = '';
    else if (NEXT.includes(composerMode(task, { direct: isDirect(task) }).kind)) main = ''; // la suite est sous le fil (composerHTML)
    else if (branch && !task.pr && !(noWork && !pub.live)) { step = 'deploy'; main = primary('deploy-task', pub.live ? 'Redéployer' : 'Déployer', G.launch, 'Fusionner la branche, l’envoyer sur GitHub et déployer, sans clore la tâche', off); }
    else { step = 'close'; main = primary('close-task', 'Valider et clore', icon('check'), title, `${branch ? 'data-publish="0"' : ''} ${off}`); }
    const url = pub.state === 'online' && !isClosed(task) && projectOf(task) ? deployOf(projectOf(task)).url : '';
    if (url) main = `<a class="button" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer" title="${esc('Ouvrir ' + url.replace(/^https?:\/\//, ''))}">Ouvrir</a>${main}`;
    const failed = deployFailed(task) ? 'Déploiement échoué : ' + task.deployError.message : '';
    const note = failed || (pub.state === 'online' ? '' : pub.text);

    // Outils de la tâche (CO-129) : chacun lance une session Claude Code seulement quand on clique.
    const tools = [], busy = openRun(task) || st.launching.has(task.id) || task.checking ? 'disabled' : '';
    if (st.capabilities.checkGate && isDirect(task) && !isClosed(task)) {
      if (task.status === 'todo' && !(task.runs || []).some(r => !r.aux)) tools.push(item('split', 'Découper en plusieurs tâches', G.cards, 'Propose, ne lance rien · consomme des jetons', busy));
      if (task.direct?.cwd) tools.push(item('review', 'Relire le code', G.target, 'Un relecteur neuf, l’agent corrige · jetons', busy), item('verify', 'Vérifier que ça marche', icon('check'), 'Lance le projet et teste · jetons', busy), item('verify', 'Vérifier avec captures', icon('check'), '', busy + ' data-capture="1"'));
    }
    const publish = [
      !isClosed(task) && run && branch && step !== 'deploy' ? item('deploy-task', pub.live ? 'Redéployer' : 'Déployer', G.launch, '', off) : '',
      !isClosed(task) && step !== 'close' ? item('close-task', branch && !pub.live ? 'Clore sans déployer' : 'Clore la tâche', icon('check'), '', `${branch ? 'data-publish="0"' : ''} ${off}`) : '',
      !openRun(task) && !isClosed(task) && !task.schedule ? item('schedule-task', 'Programmer un lancement…', G.clock, '') : ''];
    const last = [item('task-details', 'Détails de la tâche', icon('edit'), ''), canRollback(task) ? item('rollback-task', 'Retirer de la production', G.trash, 'Annule tout ce que la tâche a apporté', openRun(task) ? 'disabled' : '', 'is-danger') : ''];
    const open = st.menu === task.id, groups = [publish, tools, last].map(g => g.filter(Boolean).join('')).filter(Boolean);
    return `${note ? `<span class="pj-help${failed ? ' is-bad' : pub.behind ? ' is-warn' : ''}" title="${esc(failed || pub.detail)}">${esc(note)}</span>` : ''}${main}
      <div class="pj-menu-wrap"><button type="button" class="icon-button" data-pj="task-menu" data-id="${id}" aria-expanded="${open}" aria-controls="pj-task-menu" aria-label="Autres actions" title="Autres actions">${G.dots}</button>
        <div class="pj-menu" id="pj-task-menu" ${open ? '' : 'hidden'}>${groups.map(g => `<div>${g}</div>`).join('')}</div></div>`;
  }

  return { taskUsage, usageText, fmtTokens, weekUsage, publication, headerActions, threadHTML, composerHTML, pipelineFields };
}
