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
};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const TOOL_LABEL = { web_rechercher: a => 'Recherche web : ' + (a.requete || ''), web_lire: a => 'Lecture : ' + (() => { try { return new URL(a.url).hostname; } catch { return a.url || ''; } })(),
  projets_point: () => 'Point sur les projets', projets_lister: () => 'Liste des projets', projets_tache: a => 'Tâche ' + (a.tache || ''), projets_creer_tache: a => 'Création de tâche : ' + (a.titre || ''),
  maison_rechercher: a => 'Maison : ' + (a.texte || a.domaine || 'appareils'), maison_commande: () => 'Commande maison', meteo: () => 'Météo', transports: () => 'Prochains départs',
  courses_lire: () => 'Liste de courses', courses_ajouter: a => 'Courses : + ' + (a.article || ''), courses_retirer: a => 'Courses : − ' + (a.article || ''), radio_jouer: a => 'Radio ' + (a.recherche || ''), radio_arreter: () => 'Radio arrêtée',
  confirmer_action: () => 'Confirmation', annuler_action: () => 'Annulation' };
const SUGGESTIONS = ['Quel temps fera-t-il demain ?', 'Fais le point sur mes projets', 'Quoi de neuf dans l’actualité aujourd’hui ?', 'Mets France Inter', 'Qu’y a-t-il sur ma liste de courses ?'];
const uid = () => (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^\w-]/g, '');

async function api(method, path, body) {
  const r = await fetch('/api/voice/' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').');
  return data;
}
// Réponse en flux : une ligne JSON par morceau ({t:'d'}, puis {t:'end'} ou {t:'err'}).
async function streamChat(messages, signal, onDelta, final = false) {
  const r = await fetch('/api/voice/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, mode: 'text', stream: true, final }), signal });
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

export function attachAssistant({ sources, toast = () => {} }) {
  if (typeof document === 'undefined' || document.querySelector('.voice-fab')) return;
  const fab = document.createElement('button');
  fab.className = 'voice-fab'; fab.type = 'button'; fab.innerHTML = svg('chat');
  fab.setAttribute('aria-label', 'Ouvrir l’assistant'); fab.title = 'Assistant (écrit et vocal)';
  fab.addEventListener('click', () => open());
  fab.insertAdjacentHTML('beforeend', '<span class="voice-fab-dot" aria-hidden="true"></span>');
  document.body.append(fab);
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
    const root = document.createElement('div');
    root.className = 'ast'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Assistant Cockpit');
    root.innerHTML = `<aside class="ast-side" aria-label="Conversations"><button type="button" class="button ast-new">${svg('plus')} Nouvelle conversation</button><ol class="ast-list"></ol></aside>
<section class="ast-main"><header class="ast-top"><button type="button" class="ast-icon ast-menu" aria-label="Conversations" aria-expanded="false">${svg('menu')}</button><h2 class="ast-title">Assistant</h2><button type="button" class="ast-icon ast-new-icon" aria-label="Nouvelle conversation">${svg('plus')}</button><button type="button" class="ast-icon ast-close" aria-label="Fermer l’assistant">${svg('close')}</button></header>
<div class="ast-log" aria-live="polite"></div>
<div class="voice-confirm ast-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><p></p><div><button type="button" class="button primary" data-ast="confirm">Confirmer</button><button type="button" class="button" data-ast="cancel">Annuler</button></div></div>
<form class="ast-compose"><textarea name="text" rows="1" maxlength="8000" placeholder="Demandez n’importe quoi…" aria-label="Message à l’assistant"></textarea><button type="button" class="ast-icon ast-mic" aria-label="Passer en mode vocal" title="Mode vocal">${svg('mic')}</button><button class="ast-icon ast-send" aria-label="Envoyer">${svg('send')}</button></form></section>`;
    document.body.append(root); document.body.classList.add('ast-open');
    const $ = s => root.querySelector(s), log = $('.ast-log'), input = $('textarea'), sendBtn = $('.ast-send'), list = $('.ast-list'), confirmBox = $('.ast-confirm');
    const previousFocus = document.activeElement;
    let conv = { id: uid(), title: '', messages: [] }, busy = null, tools = null, toolDefs = null, closed = false;

    const runner = async () => {
      if (tools) return tools;
      toolDefs ||= (await api('GET', 'tools')).tools;
      return tools = createToolRunner({ sources, radio: radioControl, tools: toolDefs });
    };
    const save = () => api('PUT', 'conversations/' + conv.id, { title: conv.title, messages: conv.messages }).then(r => { conv.title = r.title; if (!closed) $('.ast-title').textContent = r.title; loadList(); }).catch(() => {});
    async function loadList() {
      try {
        const { conversations } = await api('GET', 'conversations');
        list.innerHTML = conversations.map(c => `<li class="${c.id === conv.id ? 'is-on' : ''}"><button type="button" class="ast-conv" data-id="${esc(c.id)}">${esc(c.title)}</button><button type="button" class="ast-icon ast-del" data-id="${esc(c.id)}" aria-label="Supprimer « ${esc(c.title)} »">${svg('trash')}</button></li>`).join('') || '<li class="ast-empty-list">Aucune conversation.</li>';
      } catch { list.innerHTML = '<li class="ast-empty-list">Conversations indisponibles.</li>'; }
    }

    // Rendu : messages utilisateur en texte brut, réponses en markdown léger, outils en pastilles.
    function chips(calls) { return calls.map(c => { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch {} return `<span class="ast-chip">${esc((TOOL_LABEL[c.function?.name] || (() => c.function?.name))(a))}</span>`; }).join(''); }
    function messageHTML(m) {
      if (m.role === 'user') return `<div class="ast-msg ast-user">${m.via === 'voice' ? '<span class="ast-via">🎙</span>' : ''}${esc(m.content).replace(/\n/g, '<br>')}</div>`;
      if (m.role === 'assistant') return `${m.tool_calls?.length ? `<div class="ast-chips">${chips(m.tool_calls)}</div>` : ''}${m.content ? `<div class="ast-msg ast-bot">${m.via === 'voice' ? '<span class="ast-via">🎙</span>' : ''}${richText(m.content)}</div>` : ''}`;
      return '';
    }
    function render() {
      log.innerHTML = conv.messages.length ? conv.messages.map(messageHTML).join('')
        : `<div class="ast-hello"><h3>Bonjour, que puis-je faire pour vous ?</h3><p>Questions du quotidien, actualité, maison, radio, courses, point sur vos projets… à l’écrit ou à la voix.</p><div class="ast-suggest">${SUGGESTIONS.map(t => `<button type="button" class="ast-chip ast-suggestion">${esc(t)}</button>`).join('')}</div></div>`;
      $('.ast-title').textContent = conv.title || 'Assistant';
      for (const a of log.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      log.scrollTop = log.scrollHeight;
    }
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
          }, step === STEPS - 1);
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
    log.addEventListener('click', event => { const s = event.target.closest('.ast-suggestion'); if (s) send(s.textContent); });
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
    const fresh = () => { if (busy) busy.abort(); conv = { id: uid(), title: '', messages: [] }; tools?.cancel(); showPending(); render(); loadList(); root.classList.remove('side-open'); input.focus(); };
    $('.ast-new').addEventListener('click', fresh); $('.ast-new-icon').addEventListener('click', fresh);
    $('.ast-menu').addEventListener('click', () => { const on = root.classList.toggle('side-open'); $('.ast-menu').setAttribute('aria-expanded', String(on)); });
    list.addEventListener('click', async event => {
      const del = event.target.closest('.ast-del'), pick = event.target.closest('.ast-conv');
      if (del) { if (!confirm('Supprimer cette conversation ?')) return; await api('DELETE', 'conversations/' + del.dataset.id).catch(e => toast(e.message)); if (del.dataset.id === conv.id) fresh(); else loadList(); return; }
      if (pick && !busy) { try { const c = await api('GET', 'conversations/' + pick.dataset.id); conv = { id: c.id, title: c.title, messages: c.messages || [] }; tools?.cancel(); showPending(); render(); loadList(); root.classList.remove('side-open'); } catch (e) { toast(e.message); } }
    });
    function close() {
      if (closed) return; closed = true; markRead();
      document.removeEventListener('keydown', onKey); root.remove(); document.body.classList.remove('ast-open'); view = null; previousFocus?.focus?.();
    }
    const onKey = event => { if (event.key === 'Escape' && !document.querySelector('.voice-overlay')) close(); };
    document.addEventListener('keydown', onKey);
    $('.ast-close').addEventListener('click', close);
    render(); loadList(); input.focus();
    // Ouvert depuis la pastille : on reprend la conversation qui a une réponse non lue.
    if (resumeId) api('GET', 'conversations/' + resumeId).then(c => { if (closed || busy || conv.messages.length) return; conv = { id: c.id, title: c.title, messages: c.messages || [] }; render(); loadList(); }).catch(() => {});
    return { close };
  }
}
