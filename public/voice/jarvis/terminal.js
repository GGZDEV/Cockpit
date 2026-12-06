// CO-65 : JarvisTerminal — transcript (journal de démarrage, toi, JARVIS en streaming), saisie et micro.
// L’historique défile dans un conteneur en column-reverse : il reste collé en bas.
const MIC = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const MAX = 80;

export function terminalHTML(id) {
  return `<div class="term" role="region" aria-label="Terminal JARVIS">
<div class="tbar"><span class="acc">■</span>jarvis@cockpit: ~/session<span class="tty">tty1 · <span data-k="hh">--</span>:<span data-k="mm">--</span></span></div>
<div class="tscroll"><div class="tlist" aria-live="polite"></div></div>
<div class="jv-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><span class="m"></span><button type="button" class="chip" data-voice="confirm">CONFIRMER</button><button type="button" class="chip" data-voice="cancel">ANNULER</button></div>
<form class="tin-row"><span class="pr">root@cockpit:~</span><span class="dim">$</span>
<label for="${id}" class="sr">Commande pour JARVIS</label>
<input id="${id}" class="tin" autocomplete="off" maxlength="2000" disabled placeholder="connexion…">
<button type="button" class="tbtn jv-mic" aria-label="Activer le micro" aria-pressed="false">${MIC}</button>
<button class="tbtn jv-send" aria-label="Envoyer">⏎</button></form></div>`;
}

export function createTerminal(root, { onSend, onMic, mobile }) {
  const list = root.querySelector('.tlist'), input = root.querySelector('.tin'), micBtn = root.querySelector('.jv-mic');
  let busyEl = null, current = { user: null, assistant: null }, pendingMods = [];
  const trim = () => { while (list.children.length > MAX) list.firstElementChild.remove(); };
  function add(entry) {
    const el = document.createElement('div');
    if (entry.kind === 'log') {
      el.className = 'tline log';
      el.innerHTML = `<span class="st-${entry.status === 'OK' ? 'ok' : entry.status === 'ERR' ? 'err' : entry.status === '>' ? 'pr' : 'wait'}"></span> `;
      el.firstChild.textContent = entry.tag; el.append(entry.text);
    } else if (entry.kind === 'note') { el.className = 'tline msg note'; el.textContent = entry.text; }
    list.append(el); trim(); placeBusy(); return el;
  }
  function placeBusy() { if (busyEl) list.append(busyEl); }
  // Ligne de conversation en streaming : on ajoute au fil de l’eau tant que le même interlocuteur parle.
  function speak(role, text) {
    if (!text) return;
    let el = current[role];
    if (!el) {
      el = document.createElement('div'); el.className = 'tline msg ' + (role === 'user' ? 'me' : 'bot');
      el.innerHTML = role === 'user' ? '<span class="pr">root@cockpit:~$</span> <span class="tx"></span>' : '<span class="who">jarvis ›</span> <span class="tx"></span>';
      list.append(el); current[role] = el; current[role === 'user' ? 'assistant' : 'user'] = null;
      if (role === 'assistant') { busy(false); flushMods(el); }
      trim(); placeBusy();
    }
    el.querySelector('.tx').textContent += text;
  }
  // Mobile : les modules s’affichent sous la réponse de JARVIS qui les a déclenchés.
  function flushMods(after) { for (const m of pendingMods) { after.after(m); after = m; } pendingMods = []; }
  function mod(el) { if (!mobile()) return; if (current.assistant) { current.assistant.after(el); } else pendingMods.push(el); }
  function busy(on, text = 'ANALYSE') {
    if (on && !busyEl) { busyEl = document.createElement('div'); busyEl.className = 'tline'; busyEl.innerHTML = '<span class="who">jarvis ›</span> ' + text + '<span class="blink">…</span>'; list.append(busyEl); }
    if (!on && busyEl) { busyEl.remove(); busyEl = null; }
  }
  function endTurn() { current = { user: null, assistant: null }; if (pendingMods.length) { const last = list.lastElementChild; pendingMods.forEach(m => list.append(m)); pendingMods = []; void last; } }
  root.querySelector('form').addEventListener('submit', e => { e.preventDefault(); const t = input.value.trim(); if (!t || input.disabled) return; input.value = ''; onSend(t); });
  micBtn.addEventListener('click', () => onMic());
  return {
    log: add, speak, busy, endTurn, mod,
    note: text => { current = { user: null, assistant: null }; add({ kind: 'note', text }); },
    ready(on) { input.disabled = !on; input.placeholder = on ? 'demande…' : 'connexion…'; },
    mic(on, available) { micBtn.hidden = !available; micBtn.classList.toggle('on', on); micBtn.setAttribute('aria-pressed', String(on)); micBtn.setAttribute('aria-label', on ? 'Couper le micro' : 'Activer le micro'); },
    transcript: () => [...list.querySelectorAll('.me, .bot')].map(el => ({ role: el.classList.contains('me') ? 'user' : 'assistant', content: el.querySelector('.tx').textContent.trim() })).filter(m => m.content),
    focus: () => input.focus(),
    input,
  };
}
