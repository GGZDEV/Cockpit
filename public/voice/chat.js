// CO-56 : assistant général de Cockpit — conversation écrite façon ChatGPT, avec mode vocal dans la même conversation.
// Pour tout ce qui n’est pas le travail d’une tâche de projet : questions du quotidien, recherche web, questions sur
// Cockpit et actions (maison, radio, courses, point sur les projets…). Les conversations sont gardées par le serveur.
import { esc } from '../core.js';
import { richText } from '../task-chat.js';
import { createToolRunner } from './tools.js';
import { openVoice } from './voice.js';
import { radioControl } from '../radio.js';

const ICON = {
  chat: '<path d="M4 5h16v11H8l-4 4z"/>', mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>', stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>', search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>', kanban: '<rect x="4" y="5" width="4" height="14" rx="1"/><rect x="10" y="5" width="4" height="9" rx="1"/><rect x="16" y="5" width="4" height="5" rx="1"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>', check: '<path d="M5 12l5 5 9-10"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>', globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  radio: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8l10-4"/><circle cx="15" cy="14" r="2.5"/>', cart: '<path d="M3 4h2l2.5 11h11L21 7H6.5"/><circle cx="9" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/>',
};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const TOOL_LABEL = { web_rechercher: a => 'Recherche web : ' + (a.requete || ''), web_lire: a => 'Lecture : ' + (() => { try { return new URL(a.url).hostname; } catch { return a.url || ''; } })(),
  projets_point: () => 'Point sur les projets', projets_lister: () => 'Liste des projets', projets_tache: a => 'Tâche ' + (a.tache || ''), projets_creer_tache: a => 'Création de tâche : ' + (a.titre || ''),
  maison_rechercher: a => 'Maison : ' + (a.texte || a.domaine || 'appareils'), maison_commande: () => 'Commande maison', meteo: () => 'Météo', transports: () => 'Prochains départs',
  courses_lire: () => 'Liste de courses', courses_ajouter: a => 'Courses : + ' + (a.article || ''), courses_retirer: a => 'Courses : − ' + (a.article || ''), radio_jouer: a => 'Radio ' + (a.recherche || ''), radio_arreter: () => 'Radio arrêtée',
  projets_proposer_taches: () => 'Propositions de tâches', projets_creer_et_lancer: a => 'Création et lancement : ' + [].concat(a.taches || []).length + ' tâche(s)',
  cockpit_chercher: a => 'Cockpit : ' + (a.texte || ''), cockpit_lire: a => 'Lecture : ' + String(a.fichier || '').split('/').pop(), cockpit_a_traiter: () => 'À traiter', cockpit_a_venir: () => 'À venir', serveur_etat: () => 'Serveur',
  musique_etat: () => 'Spotify', musique_jouer: a => 'Spotify : ' + (a.recherche || 'lecture'), musique_commande: a => 'Spotify : ' + (a.action || ''),
  todo_lire: () => 'To-do', todo_ajouter: a => 'To-do : + ' + (a.titre || ''), todo_terminer: a => 'To-do : ✓ ' + (a.titre || ''),
  confirmer_action: () => 'Confirmation', annuler_action: () => 'Annulation' };
// CO-83 : suggestions en liste sous la saisie, chacune avec son icône.
const SUGGESTIONS = [['sun', 'Quel temps fera-t-il demain ?'], ['list', 'Fais le point sur mes projets'], ['globe', 'Comment garder ma config Cockpit d’un PC à l’autre ?'], ['radio', 'Mets France Inter'], ['cart', 'Qu’y a-t-il sur ma liste de courses ?']];
const greeting = (h = new Date().getHours()) => (h >= 5 && h < 18 ? 'Bonjour' : 'Bonsoir') + ', que puis-je faire pour vous\u00a0?';
const uid = () => (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^\w-]/g, '');

async function api(method, path, body) {
  const r = await fetch('/api/voice/' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').');
  return data;
}
// Réponse en flux : une ligne JSON par morceau ({t:'d'}, puis {t:'end'} ou {t:'err'}). Exportée pour les tests (CO-137).
export async function streamChat(messages, signal, onDelta, final = false, context = '') {
  const r = await fetch('/api/voice/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, mode: 'text', stream: true, final, ...(context ? { context } : {}) }), signal });
  if (!r.ok) { const data = await r.json().catch(() => ({})); throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').'); }
  const reader = r.body.getReader(), decoder = new TextDecoder(); let buffer = '', end = null;
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let at; while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (!line) continue;
      const m = JSON.parse(line);
      if (m.t === 'd') onDelta(m.v); else if (m.t === 'err') throw new Error(m.v); else if (m.t === 'end') end = m;
    }
  }
  if (!end) throw new Error('Réponse interrompue.');
  return end;
}
// Ce que l’on envoie au modèle : rôles et champs utiles seulement.
// La découpe ne commence jamais par une réponse d’outil orpheline.
export const apiMessages = list => { let from = Math.max(0, list.length - 60); while (from > 0 && list[from].role === 'tool') from--; return list.slice(from).map(({ role, content, tool_calls, tool_call_id, name }) => ({ role, content: content || '', ...(tool_calls ? { tool_calls } : {}), ...(tool_call_id ? { tool_call_id, name } : {}) })); };

// CO-103 : heure d’une conversation dans l’historique — « 21:04 » aujourd’hui, « hier », sinon « 9 déc. ».
export function whenLabel(iso, now = new Date()) {
  const d = new Date(iso); if (!iso || Number.isNaN(+d)) return '';
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), diff = Math.round((day(now) - day(d)) / 864e5);
  if (diff <= 0) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (diff === 1) return 'hier';
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

// CO-103 : l’assistant s’ouvre en panneau flottant à côté du rail (bas de page en feuille sur téléphone),
// sans masquer la page ; context() décrit l’écran affiché (« Projets › Cockpit ») et accompagne chaque demande.
export function attachAssistant({ sources, toast = () => {}, context = () => '' }) {
  if (typeof document === 'undefined' || document.querySelector('.voice-fab')) return;
  const fab = document.createElement('button');
  fab.className = 'voice-fab'; fab.type = 'button'; fab.innerHTML = svg('chat');
  fab.setAttribute('aria-label', 'Ouvrir l’assistant'); fab.title = 'Assistant (écrit et vocal)';
  fab.addEventListener('click', () => { if (view) view.close(); else open(); });
  fab.insertAdjacentHTML('beforeend', '<span class="voice-fab-dot" aria-hidden="true"></span>');
  document.body.append(fab);
  // CO-111 : sur téléphone, le bouton s'efface quand on fait défiler la page vers le bas (il ne cache plus le bouton
  // « + » ou l'étoile du module dessous) et revient dès qu'on remonte ou qu'on arrive en bas de la page.
  let lastY = globalThis.scrollY || 0;
  globalThis.addEventListener?.('scroll', () => {
    const y = scrollY, end = y + innerHeight >= document.documentElement.scrollHeight - 8;
    if (Math.abs(y - lastY) < 12 && !end) return;
    document.body.classList.toggle('fab-tucked', y > lastY && y > 80 && !end);
    lastY = y;
  }, { passive: true });
  let view = null, unreadId = '';
  function open() { if (view) return; view = createView(unreadId); markRead(); }
  // CO-74 : pastille « non lu » (rail et bouton flottant) seulement quand une réponse de l’assistant est plus récente
  // que la dernière lecture, commune aux appareils ; vérifiée au chargement, au retour sur l’onglet et chaque minute.
  async function checkUnread() {
    if (typeof document.hidden === 'boolean' && document.hidden) return;
    try {
      const { conversations = [], readAt = '' } = await api('GET', 'conversations');
      const fresh = view ? null : conversations.filter(c => c.lastReplyAt && c.lastReplyAt > readAt).sort((a, b) => b.lastReplyAt.localeCompare(a.lastReplyAt))[0];
      unreadId = fresh?.id || '';
      document.body.classList.toggle('has-assistant-unread', !!fresh);
    } catch { /* hors ligne : on garde l’état affiché */ }
  }
  function markRead() { document.body.classList.remove('has-assistant-unread'); unreadId = ''; api('POST', 'read').catch(() => {}); }
  checkUnread(); setInterval(checkUnread, 60000);
  document.addEventListener('visibilitychange', checkUnread);

  function createView(resumeId = '') {
    const root = document.createElement('section'), scrim = document.createElement('div');
    root.className = 'ast is-empty'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'false'); root.setAttribute('aria-label', 'Assistant Cockpit');
    scrim.className = 'ast-scrim'; scrim.setAttribute('aria-hidden', 'true');
    // CO-103 : panneau compact — en-tête (assistant, historique, nouvelle conversation, fermer), fil de discussion,
    // contexte de l’écran et saisie ; l’historique remplace le fil dans le même panneau.
    root.innerHTML = `<div class="ast-grip" aria-hidden="true"></div>
<header class="ast-top"><span class="ast-led" aria-hidden="true"></span><h2 class="ast-title">Assistant</h2><button type="button" class="ast-icon ast-hist" aria-label="Historique des conversations" aria-expanded="false" title="Historique">${svg('history')}</button><button type="button" class="ast-icon ast-new-icon" aria-label="Nouvelle conversation" title="Nouvelle conversation">${svg('edit')}</button><button type="button" class="ast-icon ast-close" aria-label="Fermer l’assistant" title="Fermer (Échap)">${svg('close')}</button></header>
<div class="ast-history" hidden><label class="ast-search">${svg('search')}<input type="search" class="ast-filter" placeholder="Rechercher une conversation" aria-label="Rechercher une conversation"></label>
<button type="button" class="ast-new">${svg('plus')}<span>Nouvelle conversation</span></button><p class="ast-side-label">Récentes</p><ol class="ast-list"></ol></div>
<div class="ast-log" aria-live="polite"></div>
<button type="button" class="ast-icon ast-bottom" aria-label="Aller au dernier message" hidden>${svg('down')}</button>
<div class="voice-confirm ast-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><p></p><div><button type="button" class="button primary" data-ast="confirm">Confirmer</button><button type="button" class="button" data-ast="cancel">Annuler</button></div></div>
<div class="ast-foot"><span class="ast-context" hidden>${svg('kanban')}<span></span></span>
<form class="ast-compose"><textarea name="text" rows="1" maxlength="8000" placeholder="Demandez n’importe quoi…" aria-label="Message à l’assistant"></textarea><button type="button" class="ast-icon ast-mic" aria-label="Passer en mode vocal" title="Mode vocal">${svg('mic')}</button><button class="ast-icon ast-send" aria-label="Envoyer">${svg('send')}</button></form></div>`;
    document.body.append(scrim, root); document.body.classList.add('ast-open');
    const $ = s => root.querySelector(s), log = $('.ast-log'), input = $('textarea'), sendBtn = $('.ast-send'), list = $('.ast-list'), confirmBox = $('.ast-confirm'), filter = $('.ast-filter'), toBottom = $('.ast-bottom'), histBtn = $('.ast-hist'), history = $('.ast-history'), contextChip = $('.ast-context');
    // Contexte : l’écran derrière le panneau, relu à chaque ouverture, envoi et retour sur le fil.
    let where = '';
    const readContext = () => { try { where = String(context() || '').replace(/\s+/g, ' ').trim().slice(0, 160); } catch { where = ''; } contextChip.hidden = !where; contextChip.lastElementChild.textContent = 'Contexte : ' + where; return where; };
    // Panneau posé à droite du rail vertical (ou au-dessus d’un rail horizontal du bas) ; la feuille du téléphone est en CSS.
    function place() {
      const rail = document.querySelector('.rail'), r = rail?.getBoundingClientRect();
      root.style.removeProperty('--ast-left'); root.style.removeProperty('--ast-bottom');
      if (!r || !r.width || !r.height) return;
      if (r.height > r.width && r.left < innerWidth / 2) root.style.setProperty('--ast-left', Math.round(r.right + 12) + 'px');
      else if (r.width >= r.height && r.top > innerHeight / 2) root.style.setProperty('--ast-bottom', Math.round(innerHeight - r.top + 12) + 'px');
    }
    place(); addEventListener('resize', place);
    const previousFocus = document.activeElement;
    let conv = { id: uid(), title: '', messages: [] }, busy = null, tools = null, toolDefs = null, closed = false;

    const runner = async () => {
      if (tools) return tools;
      toolDefs ||= (await api('GET', 'tools')).tools;
      return tools = createToolRunner({ sources, radio: radioControl, tools: toolDefs });
    };
    const save = () => api('PUT', 'conversations/' + conv.id, { title: conv.title, messages: conv.messages }).then(r => { conv.title = r.title; loadList(); }).catch(() => {});
    let all = [], listError = false;
    function drawList() {
      if (listError) { list.innerHTML = '<li class="ast-empty-list">Conversations indisponibles.</li>'; return; }
      const q = filter.value.trim().toLocaleLowerCase('fr');
      const shown = q ? all.filter(c => (c.title || '').toLocaleLowerCase('fr').includes(q)) : all;
      list.innerHTML = shown.map(c => `<li class="${c.id === conv.id ? 'is-on' : ''}"><button type="button" class="ast-conv" data-id="${esc(c.id)}" title="${esc(c.title)}"><span>${esc(c.title)}</span><time>${esc(whenLabel(c.updatedAt))}</time></button><button type="button" class="ast-icon ast-del" data-id="${esc(c.id)}" aria-label="Supprimer « ${esc(c.title)} »" title="Supprimer">${svg('trash')}</button></li>`).join('')
        || `<li class="ast-empty-list">${q ? 'Aucun résultat.' : 'Aucune conversation.'}</li>`;
    }
    async function loadList() {
      try { all = (await api('GET', 'conversations')).conversations || []; listError = false; } catch { listError = true; }
      drawList();
    }

    // Rendu : messages utilisateur en bulle, réponses en markdown léger sur toute la colonne, outils en pastilles.
    function chips(calls) { return calls.map(c => { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch {} return `<span class="ast-chip">${esc((TOOL_LABEL[c.function?.name] || (() => c.function?.name))(a))}</span>`; }).join(''); }
    function messageHTML(m, i) {
      if (m.role === 'user') return `<div class="ast-msg ast-user">${m.via === 'voice' ? '<span class="ast-via">🎙</span>' : ''}${esc(m.content).replace(/\n/g, '<br>')}</div>`;
      if (m.role === 'assistant') return `${m.tool_calls?.length ? `<div class="ast-chips">${chips(m.tool_calls)}</div>` : ''}${m.content ? `<div class="ast-msg ast-bot">${m.via === 'voice' ? '<span class="ast-via">🎙</span>' : ''}${richText(m.content)}</div><div class="ast-actions"><button type="button" class="ast-icon ast-copy" data-i="${i}" aria-label="Copier la réponse" title="Copier">${svg('copy')}</button></div>` : ''}`;
      return '';
    }
    function render() {
      const empty = !conv.messages.length;
      root.classList.toggle('is-empty', empty);
      log.innerHTML = empty ? `<div class="ast-hello"><h3>${greeting()}</h3><ul class="ast-suggest">${SUGGESTIONS.map(([, t]) => `<li><button type="button" class="ast-suggestion"><span aria-hidden="true">›</span><span>${esc(t)}</span></button></li>`).join('')}</ul></div>` : conv.messages.map(messageHTML).join('');
      for (const a of log.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      log.scrollTop = log.scrollHeight; syncBottom();
    }
    // Bouton « dernier message » quand on est remonté dans la conversation.
    const syncBottom = () => { toBottom.hidden = log.scrollHeight - log.scrollTop - log.clientHeight < 120; };
    log.addEventListener('scroll', syncBottom, { passive: true });
    toBottom.addEventListener('click', () => log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' }));
    function showPending() { const p = tools?.pending(); confirmBox.hidden = !p; if (p) confirmBox.querySelector('p').textContent = 'Confirmer : ' + p.label + ' ?'; }
    function setBusy(controller) { busy = controller; sendBtn.innerHTML = svg(busy ? 'stop' : 'send'); sendBtn.setAttribute('aria-label', busy ? 'Arrêter la réponse' : 'Envoyer'); root.classList.toggle('is-busy', !!busy); }

    // Un tour : le modèle répond (en flux), demande des outils, on les exécute, et on recommence jusqu’à la réponse.
    async function turn() {
      const controller = new AbortController(); setBusy(controller);
      const t = await runner();
      try {
        const STEPS = 8;
        // Fermer l’assistant ne coupe plus la réponse : elle se termine, s’enregistre et allume la pastille « non lu ».
        for (let step = 0; step < STEPS; step++) {
          const live = document.createElement('div'); live.className = 'ast-msg ast-bot ast-live'; live.innerHTML = '<span class="ast-dots"><i></i><i></i><i></i></span>'; log.append(live); log.scrollTop = log.scrollHeight;
          let text = '', frame = 0;
          const out = await streamChat(apiMessages(conv.messages), controller.signal, delta => {
            text += delta; cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => { live.innerHTML = richText(text); log.scrollTop = log.scrollHeight; });
          }, step === STEPS - 1, readContext());
          cancelAnimationFrame(frame);
          const msg = { role: 'assistant', content: out.content || text, at: new Date().toISOString(), ...(out.tool_calls?.length ? { tool_calls: out.tool_calls } : {}) };
          conv.messages.push(msg); if (msg.content) t.assistantSpoke(); render();
          if (!msg.tool_calls) { t.turnEnded(); showPending(); break; }
          for (const c of msg.tool_calls) {
            let args = {}; try { args = JSON.parse(c.function.arguments || '{}'); } catch {}
            const result = await t.run(c.function.name, args);
            conv.messages.push({ role: 'tool', tool_call_id: c.id, name: c.function.name, content: JSON.stringify(result).slice(0, 20000) });
          }
          showPending();
        }
      } catch (error) {
        log.querySelector('.ast-live')?.remove();
        if (error.name !== 'AbortError') conv.messages.push({ role: 'assistant', content: '⚠ ' + error.message, at: new Date().toISOString() });
        render();
      } finally { setBusy(null); log.querySelector('.ast-live')?.remove(); await save(); if (closed) checkUnread(); }
    }
    async function send(text) {
      text = text.trim(); if (!text || busy) return;
      conv.messages.push({ role: 'user', content: text, at: new Date().toISOString() }); render();
      (await runner()).heard(text);
      await turn();
    }

    root.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      if (busy) { busy.abort(); return; }
      const text = input.value; input.value = ''; input.style.height = ''; send(text);
    });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); root.querySelector('form').requestSubmit(); } });
    input.addEventListener('input', () => { input.style.height = ''; input.style.height = Math.min(input.scrollHeight, 200) + 'px'; });
    log.addEventListener('click', async event => {
      const s = event.target.closest('.ast-suggestion'); if (s) { send(s.lastElementChild.textContent); return; }
      const b = event.target.closest('.ast-copy'); if (!b) return;
      try { await navigator.clipboard.writeText(conv.messages[+b.dataset.i]?.content || ''); b.innerHTML = svg('check'); setTimeout(() => { b.innerHTML = svg('copy'); }, 1500); }
      catch { toast('Copie impossible.'); }
    });
    // Historique : remplace le fil dans le panneau ; le bouton de l’en-tête ou Échap y revient.
    function showHistory(on) {
      root.classList.toggle('is-history', on); history.hidden = !on; histBtn.setAttribute('aria-expanded', String(on));
      if (on) { filter.value = ''; loadList(); filter.focus(); } else { readContext(); input.focus(); }
    }
    histBtn.addEventListener('click', () => showHistory(history.hidden));
    filter.addEventListener('input', drawList);
    confirmBox.addEventListener('click', async event => {
      const act = event.target.closest('[data-ast]')?.dataset.ast; if (!act || !tools || busy) return;
      if (act === 'cancel') { const p = tools.cancel(); showPending(); if (p) await send('Non, annule : ' + p.label + '.'); return; }
      try { const done = await tools.confirmByTouch(); showPending(); if (done) { conv.messages.push({ role: 'user', content: 'Oui, je confirme à l’écran (« ' + done.label + ' »). Résultat : ' + JSON.stringify(done.result).slice(0, 800), at: new Date().toISOString() }); render(); await turn(); } }
      catch (error) { showPending(); toast(error.message); }
    });
    // Mode vocal : même conversation (contexte transmis), transcription ajoutée au retour.
    $('.ast-mic').addEventListener('click', () => {
      if (busy) return;
      openVoice({ sources, toast, history: conv.messages, onClose: transcript => {
        if (!transcript.length) return;
        conv.messages.push(...transcript.map(m => ({ ...m, via: 'voice', at: new Date().toISOString() }))); render(); save();
      } });
    });
    const fresh = () => { if (busy) busy.abort(); conv = { id: uid(), title: '', messages: [] }; tools?.cancel(); showPending(); render(); showHistory(false); };
    $('.ast-new').addEventListener('click', fresh); $('.ast-new-icon').addEventListener('click', fresh);
    list.addEventListener('click', async event => {
      const del = event.target.closest('.ast-del'), pick = event.target.closest('.ast-conv');
      if (del) { if (!confirm('Supprimer cette conversation ?')) return; await api('DELETE', 'conversations/' + del.dataset.id).catch(e => toast(e.message)); if (del.dataset.id === conv.id) fresh(); else loadList(); return; }
      if (pick && !busy) { try { const c = await api('GET', 'conversations/' + pick.dataset.id); conv = { id: c.id, title: c.title, messages: c.messages || [] }; tools?.cancel(); showPending(); showHistory(false); render(); } catch (e) { toast(e.message); } }
    });
    function close() {
      if (closed) return; closed = true; markRead();
      document.removeEventListener('keydown', onKey); removeEventListener('resize', place); root.remove(); scrim.remove(); document.body.classList.remove('ast-open'); view = null;
      if (root.contains(document.activeElement) || document.activeElement === document.body) previousFocus?.focus?.();
    }
    // Panneau non modal : Échap le ferme quand on y travaille (ou que rien d’autre n’a le focus), jamais pendant une boîte de dialogue.
    const onKey = event => {
      if (event.key !== 'Escape' || document.querySelector('.voice-overlay, dialog[open]')) return;
      if (!root.contains(event.target) && event.target !== document.body) return;
      if (!history.hidden) { event.preventDefault(); showHistory(false); return; }
      close();
    };
    document.addEventListener('keydown', onKey);
    $('.ast-close').addEventListener('click', close); scrim.addEventListener('click', close);
    readContext(); render(); loadList(); input.focus();
    // Ouvert depuis la pastille : on reprend la conversation qui a une réponse non lue.
    if (resumeId) api('GET', 'conversations/' + resumeId).then(c => { if (closed || busy || conv.messages.length) return; conv = { id: c.id, title: c.title, messages: c.messages || [] }; render(); loadList(); }).catch(() => {});
    return { close };
  }
}
