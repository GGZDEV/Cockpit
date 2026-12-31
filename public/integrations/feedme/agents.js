'use strict';

(() => {
  const root = document.getElementById('agent-space');
  const state = { connections: [], conversations: [], contacts: [], selected: null, thread: null };
  const streams = new Map(), drafts = new Map(), replies = new Map();
  const modelCatalogs = new Map();
  // Messages typed while the agent works: sent in order once it is free.
  const queues = new Map(), flushing = new Set();
  // CO-163 : brouillons et messages en attente survivent à un changement de page ou à un rechargement, qui recréent ce cadre.
  const KEPT = 'cockpit.agents.drafts';
  const keep = () => {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify({
        drafts: [...drafts].filter(([, text]) => text),
        queues: [...queues].filter(([, items]) => items.length).map(([id, items]) => [id, items.map(({ text, reply, files }) => ({ text, reply, files: files?.length || 0 }))]),
      }));
    } catch { /* stockage indisponible : la saisie reste à l'écran */ }
  };
  // Message non parti : il revient dans la saisie, devant ce qui y a été écrit entre-temps.
  const giveBack = (id, text) => { if (text) { drafts.set(id, [text, drafts.get(id)].filter(Boolean).join('\n\n')); keep(); } };
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT)) || {};
    for (const [id, text] of kept.drafts || []) drafts.set(id, text);
    for (const [id, items] of kept.queues || []) for (const { text, reply, files } of items) {
      // Pièces jointes perdues avec le cadre : le texte seul ne part pas sans elles.
      if (files) giveBack(id, text); else queues.set(id, [...(queues.get(id) || []), { text, reply, files: [] }]);
    }
  } catch { /* rien de gardé */ }
  // Files waiting in the composer, per thread: { fileName, mimeType, size, content (base64), preview }.
  const pendingFiles = new Map();
  const MAX_FILES = 4, MAX_FILE_BYTES = 10 * 1024 * 1024, MAX_TOTAL_BYTES = 25 * 1024 * 1024;
  let loaded = false, search = '', refreshTimer, menuAnchor = null;
  // CO-150 : une conversation = une session. Dernier contenu lu (affichage immédiat), agents dépliés et place de lecture, par session.
  const cache = new Map(), expanded = new Set(), allSessions = new Set(), places = new Map();
  // Lecture en cours : suivre la fin ou non, premier message non lu, réponses arrivées plus bas.
  let view = { follow: true, placed: false, unread: 0, newFrom: '', missed: 0, lastTop: 0, tail: '' }, openToken = 0;
  let richText = null;
  const richReady = import('../../task-chat.js').then(module => { richText = module.richText; }).catch(() => {}); // sans lui : texte brut
  const LAST = 'cockpit.agents.last', wide = () => matchMedia('(min-width:800px)').matches;
  const fingers = matchMedia('(hover:none) and (pointer:coarse)'); // clavier à l'écran : Entrée va à la ligne, le bouton envoie
  const loading = () => !!state.thread?.loadingHistory;
  const request = (url, options) => api('/api/agents' + url, options);
  const element = selector => root.querySelector(selector);
  const connection = () => state.connections.find(c => c.id === state.selected);
  const unreadOf = id => state.contacts.reduce((sum, c) => sum + (c.connectionId === id ? c.unread || 0 : 0), 0);
  const connectionLabel = c => { const n = unreadOf(c.id); return c.name + (n ? ` · ${n} non lu${n > 1 ? 's' : ''}` : ''); };
  const agentId = thread => thread?.agentId || thread?.remote?.agentId;
  const contactFor = id => state.contacts.find(c => c.connectionId === state.selected && c.agentId === id);
  const agentName = id => contactFor(id)?.name || connection()?.catalog?.agents.find(agent => agent.id === id)?.name || id || connection()?.name || 'Agent';
  // Tinted initials for agents without a photo or a chosen colour.
  const tints = [['#18233a', '#9dbbff'], ['#251d36', '#c9aeff'], ['#2e2416', '#f2b862'], ['#16291f', '#7fddb0'], ['#33181c', '#ff9a9f'], ['#1e1e22', '#c8c8ce']];
  const tintFor = id => tints[[...String(id || '')].reduce((sum, char) => sum + char.charCodeAt(0), 0) % tints.length];
  const avatar = id => {
    const contact = contactFor(id);
    if (contact?.photo) return `<img src="${escAttr(contact.photo)}" alt="" draggable="false">`;
    const text = contact?.emoji || agentName(id).slice(0, 1).toUpperCase();
    const [bg, fg] = contact?.color ? [contact.color, 'var(--text)'] : tintFor(id);
    return `<span class="messenger-initial" style="background:${escAttr(bg)};color:${escAttr(fg)}">${esc(text)}</span>`;
  };
  const shortModel = id => String(id || '').split('/').pop();
  const providerTone = id => ({ openai: '#10a37f', anthropic: '#d97757', google: '#4f8cff', gemini: '#4f8cff' })[String(id || '').split('/')[0].toLowerCase()] || 'var(--text-faint)';
  const busy = thread => !!thread && (thread.active || streams.has(thread.id));
  const workingSince = thread => streams.get(thread.id)?.startedAt
    || Date.parse([...(thread.messages || [])].reverse().find(m => m.role === 'user')?.createdAt || '') || 0;
  const elapsed = since => { const s = Math.max(0, Math.floor((Date.now() - since) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const contactPath = thread => '/connections/' + thread.connectionId + '/contacts/' + agentId(thread);
  // CO-120 : un agent a plusieurs sessions OpenClaw (fil principal, Telegram, sessions créées dans Cockpit…).
  // CO-150 : chacune se lit et s'écrit à part ; seules les connexions sans sessions gardent un fil unique.
  const loadThread = async thread => thread.sessionView
    ? { ...await request('/conversations/' + thread.id), sessionView: true }
    : request(contactPath(thread));
  const isBlank = c => c.title === 'Nouvelle conversation' && !c.preview && !c.isMain && !c.contact;
  const sessionsOf = id => state.conversations.filter(c => c.connectionId === state.selected && (c.agentId || c.remote?.agentId) === id && (!isBlank(c) || c.id === state.thread?.id))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const sourceLabel = source => ({ telegram: 'Telegram', whatsapp: 'WhatsApp', discord: 'Discord', signal: 'Signal', slack: 'Slack', cockpit: 'Cockpit', feedme: 'Cockpit', webchat: 'Web', cron: 'Programmé', openclaw: 'OpenClaw' })[String(source || '').toLowerCase()] || source || 'OpenClaw';
  const sessionTitle = c => c.isMain ? 'Session principale' : c.contact ? 'Discussion Cockpit' : c.title && c.title !== 'Nouvelle conversation' ? c.title : 'Nouvelle session';
  const sessionSource = c => c.remote?.sessionKey?.includes(':cockpit:') ? 'cockpit' : c.source;
  const safely = fn => async (...args) => { try { await fn(...args); } catch (error) { showToast(error.message, 'error'); } };
  const status = text => { const label = element('[data-agent-status]'); if (label) label.textContent = text; };
  const clock = value => value ? new Date(value).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
  const dayLabel = value => {
    const date = new Date(value), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 864e5);
    return days === 0 ? 'Aujourd’hui' : days === 1 ? 'Hier' : date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  };
  // Dans les listes : l'heure pour aujourd'hui, sinon le jour (une heure seule laissait croire à un message du jour).
  const when = value => {
    if (!value) return '';
    const label = dayLabel(value);
    return label === 'Aujourd’hui' ? clock(value) : label === 'Hier' ? label : new Date(value).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  };
  // Aperçu d'une ligne : sans la syntaxe Markdown.
  const plain = text => String(text || '').replace(/```\w*/g, ' ').replace(/^\s*\|?[\s:|-]+\|\s*$/gm, ' ').replace(/^\s*(#{1,6}|>|[-*•])\s+/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|`|~~/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const isOpen = () => !root.hidden && document.visibilityState === 'visible';

  async function refresh() {
    const data = await request('/');
    state.connections = data.connections; state.conversations = data.conversations; state.contacts = data.contacts || [];
    if (!state.connections.some(c => c.id === state.selected)) state.selected = [...state.connections].sort((a, b) => unreadOf(b.id) - unreadOf(a.id))[0]?.id || null; // CO-149 : à l'ouverture, la connexion qui a des messages non lus
    const selected = connection();
    if (selected?.kind === 'openclaw' && selected.gateway?.state === 'connected' && !selected.catalog) {
      try { selected.catalog = await request('/connections/' + selected.id + '/agents'); state.contacts = (await request('/')).contacts || []; } catch { /* Existing threads remain available. */ }
    }
    const count = state.contacts.reduce((sum, contact) => sum + (contact.unread || 0), 0);
    for (const option of element('[data-connection]')?.options || []) { const c = state.connections.find(x => x.id === option.value); if (c) option.textContent = connectionLabel(c); }
    const badge = document.querySelector('[data-inbox-badge]'); badge.textContent = count || ''; badge.hidden = !count;
  }
  function rows() {
    const wanted = search.trim().toLowerCase();
    return state.contacts.filter(contact => contact.connectionId === state.selected)
      .map(row => ({ ...row, matches: wanted ? sessionsOf(row.agentId).filter(c => `${sessionTitle(c)} ${c.preview}`.toLowerCase().includes(wanted)) : [] }))
      .filter(row => !wanted || row.matches.length || `${row.name} ${row.originalName} ${row.preview}`.toLowerCase().includes(wanted))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.name.localeCompare(b.name));
  }
  const unreadBadge = n => n ? `<span class="messenger-count" aria-hidden="true">${n}</span>` : '';
  function sessionRow(c) {
    const current = state.thread?.id === c.id, meta = isBlank(c) ? 'Aucun message' : [sourceLabel(sessionSource(c)), when(c.updatedAt), c.readOnly ? 'lecture seule' : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="agent-session ${current ? 'selected' : ''} ${c.unread ? 'unread' : ''}" data-open-session="${escAttr(c.id)}" ${current ? 'aria-current="true"' : ''} title="${escAttr(sessionTitle(c))}"><span class="agent-session-copy"><strong>${esc(sessionTitle(c))}</strong><small>${esc(meta)}</small></span>${c.active ? '<span class="messenger-pulse" aria-label="au travail"></span>' : ''}${unreadBadge(c.unread)}</button>`;
  }
  // Colonne de gauche : les agents et, sous l'agent ouvert, ses sessions.
  function renderList() {
    const list = element('[data-chat-list]'); if (!list) return;
    const openclaw = connection()?.kind === 'openclaw', shownMax = 6;
    const html = rows().map(row => {
      const id = row.agentId, sessions = openclaw ? sessionsOf(id) : [], current = agentId(state.thread) === id;
      const open = openclaw && (row.matches.length > 0 || expanded.has(id));
      const preview = plain(row.preview) || (row.active ? 'Travaille…' : 'Aucun message pour l’instant');
      const label = row.name + (row.active ? ' · au travail' : '') + (row.unread ? ` · ${row.unread} non lu${row.unread > 1 ? 's' : ''}` : '');
      let listed = row.matches.length ? row.matches : sessions;
      if (!row.matches.length && !allSessions.has(id) && listed.length > shownMax + 1) listed = listed.filter((c, i) => i < shownMax || c.unread || c.id === state.thread?.id);
      const hidden = row.matches.length ? 0 : sessions.length - listed.length;
      return `<div class="agent-group ${open ? 'open' : ''}"><div class="agent-row ${current ? 'selected' : ''}"><button type="button" class="messenger-contact ${row.unread ? 'unread' : ''} ${row.active ? 'working' : ''}" data-chat="${escAttr(id)}" aria-label="${escAttr(label)}"><span class="messenger-avatar-wrap"><span class="messenger-avatar">${avatar(id)}</span>${row.active ? '<span class="messenger-presence" aria-hidden="true"></span>' : ''}</span><span class="messenger-contact-copy"><span class="messenger-contact-title"><strong>${esc(row.name)}</strong><time>${esc(when(row.updatedAt))}</time></span><span class="messenger-preview-row"><span class="messenger-preview ${row.preview || row.active ? '' : 'is-empty'}">${row.active ? '<span class="messenger-pulse" aria-hidden="true"></span>' : ''}<span>${esc(preview)}</span></span>${unreadBadge(row.unread)}</span></span></button>${openclaw ? `<button type="button" class="agent-expand" data-expand="${escAttr(id)}" aria-expanded="${open}" aria-label="${open ? 'Masquer' : 'Afficher'} les sessions de ${escAttr(row.name)}" title="${sessions.length} session${sessions.length > 1 ? 's' : ''}">${icon('i-chevron')}</button>` : ''}</div>
        ${open ? `<div class="agent-sessions" role="group" aria-label="Sessions de ${escAttr(row.name)}">${listed.map(sessionRow).join('')}${hidden > 0 ? `<button type="button" class="agent-session-more" data-more="${escAttr(id)}">Voir ${hidden} session${hidden > 1 ? 's' : ''} de plus</button>` : ''}${row.matches.length ? '' : `<button type="button" class="agent-session-more" data-new-session="${escAttr(id)}">${icon('i-plus', 'ic-sm')}Nouvelle session</button>`}</div>` : ''}</div>`;
    }).join('') || '<p class="agent-help">Aucun agent trouvé.</p>';
    if (list.dataset.ready && list.lastHTML === html) return; // rien de changé : ni clic perdu ni survol qui clignote
    const top = list.scrollTop, focused = list.contains(document.activeElement) ? ['chat', 'openSession', 'expand', 'more', 'newSession'].map(k => [k, document.activeElement.dataset[k]]).find(([, v]) => v) : null;
    list.innerHTML = html; list.lastHTML = html; list.dataset.ready = '1'; list.scrollTop = top;
    if (focused) [...list.querySelectorAll('button')].find(b => b.dataset[focused[0]] === focused[1])?.focus({ preventScroll: true });
  }
  async function listClick(event) {
    const button = event.target.closest('button'); if (!button) return;
    const { chat, openSession: session, expand, more, newSession: fresh } = button.dataset;
    if (chat) await openAgent(chat);
    else if (session) await openSession(session);
    else if (expand) { if (expanded.has(expand)) expanded.delete(expand); else expanded.add(expand); renderList(); }
    else if (more) { allSessions.add(more); renderList(); }
    else if (fresh) await newSession(fresh);
  }
  const messageKey = m => m.id || m.viewId || `${m.role}|${m.timestamp || m.createdAt || ''}`;
  const markdown = text => richText ? richText(text) : `<p class="is-raw">${esc(text)}</p>`;
  function messageBody(node, text) {
    node.innerHTML = markdown(text);
    node.querySelectorAll('pre').forEach(pre => {
      const box = document.createElement('div'); box.className = 'agent-code'; pre.replaceWith(box);
      box.innerHTML = `<div class="agent-code-head"><span>${esc(pre.querySelector('code')?.dataset.lang || 'code')}</span><button type="button" class="message-action" data-copy-code>${icon('i-copy')}Copier</button></div>`; box.append(pre);
    });
  }
  function messageNode(message, { head, stamp, live }) {
    const fromUser = message.role === 'user', article = document.createElement('article');
    article.className = 'agent-message ' + (fromUser ? 'from-user' : 'from-agent') + (head ? '' : ' is-follow');
    if (!fromUser && head) {
      const line = document.createElement('div'); line.className = 'agent-message-head';
      line.innerHTML = `<span class="messenger-avatar small">${avatar(agentId(state.thread))}</span><strong>${esc(agentName(agentId(state.thread)))}</strong>${stamp ? `<time>${esc(clock(stamp))}</time>` : ''}`;
      article.append(line);
    }
    if (message.attachments?.length) {
      const files = document.createElement('div'); files.className = 'agent-message-files';
      files.innerHTML = message.attachments.map(file => fileChip(file, false)).join(''); article.append(files);
    }
    if (message.content || !message.attachments?.length) { const content = document.createElement('div'); content.className = 'agent-message-content'; messageBody(content, message.content || 'Réponse interrompue.'); article.append(content); }
    if (message.error) { const note = document.createElement('small'); note.className = 'agent-message-error'; note.textContent = message.error; article.append(note); }
    if (live) return article;
    const actions = document.createElement('div'); actions.className = 'agent-message-actions';
    if (stamp && (fromUser || !head)) { const time = document.createElement('time'); time.textContent = clock(stamp); actions.append(time); }
    if (!fromUser && message.conversationId && !message.readOnly && !state.thread.sessionView) {
      const reply = document.createElement('button'); reply.type = 'button'; reply.className = 'message-action'; reply.innerHTML = `${icon('i-reply')}Répondre`;
      reply.addEventListener('click', () => { replies.set(state.thread.id, message); renderReply(); element('[data-prompt]').focus(); }); actions.append(reply);
    }
    if (message.content) {
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'message-action'; copy.innerHTML = `${icon('i-copy')}Copier`;
      copy.addEventListener('click', safely(async () => { await navigator.clipboard.writeText(message.content); showToast('Message copié.'); })); actions.append(copy);
    }
    if (actions.children.length) article.append(actions);
    return article;
  }
  const htmlNode = (tag, className, html) => { const node = document.createElement(tag); node.className = className; node.innerHTML = html; return node; };
  // Ce que montre la conversation : des blocs { key, make } ; un bloc dont la clé n'a pas changé garde son élément.
  function blocks(thread) {
    const out = [], name = agentName(agentId(thread));
    const messages = (thread.messages || []).filter(m => m.content?.trim() || m.attachments?.length || ['failed', 'interrupted'].includes(m.status));
    if (!messages.length && !busy(thread)) {
      if (thread.loadingHistory) return [{ key: 'loading', make: () => htmlNode('div', 'messenger-loading', '<span class="agent-spinner" aria-hidden="true"></span>Chargement de la session…') }];
      return [{ key: 'welcome', make: () => htmlNode('div', 'messenger-welcome', `<span class="messenger-avatar large">${avatar(agentId(thread))}</span><h2>${esc(name)}</h2><p>${thread.sessionView ? 'Cette session est vide. Votre premier message la démarre,<br>sans rien reprendre des autres.' : 'Le début de votre conversation.'}</p>`) }];
    }
    if (messages.length && !thread.loadingHistory) out.push({ key: 'start|' + !!thread.more, make: () => htmlNode('p', 'messenger-start', thread.more ? 'Seuls les derniers messages de cette session sont affichés.' : 'Début de la session') });
    let lastDay, previous;
    for (const message of messages) {
      const stamp = message.timestamp || message.createdAt, valid = stamp && !Number.isNaN(new Date(stamp).valueOf()), day = valid ? dayLabel(stamp) : null, key = messageKey(message);
      if (day && day !== lastDay) { out.push({ key: 'day|' + day, make: () => htmlNode('div', 'messenger-day', `<span>${esc(day)}</span>`) }); lastDay = day; previous = null; }
      if (view.newFrom === key) { out.push({ key: 'new', make: () => htmlNode('div', 'messenger-new-mark', '<span>Nouveaux messages</span>') }); previous = null; }
      const head = message.role === 'user' || previous?.role !== message.role || (valid && new Date(stamp) - new Date(previous.stamp) > 18e5);
      const live = message.status === 'streaming', options = { head, live, stamp: valid ? stamp : null };
      out.push({ key: live ? 'live|' + thread.id : ['m', key, head, message.status, message.error || '', message.content, message.attachments?.length || 0, !!richText].join('|'), live: live ? message.content : null, make: () => messageNode(message, options) });
      previous = { role: message.role, stamp };
    }
    if (busy(thread)) {
      const since = workingSince(thread);
      out.push({ key: 'working|' + since, make: () => { const card = htmlNode('section', 'agent-working', `<span class="agent-spinner" aria-hidden="true"></span><span class="agent-working-label">${esc(name)} travaille</span>${since ? `<time data-elapsed="${since}">${elapsed(since)}</time>` : ''}`); card.setAttribute('aria-label', 'Progression de l’agent'); return card; } });
    }
    return out;
  }
  // Seuls les blocs nouveaux ou modifiés touchent la page : la molette, la sélection et la place de lecture restent en l'état.
  function renderMessages() {
    const list = element('[data-messages]'), thread = state.thread; if (!list || !thread) return;
    const old = list.blocks || new Map(), next = new Map(), order = [];
    for (const block of blocks(thread)) {
      let key = block.key; while (next.has(key)) key += '+';
      const node = old.get(key) || block.make();
      if (block.live !== undefined && block.live !== null && node.liveText !== block.live) { if (old.has(key)) messageBody(node.querySelector('.agent-message-content'), block.live); node.liveText = block.live; }
      next.set(key, node); order.push(node);
    }
    for (const [key, node] of old) if (next.get(key) !== node) node.remove();
    let cursor = list.firstChild;
    for (const node of order) if (node === cursor) cursor = cursor.nextSibling; else list.insertBefore(node, cursor);
    list.blocks = next;
    const last = [...(thread.messages || [])].reverse().find(m => m.role === 'assistant' && m.content && m.status !== 'streaming'), tail = last ? last.content.slice(0, 200) + last.content.length : '';
    if (!view.placed && !(thread.loadingHistory && !thread.messages.length)) place(list, thread);
    else if (view.follow) toBottom(list);
    else if (tail && view.tail && tail !== view.tail) view.missed++;
    view.tail = tail; updateJump();
    status(thread.historyError || (thread.readOnly ? 'Cette conversation est en lecture seule.' : ''));
    renderComposerState(); renderQueued(); renderModels();
    if (!busy(thread) && queues.get(thread.id)?.length) setTimeout(() => flushQueue().catch(error => showToast(error.message, 'error')), 0);
  }
  // Pendant l'écriture d'une réponse : un rendu par image au plus.
  let frame = 0;
  const renderSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; renderMessages(); }); };
  const fromEnd = list => list.scrollHeight - list.scrollTop - list.clientHeight;
  function toBottom(list) { view.follow = true; view.missed = 0; list.scrollTop = list.scrollHeight; view.lastTop = list.scrollTop; }
  // À l'ouverture : le premier message non lu, sinon l'endroit quitté, sinon la dernière question en haut de l'écran
  // (la réponse se lit depuis son début) ; un échange court se cale en bas.
  function place(list, thread) {
    if (view.unread && !thread.loadingHistory) {
      const answers = thread.messages.filter(m => m.role === 'assistant' && m.content?.trim()), first = answers[Math.max(0, answers.length - view.unread)];
      view.unread = 0;
      if (first) { view.newFrom = messageKey(first); return renderMessages(); }
    }
    if (view.unread) return; // le contenu gardé en mémoire s'affiche ; la place se décide avec les messages à jour
    view.placed = true;
    const kept = places.get(thread.id), mark = list.querySelector('.messenger-new-mark') || [...list.querySelectorAll('.from-user')].at(-1);
    if (kept && !view.newFrom && kept.count === thread.messages.length) list.scrollTop = kept.top;
    else if (mark) list.scrollTop += mark.getBoundingClientRect().top - list.getBoundingClientRect().top - 44;
    else list.scrollTop = list.scrollHeight;
    view.lastTop = list.scrollTop; view.follow = fromEnd(list) < 24;
  }
  function onScroll(list) {
    const top = list.scrollTop, end = fromEnd(list);
    if (end < 24) { view.follow = true; view.missed = 0; } else if (top < view.lastTop) view.follow = false;
    view.lastTop = top; updateJump();
  }
  function updateJump() {
    const button = element('[data-jump]'), list = element('[data-messages]'); if (!button || !list) return;
    button.hidden = fromEnd(list) < 160;
    button.querySelector('span').textContent = view.missed ? `${view.missed} nouveau${view.missed > 1 ? 'x' : ''} message${view.missed > 1 ? 's' : ''}` : 'Derniers messages';
    button.classList.toggle('has-new', view.missed > 0);
  }
  // Send / stop / hint follow the thread state: while the agent works, a new
  // message is queued and sent at the end of the step.
  function renderComposerState() {
    const thread = state.thread, input = element('[data-prompt]'), sendButton = element('[data-send]');
    if (!thread || !input || !sendButton) return;
    const working = busy(thread);
    sendButton.disabled = loading() || thread.readOnly || (!input.value.trim() && !pendingFiles.get(thread.id)?.length);
    sendButton.setAttribute('aria-label', working ? 'Mettre en attente' : 'Envoyer');
    element('[data-stop]').hidden = !streams.has(thread.id);
    element('[data-composer-hint]').textContent = working ? 'Sera envoyé à la fin de l’étape' : 'Maj + Entrée : nouvelle ligne';
    element('.messenger-chat-header .messenger-presence').hidden = !working;
  }
  const fileSize = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1).replace('.', ',').replace(',0', '')} Mo` : `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  const readDataUrl = blob => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Lecture du fichier impossible.')); reader.readAsDataURL(blob); });
  // Draws an image into a JPEG no larger than `side` pixels.
  async function shrinkImage(file, side, quality) {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#141415'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    } finally { bitmap.close(); }
  }
  async function addFiles(list) {
    const thread = state.thread; if (!thread || thread.readOnly || !list?.length) return;
    const current = pendingFiles.get(thread.id) || [];
    for (const original of [...list]) {
      if (current.length >= MAX_FILES) { showToast(`${MAX_FILES} pièces jointes au maximum par message.`, 'error'); break; }
      let file = original, mimeType = original.type || 'application/octet-stream', fileName = original.name || 'fichier';
      const image = /^image\/(jpeg|png|webp|bmp)$/.test(mimeType);
      // Large photos are resized before sending: the agent sees them just as well.
      if (image && file.size > 4 * 1024 * 1024) {
        try { file = await shrinkImage(original, 2560, .85); mimeType = 'image/jpeg'; fileName = fileName.replace(/\.\w+$/, '') + '.jpg'; } catch { file = original; }
      }
      if (file.size > MAX_FILE_BYTES) { showToast(`« ${fileName} » dépasse ${fileSize(MAX_FILE_BYTES)}.`, 'error'); continue; }
      if (current.reduce((sum, item) => sum + item.size, 0) + file.size > MAX_TOTAL_BYTES) { showToast(`Les pièces jointes dépassent ${fileSize(MAX_TOTAL_BYTES)} au total.`, 'error'); break; }
      const content = String(await readDataUrl(file)).split(',')[1] || '';
      if (!content) { showToast(`« ${fileName} » est vide.`, 'error'); continue; }
      let preview = '';
      if (mimeType.startsWith('image/')) { try { preview = await readDataUrl(await shrinkImage(file, 240, .72)); } catch { /* Shown as a file chip instead. */ } }
      current.push({ fileName, mimeType, size: file.size, content, preview });
    }
    if (state.thread?.id !== thread.id) return;
    pendingFiles.set(thread.id, current); renderPendingFiles(); element('[data-prompt]')?.focus();
  }
  // One attachment, in the composer tray or in a sent bubble.
  const fileChip = (file, removable, index) => {
    const name = file.fileName || file.name || 'fichier';
    const label = `${name} · ${fileSize(file.size || 0)}`;
    const remove = removable ? `<button type="button" class="agent-file-remove" data-remove-file="${index}" aria-label="Retirer ${escAttr(name)}">${icon('i-x', 'ic-sm')}</button>` : '';
    return file.preview
      ? `<span class="agent-file is-image" title="${escAttr(label)}"><img src="${escAttr(file.preview)}" alt="${escAttr(name)}">${remove}</span>`
      : `<span class="agent-file" title="${escAttr(label)}">${icon('i-file')}<span class="agent-file-name">${esc(name)}</span><span class="agent-file-size">${esc(fileSize(file.size || 0))}</span>${remove}</span>`;
  };
  function renderPendingFiles() {
    const tray = element('[data-attachments]'), thread = state.thread; if (!tray || !thread) return;
    const files = pendingFiles.get(thread.id) || [];
    tray.hidden = !files.length;
    tray.innerHTML = files.map((file, index) => fileChip(file, true, index)).join('');
    tray.querySelectorAll('[data-remove-file]').forEach(button => button.addEventListener('click', () => { files.splice(Number(button.dataset.removeFile), 1); renderPendingFiles(); element('[data-prompt]')?.focus(); }));
    renderComposerState();
  }
  function renderQueued() {
    const panel = element('[data-queued]'), thread = state.thread; if (!panel || !thread) return;
    const queue = queues.get(thread.id) || [];
    panel.hidden = !queue.length;
    panel.innerHTML = queue.map((item, index) => `<div class="agent-queued-item"><span><strong>En attente</strong>${esc([item.files?.length ? `${item.files.length} pièce${item.files.length > 1 ? 's' : ''} jointe${item.files.length > 1 ? 's' : ''}` : '', item.text.slice(0, 150)].filter(Boolean).join(' · '))}</span><button type="button" class="ghost-btn" data-unqueue="${index}" aria-label="Retirer ce message de la file">${icon('i-x', 'ic-sm')}</button></div>`).join('');
    panel.querySelectorAll('[data-unqueue]').forEach(button => button.addEventListener('click', () => { queue.splice(Number(button.dataset.unqueue), 1); keep(); renderQueued(); }));
  }
  function enqueue(thread, item) {
    if (!queues.has(thread.id)) queues.set(thread.id, []);
    queues.get(thread.id).push(item); keep(); renderQueued();
  }
  async function flushQueue() {
    const thread = state.thread;
    if (!thread || busy(thread) || loading() || thread.readOnly || flushing.has(thread.id)) return;
    const item = queues.get(thread.id)?.shift(); if (!item) return; keep();
    flushing.add(thread.id); renderQueued();
    try {
      await send(null, item.text, item.reply, item.files);
      if (item.text.startsWith('/model ')) await loadModels(thread, true);
    } finally { flushing.delete(thread.id); setTimeout(() => flushQueue().catch(() => {}), 0); }
  }
  function renderModels() {
    const thread = state.thread; if (!thread) return;
    const catalog = modelCatalogs.get(thread.id);
    const label = catalog?.loading && !catalog.current ? 'Chargement…' : shortModel(catalog?.current) || 'Modèle';
    root.querySelectorAll('[data-model-label]').forEach(node => { node.textContent = label; });
    root.querySelectorAll('[data-model-open]').forEach(button => button.setAttribute('aria-label', `Modèle : ${catalog?.current || 'par défaut'}. Changer de modèle`));
    const dot = element('[data-model-dot]'); if (dot) dot.style.background = providerTone(catalog?.current);
    const menu = element('[data-model-menu]'); if (!menu || menu.hidden) return;
    const options = [{ id: 'default', name: 'Par défaut de l’agent' }, ...(catalog?.models || [])];
    menu.innerHTML = `<div class="agent-model-menu-head"><span id="agent-model-title">Modèle du fil</span><button type="button" class="ghost-btn" data-refresh-models aria-label="Actualiser les modèles" title="Actualiser les modèles" ${catalog?.loading ? 'disabled' : ''}>${icon('i-refresh', 'ic-sm')}</button></div>
      <div role="listbox" aria-labelledby="agent-model-title">${catalog?.loading && !catalog.models ? '<p class="agent-model-empty">Chargement…</p>' : options.map(m => `<button type="button" role="option" class="agent-model-option ${m.id === 'default' ? 'is-default' : ''}" data-model="${escAttr(m.id)}" aria-selected="${m.id === catalog?.current}" ${thread.readOnly ? 'disabled' : ''}>${m.id === 'default' ? '' : `<span class="agent-model-dot" style="background:${providerTone(m.id)}"></span>`}<span>${esc(m.id === 'default' ? m.name : m.id)}</span>${m.id === catalog?.current ? icon('i-check') : ''}</button>`).join('')}</div>
      <p class="agent-model-note" role="status">${esc(catalog?.error || (busy(thread) ? 'Appliqué à la fin de l’étape en cours. Le fil et son historique sont conservés.' : 'Appliqué au prochain message. Le fil et son historique sont conservés.'))}</p>`;
    menu.querySelector('[data-refresh-models]').addEventListener('click', safely(() => loadModels(thread, true)));
    menu.querySelectorAll('[data-model]').forEach(option => option.addEventListener('click', safely(() => chooseModel(option.dataset.model))));
  }
  function openModelMenu(anchor) {
    const menu = element('[data-model-menu]'), chat = element('.messenger-chat'); if (!menu || !chat) return;
    if (!menu.hidden && menuAnchor === anchor) { closeModelMenu(); return; }
    menuAnchor = anchor; menu.hidden = false; renderModels();
    root.querySelectorAll('[data-model-open]').forEach(button => button.setAttribute('aria-expanded', String(button === anchor)));
    const box = chat.getBoundingClientRect(), at = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(at.left - box.left - 6, box.width - menu.offsetWidth - 8)) + 'px';
    const above = at.top - box.top > box.bottom - at.bottom;
    menu.style.top = above ? '' : (at.bottom - box.top + 6) + 'px';
    menu.style.bottom = above ? (box.bottom - at.top + 6) + 'px' : '';
    (menu.querySelector('[aria-selected=true]') || menu.querySelector('[data-model]'))?.focus();
    if (!modelCatalogs.has(state.thread.id)) loadModels(state.thread).catch(() => {});
  }
  function closeModelMenu(restoreFocus = false) {
    const menu = element('[data-model-menu]'); if (!menu || menu.hidden) return;
    menu.hidden = true;
    root.querySelectorAll('[data-model-open]').forEach(button => button.setAttribute('aria-expanded', 'false'));
    if (restoreFocus) menuAnchor?.focus();
    menuAnchor = null;
  }
  async function chooseModel(model) {
    const thread = state.thread, catalog = modelCatalogs.get(thread.id);
    closeModelMenu(true);
    if (!model || model === catalog?.current || (model !== 'default' && !catalog?.models?.some(m => m.id === model))) return;
    if (busy(thread)) { enqueue(thread, { text: '/model ' + model }); showToast('Changement de modèle appliqué à la fin de l’étape.'); return; }
    await send(null, '/model ' + model);
    await loadModels(thread, true);
  }
  async function loadModels(thread, force = false) {
    if (connection()?.kind !== 'openclaw' || (!force && modelCatalogs.has(thread.id))) return;
    if (modelCatalogs.get(thread.id)?.loading) return;
    modelCatalogs.set(thread.id, { ...modelCatalogs.get(thread.id), loading: true });
    if (state.thread?.id === thread.id) renderModels();
    try { modelCatalogs.set(thread.id, await request('/conversations/' + thread.id + '/models')); }
    catch (error) { modelCatalogs.set(thread.id, { error: 'Modèles indisponibles : ' + error.message }); }
    if (state.thread?.id === thread.id) renderModels();
  }
  function rememberDraft() {
    if (!state.thread || !element('[data-prompt]')) return;
    drafts.set(state.thread.id, element('[data-prompt]').value); keep();
    const list = element('[data-messages]');
    if (view.placed) { if (view.follow) places.delete(state.thread.id); else places.set(state.thread.id, { top: list.scrollTop, count: state.thread.messages.length }); }
  }
  async function acknowledge(thread) {
    if (!isOpen() || state.thread?.id !== thread.id || !thread.receiptIds?.length) return;
    const ids = thread.receiptIds; thread.receiptIds = [];
    await request(thread.sessionView ? '/conversations/' + thread.id + '/read' : contactPath(thread) + '/read', { method: 'POST', json: { ids } });
  }
  function closeSessionMenu(restoreFocus = false) {
    const menu = element('[data-session-menu]'); if (!menu || menu.hidden) return;
    menu.hidden = true; const trigger = element('[data-session-open]'); trigger?.setAttribute('aria-expanded', 'false'); if (restoreFocus) trigger?.focus();
  }
  function toggleSessionMenu(anchor) {
    const menu = element('[data-session-menu]'), chat = element('.messenger-chat'), thread = state.thread; if (!menu || !chat || !thread) return;
    if (!menu.hidden) { closeSessionMenu(); return; }
    closeModelMenu();
    const id = agentId(thread), sessions = sessionsOf(id);
    menu.innerHTML = `<div class="agent-model-menu-head"><span>Sessions de ${esc(agentName(id))}</span></div>
      <div class="agent-session-list">${sessions.map(c => `<button type="button" role="menuitemradio" class="agent-model-option is-default" data-session="${escAttr(c.id)}" aria-checked="${!!thread.sessionView && thread.id === c.id}"><span><strong>${esc(sessionTitle(c))}</strong><small>${esc([sourceLabel(sessionSource(c)), when(c.updatedAt), c.readOnly ? 'lecture seule' : ''].filter(Boolean).join(' · '))}</small></span>${c.unread ? `<span class="messenger-count">${c.unread}</span>` : ''}${c.active ? '<span class="messenger-pulse" aria-label="au travail"></span>' : ''}</button>`).join('')}</div>
      <button type="button" role="menuitem" class="agent-model-option is-default agent-session-new" data-session-new>${icon('i-plus', 'ic-sm')}<span>Nouvelle session</span></button>
      <p class="agent-model-note">Une nouvelle session repart d’un contexte vierge chez l’agent. Les autres restent disponibles ici.</p>`;
    menu.hidden = false; anchor.setAttribute('aria-expanded', 'true');
    const box = chat.getBoundingClientRect(), at = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(at.left - box.left - 6, box.width - menu.offsetWidth - 8)) + 'px'; menu.style.top = (at.bottom - box.top + 6) + 'px'; menu.style.bottom = '';
    menu.querySelectorAll('[data-session]').forEach(button => button.addEventListener('click', safely(async () => { closeSessionMenu(); await openSession(button.dataset.session); })));
    menu.querySelector('[data-session-new]').addEventListener('click', safely(async () => { closeSessionMenu(); await newSession(id); }));
    (menu.querySelector('[aria-checked=true]') || menu.querySelector('button'))?.focus();
  }
  // Ouvre un fil tout de suite (contenu gardé en mémoire ou « Chargement… »), puis le met à jour ; un autre clic entre-temps l'emporte.
  async function show(descriptor) {
    const token = ++openToken, id = descriptor.id, streaming = streams.get(id)?.thread;
    rememberDraft(); closeSessionMenu();
    state.thread = streaming || cache.get(id) || { ...descriptor, messages: [], loadingHistory: true };
    expanded.add(agentId(state.thread));
    view = { follow: true, placed: false, unread: descriptor.unread || 0, newFrom: '', missed: 0, lastTop: 0, tail: '' };
    try { localStorage.setItem(LAST, JSON.stringify({ connection: state.selected, session: id })); } catch { /* stockage indisponible */ }
    render(); if (wide()) element('[data-prompt]')?.focus({ preventScroll: true });
    if (streaming) return;
    try {
      const fresh = await loadThread(state.thread);
      if (token !== openToken || streams.has(id)) return;
      state.thread = fresh; cache.set(id, fresh); renderMessages(); renderHeader(); await acknowledge(fresh); await refresh();
      if (token === openToken) { state.thread.stamp = stampOf(id); renderList(); renderHeader(); }
    } catch (error) {
      if (token !== openToken) return;
      state.thread = { ...state.thread, loadingHistory: false, historyError: error.message }; renderMessages();
    }
  }
  async function openSession(id) {
    const known = state.conversations.find(c => c.id === id); if (!known) throw new Error('Session introuvable. Actualisez la page.');
    await show({ ...known, sessionView: true });
  }
  // Un clic sur l'agent ouvre sa session non lue, sinon la plus récente.
  async function openAgent(id) {
    if (connection().kind !== 'openclaw') {
      const known = contactFor(id)?.id || (await request('/conversations', { method: 'POST', json: { connectionId: state.selected } })).id;
      return show({ id: known, connectionId: state.selected, agentId: id, unread: contactFor(id)?.unread || 0 });
    }
    if (agentId(state.thread) === id && state.thread.sessionView) { if (expanded.has(id)) expanded.delete(id); else expanded.add(id); renderList(); return; }
    const sessions = sessionsOf(id);
    const target = sessions.find(c => c.unread) || sessions[0] || await request('/threads/open', { method: 'POST', json: { connectionId: state.selected, agentId: id } });
    if (!sessions.length) await refresh();
    await openSession(target.id);
  }
  async function newSession(agent) {
    const blank = state.conversations.find(c => c.connectionId === state.selected && c.agentId === agent && isBlank(c));
    const id = blank?.id || (await request('/conversations', { method: 'POST', json: { connectionId: state.selected, agentId: agent } })).id;
    if (!blank) await refresh();
    await openSession(id);
  }
  function renderHeader() {
    const thread = state.thread, box = element('[data-chat-context]'); if (!thread || !box) return;
    const known = state.conversations.find(c => c.id === thread.id) || thread;
    const label = element('[data-session-open] span'); if (label) label.textContent = sessionTitle(known);
    box.textContent = thread.sessionView && !isBlank(known) ? [sourceLabel(sessionSource(known)), known.updatedAt ? when(known.updatedAt) : ''].filter(Boolean).join(' · ') : '';
  }
  function leaveThread() { rememberDraft(); openToken++; state.thread = null; render(); }
  // Téléphone, page entière : le geste « retour » referme la conversation, comme le bouton (layers.js de l'application autour).
  const layers = () => { try { return document.documentElement.dataset.page === '1' && parent.MetaBoardLayers; } catch { return null; } };
  addEventListener('pagehide', () => layers()?.closeLayer('agents'));
  function render() {
    const selected = connection(), thread = state.thread, gateway = selected?.gateway;
    if (thread && !wide()) layers()?.openLayer('agents', leaveThread); else layers()?.closeLayer('agents');
    const connected = selected?.kind !== 'openclaw' || gateway?.state === 'connected';
    const kept = element('[data-messages]'), keptTop = kept?.dataset.thread === thread?.id && view.placed ? kept.scrollTop : null, sideTop = element('[data-chat-list]')?.scrollTop || 0;
    root.className = 'agent-space messenger' + (thread ? ' has-thread' : ''); menuAnchor = null;
    const stateLabel = selected ? connected ? 'Connecté' : gateway?.state === 'connecting' ? 'Connexion…' : 'Hors connexion' : '';
    root.innerHTML = `<div class="messenger-top"><h2>Agents</h2>${stateLabel ? `<button type="button" class="messenger-connection-state ${connected ? 'online' : gateway?.state === 'connecting' ? 'pending' : 'offline'}" data-settings title="Réglages de la connexion" aria-label="${escAttr(stateLabel + ' · réglages de la connexion')}">${esc(stateLabel)}</button>` : ''}<span class="messenger-top-spacer"></span><button type="button" class="messenger-tool messenger-new" data-add title="Ajouter une connexion" aria-label="Ajouter une connexion">${icon('i-plus')}Connexion</button></div>
      <div class="messenger-layout"><aside class="messenger-sidebar"><div class="messenger-sidebar-tools">${state.connections.length > 1 ? `<select data-connection aria-label="Connexion">${state.connections.map(c => `<option value="${escAttr(c.id)}" ${selected?.id === c.id ? 'selected' : ''}>${esc(connectionLabel(c))}</option>`).join('')}</select>` : ''}${selected?.kind === 'openclaw' && !connected ? `<div class="messenger-alert"><span class="messenger-alert-icon">${icon('i-alert')}</span><div class="messenger-alert-copy"><strong>${esc(selected.name || 'OpenClaw')} déconnecté</strong><span>${gateway?.state === 'awaiting_approval' ? 'Approuvez Cockpit sur votre passerelle.' : gateway?.state === 'connecting' ? 'Connexion en cours…' : 'Reconnectez Cockpit à votre passerelle.'}</span></div><button type="button" class="btn primary" data-connect>${gateway?.state === 'awaiting_approval' ? 'Vérifier' : 'Connecter'}</button></div>` : ''}<label class="field messenger-search">${icon('i-search')}<input type="search" data-search aria-label="Rechercher une conversation" placeholder="Rechercher" value="${escAttr(search)}"><kbd aria-hidden="true">Ctrl K</kbd></label></div><div class="messenger-contacts" data-chat-list aria-label="Conversations"></div></aside>
      <section class="messenger-chat" aria-label="Discussion">${thread ? `<header class="messenger-chat-header"><button type="button" class="messenger-icon-btn messenger-back" data-back aria-label="Retour aux conversations">${icon('i-chevron-left')}</button><span class="messenger-avatar-wrap"><span class="messenger-avatar medium">${avatar(agentId(thread))}</span><span class="messenger-presence" aria-hidden="true" hidden></span></span><div class="messenger-chat-title"><h3>${esc(agentName(agentId(thread)))}</h3><div class="messenger-chat-sub">${thread.sessionView ? `<button type="button" class="agent-model-trigger agent-session-trigger" data-session-open aria-haspopup="menu" aria-expanded="false" title="Changer de session"><span>${esc(sessionTitle(thread))}</span>${icon('i-chevron', 'ic-sm')}</button>` : ''}<span class="messenger-chat-context" data-chat-context></span></div></div>${thread.sessionView ? `<button type="button" class="messenger-tool messenger-new-session" data-new-here title="Nouvelle session avec cet agent" aria-label="Nouvelle session">${icon('i-plus')}<span>Nouvelle session</span></button>` : ''}<button type="button" class="messenger-icon-btn" data-profile aria-label="Options de la conversation" title="Nom et photo dans Cockpit">${icon('i-more')}</button></header><div class="agent-scroll"><div class="agent-messages" data-messages data-thread="${escAttr(thread.id)}" tabindex="0" role="log" aria-live="polite" aria-label="Messages avec ${escAttr(agentName(agentId(thread)))}"></div><button type="button" class="agent-jump" data-jump hidden>${icon('i-chevron', 'ic-sm')}<span>Derniers messages</span></button></div><p class="agent-status" data-agent-status role="status"></p><form class="agent-composer" data-composer><div class="messenger-reply-target" data-reply hidden></div><div class="agent-queued" data-queued hidden></div><div class="agent-attachments" data-attachments aria-label="Pièces jointes" hidden></div><input type="file" data-file-input multiple hidden><textarea data-prompt aria-label="Message à ${escAttr(agentName(agentId(thread)))}" placeholder="Écrire à ${escAttr(agentName(agentId(thread)))}…" rows="1" maxlength="32000" ${thread.readOnly ? 'disabled' : ''}></textarea><div class="agent-composer-foot">${thread.readOnly ? '' : `<button type="button" class="agent-attach" data-attach aria-label="Joindre un fichier ou une photo" title="Joindre un fichier ou une photo (ou collez / glissez-la ici)">${icon('i-paperclip')}</button>`}${selected.kind === 'openclaw' ? `<button type="button" class="agent-model-chip" data-model-open aria-haspopup="listbox" aria-expanded="false"><span class="agent-model-dot" data-model-dot></span><span data-model-label>Modèle</span>${icon('i-chevron', 'ic-sm')}</button>` : ''}<span class="agent-composer-hint" data-composer-hint></span><button type="button" class="agent-stop" data-stop hidden title="Arrêter la réception. L’agent distant peut continuer ses actions.">${'<span aria-hidden="true"></span>'}Arrêter</button><button type="submit" class="agent-send" data-send aria-label="Envoyer" disabled>${icon('i-arrow-up')}</button></div></form><div class="agent-model-menu" data-model-menu hidden></div><div class="agent-model-menu agent-session-menu" data-session-menu role="menu" hidden></div>` : `<div class="messenger-welcome"><span class="agent-orb">${icon('i-sparkle')}</span><h2>Vos agents, vos conversations.</h2><p>Choisissez un agent : ses sessions s’affichent sous son nom.</p></div>`}</section></div><section class="agent-setup" data-setup hidden aria-label="Réglages de connexion"></section>`;
    renderList(); element('[data-chat-list]').scrollTop = sideTop; renderHeader();
    const list = element('[data-messages]');
    if (list) {
      if (keptTop !== null) { const follow = view.follow; view.follow = false; renderMessages(); view.follow = follow; if (follow) toBottom(list); else list.scrollTop = keptTop; } else renderMessages();
      list.addEventListener('scroll', () => onScroll(list), { passive: true });
      // Un geste vers le haut arrête tout de suite le suivi, même si l'agent écrit au même moment.
      list.addEventListener('wheel', event => { if (event.deltaY < 0) view.follow = false; }, { passive: true });
      list.addEventListener('click', safely(async event => { const button = event.target.closest('[data-copy-code]'); if (!button) return; await navigator.clipboard.writeText(button.closest('.agent-code').querySelector('code').textContent); showToast('Code copié.'); }));
      element('[data-jump]').addEventListener('click', () => { toBottom(list); updateJump(); });
      // La molette fait défiler la conversation partout dans la carte (en-tête, zone de saisie), pas seulement sur le texte.
      element('.messenger-chat').addEventListener('wheel', event => {
        const field = event.target.closest('textarea');
        if (event.ctrlKey || event.target.closest('[data-messages],.agent-model-menu') || (field && field.scrollHeight > field.clientHeight + 1)) return;
        if (event.deltaY < 0) view.follow = false;
        list.scrollBy({ top: event.deltaY * (event.deltaMode === 1 ? 30 : 1) });
      }, { passive: true });
    }
    renderReply();
    element('[data-chat-list]').addEventListener('click', safely(listClick));
    element('[data-chat-list]').addEventListener('contextmenu', event => { const row = event.target.closest('[data-chat]'); if (row) { event.preventDefault(); openProfile(row.dataset.chat); } });
    element('[data-new-here]')?.addEventListener('click', safely(() => newSession(agentId(state.thread))));
    element('[data-search]').addEventListener('input', event => { search = event.target.value; renderList(); });
    element('[data-connection]')?.addEventListener('change', safely(async event => { rememberDraft(); openToken++; state.selected = event.target.value; state.thread = null; search = ''; await refresh(); render(); }));
    element('[data-back]')?.addEventListener('click', leaveThread);
    element('[data-profile]')?.addEventListener('click', () => openProfile(agentId(state.thread)));
    element('[data-add]').addEventListener('click', () => openSettings(null)); element('[data-settings]')?.addEventListener('click', () => openSettings(selected));
    element('[data-connect]')?.addEventListener('click', safely(async event => { await connect(selected, event.currentTarget); }));
    if (thread) {
      if (selected.kind === 'openclaw') {
        element('[data-session-open]')?.addEventListener('click', event => { event.stopPropagation(); toggleSessionMenu(event.currentTarget); });
        element('[data-session-menu]')?.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); closeSessionMenu(true); } });
        root.querySelectorAll('[data-model-open]').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); openModelMenu(button); }));
        element('[data-model-menu]').addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.stopPropagation(); closeModelMenu(true); return; }
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          const options = [...element('[data-model-menu]').querySelectorAll('[data-model]')], index = options.indexOf(document.activeElement);
          event.preventDefault(); options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
        });
        renderModels(); loadModels(thread).catch(() => {});
      }
      const prompt = element('[data-prompt]'); prompt.value = drafts.get(thread.id) || '';
      prompt.addEventListener('input', () => { drafts.set(thread.id, prompt.value); keep(); renderComposerState(); });
      prompt.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !fingers.matches) { event.preventDefault(); if (!element('[data-send]').disabled) element('[data-composer]').requestSubmit(); } });
      element('[data-stop]').addEventListener('click', () => streams.get(state.thread?.id)?.controller.abort());
      element('[data-composer]').addEventListener('submit', safely(async event => {
        event.preventDefault();
        if (!busy(state.thread)) return send(event);
        const text = prompt.value.trim(), files = pendingFiles.get(state.thread.id) || []; if (!text && !files.length) return;
        enqueue(state.thread, { text, reply: replies.get(state.thread.id), files });
        replies.delete(state.thread.id); drafts.delete(state.thread.id); pendingFiles.delete(state.thread.id); keep(); prompt.value = ''; renderReply(); renderPendingFiles();
      }));
      // Attachments: paperclip, pasted images (Ctrl+V) and files dropped on the conversation.
      const picker = element('[data-file-input]');
      element('[data-attach]')?.addEventListener('click', () => picker.click());
      picker.addEventListener('change', safely(async () => { const files = [...picker.files]; picker.value = ''; await addFiles(files); }));
      prompt.addEventListener('paste', event => { const files = [...(event.clipboardData?.files || [])]; if (!files.length) return; event.preventDefault(); safely(addFiles)(files); });
      const chat = element('.messenger-chat');
      chat.addEventListener('dragover', event => { if (thread.readOnly || ![...event.dataTransfer.types].includes('Files')) return; event.preventDefault(); chat.classList.add('is-dropping'); });
      chat.addEventListener('dragleave', event => { if (!chat.contains(event.relatedTarget)) chat.classList.remove('is-dropping'); });
      chat.addEventListener('drop', event => { chat.classList.remove('is-dropping'); if (!event.dataTransfer.files.length) return; event.preventDefault(); safely(addFiles)(event.dataTransfer.files); });
      renderPendingFiles();
    }
    drawn = connectionStamp();
    if (!selected) openSettings(null);
  }
  function renderReply() {
    const panel = element('[data-reply]'); if (!panel) return;
    const message = replies.get(state.thread?.id); panel.hidden = !message;
    panel.innerHTML = message ? `<span><strong>Réponse à ${esc(agentName(agentId(state.thread)))}</strong>${esc(message.content.slice(0, 150))}</span><button type="button" class="ghost-btn" data-cancel-reply aria-label="Annuler la réponse">✕</button>` : '';
    panel.querySelector('[data-cancel-reply]')?.addEventListener('click', () => { replies.delete(state.thread.id); renderReply(); });
  }
  function openProfile(id) {
    const contact = contactFor(id); if (!contact) return;
    rememberDraft();
    const panel = element('[data-setup]'); panel.hidden = false;
    let photo = contact.photo || '', color = contact.color || '', processing = false;
    panel.innerHTML = `<form data-contact-profile><div class="agent-setup-title"><h3>Personnaliser cet agent</h3><button type="button" class="ghost-btn" data-close-profile aria-label="Fermer la fiche">✕</button></div><p class="agent-help">Ce nom et cette photo sont visibles uniquement dans votre Cockpit.</p><div class="contact-profile-photo"><span class="messenger-avatar large" data-photo-preview>${avatar(id)}</span><button type="button" class="btn" data-pick-photo>Choisir une photo</button><button type="button" class="ghost-btn" data-remove-photo>Retirer la photo</button><input type="file" data-photo-file accept="image/jpeg,image/png,image/webp" hidden></div><label>Nom affiché<input name="displayName" aria-label="Nom affiché" maxlength="80" value="${escAttr(contact.name)}" placeholder="${escAttr(contact.originalName)}"></label><fieldset class="contact-colors"><legend>Couleur du profil</legend>${[['#345e88','bleu'],['#69509d','violet'],['#327865','vert'],['#9b6342','orange'],['#9b4e70','rose'],['#536575','gris']].map(([value,label]) => `<button type="button" data-profile-color="${value}" aria-label="Couleur ${label}" aria-pressed="${color === value}" style="background:${value}"></button>`).join('')}</fieldset><div class="agent-config-actions"><button type="submit" class="btn primary">Enregistrer</button><button type="button" class="ghost-btn" data-reset-profile>Rétablir le profil d’origine</button></div><p class="agent-help" data-profile-status role="status"></p></form>`;
    const form = panel.querySelector('form');
    const preview = () => {
      const frame = panel.querySelector('[data-photo-preview]');
      frame.innerHTML = photo ? `<img src="${escAttr(photo)}" alt="Aperçu de la photo">` : `<span class="messenger-initial" ${color ? `style="background:${color}"` : ''}>${esc(contact.emoji || form.elements.displayName.value.slice(0,1).toUpperCase() || contact.originalName.slice(0,1))}</span>`;
      panel.querySelectorAll('[data-profile-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.profileColor === color)));
    };
    panel.querySelector('[data-close-profile]').addEventListener('click', () => { panel.hidden = true; });
    panel.onkeydown = event => { if (event.key === 'Escape') panel.hidden = true; };
    panel.querySelector('[data-pick-photo]').addEventListener('click', () => panel.querySelector('[data-photo-file]').click());
    panel.querySelector('[data-remove-photo]').addEventListener('click', () => { photo = ''; preview(); });
    panel.querySelectorAll('[data-profile-color]').forEach(button => button.addEventListener('click', () => { color = button.dataset.profileColor; preview(); }));
    form.elements.displayName.addEventListener('input', preview);
    panel.querySelector('[data-reset-profile]').addEventListener('click', () => { form.elements.displayName.value = ''; photo = ''; color = ''; preview(); });
    panel.querySelector('[data-photo-file]').addEventListener('change', safely(async event => {
      const file = event.target.files[0]; if (!file) return;
      if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error('Choisissez une photo PNG, JPEG ou WebP de moins de 8 Mo.');
      processing = true; form.querySelector('[type=submit]').disabled = true;
      panel.querySelector('[data-profile-status]').textContent = 'Préparation de la photo…';
      try {
        const bitmap = await createImageBitmap(file);
        try {
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
          const ctx = canvas.getContext('2d'); ctx.fillStyle = '#1a222c'; ctx.fillRect(0, 0, 256, 256);
          const side = Math.min(bitmap.width, bitmap.height);
          ctx.drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0, 0, 256, 256);
          for (const quality of [.85,.7,.5,.3]) { photo = canvas.toDataURL('image/jpeg', quality); if (photo.length <= 85000) break; }
          if (photo.length > 85000) throw new Error('Cette photo est trop complexe. Choisissez une autre image.');
          preview(); panel.querySelector('[data-profile-status]').textContent = 'Photo prête. Cliquez sur Enregistrer.';
        } finally { bitmap.close(); }
      } finally { processing = false; form.querySelector('[type=submit]').disabled = false; }
    }));
    form.addEventListener('submit', safely(async event => {
      event.preventDefault(); if (processing) return;
      const button = form.querySelector('[type=submit]'); button.disabled = true;
      try {
        await request('/connections/' + contact.connectionId + '/contacts/' + id + '/profile', { method: 'POST', json: { name: form.elements.displayName.value, photo, color } });
        await refresh(); render(); showToast('Profil enregistré dans Cockpit.');
      } finally { button.disabled = false; }
    }));
    form.elements.displayName.focus();
  }
  // Teste la connexion sans toucher à l'écran : l'appelant décide quoi
  // afficher. Renvoie { ok, message }.
  // CO-120 : l'approbation de l'appareil se fait sur la machine OpenClaw ; on donne la commande exacte.
  function approvalHint(message, gateway) {
    if (gateway?.state !== 'awaiting_approval') return message;
    const command = gateway.requestId ? `openclaw devices approve ${gateway.requestId}` : 'openclaw devices list, puis openclaw devices approve <id>';
    return `${message}\nSur la machine OpenClaw : ${command}${gateway.deviceId ? `\nAppareil Cockpit : ${gateway.deviceId.slice(0, 16)}…` : ''}`;
  }
  async function testConnection(id) {
    try {
      const result = await request('/connections/' + id + '/test', { method: 'POST' });
      return { ok: result.ok, message: approvalHint(result.gateway?.message || '', result.gateway) };
    } catch (error) { return { ok: false, message: error.message }; }
  }
  async function connect(selected, button) {
    if (!selected?.hasToken && !selected?.gateway?.paired) { openSettings(selected); return; }
    if (button) { button.disabled = true; button.textContent = 'Connexion…'; }
    const result = await testConnection(selected.id);
    await refresh(); rememberDraft(); render();
    if (result.ok) showToast(`Connecté à ${selected.name}.`);
    else openSettings(connection(), { tone: 'bad', text: result.message });
  }
  function openSettings(selected, notice) {
    rememberDraft(); const panel = element('[data-setup]'); panel.hidden = false;
    let current = selected;
    const isOpenclaw = () => form.elements.kind.value === 'openclaw';
    panel.innerHTML = `<form data-config><div class="agent-setup-title"><h3>${selected ? 'Connexion aux agents' : 'Ajouter une connexion'}</h3><button type="button" class="ghost-btn" data-close aria-label="Fermer les réglages">✕</button></div><label>Service<select name="kind"><option value="openclaw">OpenClaw</option><option value="hermes">Hermes</option><option value="compatible">API compatible</option></select></label><label>Nom<input name="name" required maxlength="80" value="${escAttr(selected?.name || 'OpenClaw')}"></label><label>Adresse du serveur<input name="endpoint" type="url" required value="${escAttr(selected?.endpoint || '')}" placeholder="ws://192.168.1.x:18789 ou wss://votre-serveur"></label><label data-auth-mode>Accès à la passerelle<select name="authMode"><option value="password">Mot de passe</option><option value="token">Jeton</option></select></label><label>Mot de passe / jeton<input name="credential" type="password" autocomplete="new-password" placeholder="${selected?.hasToken ? 'Déjà enregistré · laisser vide pour le garder' : 'À saisir ici'}"></label><details><summary>Options avancées</summary><label>Modèle par défaut<input name="model" required value="${escAttr(selected?.model || 'default')}"></label></details><p class="agent-help">Au premier accès, approuvez Cockpit sur la passerelle (openclaw devices approve). Le mot de passe est chiffré sur le serveur Cockpit.</p><div class="agent-setup-status" data-settings-result role="status" hidden></div><div class="agent-config-actions"><button type="submit" class="btn primary" data-connection-save>Enregistrer et connecter</button></div></form>`;
    const form = panel.querySelector('form'); form.elements.kind.value = selected?.kind || 'openclaw'; form.elements.authMode.value = selected?.authMode === 'token' ? 'token' : 'password';
    const syncKind = () => { form.querySelector('[data-auth-mode]').hidden = !isOpenclaw(); }; syncKind();
    const saveButton = form.querySelector('[data-connection-save]'), statusBox = form.querySelector('[data-settings-result]');
    const setStatus = (tone, text) => { statusBox.hidden = !text; statusBox.className = 'agent-setup-status ' + (tone || ''); statusBox.textContent = text || ''; };
    if (notice) setStatus(notice.tone, notice.text);
    form.elements.kind.addEventListener('change', () => { form.elements.model.value = form.elements.kind.value === 'hermes' ? 'hermes-agent' : 'default'; syncKind(); });
    element('[data-close]').addEventListener('click', () => { panel.hidden = true; });
    panel.onkeydown = event => { if (event.key === 'Escape') panel.hidden = true; };
    // Un seul geste : enregistrer, puis essayer de se connecter. Le panneau
    // reste ouvert pendant l'essai et ne se ferme qu'en cas de succès, avec
    // les champs intacts en cas d'échec.
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (saveButton.disabled) return;
      const input = Object.fromEntries(new FormData(form)); if (current) input.id = current.id;
      input[input.kind === 'openclaw' ? 'password' : 'token'] = input.credential; delete input.credential; if (input.kind !== 'openclaw') delete input.authMode;
      saveButton.disabled = true; saveButton.textContent = 'Connexion…';
      setStatus('busy', isOpenclaw() ? 'Enregistré. Connexion à la passerelle… (jusqu’à 30 secondes)' : 'Enregistré. Vérification du serveur…');
      try {
        const saved = await request('/connections', { method: 'POST', json: input });
        state.selected = saved.id;
        if (state.thread?.connectionId !== saved.id) state.thread = null;
        await refresh(); current = connection();
        const result = await testConnection(saved.id);
        await refresh();
        if (result.ok) { panel.hidden = true; render(); showToast(`Connecté à ${saved.name || input.name}.`); return; }
        const pairing = current?.gateway?.state === 'awaiting_approval';
        setStatus(pairing ? 'warn' : 'bad', result.message || 'Connexion impossible.');
        form.elements.credential.placeholder = 'Déjà enregistré · laisser vide pour le garder';
      } catch (error) { setStatus('bad', error.message); }
      finally { saveButton.disabled = false; saveButton.textContent = 'Enregistrer et connecter'; }
    });
  }
  // `command` is text sent as is (a model change or a queued message);
  // `queuedReply` and `queuedFiles` were captured when it was queued.
  async function send(event, command, queuedReply, queuedFiles) {
    event?.preventDefault(); const thread = state.thread, input = element('[data-prompt]'), text = command ?? input.value.trim();
    const files = command !== undefined ? queuedFiles || [] : pendingFiles.get(thread?.id) || [];
    if ((!text && !files.length) || !thread || thread.readOnly || thread.active || streams.has(thread.id)) return;
    const reply = command !== undefined ? queuedReply || null : replies.get(thread.id), destination = reply?.conversationId || thread.id;
    if (command === undefined) { replies.delete(thread.id); renderReply(); drafts.delete(thread.id); keep(); input.value = ''; pendingFiles.delete(thread.id); renderPendingFiles(); }
    const controller = new AbortController(); streams.set(thread.id, { controller, thread, startedAt: Date.now() });
    const createdAt = new Date().toISOString(), answer = { role: 'assistant', content: '', status: 'streaming', createdAt, conversationId: destination };
    const sent = { role: 'user', content: text, status: 'complete', createdAt, conversationId: destination, ...(files.length ? { attachments: files.map(({ fileName, mimeType, size, preview }) => ({ name: fileName, mimeType, size, preview })) } : {}) };
    thread.messages.push(sent, answer); view.newFrom = ''; view.follow = true; renderMessages();
    let receivedDone = false, accepted = false;
    try {
      const body = { text, ...(files.length ? { attachments: files.map(({ fileName, mimeType, content, preview }) => ({ fileName, mimeType, content, preview })) } : {}) };
      const response = await fetch('/api/agents/conversations/' + destination + '/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || (response.status === 413 ? 'Pièces jointes trop volumineuses.' : 'Envoi impossible.'));
      accepted = true;
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
      while (true) {
        const { value, done } = await reader.read(); buffer += done ? decoder.decode() : decoder.decode(value, { stream: true }); let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const line = frame.split('\n').find(line => line.startsWith('data: ')); if (!line) continue;
          const data = JSON.parse(line.slice(6));
          if (frame.startsWith('event: error')) throw new Error(data.message);
          if (frame.startsWith('event: done')) receivedDone = true;
          if (frame.startsWith('event: delta') || frame.startsWith('event: replace')) { answer.content = frame.startsWith('event: replace') ? data.text : answer.content + data.text; if (state.thread?.id === thread.id) renderSoon(); }
        }
        if (done) break;
      }
      if (!receivedDone) throw new Error('La réception a été interrompue. Le message ne sera pas renvoyé automatiquement.');
    } catch (error) {
      if (controller.signal.aborted) { answer.status = 'interrupted'; answer.error = 'Réception arrêtée. L’agent distant peut continuer ses actions.'; }
      else { answer.status = 'failed'; answer.error = error instanceof TypeError ? 'Cockpit ne répond pas : message non envoyé.' : error.message; showToast(answer.error, 'error'); }
      if (!accepted && !controller.signal.aborted && !text.startsWith('/model ')) {
        // Rien n'est parti (refus, réseau) : textes et fichiers reviennent dans la saisie, avec ceux qui attendaient derrière.
        const waiting = queues.get(thread.id) || []; queues.delete(thread.id);
        thread.messages.splice(thread.messages.indexOf(sent), 1);
        giveBack(thread.id, [text, ...waiting.map(item => item.text)].filter(Boolean).join('\n\n'));
        const returned = [...files, ...waiting.flatMap(item => item.files || []), ...(pendingFiles.get(thread.id) || [])].slice(0, MAX_FILES);
        if (returned.length) pendingFiles.set(thread.id, returned);
        if (state.thread?.id === thread.id) { element('[data-prompt]').value = drafts.get(thread.id) || ''; renderPendingFiles(); }
      }
    }
    finally {
      streams.delete(thread.id);
      try {
        const persisted = await loadThread(thread);
        cache.set(thread.id, persisted);
        if (state.thread?.id === thread.id) { state.thread = persisted; renderMessages(); await acknowledge(persisted); }
        await refresh(); renderList(); renderHeader();
      } catch (error) { status(error.message); }
    }
  }
  // Ce qui change quand une session a du nouveau : sinon, inutile de relire tout son historique.
  const stampOf = id => { const c = state.conversations.find(c => c.id === id); return c ? JSON.stringify([c.updatedAt, c.active, c.unread, c.preview]) : ''; };
  const connectionStamp = () => JSON.stringify([state.selected, state.connections.map(c => [c.id, c.name, c.gateway?.state])]);
  let drawn = '', syncing = false;
  async function syncVisible() {
    if (syncing) return; syncing = true;
    try {
      await refresh();
      if (!loaded || !isOpen() || element('[data-setup]')?.hidden === false) return;
      if (drawn !== connectionStamp()) { // connexion perdue, revenue ou renommée
        const typing = document.activeElement === element('[data-prompt]'); rememberDraft(); render();
        if (typing) element('[data-prompt]')?.focus({ preventScroll: true });
      } else { renderList(); renderHeader(); }
      const thread = state.thread, stamp = thread && stampOf(thread.id);
      if (!thread || streams.has(thread.id) || loading() || (thread.stamp === stamp && !thread.active && !thread.historyError)) return;
      const updated = await loadThread(thread);
      if (state.thread?.id !== thread.id || streams.has(thread.id)) return;
      updated.stamp = stamp; state.thread = updated; cache.set(thread.id, updated); renderMessages(); await acknowledge(updated);
    } finally { syncing = false; }
  }
  // Retour sur la page : la session affichée la dernière fois.
  async function resume() {
    let last; try { last = JSON.parse(localStorage.getItem(LAST)); } catch { /* rien de gardé */ }
    if (!last || !wide() || state.thread || !state.conversations.some(c => c.id === last.session && c.connectionId === last.connection)) return;
    const target = state.connections.find(c => c.id === last.connection); if (target?.kind !== 'openclaw') return;
    state.selected = target.id; await openSession(last.session);
  }
  async function showAgents() {
    document.querySelectorAll('[data-workspace]').forEach(tab => tab.classList.toggle('active', tab.dataset.workspace === 'agents'));
    document.getElementById('dashboard').hidden = true; root.hidden = false; document.body.classList.add('agents-visible'); syncSpotifyPolling();
    if (!loaded) { await Promise.all([refresh(), richReady]); loaded = true; render(); await resume(); } else await syncVisible();
  }
  document.querySelectorAll('[data-workspace]').forEach(button => button.addEventListener('click', safely(async () => {
    if (button.dataset.workspace === 'agents') await showAgents();
    else { rememberDraft(); root.hidden = true; document.getElementById('dashboard').hidden = false; document.body.classList.remove('agents-visible'); document.querySelectorAll('[data-workspace]').forEach(tab => tab.classList.toggle('active', tab === button)); syncSpotifyPolling(); }
  })));
  const events = new EventSource('/api/agents/events');
  events.addEventListener('inbox', () => { refreshTimer ||= setTimeout(() => { refreshTimer = 0; syncVisible().catch(() => {}); }, 300); });
  document.addEventListener('visibilitychange', () => { if (isOpen()) syncVisible().catch(() => {}); });
  setInterval(() => { if (isOpen() && state.thread?.active && !streams.has(state.thread.id)) syncVisible().catch(() => {}); }, 4000);
  setInterval(() => { const clockNode = element('[data-elapsed]'); if (clockNode && isOpen()) clockNode.textContent = elapsed(Number(clockNode.dataset.elapsed)); }, 1000);
  document.addEventListener('click', event => { if (!event.target.closest('[data-model-menu],[data-model-open]')) closeModelMenu(); if (!event.target.closest('[data-session-menu],[data-session-open]')) closeSessionMenu(); });
  // Ctrl K (emitted by app.js) focuses the agent search while the list is shown.
  Bus.on('focus-search', () => { const input = element('[data-search]'); if (isOpen() && input && input.offsetParent) { input.focus(); input.select(); } });
  refresh().catch(() => {});
})();
