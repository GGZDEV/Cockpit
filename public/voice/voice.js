// CO-56 : assistant général de Cockpit, à l’écrit et à la voix.
// CO-97 : vue vocale façon terminal — fond noir, pluie de chiffres, œil ASCII (./eye.js, regard ./gaze.js) piloté par
// eye.setState() / eye.setAmplitude(), visualiseur 32 barres, terminal flottant repliable, bandeau de télémétrie.
// L’assistant parle en français, se laisse couper la parole et agit sur Cockpit par outils.
import { createAudio, micError } from './audio.js';
import { connectProvider } from './providers.js';
import { createToolRunner } from './tools.js';
import { radioControl } from '../radio.js';
import { createTerminal } from './terminal.js';
import { LABELS, EYE_STATE, PROMPT, TERM_TITLE, TMUX, STRIP, stripValues, corrupt, hhmm } from './hud.js';
import './eye.js';
import { createTrigger, unlocked } from '../easter-egg/boss-eye/trigger.js';
import { parseCommand } from '../easter-egg/arcade/registry.js';

// CO-112 : jeux de l’arcade cachée, chargés à la demande (rien n’est importé tant qu’on ne lance pas le jeu).
const GAME_LOADERS = {
  breakout: () => import('../easter-egg/breakout/game.js'),
  retina: () => import('../easter-egg/retina/game.js'),
  pong: () => import('../easter-egg/pong/game.js'),
  type: () => import('../easter-egg/type/game.js'),
  floaters: () => import('../easter-egg/floaters/game.js'),
  snake: () => import('../easter-egg/snake/game.js'),
  panoptique: () => import('../easter-egg/panoptique/game.js'),
  simon: () => import('../easter-egg/simon/game.js'),
  tetris: () => import('../easter-egg/tetris/game.js'),
};

const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const MIC_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9V6a3 3 0 0 1 6 0v5m-.7 2.8A3 3 0 0 1 9 12M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v3M4 4l16 16"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const STATUS = { connecting: 'Connexion…', listening: 'Je vous écoute', thinking: 'Je réfléchis…', speaking: 'Je réponds · parlez pour m’interrompre', muted: 'Micro coupé · écrivez ou réactivez le micro', text: 'Mode écrit', ended: 'Session terminée', error: 'Indisponible' };
const BARS = 32;
const TERM_KEY = 'cockpit.voice.term';

// Mode vocal plein écran, ouvert depuis la conversation : il reprend son contexte (history) et rend sa transcription (onClose).
export function openVoice({ sources, toast = () => {}, history = [], onClose = () => {} }) {
  if (typeof document === 'undefined' || document.querySelector('.voice-overlay')) return;
  const view = createView();
  view.start();
  return view;

  function createView() {
    const root = document.createElement('div');
    root.className = 'voice-overlay'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Assistant Cockpit');
    root.innerHTML = `<voice-eye class="voice-eye" data-state="connecting"></voice-eye>
<span class="vx-sr" aria-live="polite"></span>
<button type="button" class="vx-close" aria-label="Fermer l’assistant">${CLOSE}</button>
<div class="vx-viz" aria-hidden="true"><div class="vx-bars">${'<i></i>'.repeat(BARS)}</div><div class="vx-state"><span class="vx-dot"></span><span class="vx-label">${LABELS.connecting}</span></div></div>
<section class="vx-term" aria-label="Terminal de l’assistant">
  <header class="vx-term-bar"><span class="vx-term-title">${TERM_TITLE}</span><button type="button" class="vx-term-x" aria-label="Replier le terminal (Alt+T)" title="Replier (Alt+T)">${CLOSE}</button></header>
  <ol class="vx-log" aria-label="Conversation"></ol>
  <div class="voice-confirm vx-confirm" hidden role="alertdialog" aria-label="Confirmation demandée"><p></p><div><button type="button" data-voice="confirm">[ confirmer ]</button><button type="button" data-voice="cancel">[ annuler ]</button></div></div>
  <form class="vx-input"><label class="vx-p" for="vx-text">${PROMPT}</label><input id="vx-text" name="text" autocomplete="off" spellcheck="false" maxlength="2000" aria-label="Message à l’assistant"><button type="button" class="vx-mic" aria-pressed="true" aria-label="Couper le micro" hidden>${MIC}</button></form>
  <footer class="vx-tmux"><span>${TMUX}</span><time></time></footer>
</section>
<button type="button" class="vx-term-open" hidden aria-label="Afficher le terminal (Alt+T)" title="Terminal (Alt+T)">&gt;_ terminal</button>
<footer class="vx-strip" aria-hidden="true">${STRIP.map(([key, label, width, prio]) => `<span class="vx-f" data-p="${prio}"><span class="vx-k">${label}</span><span class="vx-v" data-k="${key}" style="width:${width}ch"></span></span>`).join('')}</footer>`;
    document.body.append(root); document.body.classList.add('voice-open');
    const $ = s => root.querySelector(s);
    const eye = $('.voice-eye'), sr = $('.vx-sr'), viz = $('.vx-viz'), bars = [...root.querySelectorAll('.vx-bars i')], label = $('.vx-label');
    const termEl = $('.vx-term'), termOpen = $('.vx-term-open'), confirmBox = $('.vx-confirm'), micBtn = $('.vx-mic'), input = $('#vx-text'), tmuxClock = $('.vx-tmux time');
    const stripEls = Object.fromEntries([...root.querySelectorAll('.vx-v')].map(el => [el.dataset.k, el]));
    const term = createTerminal($('.vx-log'));
    const previousFocus = document.activeElement, opened = performance.now();

    let audio = null, provider = null, tools = null, session = null, state = 'connecting', micOn = false, micAvailable = false;
    let awaiting = false, glanced = false, frame = 0, closed = false, lastViz = 0, lastStrip = 0, lastLoud = -1e9;
    let toolMs = null, toolBusy = false, boss = null, micBefore = false, fps = 30, fpsAt = 0, fpsFrames = 0, glitchUntil = 0;
    const pid = 1000 + Math.floor(Math.random() * 64000), strip = $('.vx-strip'), fields = [...strip.querySelectorAll('.vx-f')];
    const levels = new Float32Array(BARS);
    const reducedMotion = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const setState = next => {
      state = next; sr.textContent = STATUS[next] || '';
      eye.setState?.(EYE_STATE[next] || next); root.dataset.state = next;
    };
    const say = (text, kind = '') => term.note(text, kind);
    const offerRetry = () => term.retry(() => { provider?.close(); provider = null; start(); });
    function showPending() {
      const p = tools?.pending();
      confirmBox.hidden = !p; if (p) confirmBox.querySelector('p').textContent = '?? Confirmer : ' + p.label + ' ?';
    }
    const idle = () => micOn ? 'listening' : micAvailable ? 'muted' : 'text';
    // Arrivée d’une réponse : coup d’œil vers le terminal.
    function answering() {
      if (glanced) return; glanced = true;
      if (termEl.hidden) return;
      const wide = !root.classList.contains('vx-narrow');
      eye.glance?.(wide ? 0.95 : 0, wide ? -0.05 : -0.9);
    }

    // Terminal repliable ; replié, l’œil se recentre.
    let showTerm = true;
    try { showTerm = localStorage.getItem(TERM_KEY) !== '0'; } catch {}
    function setTerm(open, focus = false) {
      showTerm = open; termEl.hidden = !open; termOpen.hidden = open;
      try { localStorage.setItem(TERM_KEY, open ? '1' : '0'); } catch {}
      layout();
      if (focus) (open ? input : termOpen).focus();
    }
    // L’œil occupe la zone libre (à gauche du terminal, ou au-dessus sur écran étroit), le visualiseur juste dessous.
    function layout() {
      const vw = root.clientWidth, vh = root.clientHeight, narrow = vw < 820;
      root.classList.toggle('vx-narrow', narrow);
      fitStrip();
      const area = { left: 0, top: 48, right: vw, bottom: vh - strip.offsetHeight - 8 };
      if (!termEl.hidden) { const r = termEl.getBoundingClientRect(); if (narrow) area.bottom = r.top - 4; else area.right = r.left - 24; }
      const vizH = viz.offsetHeight + 12;
      const fit = eye.setFrame?.({ x: area.left, y: area.top, w: area.right - area.left, h: Math.max(80, area.bottom - area.top - vizH) });
      if (!fit) return;
      viz.style.left = fit.cx + 'px';
      viz.style.top = Math.min(area.bottom - vizH + 6, fit.cy + 0.62 * fit.scale) + 'px';
    }

    // Bandeau : autant d’indicateurs que la largeur le permet (les moins utiles partent d’abord), répartis sur toute la ligne.
    function fitStrip() {
      for (const f of fields) f.hidden = false;
      const order = [...fields].sort((a, b) => b.dataset.p - a.dataset.p);
      for (const f of order) { if (strip.scrollWidth <= strip.clientWidth || f.dataset.p === '0') break; f.hidden = true; }
    }

    // Boucle : état de la session, amplitude, visualiseur (30 im/s) et bandeau (10 im/s).
    function animate(now) {
      frame = requestAnimationFrame(animate);
      if (!audio) return;
      const { mic, out } = audio.levels();
      const talking = audio.speaking() || !!provider?.speaking?.();
      if (talking) { if (state !== 'speaking') setState('speaking'); }
      else if (['speaking', 'listening', 'muted', 'text', 'thinking'].includes(state)) { const next = awaiting ? 'thinking' : idle(); if (state !== next) setState(next); }
      // Voix du navigateur : pas de signal mesurable, l’amplitude est simulée.
      const synthetic = state === 'speaking' && !audio.speaking();
      let level = state === 'speaking' ? (synthetic ? 0.35 + 0.25 * Math.sin(now / 160) : out * 4) : state === 'listening' ? mic * 6 : 0;
      level = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
      eye.setAmplitude?.(level);
      // Voix qui reprend après un silence : réveil de l’œil (pas de mot d’activation côté agent).
      if (state === 'listening' && level > 0.35 && now - lastLoud > 1500) eye.wake?.();
      if (level > 0.12) lastLoud = now;

      if (now - lastViz >= 33) {
        lastViz = now;
        const bands = boss ? audio.bands(BARS, 'out') : state === 'speaking' && !synthetic ? audio.bands(BARS, 'out') : state === 'listening' ? audio.bands(BARS, 'mic') : null;
        for (let i = 0; i < BARS; i++) {
          const target = bands ? Math.min(1, bands[i] * 1.25) : synthetic ? level * (0.45 + 0.55 * Math.abs(Math.sin(now / 210 + i * 0.7))) : 0;
          levels[i] += (target - levels[i]) * (target > levels[i] ? 0.6 : 0.18);
          bars[i].style.transform = `scaleY(${(0.08 + 0.92 * levels[i]).toFixed(3)})`;
        }
        const m = eye.metrics?.();
        label.textContent = m?.mode === 'idle' ? LABELS.idle : LABELS[state] || '';
        viz.style.setProperty('--glow', (m?.glow ?? 0.45).toFixed(2));
      }
      if (now - lastStrip >= 100) {
        lastStrip = now;
        const m = eye.metrics?.();
        if (now - fpsAt >= 1000) { fps = ((eye.frames || 0) - fpsFrames) * 1000 / Math.max(1, now - fpsAt); fpsFrames = eye.frames || 0; fpsAt = now; }
        if (m) {
          const v = stripValues(m, { sessionMs: now - opened, mode: state === 'connecting' ? 'conn.' : micOn ? 'voix' : 'écrit', now, fps, pokes: m.pokes, toolMs, messages: term.transcript().length, pid });
          // Glitch : de temps en temps, et chaque fois que l’œil lui-même déraille.
          const trouble = m.glitch > 0.2 || m.irritation > 0.3 || (m.reveal > 0 && m.reveal < 1);
          if (!reducedMotion && (trouble || Math.random() < 0.012)) glitchUntil = now + (trouble ? 120 : 90 + Math.random() * 160);
          const glitching = now < glitchUntil;
          strip.classList.toggle('vx-glitch', glitching);
          for (const k in v) stripEls[k].textContent = glitching && Math.random() < 0.3 ? corrupt(v[k]) : v[k];
        }
        tmuxClock.textContent = hhmm(new Date());
      }
    }

    async function start() {
      setState('connecting'); awaiting = false;
      // resume() peut rester en attente tant que le navigateur n’a pas vu de geste : on ne l’attend pas.
      try { audio ||= createAudio(); audio.resume().catch(() => {}); } catch { audio = null; }
      if (!audio) { setState('error'); say('Ce navigateur ne permet pas la lecture audio de l’assistant.', 'error'); return; }
      let response;
      try { response = await fetch('/api/voice/session', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
      catch { setState('error'); say('Cockpit ne répond pas. Vérifiez la connexion.', 'error'); offerRetry(); return; }
      const data = await response.json().catch(() => ({}));
      if (closed) return;
      if (!response.ok) {
        setState('error'); say(data.error || (data.code === 'missing_key' ? 'Clé Gemini manquante.' : 'Assistant indisponible.'), 'error');
        if (data.code !== 'missing_key') offerRetry(); return;
      }
      session = { ...data, history: history.filter(m => (m.role === 'user' || m.role === 'assistant') && m.content).slice(-20).map(m => ({ role: m.role, content: String(m.content).slice(0, 2000) })) };
      tools = createToolRunner({ sources, radio: radioControl, tools: session.tools || [] });
      provider = connectProvider(session, {
        async onReady() {
          if (!audio.hasMic()) {
            try { await audio.startMic(session.inputRate || 16000, pcm => { if (micOn) provider?.sendAudio(pcm); }); micAvailable = micOn = true; }
            catch (error) { micAvailable = micOn = false; say(micError(error), 'warn'); }
          } else { micOn = micAvailable; audio.setMic(micOn); }
          micBtn.hidden = !micAvailable; syncMic(); setState(idle());
          if (!micAvailable) input.focus();
        },
        onAudio(buffer) { tools.assistantSpoke(); awaiting = false; answering(); audio.play(buffer, session.outputRate || 24000); },
        onAudioFile(buffer) { tools.assistantSpoke(); awaiting = false; answering(); audio.playEncoded(buffer).catch(error => term.note(error.message, 'warn')); },
        onNote(message) { awaiting = false; term.note(message, 'warn'); },
        onInterrupted() { audio.flush(); term.interrupted(); },
        onTurnComplete() { awaiting = false; glanced = false; term.endTurn(); tools.turnEnded(); showPending(); },
        onTranscript({ role, text }) {
          if (role === 'assistant') { term.assistant(text); answering(); tools.assistantSpoke(); }
          if (role === 'user') { term.user(text, { voice: true }); glanced = false; awaiting = true; tools.heard(text); }
        },
        async onToolCalls(calls) {
          awaiting = true;
          const results = [];
          for (const call of calls) {
            const done = term.tool(call.name, call.args), t0 = performance.now();
            toolBusy = true;
            const response = await tools.run(call.name, call.args).finally(() => { toolBusy = false; });
            toolMs = performance.now() - t0; done(!response?.erreur, toolMs);
            results.push({ id: call.id, name: call.name, response });
          }
          if (closed) return;
          for (const r of results) if (r.response?.erreur) term.note(r.response.erreur, 'warn');
          showPending(); provider.sendToolResults(results);
        },
        onToolCancel() {},
        onClose(message) { if (closed) return; audio.flush(); setState('ended'); say(message || 'Session terminée.'); offerRetry(); provider = null; },
        onError(message) { if (closed) return; setState('error'); say(message, 'error'); offerRetry(); },
      });
    }

    function syncMic() {
      micBtn.hidden = !micAvailable;
      micBtn.innerHTML = micOn ? MIC : MIC_OFF; micBtn.setAttribute('aria-pressed', String(micOn));
      micBtn.setAttribute('aria-label', micOn ? 'Couper le micro' : 'Réactiver le micro');
    }
    micBtn.addEventListener('click', () => { if (!micAvailable) return; micOn = !micOn; audio?.setMic(micOn); syncMic(); });
    $('.vx-input').addEventListener('submit', event => {
      event.preventDefault();
      const text = input.value.trim();
      if (text === './boss') { input.value = ''; term.user(text); if (unlocked()) launchBoss(); else term.note('zsh: permission denied: ./boss'); return; }
      // CO-109 : mode édition de l’apparence du jeu (curseurs + écran test), accessible sans avoir débloqué ./boss.
      if (text === './boss edit' || text === './boss --edit') { input.value = ''; term.user(text); launchBoss({ edit: true }); return; }
      // CO-110 / CO-112 : arcade cachée — « ./arcade » (hub), « ./breakout », « ./type »… (+ « edit », « daily »).
      const arcade = parseCommand(text);
      if (arcade && arcade.id !== 'boss') {
        input.value = ''; term.user(text);
        if (arcade.id === 'arcade') launchHub(); else launchGame(arcade.id, arcade);
        return;
      }
      if (!text || !provider) return;
      input.value = ''; term.user(text); glanced = false;
      audio?.flush(); tools?.heard(text); awaiting = true; provider.sendText(text);
    });
    confirmBox.addEventListener('click', async event => {
      const act = event.target.closest('[data-voice]')?.dataset.voice; if (!act || !tools) return;
      if (act === 'cancel') { const p = tools.cancel(); showPending(); if (p) { term.note('Annulé : ' + p.label); provider?.sendText('[J’ai annulé à l’écran : ' + p.label + '.]'); } return; }
      try { const done = await tools.confirmByTouch(); showPending(); if (done) { term.note('Confirmé : ' + done.label); provider?.sendText('[J’ai confirmé à l’écran. Action exécutée : ' + done.label + '. Résultat : ' + JSON.stringify(done.result).slice(0, 800) + '. Dis-le-moi brièvement.]'); } }
      catch (error) { showPending(); term.note(error.message, 'warn'); provider?.sendText('[L’action confirmée à l’écran a échoué : ' + error.message + ']'); }
    });
    $('.vx-term-x').addEventListener('click', () => setTerm(false, true));
    termOpen.addEventListener('click', () => setTerm(true, true));
    function close() {
      if (closed) return; closed = true;
      boss?.stop?.();
      cancelAnimationFrame(frame); provider?.close(); audio?.close();
      document.removeEventListener('keydown', onKey); resize.disconnect();
      const transcript = term.transcript();
      // L’œil se referme dans le mur avant que la vue disparaisse.
      root.classList.add('vx-closing');
      const done = () => { root.remove(); document.body.classList.remove('voice-open'); previousFocus?.focus?.(); };
      Promise.race([eye.vanish?.() || Promise.resolve(), new Promise(r => setTimeout(r, 700))]).then(done);
      try { onClose(transcript); } catch {}
    }
    const onKey = event => {
      if (event.key === 'Escape') close();
      else if (event.altKey && event.code === 'KeyT') { event.preventDefault(); setTerm(termEl.hidden, true); }
    };
    document.addEventListener('keydown', onKey);
    $('.vx-close').addEventListener('click', close);
    // Trois clics rapprochés sur l’œil : il s’agace, et le terminal le fait savoir.
    const GRUMBLES = ['arrête.', 'ne me touche pas.', 'je te vois.', 'encore une fois et…'];
    let grumble = 0;
    // CO-100 : easter egg « Boss Eye » — 10 clics sur la pupille (< 1,2 s d’écart) lancent le jeu, chargé à la demande.
    const trigger = createTrigger();
    eye.addEventListener('eye-pointer', event => {
      const { pupil } = event.detail;
      if (boss || (!pupil && !trigger.count)) return;
      if (state === 'speaking' || toolBusy) { trigger.reset(); return; }
      const r = trigger.click(pupil, performance.now());
      if (!pupil) return;   // clic à côté : compteur remis à zéro, réaction habituelle
      event.preventDefault();
      if (r.stage === 0) eye.gaze.blink();
      else eye.tease(r.count);
      if (r.stage === 2) term.aside(r.count === 9 ? 'dernier avertissement.' : '...arrête.');
      if (r.fire) launchBoss();
    });
    async function launchBoss({ edit = false, fromHub = false } = {}) {
      if (boss || closed) return;
      boss = {};
      try {
        const { launchBossEye } = await import('../easter-egg/boss-eye/game.js');
        if (closed) { boss = null; return; }
        boss = launchBossEye({
          ...gameHooks({ fromHub, id: 'boss' }), root, eye, term: termEl, strip, audio, reducedMotion, edit: edit || /[?&]bossedit\b/.test(location.search), debug: /[?&]bossdebug\b/.test(location.search),
        });
      } catch (error) { boss = null; term.note('boss-eye : ' + error.message, 'warn'); }
    }
    // CO-110 / CO-112 : jeux de l’arcade (casse-briques, Rétine, Ping-Œil…), même base et mêmes crochets que le Boss Eye
    // (un seul jeu à la fois). Lancé depuis le hub, on y revient en quittant.
    async function launchGame(id, { edit = false, daily = false, fromHub = false } = {}) {
      if (boss || closed || !GAME_LOADERS[id]) return;
      boss = {};
      try {
        const mod = await GAME_LOADERS[id]();
        if (closed) { boss = null; return; }
        const debug = new RegExp(`[?&](${id}|arcade)debug\\b`).test(location.search);
        boss = mod.launch({ ...gameHooks({ fromHub, id }), root, eye, term: termEl, strip, audio, reducedMotion, edit, daily, debug });
      } catch (error) { boss = null; term.note(id + ' : ' + error.message, 'warn'); }
    }
    // CO-112 : hub de l’arcade (liste des jeux, records, indice d’omniscience, défi du jour).
    async function launchHub(selected = null, back = false) {
      if (boss || closed) return;
      boss = {};
      try {
        const { launchArcadeHub } = await import('../easter-egg/arcade/hub.js');
        if (closed) { boss = null; return; }
        const hooks = gameHooks({ keepMic: back });
        boss = launchArcadeHub({
          root, eye, reducedMotion, selected,
          onPick(id, opts) { boss = null; if (id === 'boss') launchBoss({ ...opts, fromHub: true }); else launchGame(id, { ...opts, fromHub: true }); },
          onExit: hooks.onExit,
        });
      } catch (error) { boss = null; term.note('arcade : ' + error.message, 'warn'); }
    }
    // Commun aux jeux cachés : micro coupé pendant la partie, l’agent vexé quand on bat son record, retour à la vue
    // (ou au hub si le jeu y a été choisi : le micro reste coupé jusqu’à la fermeture du hub).
    function gameHooks({ fromHub = false, keepMic = false, id = null } = {}) {
      audio?.flush();
      if (!fromHub && !keepMic) { micBefore = micOn; if (micOn) { micOn = false; audio?.setMic(false); syncMic(); } }
      return {
        speak(line) {
          if (provider) provider.sendText(`[Easter egg : l’utilisateur vient de battre son record dans un mini-jeu caché contre toi. Dis uniquement, à voix haute et d’un ton vexé : « ${line} »]`);
          else try { const u = new SpeechSynthesisUtterance(line); u.lang = 'fr-FR'; speechSynthesis.speak(u); } catch {}
        },
        onExit() {
          boss = null;
          if (fromHub && !closed) { layout(); launchHub(id, true); return; }
          if (micBefore && micAvailable) { micOn = true; audio?.setMic(true); syncMic(); }
          layout();
        },
      };
    }
    eye.addEventListener('eye-irritated', () => term.note(GRUMBLES[grumble++ % GRUMBLES.length], 'warn'));
    const resize = new ResizeObserver(() => layout());
    document.fonts?.ready.then(() => { if (!closed) layout(); });
    resize.observe(root);
    term.login();
    setTerm(showTerm);
    setState('connecting');
    (root.classList.contains('vx-narrow') || termEl.hidden ? $('.vx-close') : input).focus();
    frame = requestAnimationFrame(animate);
    return { start, close };
  }
}
