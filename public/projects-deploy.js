// Onglet Projets : copie locale, documentation, déploiement et création du dépôt.
// Partie de projects.js (CO-147), qui lui passe son état (st) et ses fonctions.
import { esc, icon, safeUrl } from './core.js';
import { isGithub, WORKSPACE, DEPLOY_ACTIVE, BOOTSTRAP_STEP, DEPLOY_STATUS, fmtTime, G, awaitingDeploy } from './projects-common.js';

export function projectDeployUI({
  st, api, modal, render
}) {
  function agentLine(p) {
    const r = p.agentRequest;
    if (p.agent) return `<p class="muted"><b>Agent du projet :</b> ${esc(p.agent.name)}</p>`;
    if (r?.status === 'pending') return `<p class="pj-repo"><span class="pj-ws s-cloning">Agent « ${esc(r.agentId)} » demandé à ${esc(r.via || 'OpenClaw')}…</span><span class="pj-help">Il sera associé au projet dès qu’il apparaît.</span></p>`;
    return `<p class="pj-repo">${r?.status === 'failed' ? `<span class="pj-ws s-failed">Agent non créé</span><span class="pj-help is-bad">${esc(r.error || '')}</span>` : '<span class="pj-help">Aucun agent dédié.</span>'}
      <button class="button" type="button" data-pj="request-agent" data-id="${esc(p.id)}">${icon('plus')} ${r?.status === 'failed' ? 'Redemander l’agent' : 'Créer l’agent OpenClaw'}</button></p>`;
  }
  // CO-76 · « Documenter sur GitHub » : visible dès que la copie locale d'un dépôt GitHub est prête. Un clic, une confirmation, et Cockpit
  // fait rédiger puis publie la documentation tout seul ; la date de la dernière publication s'affiche à côté.
  const canDocument = p => isGithub(p.context?.repository || '') && p.workspace?.status === 'ready';
  const docsDate = at => { const d = new Date(at); return isNaN(d) ? '' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); };
  const docsButton = (p, cls = 'button') => !canDocument(p) ? '' : p.docs?.running
    ? `<button class="${cls}" type="button" disabled title="La documentation est en cours de rédaction ; elle sera publiée sur GitHub automatiquement">${icon('refresh')} <span>Documentation en cours…</span></button>`
    : `<button class="${cls}" type="button" data-pj="docs-github" data-id="${esc(p.id)}" title="${p.docs?.last ? 'Documentation à jour au ' + esc(docsDate(p.docs.last.at)) + ' · ' : ''}Rédiger README, doc technique et captures, puis les publier sur GitHub">${icon('book')} <span>Documenter sur GitHub</span></button>`;
  function repoLink(p) {
    const repo = p.context?.repository;
    if (!repo) return '';
    return isGithub(repo) ? `<a href="${esc(safeUrl(repo))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(repo.replace('https://github.com/', ''))}</a>` : esc(repo);
  }
  // CO-81 : deux lignes — dépôt et chemin, puis les états (copie locale, CLAUDE.md, documentation).
  // CO-153 : l'en-tête du projet (brief) ne garde que ce qui sert : clonage en cours ou échoué, et documentation ;
  // le dépôt y est à côté du statut, le reste (chemin, CLAUDE.md) se lit dans « Projet et contexte ».
  function workspaceHTML(p, brief = false) {
    const w = p.workspace;
    if (!p.context?.repository) return '';
    const where = brief ? '' : `<div class="pj-repo pj-ctx-where">${repoLink(p)}${w?.status === 'ready' ? `<code>${esc(w.path)}</code>` : ''}</div>`;
    const ws = w && !(brief && w.status === 'ready') ? `<span class="pj-ws s-${esc(w.status)}">${WORKSPACE[w.status] || ''}</span>${w.status === 'failed' ? `<span class="pj-help is-bad">${esc(w.error || '')}</span><button class="button" data-pj="retry-clone" data-id="${esc(p.id)}">${icon('refresh')} Réessayer</button>` : ''}` : '';
    const md = brief ? null : p.claudeMd, mdState = md ? `<span class="pj-ws s-ready" title="${md.status === 'generated' ? 'Généré par Cockpit' : 'Déjà présent dans le dépôt, laissé tel quel'} · ${md.chars} caractères">CLAUDE.md ${md.status === 'generated' ? 'généré' : 'présent'}</span>${md.status === 'generated' ? `<button class="button" type="button" data-pj="regen-claude-md" data-id="${esc(p.id)}">${icon('refresh')} Régénérer</button>` : ''}` : '';
    const d = p.docs || {};
    const docState = !canDocument(p) ? '' : d.running ? '<span class="pj-ws s-cloning">Documentation en cours · publication automatique sur GitHub</span>'
      : d.error ? `<span class="pj-ws s-failed" title="${esc(d.error)}">Documentation non publiée</span><span class="pj-help is-bad">${esc(d.error)}</span>`
      : d.last ? `<span class="pj-ws s-ready">Documentation à jour au ${esc(docsDate(d.last.at))}</span>` : '<span class="pj-ws">Pas de documentation</span>';
    const states = [ws, mdState, docState].filter(Boolean).map(x => `<span class="pj-ctx-state">${x}</span>`).join('');
    return where + (states ? `<div class="pj-repo pj-ctx-states">${states}</div>` : '');
  }
  // ----- Déploiement et création d'un projet neuf ---------------------------------------------
  const deployOf = p => ({ url: '', auto: false, branch: 'main', type: '', config: {}, buildCmd: '', testCmd: '', publicDomain: '', publicUpstream: '', ...(p.deployment || {}) });
  const deployActive = p => DEPLOY_ACTIVE.includes(p.deployState?.last?.status);
  const bootstrapBusy = p => ['pending', 'running'].includes(p.bootstrap?.status);
  const TRIGGER = { auto: 'Automatique', manual: 'Manuel', rollback: 'Retour arrière' };
  function bootstrapHTML(p) {
    const b = p.bootstrap; if (!b || b.status === 'done') return '';
    if (b.status === 'failed') return `<div class="pj-repo"><span class="pj-ws s-failed">Création interrompue</span><span class="pj-help is-bad">${esc(b.error || '')}</span><button class="button" type="button" data-pj="retry-bootstrap" data-id="${esc(p.id)}">${icon('refresh')} Réessayer</button></div>`;
    return `<div class="pj-repo"><span class="pj-ws s-cloning">${esc(BOOTSTRAP_STEP[b.step] || BOOTSTRAP_STEP[''])}</span></div>`;
  }
  function deployPill(last) {
    const [label, tone] = DEPLOY_STATUS[last.status] || DEPLOY_STATUS.unknown;
    return `<span class="pj-ws ${tone}">${label}</span>`;
  }
  // Bloc « Déploiement » d'un projet : lien, mode, dernier déploiement et journal court, boutons. Le jeton n'apparaît nulle part ici.
  // Dans la fiche du projet (`form`), le lien et le mode sont déjà dans les champs au-dessus : seul l'état et les boutons restent.
  function deployHTML(p, form = false) {
    if (!p.context?.repository && !p.deployment) return '';
    const d = deployOf(p), s = p.deployState || {}, last = s.last, info = st.deployInfo[p.id] || {}, service = st.capabilities.deploy || {};
    const link = d.url ? `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(d.url.replace(/^https:\/\//, ''))}</a>` : '<span class="muted">Aucune URL de déploiement</span>';
    const busy = deployActive(p) || bootstrapBusy(p);
    const why = bootstrapBusy(p) ? 'La création du projet est en cours.' : info.missing || (service.configured === false ? service.reason : '') || (busy ? 'Un déploiement est en cours.' : '');
    const ok = last?.status === 'succeeded';
    const line = last ? `<div class="pj-repo">${form ? '<span class="pj-help">Dernier déploiement</span>' : ''}${deployPill(last)}<span class="pj-help">${TRIGGER[last.trigger] && last.trigger !== (d.auto ? 'auto' : 'manual') ? TRIGGER[last.trigger] + ' · ' : ''}${fmtTime(last.finishedAt || last.startedAt || last.createdAt)}${last.commit ? ' · ' + esc(String(last.commit).slice(0, 7)) : ''}${last.step && busy ? ' · étape : ' + esc(last.step) : ''}</span></div>${last.message && !ok ? `<p class="pj-help">${esc(last.message)}</p>` : ''}${last.log?.length && !ok ? `<details class="pj-more" data-key="deploy-log-${esc(p.id)}"><summary>Journal court (${last.log.length} ligne${last.log.length > 1 ? 's' : ''})${icon('down')}</summary><pre class="pj-deploy-log">${esc(last.log.join('\n'))}</pre></details>` : ''}`
      : s.registered?.status === 'ok' ? '<p class="pj-help">Enregistré auprès du service de déploiement. Jamais déployé.</p>' : '';
    const reg = s.registered, problem = reg?.status === 'failed' ? `<div class="pj-repo"><span class="pj-ws s-failed">Non enregistré auprès du service</span><span class="pj-help is-bad">${esc(reg.error || '')}</span><button class="button" type="button" data-pj="deploy-register" data-id="${esc(p.id)}">${icon('refresh')} Réenregistrer</button></div>`
      : reg?.status === 'pending' && d.url ? `<p class="pj-help">${esc(reg.error || '')}</p>` : '';
    const poll = s.error ? `<p class="pj-help is-warn">${esc(s.error)} Dernier état connu affiché.</p>` : '';
    const sub = s.subdomain;
    const pub = !d.publicDomain ? '' : sub?.status === 'awaiting_validation'
      ? `<div class="pj-repo"><button class="button primary" type="button" data-pj="deploy-public" data-id="${esc(p.id)}" data-name="${esc(d.publicDomain)}">Valider la mise en ligne publique de ${esc(d.publicDomain)}</button><span class="pj-help">Le service ne publie rien sur Internet sans votre accord.</span></div>`
      : sub?.status === 'published' ? `<div class="pj-repo"><span class="pj-ws s-ready">En ligne publiquement</span><code>${esc(d.publicDomain)}</code></div>`
      : sub?.status === 'failed' ? `<div class="pj-repo"><span class="pj-ws s-failed">Mise en ligne publique échouée</span><span class="pj-help is-bad">${esc(sub.detail || '')}</span></div>`
      : sub?.status === 'approved' ? `<div class="pj-repo"><span class="pj-ws s-cloning">Mise en ligne publique validée, en cours</span><code>${esc(d.publicDomain)}</code></div>`
      : `<p class="pj-help">Nom public ${esc(d.publicDomain)} : demande de validation pas encore enregistrée.</p>`;
    return `<div class="pj-deploy" data-pj-deploy="${esc(p.id)}">${form ? '' : `<div class="pj-repo"><b>Déploiement</b><span class="pj-ws ${d.auto ? 's-ready' : ''}">${d.auto ? 'Automatique' : 'Manuel'}</span>${link}</div>`}
      ${line}${problem}${poll}${pub}
      <div class="pj-repo"><button class="button ${d.auto ? '' : 'primary'}" type="button" data-pj="deploy" data-id="${esc(p.id)}" ${why ? 'disabled' : ''} title="${esc(why || (d.auto ? 'Redéployer maintenant, sans attendre le service' : 'Déployer maintenant'))}">${G.launch} ${d.auto ? 'Redéployer' : 'Déployer'}</button>
        ${s.registered?.status === 'ok' ? `<button class="button" type="button" data-pj="deploy-refresh" data-id="${esc(p.id)}">${icon('refresh')} Actualiser</button>` : ''}${docsButton(p)}
        ${why ? `<span class="pj-help ${info.missing ? 'is-warn' : ''}">${esc(why)}</span>` : ''}</div></div>`;
  }
  // Ligne courte pour la vue en cartes des projets.
  function deploySummary(p) {
    const d = deployOf(p), last = p.deployState?.last; if (!d.url && !last) return '';
    return `<div class="pj-repo">${last?.status === 'succeeded' ? '<span class="pj-ws s-ready">Déployé</span>' : last ? '<span class="pj-help">Déploiement</span>' + deployPill(last) : '<span class="pj-ws">Pas déployé</span>'}${d.url ? `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(d.url.replace(/^https:\/\//, ''))}</a>` : ''}</div>`;
  }
  function deployFields(p) {
    const d = deployOf(p);
    return `<details class="pj-more" data-key="deploy-fields" ${d.url || !p.id ? 'open' : ''}><summary>Déploiement <span class="muted">· ${d.url ? esc(d.url.replace(/^https:\/\//, '')) : 'non configuré'}</span>${icon('down')}</summary><div class="pj-form">
      <label>URL de déploiement<input type="url" name="deployUrl" maxlength="300" value="${esc(d.url)}" placeholder="https://mon-site.ggz.ovh" autocomplete="off"></label>
      <label class="pj-check"><input type="checkbox" name="deployAuto" ${d.auto ? 'checked' : ''}> Déployer automatiquement chaque commit de la branche de production</label>
      <label>Branche de production<input name="deployBranch" maxlength="100" value="${esc(d.branch || 'main')}"></label>
    </div></details>`;
  }
  function newRepoFields() {
    return `<fieldset class="pj-repomode"><legend>Dépôt GitHub</legend>
      <label class="pj-check"><input type="radio" name="repoMode" value="existing" checked> À partir d’un dépôt existant (copie locale automatique)</label>
      <label class="pj-check"><input type="radio" name="repoMode" value="new"> Projet neuf : créer le dépôt GitHub, le squelette et le premier envoi</label>
      <div data-pj-newrepo hidden class="pj-form"><div class="pj-three"><label>Nom du dépôt<input name="newRepoName" maxlength="100" placeholder="Automatique, d’après le nom du projet"></label><label>Compte GitHub<input name="newRepoOwner" maxlength="39" placeholder="Compte GitHub connecté"></label>
        <label class="pj-check"><input type="checkbox" name="newRepoPublic"> Dépôt public</label></div>
        <p class="pj-help" data-pj-ghstatus>Vérification de GitHub…</p></div></fieldset>`;
  }
  async function loadDeployConfig() {
    if (st.deployConfig && Date.now() - st.deployConfig.at < 30000) return st.deployConfig;
    try { st.deployConfig = { ...(await api('deploy-config')), at: Date.now() }; } catch (e) { st.deployConfig = { error: e.message, at: Date.now() }; }
    return st.deployConfig;
  }
  function showGithubStatus() {
    loadDeployConfig().then(cfg => {
      const el = modal.querySelector('[data-pj-ghstatus]'); if (!el) return;
      const g = cfg.github;
      el.className = 'pj-help ' + (g?.available ? '' : 'is-warn');
      el.textContent = cfg.error ? cfg.error : g?.available ? `GitHub est prêt${g.account ? ' (compte ' + g.account + ')' : ''}. Le dépôt est créé privé, sauf si vous cochez « Dépôt public ».`
        : (g?.reason || 'GitHub n’est pas utilisable.') + ' Le projet sera créé quand même ; la création du dépôt se relancera avec « Réessayer ».';
    });
  }
  const setProject = saved => {
    const project = saved.project || saved, i = st.projects.findIndex(x => x.id === project.id);
    if (i >= 0) st.projects[i] = project; else st.projects.push(project);
    render();
    const box = modal.open && modal.querySelector(`[data-pj-deploy="${CSS.escape(project.id)}"]`); if (box) box.outerHTML = deployHTML(project);
    return project;
  };
  async function refreshDeploys() {
    // Déploiements en cours : relus auprès du service à chaque passage ; les autres une fois à l'ouverture de l'onglet.
    for (const p of st.projects) {
      const waiting = st.tasks.some(t => t.projectId === p.id && awaitingDeploy(t));
      if (p.archived || p.deployState?.registered?.status !== 'ok' || !(deployActive(p) || waiting || !st.deployChecked.has(p.id))) continue;
      st.deployChecked.add(p.id);
      try { setProject(await api('projects/' + p.id + '/deploy')); } catch { /* le dernier état connu reste affiché */ }
    }
  }

  return { deployOf, refreshDeploys, deployActive, bootstrapBusy, deployHTML, deployPill, docsButton, agentLine, repoLink, workspaceHTML, bootstrapHTML, deploySummary, showGithubStatus, newRepoFields, deployFields, setProject };
}
