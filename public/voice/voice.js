// CO-56 : assistant général de Cockpit, à l’écrit et à la voix.
// Bouton micro flottant → vue plein écran : œil animé (CO-97) (écoute / réflexion / parole), fil de la conversation,
// saisie écrite. L’assistant parle en français, se laisse couper la parole et agit sur Cockpit par outils.
import { createAudio, micError } from './audio.js';
import { connectProvider } from './providers.js';
import { createToolRunner } from './tools.js';
import { radioControl } from '../radio.js';
import './eye.js';

const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const MIC_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9V6a3 3 0 0 1 6 0v5m-.7 2.8A3 3 0 0 1 9 12M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v3M4 4l16 16"/></svg>';
const SEND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const EYE_ASCII_KEY = 'cockpit.voice.eyeAscii';
const STATUS = { connecting: 'Connexion…', listening: 'Je vous écoute', thinking: 'Je réfléchis…', speaking: 'Je réponds · parlez pour m’interrompre', muted: 'Micro coupé · écrivez ou réactivez le micro', text: 'Mode écrit', ended: 'Session terminée', error: 'Indisponible' };

// Mode vocal plein écran, ouvert depuis la conversation : il reprend son contexte (history) et rend sa transcription (onClose).
export function openVoice({ sources, toast = () => {}, history = [], onClose = () => {} }) {
  if (typeof document === 'undefined' || document.querySelector('.voice-overlay')) return;
  const view = createView();
  view.start();
  return view;

  function createView() {
    const root = document.createElement('div');
    root.className = 'voice-overlay'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Assistant Cockpit');
    root.innerHTML = `<header class="voice-top"><span class="voice-title">Assistant</span><span class="voice-status" aria-live="polite"></span><button type="button" class="voice-icon-btn voice-close" aria-label="Fermer l’assistant">${CLOSE}</button></header>
<div class="voice-stage"><voice-eye class="voice-eye" data-state="connecting"></voice-eye><button type="button" class="voice-eye-mode" aria-pressed="true" title="Rendu ASCII de l’œil">ASCII</button><p class="voice-hint" role="status"></p><button type="button" class="button voice-retry" hidden>Reprendre</button></div>
<div class="voice-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><p></p><div><button type="button" class="button primary" data-voice="confirm">Confirmer</button><button type="button" class="button" data-voice="cancel">Annuler</button></div></div>
<ol class="voice-log" aria-label="Conversation"></ol>
<form class="voice-input"><button type="button" class="voice-icon-btn voice-mic" aria-pressed="true" aria-label="Couper le micro">${MIC}</button><input name="text" autocomplete="off" maxlength="2000" placeholder="Écrire à l’assistant…" aria-label="Message à l’assistant"><button class="voice-icon-btn voice-send" aria-label="Envoyer">${SEND}</button></form>`;
    document.body.append(root); document.body.classList.add('voice-open');
    const $ = s => root.querySelector(s);
    const eye = $('.voice-eye'), eyeMode = $('.voice-eye-mode'), status = $('.voice-status'), hint = $('.voice-hint'), log = $('.voice-log'), confirmBox = $('.voice-confirm'), micBtn = $('.voice-mic'), input = $('input[name=text]'), retry = $('.voice-retry');
    const previousFocus = document.activeElement;

    let audio = null, provider = null, tools = null, session = null, state = 'connecting', micOn = false, micAvailable = false;
    let awaiting = false, turnDone = true, frame = 0, bubble = { user: null, assistant: null }, closed = false;

    const setState = next => { state = next; eye.dataset.state = next; status.textContent = STATUS[next] || ''; };
    const say = (text, kind = '') => { hint.textContent = text; hint.dataset.kind = kind; };
    function line(role, text) {
      if (!text) return;
      let el = bubble[role];
      if (!el) { el = document.createElement('li'); el.className = 'voice-msg voice-' + role; log.append(el); bubble[role] = el; if (role === 'user') bubble.assistant = null; else bubble.user = null; }
      el.textContent += text; log.scrollTop = log.scrollHeight;
    }
    function note(text) { const el = document.createElement('li'); el.className = 'voice-msg voice-note'; el.textContent = text; log.append(el); log.scrollTop = log.scrollHeight; bubble = { user: null, assistant: null }; }
    function showPending() {
      const p = tools?.pending();
      confirmBox.hidden = !p; if (p) confirmBox.querySelector('p').textContent = 'Confirmer : ' + p.label + ' ?';
    }
    const idle = () => micOn ? 'listening' : micAvailable ? 'muted' : 'text';

    // Œil : pupille selon le niveau du micro (écoute) ou de la voix de l’assistant (parole).
    function animate() {
      frame = requestAnimationFrame(animate);
      if (!audio) return;
      const { mic, out } = audio.levels();
      const talking = audio.speaking() || !!provider?.speaking?.();
      if (talking) { if (state !== 'speaking') setState('speaking'); }
      else if (['speaking', 'listening', 'muted', 'text', 'thinking'].includes(state)) { const next = awaiting ? 'thinking' : idle(); if (state !== next) setState(next); }
      // Voix du navigateur : pas de signal mesurable, la pupille respire.
      const level = state === 'speaking' ? (audio.speaking() ? out * 4 : 0.35 + 0.25 * Math.sin(performance.now() / 160)) : state === 'listening' ? mic * 6 : 0;
      eye.level = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    }

    async function start() {
      setState('connecting'); say(''); retry.hidden = true; awaiting = false;
      // resume() peut rester en attente tant que le navigateur n’a pas vu de geste : on ne l’attend pas.
      try { audio ||= createAudio(); audio.resume().catch(() => {}); } catch { audio = null; }
      if (!audio) { setState('error'); say('Ce navigateur ne permet pas la lecture audio de l’assistant.', 'error'); return; }
      let response;
      try { response = await fetch('/api/voice/session', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
      catch { setState('error'); say('Cockpit ne répond pas. Vérifiez la connexion.', 'error'); retry.hidden = false; return; }
      const data = await response.json().catch(() => ({}));
      if (closed) return;
      if (!response.ok) {
        setState('error'); say(data.error || (data.code === 'missing_key' ? 'Clé Gemini manquante.' : 'Assistant indisponible.'), 'error');
        retry.hidden = data.code === 'missing_key'; return;
      }
      session = { ...data, history: history.filter(m => (m.role === 'user' || m.role === 'assistant') && m.content).slice(-20).map(m => ({ role: m.role, content: String(m.content).slice(0, 2000) })) };
      tools = createToolRunner({ sources, radio: radioControl, tools: session.tools || [] });
      provider = connectProvider(session, {
        async onReady() {
          if (!audio.hasMic()) {
            try { await audio.startMic(session.inputRate || 16000, pcm => { if (micOn) provider?.sendAudio(pcm); }); micAvailable = micOn = true; say(''); }
            catch (error) { micAvailable = micOn = false; say(micError(error), 'warn'); }
          } else { micOn = micAvailable; audio.setMic(micOn); }
          micBtn.hidden = !micAvailable; syncMic(); setState(idle());
          if (!micAvailable) input.focus();
        },
        onAudio(buffer) { tools.assistantSpoke(); awaiting = false; turnDone = false; audio.play(buffer, session.outputRate || 24000); },
        onAudioFile(buffer) { tools.assistantSpoke(); awaiting = false; audio.playEncoded(buffer).catch(error => note('⚠ ' + error.message)); },
        onNote(message) { awaiting = false; note('⚠ ' + message); },
        onInterrupted() { audio.flush(); bubble.assistant = null; },
        onTurnComplete() { turnDone = true; awaiting = false; bubble = { user: null, assistant: null }; tools.turnEnded(); showPending(); },
        onTranscript({ role, text }) { line(role, text); if (role === 'assistant') tools.assistantSpoke(); if (role === 'user') { awaiting = true; tools.heard(text); } },
        async onToolCalls(calls) {
          awaiting = true;
          const results = [];
          for (const call of calls) results.push({ id: call.id, name: call.name, response: await tools.run(call.name, call.args) });
          if (closed) return;
          for (const r of results) if (r.response?.erreur) note('⚠ ' + r.response.erreur);
          showPending(); provider.sendToolResults(results);
        },
        onToolCancel() {},
        onClose(message) { if (closed) return; audio.flush(); setState('ended'); say(message || 'Session terminée.'); retry.hidden = false; provider = null; },
        onError(message) { if (closed) return; setState('error'); say(message, 'error'); retry.hidden = false; },
      });
    }

    // Rendu ASCII activable, mémorisé sur l’appareil.
    let ascii = true;
    try { ascii = localStorage.getItem(EYE_ASCII_KEY) !== '0'; } catch {}
    const syncEye = () => { eye.ascii = ascii; eyeMode.setAttribute('aria-pressed', String(ascii)); };
    eyeMode.addEventListener('click', () => { ascii = !ascii; syncEye(); try { localStorage.setItem(EYE_ASCII_KEY, ascii ? '1' : '0'); } catch {} });
    syncEye();

    function syncMic() {
      micBtn.innerHTML = micOn ? MIC : MIC_OFF; micBtn.setAttribute('aria-pressed', String(micOn));
      micBtn.setAttribute('aria-label', micOn ? 'Couper le micro' : 'Réactiver le micro');
    }
    micBtn.addEventListener('click', () => { if (!micAvailable) return; micOn = !micOn; audio?.setMic(micOn); syncMic(); });
    root.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const text = input.value.trim(); if (!text || !provider) return;
      input.value = ''; bubble.user = null; line('user', text); bubble.user = null;
      audio?.flush(); tools?.heard(text); awaiting = true; provider.sendText(text);
    });
    confirmBox.addEventListener('click', async event => {
      const act = event.target.closest('[data-voice]')?.dataset.voice; if (!act || !tools) return;
      if (act === 'cancel') { const p = tools.cancel(); showPending(); if (p) { note('Annulé : ' + p.label); provider?.sendText('[J’ai annulé à l’écran : ' + p.label + '.]'); } return; }
      try { const done = await tools.confirmByTouch(); showPending(); if (done) { note('Confirmé : ' + done.label); provider?.sendText('[J’ai confirmé à l’écran. Action exécutée : ' + done.label + '. Résultat : ' + JSON.stringify(done.result).slice(0, 800) + '. Dis-le-moi brièvement.]'); } }
      catch (error) { showPending(); note('⚠ ' + error.message); provider?.sendText('[L’action confirmée à l’écran a échoué : ' + error.message + ']'); }
    });
    retry.addEventListener('click', () => { provider?.close(); provider = null; start(); });
    function close() {
      if (closed) return; closed = true;
      cancelAnimationFrame(frame); provider?.close(); audio?.close();
      document.removeEventListener('keydown', onKey);
      const transcript = [...log.querySelectorAll('.voice-user, .voice-assistant')].map(el => ({ role: el.classList.contains('voice-user') ? 'user' : 'assistant', content: el.textContent.trim() })).filter(m => m.content);
      root.remove(); document.body.classList.remove('voice-open');
      try { onClose(transcript); } catch {}
      previousFocus?.focus?.();
    }
    const onKey = event => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    $('.voice-close').addEventListener('click', close);
    $('.voice-close').focus();
    animate();
    return { start, close };
  }
}
