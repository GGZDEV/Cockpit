// CO-56 : assistant général de Cockpit, à l’écrit et à la voix.
// CO-65 : page « Agent vocal » au design JARVIS — œil-objectif plein écran, HUD d’ambiance, terminal, modules contextuels.
// La connexion reste celle de l’assistant (session /api/voice/session + fournisseur vocal) : ses événements
// (prêt, transcription, appels d’outils, niveau audio, fin de tour) pilotent le store unique { phase, s }.
import { createAudio, micError } from './audio.js';
import { connectProvider } from './providers.js';
import { createToolRunner } from './tools.js';
import { radioControl } from '../radio.js';
import { proxmoxModel } from '../proxmox.js';
import { cockpitSymbol } from '../brand.js';
import { createAgentStore, statusOf } from './jarvis/store.js';
import { JarvisEye } from './jarvis/eye.js';
import { createHud, hudDesktopHTML, hudMobileHTML } from './jarvis/hud.js';
import { terminalHTML, createTerminal } from './jarvis/terminal.js';
import { createContextModule, moduleFor } from './jarvis/context.js';
import { createBoot } from './jarvis/boot.js';

const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const REBOOT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>';

// Accent : celui réglé dans Cockpit (--accent du thème), normalisé en #rrggbb.
function cockpitAccent() {
  const raw = getComputedStyle(document.body).getPropertyValue('--accent').trim() || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) return '#' + [...raw.slice(1)].map(c => c + c).join('').toLowerCase();
  const m = raw.match(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/);
  return m ? '#' + m.slice(1, 4).map(v => (+v).toString(16).padStart(2, '0')).join('') : '#3ddc97';
}

// Mode vocal plein écran, ouvert depuis la conversation : il reprend son contexte (history) et rend sa transcription (onClose).
export function openVoice({ sources, toast = () => {}, history = [], onClose = () => {} }) {
  if (typeof document === 'undefined' || document.querySelector('.voice-overlay')) return;
  const view = createView();
  view.start();
  return view;

  function createView() {
    const mobile = document.body.dataset.profile === 'phone' || matchMedia('(max-width:820px)').matches;
    const store = createAgentStore();
    const root = document.createElement('div');
    root.className = 'voice-overlay jarvis pre' + (mobile ? ' is-mobile' : '');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'JARVIS — agent vocal de Cockpit');
    const accent = cockpitAccent(); root.style.setProperty('--a', accent);
    const brand = `<span class="jv-logo" aria-hidden="true">${cockpitSymbol}</span><span class="c jv-name">JARVIS</span>`;
    const status = '<div class="m jv-status" aria-live="polite"><span data-k="status">◢ CONNEXION À L’AGENT ◣</span><span class="blink" aria-hidden="true">_</span></div>';
    const buttons = `<button type="button" class="jv-icon jv-reboot" aria-label="Relancer la connexion" title="Relancer">${REBOOT}</button><button type="button" class="jv-icon voice-close" aria-label="Fermer JARVIS">${CLOSE}</button>`;
    const fx = '<div class="crt" aria-hidden="true"></div><div class="vig" aria-hidden="true"></div><div class="scanfx" aria-hidden="true"></div>';
    const eyeCanvas = '<canvas class="jv-eye" role="img" aria-label="Œil de JARVIS"></canvas>';
    root.innerHTML = mobile
      ? `${fx}<header class="jv-mtop">${brand}<span class="c g jv-mclock"><span data-k="hh">--</span>:<span data-k="mm">--</span></span><span class="jv-grow"></span>${buttons}</header>
<div class="jv-eyebox">${eyeCanvas}${hudMobileHTML()}</div>${status}<div class="jv-mterm">${terminalHTML('jv-in')}</div>`
      : `${eyeCanvas}${fx}<div class="jv-top">${'<div class="jv-brand">' + brand + '</div>'}${status}</div><div class="jv-tools">${buttons}</div>
${hudDesktopHTML()}<div class="jv-ctx" aria-label="Modules contextuels"></div><div class="jv-term">${terminalHTML('jv-in')}</div>`;
    document.body.append(root); document.body.classList.add('voice-open');
    const $ = s => root.querySelector(s);
    const previousFocus = document.activeElement;

    let audio = null, provider = null, tools = null, session = null, micOn = false, micAvailable = false;
    let awaiting = false, frame = 0, closed = false, boot = null, hud = null;
    const mods = []; // modules contextuels affichés (desktop : 2 max, le plus récent en haut)

    // Œil : état du store, accent, enveloppe audio réelle de la synthèse vocale.
    const eye = new JarvisEye($('.jv-eye'), { state: store.get(), accent, centerY: mobile ? .5 : .42, radius: mobile ? .27 : .24,
      // Voix du navigateur : pas de signal mesurable, la pupille respire. Un niveau invalide ne fige pas l’œil.
      level: () => { const level = !audio ? 0 : audio.speaking() ? audio.levels().out * 4 : provider?.speaking?.() ? .5 + .3 * Math.sin(performance.now() / 160) : 0; return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0; } });
    const eyeHost = mobile ? $('.jv-eyebox') : root;
    eyeHost.addEventListener('mousemove', e => { if (store.get().s === 'sleep') return; const r = eyeHost.getBoundingClientRect(); eye.track((e.clientX - r.left) / r.width - .5, (e.clientY - r.top) / r.height - .5); });
    eyeHost.addEventListener('mouseleave', () => eye.track(0, 0));
    $('.jv-eye').addEventListener('click', () => eye.shutter());

    const term = createTerminal(root, { mobile: () => mobile, onSend: text => send(text), onMic: () => toggleMic() });
    const confirmBox = $('.jv-confirm');

    // Store → vue : classe de phase (.pre masque le HUD pendant le boot), statut, œil, saisie.
    store.subscribe((st, prev) => {
      eye.setState(st);
      root.classList.toggle('pre', st.phase === 'boot');
      root.classList.toggle('on', st.phase !== 'boot');
      root.classList.toggle('is-error', st.phase === 'error' || st.s === 'error');
      const txt = '◢ ' + statusOf(st) + ' ◣'; const el = $('[data-k="status"]'); if (el.textContent !== txt) el.textContent = txt;
      root.dataset.phase = st.phase; root.dataset.s = st.s;
      if (st.phase !== prev.phase) term.ready(st.phase === 'ready');
      term.busy(st.phase === 'ready' && st.s === 'think');
    });
    const setS = s => store.set({ s });
    const idle = () => micOn ? 'listen' : 'idle';

    function showPending() { const p = tools?.pending(); confirmBox.hidden = !p; if (p) confirmBox.querySelector('span').textContent = 'confirmer : ' + p.label + ' ?'; }

    // Modules contextuels : déclenchés par les appels d’outils de l’agent ; même type = remplacement.
    function showModule(name, args, result) {
      const type = moduleFor(name); if (!type || result?.erreur) return;
      const old = mods.findIndex(m => m.type === type);
      const close = () => { const i = mods.indexOf(mod); if (i >= 0) mods.splice(i, 1); mod.destroy(); mod.el.remove(); };
      const mod = createContextModule(type, { sources, hud, args, result, toast, close });
      if (old >= 0) { mods[old].destroy(); mods[old].el.remove(); mods.splice(old, 1); }
      mods.unshift(mod);
      if (mobile) term.mod(mod.el);
      else { $('.jv-ctx').prepend(mod.el); while (mods.length > 2) { const m = mods.pop(); m.destroy(); m.el.remove(); } }
    }

    // État vocal : parle (lecture audio), réfléchit (on attend la réponse), écoute (micro ouvert) ou au repos.
    function animate() {
      frame = requestAnimationFrame(animate);
      const st = store.get(); if (st.phase !== 'ready' || !audio) return;
      const talking = audio.speaking() || !!provider?.speaking?.();
      const next = talking ? 'talk' : awaiting ? 'think' : idle();
      if (st.s !== next && st.s !== 'sleep') setS(next);
    }

    async function start() {
      store.set({ phase: 'boot', s: 'idle' }); awaiting = false;
      boot?.destroy(); boot = createBoot({ store, log: entry => term.log(entry) });
      hud?.destroy(); hud = createHud(root, { sources, report: (s, t) => boot.report(s, t), compact: mobile });
      try { audio ||= createAudio(); audio.resume().catch(() => {}); } catch { audio = null; }
      if (!audio) { boot.failed('audio · navigateur incompatible'); return; }
      let response;
      try { response = await fetch('/api/voice/session', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
      catch { boot.failed('cockpit · injoignable'); return; }
      const data = await response.json().catch(() => ({}));
      if (closed) return;
      if (!response.ok) { boot.failed(data.code === 'missing_key' ? 'clé du fournisseur vocal manquante' : (data.error || 'agent indisponible').toLowerCase()); return; }
      boot.report('OK', 'session · ' + String(data.provider || data.model || 'agent').toLowerCase());
      session = { ...data, history: history.filter(m => (m.role === 'user' || m.role === 'assistant') && m.content).slice(-20).map(m => ({ role: m.role, content: String(m.content).slice(0, 2000) })) };
      tools = createToolRunner({ sources, radio: radioControl, tools: session.tools || [] , system: () => proxmoxModel(sources) });
      provider = connectProvider(session, {
        async onReady() {
          if (!audio.hasMic()) {
            try { await audio.startMic(session.inputRate || 16000, pcm => { if (micOn) provider?.sendAudio(pcm); }); micAvailable = micOn = true; }
            catch (error) { micAvailable = micOn = false; boot.report('ERR', 'micro · ' + micError(error).toLowerCase()); }
          } else { micOn = micAvailable; audio.setMic(micOn); }
          term.mic(micOn, micAvailable);
          boot.connected();
          setS(idle());
          if (!mobile) setTimeout(() => term.focus(), 720);
        },
        onAudio(buffer) { tools.assistantSpoke(); awaiting = false; audio.play(buffer, session.outputRate || 24000); },
        onAudioFile(buffer) { tools.assistantSpoke(); awaiting = false; audio.playEncoded(buffer).catch(error => term.note('⚠ ' + error.message)); },
        onNote(message) { awaiting = false; term.note('⚠ ' + message); },
        onInterrupted() { audio.flush(); term.endTurn(); },
        onTurnComplete() { awaiting = false; term.endTurn(); tools.turnEnded(); showPending(); },
        onTranscript({ role, text }) { term.speak(role, text); if (role === 'assistant') tools.assistantSpoke(); if (role === 'user') { awaiting = true; tools.heard(text); } },
        async onToolCalls(calls) {
          awaiting = true;
          const results = [];
          for (const call of calls) {
            const response = await tools.run(call.name, call.args);
            results.push({ id: call.id, name: call.name, response });
            if (!closed) showModule(call.name, call.args, response);
          }
          if (closed) return;
          for (const r of results) if (r.response?.erreur) term.note('⚠ ' + r.response.erreur);
          showPending(); provider.sendToolResults(results);
        },
        onToolCancel() {},
        onClose(message) { if (closed) return; audio.flush(); provider = null; term.note(message || 'session terminée'); store.set({ s: 'sleep' }); },
        onError(message) { if (closed) return; if (store.get().phase === 'boot') boot.failed(String(message).toLowerCase()); else { term.log({ kind: 'log', tag: '[ ERR ]', status: 'ERR', text: message }); store.set({ phase: 'error', s: 'error' }); } },
      });
    }

    function toggleMic() {
      if (!micAvailable || store.get().phase !== 'ready') return;
      micOn = !micOn; audio?.setMic(micOn); term.mic(micOn, micAvailable);
      if (store.get().s === 'sleep') return; setS(idle());
    }
    function send(text) {
      if (/^(reboot|reconnect|reconnexion)$/i.test(text)) { reboot(); return; }
      if (!provider || store.get().phase !== 'ready') return;
      term.endTurn(); term.speak('user', text); term.endTurn();
      audio?.flush(); tools?.heard(text); awaiting = true; setS('think'); provider.sendText(text);
    }
    function reboot() { provider?.close(); provider = null; for (const m of mods.splice(0)) { m.destroy(); m.el.remove(); } start(); }
    confirmBox.addEventListener('click', async event => {
      const act = event.target.closest('[data-voice]')?.dataset.voice; if (!act || !tools) return;
      if (act === 'cancel') { const p = tools.cancel(); showPending(); if (p) { term.note('annulé : ' + p.label); provider?.sendText('[J’ai annulé à l’écran : ' + p.label + '.]'); } return; }
      try { const done = await tools.confirmByTouch(); showPending(); if (done) { term.note('confirmé : ' + done.label); provider?.sendText('[J’ai confirmé à l’écran. Action exécutée : ' + done.label + '. Résultat : ' + JSON.stringify(done.result).slice(0, 800) + '. Dis-le-moi brièvement.]'); } }
      catch (error) { showPending(); term.note('⚠ ' + error.message); provider?.sendText('[L’action confirmée à l’écran a échoué : ' + error.message + ']'); }
    });
    $('.jv-reboot').addEventListener('click', reboot);
    function close() {
      if (closed) return; closed = true;
      cancelAnimationFrame(frame); provider?.close(); audio?.close(); eye.destroy(); hud?.destroy(); boot?.destroy();
      for (const m of mods) m.destroy();
      document.removeEventListener('keydown', onKey);
      const transcript = term.transcript();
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
