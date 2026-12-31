// Fil de discussion d'une tâche : consignes, réponses de l'agent et vos messages, dans l'ordre.
// Fonctions pures (aucun accès au DOM) : le panneau de projects.js les met en forme.
import { esc, safeUrl } from './core.js';

const OPEN = ['pending', 'started'];

// Messages du fil, du plus ancien au plus récent.
// role : 'user' (vous), 'agent' (réponse ou exécution) ou 'system' (repère discret).
// Chaque pièce jointe apparaît avec le message qui l'a transmise : les consignes pour celles d'avant le premier lancement,
// sinon le message suivant son ajout ; celles ajoutées depuis le dernier message partiront avec le prochain.
export function chatItems(task) {
  const runs = task.runs || [], atts = task.attachments || [];
  const between = (from, to) => atts.filter(a => (!from || (a.at || '') >= from) && (!to || (a.at || '') < to));
  const items = [{ role: 'user', type: 'brief', at: task.createdAt, text: task.instructions || '', attachments: between(null, runs[0]?.createdAt) }];
  const agentName = run => run.agent?.name || task.agent?.name || 'l’agent';
  // Repères de déploiement (« Déployer » sans clore) : placés après l'échange déployé ; le dernier signale ce qui a suivi sans être déployé.
  const deploys = (task.deploys || []).filter(x => !x.rewound), live = runs.filter(r => !r.rewound);
  const lastDeploy = deploys.filter(x => !x.undone).at(-1);
  const deployItem = x => {
    const short = (x.commit || '').slice(0, 7), after = live.findIndex(r => r.id === x.runId) < live.length - 1;
    const text = x.undone ? `Déploiement ${short} annulé` : x.status === 'deployed' ? `Déployé pour essai · ${short}` : x.status === 'failed' ? `Déploiement échoué · ${x.message || short}` : `Envoyé sur GitHub · ${short} · déploiement en attente`;
    const behind = x === lastDeploy && after;
    return { role: 'system', type: 'deploy', at: x.deployedAt || x.at, text: text + (behind ? ' · la suite de la conversation n’est pas déployée' : ''), deploy: x, behind,
      canRewind: !x.undone && !!x.head && !!task.published?.commit && (after || deploys.some(y => y.at > x.at && !y.undone)) };
  };
  const rewindsAfter = id => (task.rewinds || []).filter(w => w.afterRunId === id).map(w => {
    const x = (task.deploys || []).find(y => y.id === w.deployId);
    return { role: 'system', type: 'rewind', at: w.at, text: `Retour au déploiement ${(x?.commit || '').slice(0, 7)} : les échanges ci-dessus sont annulés (conversation, code${w.reverted?.length ? ' et production' : ''})` };
  });
  runs.forEach((run, i) => {
    const files = i ? between(runs[i - 1].createdAt, run.createdAt) : [], start = items.length;
    if (run.kind === 'execute') items.push({ role: 'user', type: 'execute', at: run.createdAt, text: run.note || 'Plan accepté : exécute-le.', run });
    else if (['reprise', 'answer'].includes(run.kind) && run.note) items.push({ role: 'user', type: run.kind, at: run.createdAt, text: run.note, run });
    else if (run.kind === 'retry') items.push(run.note ? { role: 'user', type: 'retry', at: run.createdAt, text: run.note, run } : { role: 'system', type: 'retry', at: run.createdAt, text: 'Relance envoyée à ' + agentName(run) });
    else if (run.aux) items.push({ role: 'system', type: 'launch', at: run.createdAt, text: ({ review: 'Relecture du code demandée', verify: 'Vérification demandée', split: 'Découpage demandé' })[run.aux] || 'Session auxiliaire' });
    else items.push({ role: 'system', type: 'launch', at: run.createdAt, text: 'Confiée à ' + agentName(run) });
    if (files.length) {
      if (items[start].role === 'user') items[start].attachments = files;
      else items.splice(start, 0, { role: 'user', type: 'files', at: files[0].at, text: '', attachments: files });
    }
    for (const interaction of run.interactionHistory || []) {
      const r = interaction.request || {}, question = r.tool_name === 'AskUserQuestion';
      items.push({role:'agent', type:'question', at:interaction.at, text: question ? (r.input?.questions || []).map(q => q.question).join('\n\n') : 'Autorisation demandée : ' + (r.description || r.tool_name) + '\n' + JSON.stringify(r.input || {}), run});
      items.push({role:'user', type:'answer', at:interaction.answeredAt, text: interaction.response === 'deny' ? 'Refusé.' : question ? Object.entries(interaction.answers || {}).map(([q,a]) => q + '\n' + a).join('\n\n') : 'Autorisé pour cette action.', run});
    }
    if (OPEN.includes(run.status)) items.push({ role: 'agent', type: 'live', at: run.startedAt || run.createdAt, text: run.liveText || '', run });
    else if (run.status === 'succeeded' && run.outcome === 'plan') items.push({ role: 'agent', type: 'plan', at: run.endedAt, text: run.result || '', run });
    else if (run.status === 'succeeded' && run.outcome === 'question') items.push({ role: 'agent', type: 'question', at: run.endedAt, text: run.result || '', run });
    else if (run.status === 'succeeded' && run.aux === 'split') { /* la proposition s'affiche dans son propre encadré */ }
    else if (run.status === 'succeeded') items.push({ role: 'agent', type: 'result', at: run.endedAt, text: run.result || '', run });
    else items.push({ role: 'agent', type: 'error', at: run.endedAt, text: run.error || '', run });
    if (run.accepted) items.push({ role: 'system', type: 'accepted', at: run.accepted, text: 'Résultat accepté · tâche close' });
    if (run.rewound) for (let k = start; k < items.length; k++) items[k].rewound = true;
    items.push(...(task.checks || []).filter(c => c.runId === run.id).map(checkItem));
    items.push(...deploys.filter(x => x.runId === run.id).map(deployItem), ...rewindsAfter(run.id));
  });
  if (task.rolledBack) items.push({ role: 'system', type: 'rollback', at: task.rolledBack.at, text: `Tâche annulée : son travail est retiré de ${task.rolledBack.branch} (${(task.rolledBack.commit || '').slice(0, 7)})` });
  // Publication refusée pour conflit avec la branche de production : affiché tant qu'aucun échange n'a suivi.
  const conflict = task.mergeConflict;
  if (conflict && task.status !== 'done' && !runs.some(r => (r.createdAt || '') > conflict.at)) items.push({ role: 'system', type: 'conflict', at: conflict.at, branch: conflict.branch || 'main', files: conflict.files || [],
    text: `Rien n’a été publié : la branche de la tâche entre en conflit avec ${conflict.branch || 'main'}.` });
  // Version fusionnée qui ne se construit pas (construction préalable) : affichée avec l'erreur tant qu'aucun échange n'a suivi.
  const failure = task.buildFailure;
  if (failure && task.status !== 'done' && !runs.some(r => (r.createdAt || '') > failure.at)) items.push({ role: 'system', type: 'build-failed', at: failure.at, branch: failure.branch || 'main', lines: failure.lines || [],
    text: `Rien n’a été publié : la version fusionnée avec ${failure.branch || 'main'} ne se construit pas. La production est inchangée.` });
  if (task.publishing) items.push({ role: 'system', type: 'publishing', at: task.publishing.at,
    text: task.publishing.step === 'build' ? 'Construction de la version fusionnée, comme en production… Rien ne part sur GitHub tant qu’elle n’a pas réussi.' : 'Publication en cours…' });
  const waiting = runs.length ? between(runs.at(-1).createdAt, null) : [];
  if (waiting.length) items.push({ role: 'user', type: 'files', waiting: true, at: waiting[0].at, text: '', attachments: waiting });
  if (task.split?.items?.length) items.push({ role: 'system', type: 'split', at: task.split.at, items: task.split.items });
  if (task.splitInto?.length) items.push({ role: 'system', type: 'closed', at: task.movedAt, text: 'Découpée en ' + task.splitInto.join(', ') });
  if (task.pr) items.push({ role: 'system', type: 'pr', at: task.pr.at, url: task.pr.url, text: 'PR ouverte sur GitHub (Cockpit ne la fusionne jamais)' + (task.pr.unprotected ? ` · ${task.pr.base} n’est pas protégée` : '') });
  if (task.prError) items.push({ role: 'system', type: 'closed', at: task.prError.at, text: 'PR non ouverte : ' + task.prError.message });
  // CO-129 : check en cours, blocage (raison et choix), file d'attente du projet.
  if (task.checking) items.push({ role: 'system', type: 'checking', at: task.checking.at, text: 'Check en cours : scripts/check.sh, lancé par Cockpit sans agent…' });
  if (task.status === 'blocked' && task.blocked) items.push({ role: 'system', type: 'blocked', at: task.blocked.at, kind: task.blocked.kind, text: task.blocked.message });
  if (task.queued) items.push({ role: 'system', type: 'queued', at: task.queued.at, text: 'En file d’attente : une autre tâche du projet travaille. Celle-ci partira à son tour, sans autre clic.' });
  if (task.queueError) items.push({ role: 'system', type: 'closed', at: task.queueError.at, text: 'Départ depuis la file impossible : ' + task.queueError.message });
  if (task.status === 'done' && task.abandonedAt) items.push({ role: 'system', type: 'closed', at: task.abandonedAt, text: 'Tâche abandonnée : rien n’a été publié, la branche est conservée' });
  else if (task.status === 'done' && !task.runs?.at(-1)?.accepted) items.push({ role: 'system', type: 'closed', at: task.acceptedAt || task.movedAt || task.updatedAt, text: 'Tâche close' });
  if (task.status === 'done' && task.deployError) items.push({ role: 'system', type: 'closed', at: task.deployError.at, text: 'Déploiement échoué : ' + task.deployError.message });
  return items;
}

// Ce que la zone de saisie propose, selon l'état de la tâche.
// kind = type de lancement envoyé au serveur ; needsText = message obligatoire.
// direct : la tâche est traitée par Claude Code ou Codex (aucun agent OpenClaw à choisir) ; alt : seconde action proposée.
function checkItem(c) {
  const how = c.timedOut ? 'délai dépassé' : 'code ' + c.code;
  return { role: 'system', type: 'check', at: c.at, check: c, text: c.ok ? `Check vert · scripts/check.sh en ${c.seconds} s` : `Check rouge · scripts/check.sh (${how}) en ${c.seconds} s` };
}

// Consigne d'une relance depuis « Bloqué » : la raison exacte, avec la sortie du check s'il est en cause.
export function blockedNote(task) {
  const b = task?.blocked || {}, last = (task?.checks || []).at(-1);
  if (b.kind === 'check') {
    const lines = (last?.lines || []).slice(-40);
    return 'Le contrôle automatique `scripts/check.sh` a échoué. Corrige la cause sans modifier scripts/check.sh ni les tests d’acceptation, relance `bash scripts/check.sh` jusqu’à ce qu’il passe, puis committe.'
      + (lines.length ? '\n\nSortie du check :\n\n```\n' + lines.join('\n') + '\n```' : '');
  }
  if (b.kind === 'denied') return `Des actions ont été refusées pendant ton travail (${b.message}). Termine la tâche par un autre moyen sûr ; si c’est impossible, explique précisément ce que je dois faire moi-même.`;
  return 'Reprends où tu en étais.';
}

export function composerMode(task, { busy = false, direct = false } = {}) {
  // Les sessions auxiliaires (Review, Verify, Découper) ne sont pas des réponses de l'agent de la tâche : elles n'ouvrent pas de suite.
  const all = (task.runs || []).filter(r => !r.rewound), runs = all.filter(r => !r.aux), last = runs.at(-1), done = task.status === 'done';
  if (!task.agent && !direct) return { mode: 'manual' };
  if (busy || all.some(r => OPEN.includes(r.status))) return { mode: 'busy' };
  if (!runs.length) return task.instructions
    ? { mode: 'send', kind: 'initial', needsText: false, label: 'Lancer' }
    : { mode: 'send', kind: 'initial', needsText: true, setsInstructions: true, label: 'Envoyer', placeholder: 'Décrivez ce que l’agent doit faire…' };
  if (!done && ['failed', 'interrupted'].includes(last.status)) return { mode: 'send', kind: 'retry', needsText: false, label: 'Relancer', placeholder: 'Précisions pour la relance (facultatif)…' };
  if (!done && last.outcome === 'plan') return { mode: 'send', kind: 'execute', needsText: false, label: 'Exécuter le plan', placeholder: 'Une remarque avant d’exécuter, ou ce qu’il faut changer dans le plan…', alt: { kind: 'reprise', label: 'Réviser le plan' } };
  if (!done && last.outcome === 'question') return { mode: 'send', kind: 'answer', needsText: true, label: 'Répondre', placeholder: 'Votre réponse à sa question…' };
  return { mode: 'send', kind: 'reprise', needsText: true, label: 'Envoyer', placeholder: 'Une correction, une suite, une précision…', quick: true };
}

// « Clore la tâche » : possible tant qu'elle n'est pas terminée et qu'aucun agent n'y travaille.
export function canClose(task) {
  return task.status !== 'done' && !(task.runs || []).some(r => OPEN.includes(r.status));
}

// Mise en forme Markdown des réponses (gras, italique, code, listes imbriquées, cases, citations, tableaux, liens), toujours échappée.
const emphasis = html => html.replace(/\*\*(?!\s)(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(«"'>])([*_])(?![\s*_])([^*_\n]+?)\2(?=$|[\s.,;:!?)»"'<])/g, '$1<em>$3</em>')
  .replace(/~~(?!\s)(.+?)~~/g, '<del>$1</del>');
// Code et liens sont mis de côté pendant l'échappement et les emphases, puis remis en place : **[lien](…)** reste un lien en gras.
function inline(raw) {
  const kept = [], hold = html => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (url, label) => hold(`<a href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  let text = String(raw).replace(/\u0000/g, '')
    .replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${esc(code)}</code>`))
    // Seule une adresse http(s) devient un lien.
    .replace(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s()<>]+)\)/g, (_, label, url) => link(url, emphasis(esc(label))))
    .replace(/https?:\/\/[^\s<>()"'`\]\u0000]*[^\s<>()"'`\].,;:!?*\u0000]/g, url => link(url, esc(url)));
  // Espaces insécables du français : un guillemet, « : » ou « ? » ne se retrouve plus seul en début ou en fin de ligne.
  text = emphasis(esc(text)).replace(/« /g, '«\u00a0').replace(/ (?=[»:;!?%€])/g, '\u00a0');
  for (let i = 0; i < 3 && text.includes('\u0000'); i++) text = text.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n]);
  return text;
}

export function richText(value, depth = 0) {
  const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n');
  let html = '', para = [], code = null, skip = 0, gap = false;
  const lists = []; // listes ouvertes, de la plus large à la plus imbriquée : { tag, indent }
  // Tableau Markdown : une ligne d'en-tête suivie de |---|---|.
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
  const isRow = line => /^\s*\|.*\|\s*$/.test(line || ''), isRule = line => isRow(line) && cells(line).every(c => /^:?-+:?$/.test(c));
  const flush = () => { if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; };
  const closeOne = () => { html += `</li></${lists.pop().tag}>`; };
  const closeList = () => { while (lists.length) closeOne(); };
  const codeHTML = () => `<pre><code${code.lang ? ` data-lang="${esc(code.lang)}"` : ''}>${esc(code.lines.join('\n'))}</code></pre>`;
  for (const [n, line] of lines.entries()) {
    if (skip > 0) { skip--; continue; }
    const fence = /^(\s*)```\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      if (code) { html += codeHTML(); code = null; }
      else { flush(); if (!fence[1]) closeList(); code = { lines: [], lang: fence[2], indent: fence[1].length }; }
      gap = false; continue;
    }
    if (code) { code.lines.push(code.indent ? line.replace(new RegExp(`^\\s{0,${code.indent}}`), '') : line); continue; }
    if (!line.trim()) { flush(); gap = true; continue; }
    if (isRow(line) && isRule(lines[n + 1])) {
      flush(); closeList(); gap = false;
      const head = cells(line), rows = [], side = cells(lines[n + 1]).map(c => /^:-+:$/.test(c) ? ' align="center"' : /-:$/.test(c) ? ' align="right"' : '');
      for (let i = n + 2; isRow(lines[i]); i++) rows.push(cells(lines[i]));
      html += `<div class="pj-md-table"><table><thead><tr>${head.map((c, i) => `<th${side[i] || ''}>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, i) => `<td${side[i] || ''}>${inline(r[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      skip = rows.length + 1; continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flush(); closeList(); gap = false; html += '<hr>'; continue; }
    if (/^\s*>/.test(line) && depth < 4) {
      flush(); closeList(); gap = false;
      let end = n; while (/^\s*>/.test(lines[end] || '')) end++;
      html += `<blockquote>${richText(lines.slice(n, end).map(l => l.replace(/^\s*> ?/, '')).join('\n'), depth + 1)}</blockquote>`;
      skip = end - n - 1; continue;
    }
    const item = /^(\s*)(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush(); gap = false;
      const tag = item[2] ? 'ul' : 'ol', indent = item[1].replace(/\t/g, '    ').length;
      while (lists.length > 1 && indent < lists.at(-1).indent) closeOne();
      const top = lists.at(-1);
      if (top && indent < top.indent + 2 && top.tag === tag) html += '</li>';
      else {
        if (top && indent < top.indent + 2) closeOne();
        html += tag === 'ol' && item[3] !== '1' ? `<ol start="${Number(item[3])}">` : `<${tag}>`; lists.push({ tag, indent });
      }
      const box = /^\[([ xX])\]\s+(.*)$/.exec(item[4]);
      html += box ? `<li class="pj-md-task"><input type="checkbox" disabled${box[1] === ' ' ? '' : ' checked'}> ${inline(box[2])}` : `<li>${inline(item[4])}`;
      continue;
    }
    // Suite d'un élément de liste : ligne en retrait.
    if (lists.length && /^\s{2,}/.test(line)) { html += (gap ? '<br><br>' : '<br>') + inline(line.trim()); gap = false; continue; }
    closeList(); gap = false;
    const head = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (head) { flush(); html += `<p class="pj-md-h${head[1].length < 3 ? ' is-big' : ''}">${inline(head[2])}</p>`; }
    else para.push(line);
  }
  if (code) html += codeHTML();
  flush(); closeList();
  return html;
}

// Consigne envoyée à l'agent quand la version fusionnée avec la branche de production ne se construit pas.
export function buildFailureNote(failure) {
  const branch = failure?.branch || 'main', lines = (failure?.lines || []).slice(-30);
  return `La publication a été bloquée : une fois ta branche fusionnée avec ${branch}, la construction de production (docker-compose build, comme Deployer) échoue. `
    + `Rien n’a été publié. Récupère ${branch} dans ta branche (git fetch origin puis git merge origin/${branch}), corrige l’erreur en conservant le travail des deux côtés, `
    + `vérifie que la construction de production passe (types et build compris), puis committe.${lines.length ? `\n\nErreur de construction :\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`` : ''}`;
}

// Consigne envoyée à l'agent par le bouton « Demander à l'agent de corriger » d'un conflit de publication.
export function conflictNote(conflict) {
  const branch = conflict?.branch || 'main', files = conflict?.files || [];
  return `La publication a échoué : ta branche entre en conflit avec ${branch}${files.length ? ` (fichiers : ${files.join(', ')})` : ''}. `
    + `Récupère ${branch} dans ta branche (git fetch origin puis git merge origin/${branch}), résous les conflits en conservant les deux intentions, relance les tests et committe la fusion.`;
}
