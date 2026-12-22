// CO-128 : Paramètres › Serveur Proxmox — tout se règle ici, sans fichier ni variable d'environnement.
// Adresse, jeton API (lecture seule), certificat autosigné, seuils d'alerte et invités ignorés sont envoyés au
// serveur Cockpit (/api/proxmox/settings), qui vérifie l'accès avant d'enregistrer. Le secret ne revient jamais.
import { esc, icon } from './core.js';

const state = { settings: null, error: '', loading: false, at: 0, message: '' };

async function call(route, { method = 'GET', body } = {}) {
  const r = await fetch('/api/proxmox/' + route, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout?.(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Serveur Cockpit indisponible (' + r.status + ').');
  return j;
}
function load(rerender, force = false) {
  if (state.loading || (!force && state.at && Date.now() - state.at < 60000)) return;
  state.loading = true; state.at = Date.now();
  // Pas de nouveau rendu pendant une saisie dans le formulaire : il effacerait ce qui est tapé.
  const typing = () => !!document.activeElement?.closest?.('[data-proxmox-form]');
  call('settings').then(s => { state.settings = s; state.error = ''; }).catch(e => { state.error = e.message; }).finally(() => { state.loading = false; if (!typing()) rerender(); });
}

export function proxmoxSettingsCard(rerender = () => {}) {
  load(rerender);
  const s = state.settings, tag = (on, label) => `<span class="settings-status ${on ? 'is-on' : ''}">${esc(label)}</span>`;
  const ok = s?.status?.ok, label = !s ? (state.error ? 'Indisponible' : 'Chargement…') : s.source === 'none' ? 'Non configuré' : ok ? 'Connecté' : s.status?.noRights ? 'Droits manquants' : s.status?.error ? 'Erreur' : 'Configuré';
  const head = `<div class="settings-service"><span class="settings-service-icon">${icon('server')}</span><div><h4>Serveur Proxmox</h4><p>Tuile serveur du bureau et alertes de « À traiter » : nœuds, VM, stockage, disques, sauvegardes.</p></div>${tag(!!ok, label)}</div>`;
  if (!s) return `<section class="settings-card" data-proxmox-card>${head}<p class="settings-help">${esc(state.error || 'Lecture des réglages…')}</p></section>`;
  const env = s.source === 'env' ? '<p class="settings-help">Réglé aujourd’hui par le fichier de configuration du serveur. Enregistrer ici le remplace.</p>' : '';
  const status = s.status?.error ? `<p class="settings-help pvx-set-error">Dernier essai : ${esc(s.status.error)}</p>` : '';
  const help = `<details class="pvx-set-help"><summary>Créer un jeton en lecture seule dans Proxmox</summary><ol>
    <li>Dans l’interface Proxmox : <b>Datacenter › Permissions › API Tokens › Add</b>.</li>
    <li>Utilisateur <code>root@pam</code> (ou un compte dédié), Token ID <code>cockpit</code>, laissez « Privilege Separation » cochée, puis <b>Add</b>.</li>
    <li>Copiez le <b>Token ID</b> (<code>root@pam!cockpit</code>) et le <b>Secret</b> : il n’est affiché qu’une fois.</li>
    <li><b>Datacenter › Permissions › Add › API Token Permission</b> : chemin <code>/</code>, jeton <code>root@pam!cockpit</code>, rôle <b>PVEAuditor</b> (lecture seule).</li>
    <li>Avec un compte autre que <code>root@pam</code>, donnez aussi ce rôle au compte : <b>Add › User Permission</b>.</li>
  </ol></details>`;
  const form = `<form data-proxmox-form class="settings-ha-form" autocomplete="off"><div class="settings-list">
    <label class="settings-field">Adresse de Proxmox<input name="url" type="url" required value="${esc(s.url || '')}" placeholder="https://192.168.1.253:8006" spellcheck="false"></label>
    <label class="settings-field">Identifiant du jeton (Token ID)<input name="tokenId" required value="${esc(s.tokenId || '')}" placeholder="root@pam!cockpit" spellcheck="false"></label>
    <label class="settings-field">Secret du jeton<input name="secret" type="password" autocomplete="new-password" placeholder="${s.hasSecret ? 'Enregistré · laisser vide pour le garder' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}" ${s.hasSecret ? '' : 'required'} spellcheck="false"></label>
    <label class="settings-row"><span><span>Certificat autosigné accepté</span><small>Proxmox utilise le sien par défaut : à laisser activé.</small></span><input class="settings-switch" name="insecure" type="checkbox" role="switch" ${s.insecure !== false ? 'checked' : ''}></label>
    <label class="settings-field">Alerte stockage au-delà de (%)<input name="storageWarn" type="number" min="50" max="99" step="1" value="${esc(s.storageWarn ?? 85)}"></label>
    <label class="settings-field">Sauvegarde trop ancienne après (jours)<input name="backupDays" type="number" min="1" max="90" step="1" value="${esc(s.backupDays ?? 7)}"></label>
    <label class="settings-field">VM et conteneurs sans alerte de sauvegarde (numéros)<input name="ignore" value="${esc((s.ignore || []).join(', '))}" placeholder="ex. 101, 102" spellcheck="false"></label>
  </div>${help}<div class="form-status" role="status" data-proxmox-status>${esc(state.message)}</div>
  <div class="settings-buttons"><button class="button primary settings-pill">${s.source === 'settings' ? 'Enregistrer et vérifier' : 'Relier Proxmox'}</button>${s.source !== 'none' ? '<button type="button" class="button settings-pill" data-proxmox-act="test">Tester</button>' : ''}${s.source === 'settings' ? '<button type="button" class="button settings-pill" data-proxmox-act="forget">Oublier</button>' : ''}</div></form>`;
  return `<section class="settings-card" data-proxmox-card>${head}${env}${status}${s.canSave === false ? '<p class="settings-help">Le serveur Cockpit n’a pas de dossier d’état : réglages impossibles à enregistrer.</p>' : form}</section>`;
}

export function bindProxmoxSettings({ toast, rerender, refreshTile }) {
  const say = (form, text) => { state.message = text; const box = form?.querySelector('[data-proxmox-status]'); if (box) box.textContent = text; };
  document.addEventListener('click', async e => {
    const el = e.target.closest?.('[data-proxmox-act]'); if (!el) return;
    e.preventDefault();
    const form = el.closest('form');
    try {
      if (el.dataset.proxmoxAct === 'test') {
        el.disabled = true; say(form, 'Connexion à Proxmox…');
        const r = await call('settings/test', { method: 'POST', body: {} });
        say(form, r.noRights ? r.error : r.ok ? `Connecté : Proxmox ${r.version || ''}, ${r.nodes} nœud${r.nodes > 1 ? 's' : ''}, ${r.guests} VM et conteneurs.` : 'Échec : ' + r.error);
        el.disabled = false; return;
      }
      if (el.dataset.proxmoxAct === 'forget') {
        if (!confirm('Oublier les réglages Proxmox (adresse et jeton) enregistrés dans Cockpit ?')) return;
        state.settings = (await call('settings', { method: 'DELETE' })).settings; state.message = '';
        refreshTile(); rerender(); toast('Réglages Proxmox oubliés.');
      }
    } catch (err) { say(form, err.message); el.disabled = false; }
  });
  document.addEventListener('submit', async e => {
    const form = e.target.closest?.('[data-proxmox-form]'); if (!form) return;
    e.preventDefault(); e.stopPropagation();
    const fd = new FormData(form), button = form.querySelector('button:not([type])');
    const body = { url: String(fd.get('url') || '').trim(), tokenId: String(fd.get('tokenId') || '').trim(), secret: String(fd.get('secret') || '').trim(), insecure: fd.get('insecure') === 'on',
      storageWarn: Number(fd.get('storageWarn')), backupDays: Number(fd.get('backupDays')), ignore: String(fd.get('ignore') || '') };
    if (button) { button.disabled = true; button.textContent = 'Vérification…'; }
    say(form, 'Vérification de l’accès à Proxmox…');
    try {
      const r = await call('settings', { method: 'PUT', body });
      state.settings = r.settings; state.at = Date.now();
      state.message = r.test.noRights ? 'Enregistré. ' + r.test.error : `Enregistré. Proxmox ${r.test.version || ''} : ${r.test.nodes} nœud${r.test.nodes > 1 ? 's' : ''}, ${r.test.guests} VM et conteneurs.`;
      refreshTile(); rerender(); toast(r.test.noRights ? 'Proxmox répond, mais le jeton n’a pas les droits.' : 'Proxmox relié à Cockpit.');
    } catch (err) { say(form, err.message); if (button) { button.disabled = false; button.textContent = 'Réessayer'; } }
  }, true);
}
