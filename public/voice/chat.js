// CO-56 : assistant général de Cockpit — conversation écrite façon ChatGPT, avec mode vocal dans la même conversation.
// Pour tout ce qui n’est pas le travail d’une tâche de projet : questions du quotidien, recherche web, questions sur
// Cockpit et actions (maison, radio, courses, point sur les projets…). Les conversations sont gardées par le serveur.
import { esc } from '../core.js';
import { richText } from '../task-chat.js';
import { createToolRunner } from './tools.js';
import { openVoice } from './voice.js';
import { radioControl } from '../radio.js';
import { proxmoxModel } from '../proxmox.js';

const ICON = {
  chat: '<path d="M4 5h16v11H8l-4 4z"/>', mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>', stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', menu: '<path d="M4 8h16M4 16h10"/>', trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>', wave: '<path d="M6 10v4M10 7v10M14 9v6M18 11v2"/>', search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  radio: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="m7 8 10-5"/><circle cx="15" cy="14" r="2.5"/><path d="M6 13h4M6 16h4"/>', cart: '<path d="M6 7h14l-2 8H8z"/><path d="M6 7 5 3H2"/><circle cx="9" cy="20" r="1"/><circle cx="17" cy="20" r="1"/>',
};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const TOOL_LABEL = { web_rechercher: a => 'Recherche web : ' + (a.requete || ''), web_lire: a => 'Lecture : ' + (() => { try { return new URL(a.url).hostname; } catch { return a.url || ''; } })(),
  projets_point: () => 'Point sur les projets', projets_lister: () => 'Liste des projets', projets_tache: a => 'Tâche ' + (a.tache || ''), projets_creer_tache: a => 'Création de tâche : ' + (a.titre || ''),
  maison_rechercher: a => 'Maison : ' + (a.texte || a.domaine || 'appareils'), maison_commande: () => 'Commande maison', meteo: () => 'Météo', transports: () => 'Prochains départs',
  courses_lire: () => 'Liste de courses', courses_ajouter: a => 'Courses : + ' + (a.article || ''), courses_retirer: a => 'Courses : − ' + (a.article || ''), radio_jouer: a => 'Radio ' + (a.recherche || ''), radio_arreter: () => 'Radio arrêtée',
  spotify_lecture: () => 'Spotify', spotify_commande: a => 'Spotify : ' + ({ lecture: 'lecture', pause: 'pause', suivant: 'suivant', precedent: 'précédent' }[a.action] || a.action || ''), serveur_etat: () => 'État du serveur',
  confirmer_action: () => 'Confirmation', annuler_action: () => 'Annulation' };
const SUGGESTIONS = [['sun', 'Quel temps fera-t-il demain ?'], ['folder', 'Fais le point sur mes projets'], ['globe', 'Quoi de neuf dans l’actualité aujourd’hui ?'], ['radio', 'Mets France Inter'], ['cart', 'Qu’y a-t-il sur ma liste de courses ?']];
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
  document.body.append(fab);
  let view = null;
  function open() { if (!view) view = createView(); }

  function createView() {
    const root = document.createElement('div');
    root.className = 'ast'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Assistant Cockpit');
    root.innerHTML = `<aside class="ast-side" aria-label="Conversations"><div class="ast-side-head"><h2>Assistant</h2><label class="ast-search">${svg('search')}<input type="search" placeholder="Rechercher" aria-label="Rechercher une conversation"></label></div><button type="button" class="button ast-new">${svg('edit')} <span>Nouvelle conversation</span></button><ol class="ast-list"></ol></aside>
<section class="ast-main"><header class="ast-top"><button type="button" class="ast-icon ast-menu" aria-label="Conversations" aria-expanded="false">${svg('menu')}</button><h2 class="ast-title">Assistant</h2><button type="button" class="ast-icon ast-new-icon" aria-label="Nouvelle conversation">${svg('edit')}</button><button type="button" class="ast-icon ast-close" aria-label="Fermer l’assistant">${svg('close')}</button></header>
<div class="ast-log" aria-live="polite"></div>
<div class="voice-confirm ast-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><p></p><div><button type="button" class="button primary" data-ast="confirm">Confirmer</button><button type="button" class="button" data-ast="cancel">Annuler</button></div></div>
<form class="ast-compose"><textarea name="text" rows="1" maxlength="8000" placeholder="Demandez n’importe quoi…" aria-label="Message à l’assistant"></textarea><button type="button" class="ast-icon ast-mic" aria-label="Passer en mode vocal" title="Mode vocal">${svg('mic')}</button><button class="ast-icon ast-send" aria-label="Envoyer">${svg('send')}</button></form></section><div class="ast-scrim" aria-hidden="true"></div>`;
    document.body.append(root); document.body.classList.add('ast-open');
    const $ = s => root.querySelector(s), log = $('.ast-log'), input = $('textarea'), sendBtn = $('.ast-send'), list = $('.ast-list'), confirmBox = $('.ast-confirm');
    const previousFocus = document.activeElement;
    let conv = { id: uid(), title: '', messages: [] }, busy = null, tools = null, toolDefs = null, closed = false, convs = [];
    // CO-64 : sur téléphone (ou écran étroit), présentation façon appli de chat mobile — le bouton rond
    // de la saisie lance le mode vocal tant que le champ est vide, puis devient « envoyer ».
    const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width:820px)') : null;
    const compact = () => document.body.dataset.profile === 'phone' || !!narrow?.matches;
    const onResize = () => { root.classList.toggle('is-compact', compact()); syncSend(); };

    const runner = async () => {
      if (tools) return tools;
      toolDefs ||= (await api('GET', 'tools')).tools;
      return tools = createToolRunner({ sources, radio: radioControl, tools: toolDefs , system: () => proxmoxModel(sources) });
    };
    const save = () => api('PUT', 'conversations/' + conv.id, { title: conv.title, messages: conv.messages }).then(r => { conv.title = r.title; if (!closed) $('.ast-title').textContent = r.title; loadList(); }).catch(() => {});
    async function loadList() {
      try {
        convs = (await api('GET', 'conversations')).conversations; drawList();
      } catch { list.innerHTML = '<li class="ast-empty-list">Conversations indisponibles.</li>'; }
    }
    function drawList() {
      const q = $('.ast-search input').value.trim().toLowerCase();
      const shown = q ? convs.filter(c => String(c.title || '').toLowerCase().includes(q)) : convs;
      list.innerHTML = shown.map(c => `<li class="${c.id === conv.id ? 'is-on' : ''}"><button type="button" class="ast-conv" data-id="${esc(c.id)}">${esc(c.title)}</button><button type="button" class="ast-icon ast-del" data-id="${esc(c.id)}" aria-label="Supprimer « ${esc(c.title)} »">${svg('trash')}</button></li>`).join('') || `<li class="ast-empty-list">${q ? 'Aucun résultat.' : 'Aucune conversation.'}</li>`;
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
        : `<div class="ast-hello"><h3>Bonjour, que puis-je faire pour vous ?</h3><p>Questions du quotidien, actualité, maison, radio, courses, point sur vos projets… à l’écrit ou à la voix.</p><div class="ast-suggest">${SUGGESTIONS.map(([icon, t]) => `<button type="button" class="ast-chip ast-suggestion">${svg(icon)}<span>${esc(t)}</span></button>`).join('')}</div></div>`;
      $('.ast-title').textContent = conv.title || 'Assistant';
      for (const a of log.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      log.scrollTop = log.scrollHeight;
    }
    function showPending() { const p = tools?.pending(); confirmBox.hidden = !p; if (p) confirmBox.querySelector('p').textContent = 'Confirmer : ' + p.label + ' ?'; }
    function setBusy(controller) { busy = controller; root.classList.toggle('is-busy', !!busy); syncSend(); }
    function syncSend() {
      const empty = !input.value.trim(), voice = !busy && empty && compact();
      const [icon, label] = busy ? ['stop', 'Arrêter la réponse'] : voice ? ['wave', 'Passer en mode vocal'] : [compact() ? 'up' : 'send', 'Envoyer'];
      if (sendBtn.dataset.icon !== icon) { sendBtn.innerHTML = svg(icon); sendBtn.dataset.icon = icon; }
      sendBtn.setAttribute('aria-label', label); root.classList.toggle('is-empty', empty);
    }

    // Un tour : le modèle répond (en flux), demande des outils, on les exécute, et on recommence jusqu’à la réponse.
    async function turn() {
      const controller = new AbortController(); setBusy(controller);
      const t = await runner();
      try {
        const STEPS = 8;
        for (let step = 0; step < STEPS && !closed; step++) {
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
      } finally { setBusy(null); log.querySelector('.ast-live')?.remove(); save(); }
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
      if (!input.value.trim() && compact()) { startVoice(); return; }
      const text = input.value; input.value = ''; input.style.height = ''; syncSend(); send(text);
    });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); root.querySelector('form').requestSubmit(); } });
    input.addEventListener('input', () => { input.style.height = ''; input.style.height = Math.min(input.scrollHeight, 200) + 'px'; syncSend(); });
    log.addEventListener('click', event => { const s = event.target.closest('.ast-suggestion'); if (s) send(s.textContent); });
    confirmBox.addEventListener('click', async event => {
      const act = event.target.closest('[data-ast]')?.dataset.ast; if (!act || !tools || busy) return;
      if (act === 'cancel') { const p = tools.cancel(); showPending(); if (p) await send('Non, annule : ' + p.label + '.'); return; }
      try { const done = await tools.confirmByTouch(); showPending(); if (done) { conv.messages.push({ role: 'user', content: 'Oui, je confirme à l’écran (« ' + done.label + ' »). Résultat : ' + JSON.stringify(done.result).slice(0, 800), at: new Date().toISOString() }); render(); await turn(); } }
      catch (error) { showPending(); toast(error.message); }
    });
    // Mode vocal : même conversation (contexte transmis), transcription ajoutée au retour.
    $('.ast-mic').addEventListener('click', () => startVoice());
    function startVoice() {
      if (busy) return;
      openVoice({ sources, toast, history: conv.messages, onClose: transcript => {
        if (!transcript.length) return;
        conv.messages.push(...transcript.map(m => ({ ...m, via: 'voice', at: new Date().toISOString() }))); render(); save();
      } });
    }
    const fresh = () => { if (busy) busy.abort(); conv = { id: uid(), title: '', messages: [] }; tools?.cancel(); showPending(); render(); loadList(); side(false); if (!compact()) input.focus(); };
    $('.ast-new').addEventListener('click', fresh); $('.ast-new-icon').addEventListener('click', fresh);
    const side = on => { root.classList.toggle('side-open', on); $('.ast-menu').setAttribute('aria-expanded', String(on)); };
    $('.ast-menu').addEventListener('click', () => side(!root.classList.contains('side-open')));
    $('.ast-scrim').addEventListener('click', () => side(false));
    $('.ast-search input').addEventListener('input', drawList);
    list.addEventListener('click', async event => {
      const del = event.target.closest('.ast-del'), pick = event.target.closest('.ast-conv');
      if (del) { if (!confirm('Supprimer cette conversation ?')) return; await api('DELETE', 'conversations/' + del.dataset.id).catch(e => toast(e.message)); if (del.dataset.id === conv.id) fresh(); else loadList(); return; }
      if (pick && !busy) { try { const c = await api('GET', 'conversations/' + pick.dataset.id); conv = { id: c.id, title: c.title, messages: c.messages || [] }; tools?.cancel(); showPending(); render(); loadList(); side(false); } catch (e) { toast(e.message); } }
    });
    function close() {
      if (closed) return; closed = true; busy?.abort();
      document.removeEventListener('keydown', onKey); narrow?.removeEventListener?.('change', onResize); root.remove(); document.body.classList.remove('ast-open'); view = null; previousFocus?.focus?.();
    }
    const onKey = event => { if (event.key !== 'Escape' || document.querySelector('.voice-overlay')) return; if (root.classList.contains('side-open')) side(false); else close(); };
    document.addEventListener('keydown', onKey);
    $('.ast-close').addEventListener('click', close);
    narrow?.addEventListener?.('change', onResize); onResize();
    render(); loadList(); if (!compact()) input.focus();
    return { close };
  }
}
