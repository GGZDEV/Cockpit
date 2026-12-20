// CO-120 : Paramètres › Agents · OpenClaw.
// Relie Cockpit à la passerelle OpenClaw (comme Telegram) : adresse, mode d'accès, secret d'appairage,
// état de la connexion et commande d'approbation de l'appareil. Les conversations et sessions se
// gèrent ensuite dans la page Agents. Le secret ne fait que transiter : le serveur Cockpit le chiffre.
import { esc, icon } from './core.js';

const STATES = { connected: 'Connecté', connecting: 'Connexion…', awaiting_approval: 'À approuver', error: 'Erreur', disconnected: 'Déconnecté' };
const tag = (on, label) => `<span class="settings-status ${on ? 'is-on' : ''}">${esc(label)}</span>`;
const approveCommand = gateway => gateway?.requestId ? `openclaw devices approve ${gateway.requestId}` : 'openclaw devices list   puis   openclaw devices approve <id>';

export function agentsSettingsCard(sources) {
  const data = sources.data.agents, error = sources.errors.agents;
  const connections = (data?.connections || []).filter(c => c.kind === 'openclaw');
  const others = (data?.connections || []).filter(c => c.kind !== 'cockpit').length - connections.length;
  const live = connections.some(c => c.gateway?.state === 'connected');
  const head = `<div class="settings-service"><span class="settings-service-icon">${icon('chat')}</span><div><h4>Agents · OpenClaw</h4><p>Parlez à vos agents et gérez leurs sessions depuis Cockpit, comme sur Telegram.</p></div>${tag(live, !data ? 'Indisponible' : live ? 'Connecté' : connections.length ? STATES[connections[0].gateway?.state] || 'Déconnecté' : 'Non configuré')}</div>`;
  if (!data) return `<section class="settings-card">${head}<p class="settings-help">${esc(error || 'Le service agents ne répond pas.')} En mode serveur, Cockpit gère lui-même les agents ; en local, lancez Cockpit avec COCKPIT_AGENTS=native.</p></section>`;
  const rows = connections.map(c => {
    const g = c.gateway || {}, state = STATES[g.state] || 'Déconnecté';
    const detail = [c.endpoint, c.authMode === 'token' ? 'jeton' : 'mot de passe', g.paired ? 'appareil approuvé' : ''].filter(Boolean).join(' · ');
    return `<div class="settings-row agents-connection"><span><span>${esc(c.name)} · ${esc(state)}</span><small>${esc(detail)}</small>${g.state === 'awaiting_approval' ? `<small>Approuvez Cockpit sur la machine OpenClaw : <code>${esc(approveCommand(g))}</code>, puis « Vérifier ».</small>` : g.state === 'error' && g.message ? `<small>${esc(g.message)}</small>` : ''}</span><span class="agents-connection-actions"><button type="button" class="button settings-pill" data-agents-act="test" data-id="${esc(c.id)}">${g.state === 'awaiting_approval' ? 'Vérifier' : g.state === 'connected' ? 'Tester' : 'Connecter'}</button><button type="button" class="icon-button" data-agents-act="edit" data-id="${esc(c.id)}" aria-label="Modifier ${esc(c.name)}">${icon('edit')}</button><button type="button" class="icon-button" data-agents-act="remove" data-id="${esc(c.id)}" aria-label="Supprimer ${esc(c.name)}">${icon('trash')}</button></span></div>`;
  }).join('');
  const editing = connections.find(c => c.id === agentsEditing) || null;
  const showForm = !connections.length || agentsEditing !== undefined;
  const form = showForm ? `<form data-agents-form class="settings-ha-form" autocomplete="off">${editing ? `<input type="hidden" name="id" value="${esc(editing.id)}">` : ''}<div class="settings-list"><label class="settings-field">Nom<input name="name" required maxlength="80" value="${esc(editing?.name || 'OpenClaw')}"></label><label class="settings-field">Adresse de la passerelle<input name="endpoint" required value="${esc(editing?.endpoint || '')}" placeholder="ws://192.168.1.x:18789 ou wss://passerelle.exemple" spellcheck="false" ${editing ? 'readonly' : ''}></label><label class="settings-field">Accès<select name="authMode"><option value="password" ${editing?.authMode !== 'token' ? 'selected' : ''}>Mot de passe de la passerelle</option><option value="token" ${editing?.authMode === 'token' ? 'selected' : ''}>Jeton de la passerelle (gateway.auth.token)</option></select></label><label class="settings-field">Mot de passe ou jeton<input name="password" type="password" autocomplete="new-password" placeholder="${editing?.hasToken ? 'Enregistré · laisser vide pour le garder' : 'Utilisé une fois pour l’appairage'}" ${editing?.hasToken ? '' : 'required'}></label></div><p class="settings-help">Sur le réseau local ou Tailscale, ws:// suffit ; ailleurs, utilisez wss://. Au premier essai, OpenClaw met Cockpit en attente : approuvez l’appareil sur la machine OpenClaw, puis « Vérifier ». Le secret est chiffré sur le serveur Cockpit.</p><div class="form-status" role="status" data-agents-status></div><div class="settings-buttons"><button class="button primary settings-pill">${editing ? 'Enregistrer et connecter' : 'Relier OpenClaw'}</button>${connections.length ? '<button type="button" class="button settings-pill" data-agents-act="cancel">Annuler</button>' : ''}</div></form>` : '';
  return `${cockpitCard(data)}<section class="settings-card">${head}${rows ? `<div class="settings-list agents-connections">${rows}</div>` : ''}${others ? `<p class="settings-help">${others} autre${others > 1 ? 's' : ''} connexion${others > 1 ? 's' : ''} (Hermes, API compatible) se règle${others > 1 ? 'nt' : ''} dans la page Agents.</p>` : ''}${form}<div class="settings-buttons">${showForm ? '' : '<button type="button" class="button settings-pill" data-agents-act="add">' + icon('plus') + ' Autre passerelle</button>'}${connections.length ? `<button type="button" class="button settings-pill" data-agents-act="open">${icon('chat')} Ouvrir mes agents</button>` : ''}</div></section>`;
}

// undefined : formulaire fermé ; null : nouvelle connexion ; id : modification.
let agentsEditing;

// CO-134 · Agent Cockpit : activation, projet par défaut et modèle. Le fournisseur et la clé restent dans Paramètres › Assistant.
let cockpit = null, cockpitLoading = false, cockpitLoad = () => {};
function cockpitCard(data) {
  if (!data?.connections) return '';
  if (!cockpit) { cockpitLoad(); return ''; }
  if (cockpit.error) return '';
  const p = cockpit.provider || {};
  const provider = p.configured ? `Conversation : ${esc(p.label)}${p.model ? ' · ' + esc(p.model) : ''} (Paramètres › Assistant).` : `${esc(p.message || 'Fournisseur de conversation non réglé.')} Réglez-le dans Paramètres › Assistant : sans lui, l’agent vous y renverra.`;
  const options = ['<option value="">Aucun (l’agent demande le projet)</option>', ...(cockpit.projects || []).map(x => `<option value="${esc(x.key)}" ${cockpit.project === x.key ? 'selected' : ''}>${esc(x.key + ' · ' + x.name)}</option>`)];
  if (cockpit.project && !(cockpit.projects || []).some(x => x.key === cockpit.project)) options.push(`<option value="${esc(cockpit.project)}" selected>${esc(cockpit.project)}</option>`);
  return `<section class="settings-card"><div class="settings-service"><span class="settings-service-icon">${icon('sparkle')}</span><div><h4>Agents · Cockpit</h4><p>Un agent intégré, sans passerelle : décrivez une demande, il propose des tâches puis les crée et les lance après votre « ok ».</p></div>${tag(cockpit.enabled && p.configured, cockpit.enabled ? (p.configured ? 'Prêt' : 'À régler') : 'Désactivé')}</div>
<form data-cockpit-agent class="settings-ha-form" autocomplete="off"><div class="settings-list"><label class="settings-row"><span><span>Activer l’agent Cockpit</span><small>Proposé dans la page Agents.</small></span><input type="checkbox" name="enabled" ${cockpit.enabled ? 'checked' : ''}></label><label class="settings-field">Projet par défaut<select name="project">${options.join('')}</select></label><label class="settings-field">Modèle (facultatif)<input name="model" maxlength="120" spellcheck="false" value="${esc(cockpit.model || '')}" placeholder="${esc(p.model ? 'Par défaut : ' + p.model : 'Modèle de Paramètres › Assistant')}"></label></div><p class="settings-help">${provider}</p><div class="form-status" role="status" data-cockpit-status></div><div class="settings-buttons"><button class="button primary settings-pill">Enregistrer</button>${cockpit.enabled ? `<button type="button" class="button settings-pill" data-agents-act="cockpit-open">${icon('chat')} Discuter avec l’agent Cockpit</button>` : ''}</div></form></section>`;
}

export function bindAgentsSettings(sources, { toast, rerender, openAgents }) {
  const status = (form, text) => { const box = form?.querySelector('[data-agents-status]'); if (box) box.textContent = text; };
  // La liste des connexions est relue directement : sources.refresh() peut être déjà en cours.
  const reload = async () => {
    try { sources.data.agents = await sources.api('agents/'); sources.status.agents = 'connected'; delete sources.errors.agents; }
    catch (err) { sources.errors.agents = err.message; }
    sources.emit();
  };
  const test = async id => {
    // La poignée de main OpenClaw peut prendre jusqu'à 35 secondes.
    const result = await sources.api('agents/connections/' + encodeURIComponent(id) + '/test', { method: 'POST', body: '{}', signal: AbortSignal.timeout(45000) });
    await reload();
    const g = result.gateway || {};
    if (result.ok) return 'Connecté. Vos agents sont dans la page Agents.';
    if (g.state === 'awaiting_approval') return 'En attente d’approbation : sur la machine OpenClaw, lancez « ' + approveCommand(g) + ' », puis « Vérifier ».';
    return g.message || 'Connexion impossible.';
  };
  cockpitLoad = async () => {
    if (cockpitLoading) return; cockpitLoading = true;
    try { cockpit = await sources.api('agents/cockpit'); } catch (err) { cockpit = { error: err.message }; }
    finally { cockpitLoading = false; rerender(); }
  };
  document.addEventListener('submit', async e => {
    const form = e.target.closest?.('[data-cockpit-agent]'); if (!form) return;
    e.preventDefault(); e.stopPropagation();
    const fd = new FormData(form), box = form.querySelector('[data-cockpit-status]');
    try {
      cockpit = await sources.api('agents/cockpit', { method: 'POST', body: JSON.stringify({ enabled: fd.get('enabled') === 'on', project: String(fd.get('project') || ''), model: String(fd.get('model') || '').trim() }) });
      await reload(); rerender(); toast('Agent Cockpit enregistré.');
    } catch (err) { if (box) box.textContent = err.message; }
  }, true);
  document.addEventListener('click', async e => {
    const el = e.target.closest?.('[data-agents-act]'); if (!el) return;
    e.preventDefault();
    const act = el.dataset.agentsAct, id = el.dataset.id;
    try {
      if (act === 'open') { openAgents(); return; }
      if (act === 'cockpit-open') { try { localStorage.setItem('mb.agents.select', 'cockpit'); } catch {} openAgents(); return; }
      if (act === 'add') { agentsEditing = null; rerender(); return; }
      if (act === 'edit') { agentsEditing = id; rerender(); return; }
      if (act === 'cancel') { agentsEditing = undefined; rerender(); return; }
      if (act === 'remove') {
        if (!confirm('Retirer cette passerelle de Cockpit ? Les sessions restent sur OpenClaw ; seule la liste locale est effacée.')) return;
        await sources.api('agents/connections/' + encodeURIComponent(id), { method: 'DELETE' });
        await reload(); rerender(); toast('Passerelle retirée de Cockpit.'); return;
      }
      if (act === 'test') { el.disabled = true; el.textContent = 'Connexion…'; const message = await test(id); rerender(); toast(message); }
    } catch (err) { toast(err.message); rerender(); }
  });
  document.addEventListener('submit', async e => {
    const form = e.target.closest?.('[data-agents-form]'); if (!form) return;
    e.preventDefault(); e.stopPropagation();
    const fd = new FormData(form), button = form.querySelector('button:not([type])');
    const input = { kind: 'openclaw', model: 'default', name: String(fd.get('name') || '').trim(), endpoint: String(fd.get('endpoint') || '').trim(), authMode: fd.get('authMode'), ...(fd.get('id') ? { id: fd.get('id') } : {}) };
    if (fd.get('password')) input.password = String(fd.get('password'));
    if (button) { button.disabled = true; button.textContent = 'Connexion…'; }
    status(form, 'Enregistrement puis connexion à la passerelle (jusqu’à 30 secondes)…');
    try {
      const saved = await sources.api('agents/connections', { method: 'POST', body: JSON.stringify(input) });
      const message = await test(saved.id);
      agentsEditing = undefined; rerender(); toast(message);
    } catch (err) { status(form, err.message); if (button) { button.disabled = false; button.textContent = 'Réessayer'; } }
  }, true);
}
