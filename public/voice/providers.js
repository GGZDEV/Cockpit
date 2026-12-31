// CO-56 : couche d’abstraction des moteurs temps réel.
// Chaque adaptateur reçoit la session délivrée par /api/voice/session et des rappels communs :
//   onReady(), onAudio(ArrayBuffer pcm16), onInterrupted(), onTurnComplete(),
//   onToolCalls([{ id, name, args }]), onToolCancel([id]), onTranscript({ role: 'user'|'assistant', text }),
//   onClose(message|null), onError(message), onNote(message), onAudioFile(ArrayBuffer encodé)
// et expose : sendAudio(ArrayBuffer pcm16), sendText(text), sendToolResults([{ id, name, response }]), close(),
// et, s’il gère lui-même la parole (synthèse du navigateur) : speaking(), interrupt().
// Ajouter un moteur = un adaptateur ici + un fournisseur dans voice-providers.cjs.
import { toBase64, fromBase64 } from './audio.js';

function geminiLive(session, on) {
  const ws = new WebSocket(session.url); ws.binaryType = 'arraybuffer';
  const decoder = new TextDecoder(); let closedByUs = false, ready = false;
  const send = message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
  ws.onopen = () => send({ setup: session.setup });
  ws.onmessage = event => {
    let m; try { m = JSON.parse(typeof event.data === 'string' ? event.data : decoder.decode(event.data)); } catch { return; }
    if (m.setupComplete) {
      ready = true;
      // Contexte de la conversation écrite : ajouté sans déclencher de réponse.
      if (session.history?.length) send({ clientContent: { turns: session.history.map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })), turnComplete: false } });
      on.onReady();
    }
    const c = m.serverContent;
    if (c) {
      if (c.interrupted) on.onInterrupted();
      for (const part of c.modelTurn?.parts || []) if (part.inlineData?.data && /^audio\//.test(part.inlineData.mimeType || 'audio/pcm')) on.onAudio(fromBase64(part.inlineData.data));
      if (c.inputTranscription?.text) on.onTranscript({ role: 'user', text: c.inputTranscription.text });
      if (c.outputTranscription?.text) on.onTranscript({ role: 'assistant', text: c.outputTranscription.text });
      if (c.turnComplete) on.onTurnComplete();
    }
    if (m.toolCall?.functionCalls?.length) on.onToolCalls(m.toolCall.functionCalls.map(f => ({ id: f.id, name: f.name, args: f.args || {} })));
    if (m.toolCallCancellation?.ids) on.onToolCancel(m.toolCallCancellation.ids);
    if (m.goAway) { closedByUs = true; try { ws.close(1000); } catch {} on.onClose('La session arrive à son terme : touchez « Reprendre » pour continuer.'); }
  };
  ws.onerror = () => { if (!ready) on.onError('Connexion à Gemini impossible.'); };
  ws.onclose = event => {
    if (closedByUs) return;
    on.onClose(event.code === 1000 ? 'Session terminée.' : 'Session interrompue' + (event.reason ? ' : ' + event.reason : '') + '.');
  };
  return {
    sendAudio: pcm => send({ realtimeInput: { audio: { data: toBase64(pcm), mimeType: 'audio/pcm;rate=' + (session.inputRate || 16000) } } }),
    sendText: text => send({ realtimeInput: { text } }),
    sendToolResults: results => send({ toolResponse: { functionResponses: results.map(({ id, name, response }) => ({ id, name, response })) } }),
    close() { closedByUs = true; try { ws.close(1000); } catch {} },
  };
}

// OpenAI Realtime (et serveurs compatibles) : WebSocket avec la clé éphémère passée en sous-protocole.
function openaiRealtime(session, on) {
  const ws = new WebSocket(session.url, ['realtime', 'openai-insecure-api-key.' + session.secret]);
  let closedByUs = false, ready = false, calls = [];
  const send = message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
  ws.onmessage = event => {
    let m; try { m = JSON.parse(event.data); } catch { return; }
    switch (m.type) {
      case 'session.created': if (!ready) {
        ready = true;
        for (const h of session.history || []) send({ type: 'conversation.item.create', item: { type: 'message', role: h.role, content: [{ type: h.role === 'assistant' ? 'output_text' : 'input_text', text: h.content }] } });
        on.onReady();
      } break;
      case 'response.output_audio.delta': case 'response.audio.delta': if (m.delta) on.onAudio(fromBase64(m.delta)); break;
      case 'response.output_audio_transcript.delta': case 'response.audio_transcript.delta': if (m.delta) on.onTranscript({ role: 'assistant', text: m.delta }); break;
      case 'conversation.item.input_audio_transcription.completed': if (m.transcript) on.onTranscript({ role: 'user', text: m.transcript }); break;
      case 'input_audio_buffer.speech_started': on.onInterrupted(); break;
      case 'response.function_call_arguments.done': { let args = {}; try { args = JSON.parse(m.arguments || '{}'); } catch {} calls.push({ id: m.call_id, name: m.name, args }); break; }
      case 'response.done': { const done = calls; calls = []; if (done.length) on.onToolCalls(done); on.onTurnComplete(); break; }
      case 'error': if (!ready) on.onError(m.error?.message || 'OpenAI a refusé la session.'); else if (m.error?.code !== 'response_cancel_not_active') on.onNote?.(m.error?.message || 'Erreur OpenAI.'); break;
    }
  };
  ws.onerror = () => { if (!ready) on.onError('Connexion à OpenAI impossible.'); };
  ws.onclose = event => { if (!closedByUs) on.onClose(event.code === 1000 ? 'Session terminée.' : 'Session interrompue' + (event.reason ? ' : ' + event.reason : '') + '.'); };
  return {
    sendAudio: pcm => send({ type: 'input_audio_buffer.append', audio: toBase64(pcm) }),
    sendText(text) { send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }); send({ type: 'response.create' }); },
    sendToolResults(results) {
      for (const r of results) send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: r.id, output: JSON.stringify(r.response) } });
      send({ type: 'response.create' });
    },
    close() { closedByUs = true; try { ws.close(1000); } catch {} },
  };
}

// WAV 16 bits mono à partir de paquets PCM.
export function wav(chunks, rate) {
  const length = chunks.reduce((n, c) => n + c.byteLength, 0), out = new Uint8Array(44 + length), view = new DataView(out.buffer);
  const ascii = (at, text) => { for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + length, true); ascii(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, length, true);
  let at = 44; for (const c of chunks) { out.set(new Uint8Array(c), at); at += c.byteLength; }
  return out.buffer;
}
const rms = buffer => { const pcm = new Int16Array(buffer); let sum = 0; for (const v of pcm) sum += v * v; return Math.sqrt(sum / Math.max(1, pcm.length)) / 0x8000; };

// Détection de parole simple sur les paquets du micro : un segment = parole puis ~0,8 s de silence.
export function createSegmenter({ rate, onSegment, threshold = 0.02, silenceMs = 800, minSpeechMs = 300 }) {
  let chunks = [], speech = 0, silence = 0, active = false;
  return {
    push(pcm, gate = threshold) {
      const ms = new Int16Array(pcm).length / rate * 1000, loud = rms(pcm) > gate;
      if (loud) { active = true; speech += ms; silence = 0; }
      if (!active) { chunks = [pcm]; return loud; } // garde un paquet d’avance pour ne pas couper l’attaque
      chunks.push(pcm); if (!loud) silence += ms;
      if (silence >= silenceMs) { const done = chunks, enough = speech >= minSpeechMs; chunks = []; speech = 0; silence = 0; active = false; if (enough) onSegment(done); }
      return loud;
    },
  };
}

// Chaîne texte : n’importe quel modèle compatible OpenAI relayé par Cockpit (local ou en ligne).
// Oreille : transcription par le serveur (Whisper compatible) ou reconnaissance du navigateur. Voix : navigateur ou serveur.
function chatPipeline(session, on, { fetchImpl = fetch, storage = globalThis.localStorage } = {}) {
  const history = [...(session.history || [])], lang = session.language || 'fr-FR';
  let closed = false, queue = Promise.resolve(), pendingCalls = null, speakingNow = false, recognition = null, loudFrames = 0;
  const post = async (path, body, raw = false) => {
    const r = await fetchImpl('/api/voice/' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': raw ? 'audio/wav' : 'application/json' }, body: raw ? body : JSON.stringify(body) });
    if (!r.ok) { const data = await r.json().catch(() => ({})); throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').'); }
    return r;
  };
  function stopSpeaking() { speakingNow = false; try { globalThis.speechSynthesis?.cancel(); } catch {} }
  async function speak(text) {
    if (!text || closed) return;
    if (session.tts === 'server') { const r = await post('speak', { text }); if (!closed) on.onAudioFile(await r.arrayBuffer()); return; }
    const synth = globalThis.speechSynthesis; if (!synth) return;
    const utter = new SpeechSynthesisUtterance(text); utter.lang = lang;
    const wanted = storage?.getItem('mb.voice.browserVoice'), voice = synth.getVoices().find(v => v.voiceURI === wanted) || synth.getVoices().find(v => v.lang?.startsWith(lang.slice(0, 2)));
    if (voice) utter.voice = voice;
    speakingNow = true;
    await new Promise(resolve => { utter.onend = utter.onerror = resolve; synth.speak(utter); });
    speakingNow = false;
  }
  async function turn() {
    const r = await (await post('chat', { messages: history })).json();
    if (closed) return;
    history.push({ role: 'assistant', content: r.content || '', ...(r.tool_calls?.length ? { tool_calls: r.tool_calls } : {}) });
    if (r.tool_calls?.length) {
      const calls = r.tool_calls.map(c => { let args = {}; try { args = JSON.parse(c.function?.arguments || '{}'); } catch {} return { id: c.id, name: c.function?.name, args }; });
      await new Promise(resolve => { pendingCalls = resolve; on.onToolCalls(calls); });
      return turn();
    }
    if (r.content) { on.onTranscript({ role: 'assistant', text: r.content }); on.onTurnComplete(); await speak(r.content); }
    else on.onTurnComplete();
  }
  function user(text, heard = true) {
    text = String(text || '').trim(); if (!text || closed) return;
    stopSpeaking(); if (heard) on.onTranscript({ role: 'user', text }); history.push({ role: 'user', content: text });
    queue = queue.then(turn).catch(error => { if (!closed) { on.onNote?.(error.message); on.onTurnComplete(); } });
  }
  const segmenter = createSegmenter({ rate: session.inputRate || 16000, onSegment: chunks => {
    post('transcribe', wav(chunks, session.inputRate || 16000), true).then(r => r.json()).then(d => user(d.text)).catch(error => on.onNote?.(error.message));
  } });
  setTimeout(() => {
    if (session.stt === 'browser') {
      const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
      if (!SR) on.onNote?.('La reconnaissance vocale de ce navigateur n’est pas disponible : écrivez, ou choisissez une transcription par serveur dans Paramètres › Assistant.');
      else {
        recognition = new SR(); recognition.lang = lang; recognition.continuous = true; recognition.interimResults = false;
        recognition.onresult = e => { if (speakingNow) return; for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) user(e.results[i][0].transcript); };
        recognition.onend = () => { if (!closed) try { recognition.start(); } catch {} };
        try { recognition.start(); } catch {}
      }
    }
    on.onReady();
  });
  return {
    // Micro : coupe la parole si l’on parle fort pendant la réponse, et alimente la transcription serveur.
    sendAudio(pcm) {
      if (speakingNow) { loudFrames = rms(pcm) > 0.08 ? loudFrames + 1 : 0; if (loudFrames >= 6) { loudFrames = 0; this.interrupt(); } return; }
      if (session.stt === 'server') segmenter.push(pcm);
    },
    sendText: text => user(text, false), // déjà affiché par la vue
    sendToolResults(results) {
      for (const r of results) history.push({ role: 'tool', tool_call_id: r.id, name: r.name, content: JSON.stringify(r.response) });
      const resolve = pendingCalls; pendingCalls = null; resolve?.();
      if (!resolve) queue = queue.then(turn).catch(error => on.onNote?.(error.message)); // confirmation touchée hors d’un tour
    },
    speaking: () => speakingNow,
    interrupt() { stopSpeaking(); on.onInterrupted(); },
    close() { closed = true; stopSpeaking(); try { recognition && (recognition.onend = null, recognition.stop()); } catch {} },
  };
}

const ADAPTERS = { gemini: geminiLive, openai: openaiRealtime, chat: chatPipeline };
export function connectProvider(session, events) {
  const adapter = ADAPTERS[session.provider];
  if (!adapter) throw new Error('Moteur vocal inconnu : ' + session.provider);
  return adapter(session, events);
}
