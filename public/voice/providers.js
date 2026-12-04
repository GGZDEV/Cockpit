// CO-56 : couche d’abstraction des moteurs temps réel.
// Chaque adaptateur reçoit la session délivrée par /api/voice/session et des rappels communs :
//   onReady(), onAudio(ArrayBuffer pcm16), onInterrupted(), onTurnComplete(),
//   onToolCalls([{ id, name, args }]), onToolCancel([id]), onTranscript({ role: 'user'|'assistant', text }),
//   onClose(message|null), onError(message)
// et expose : sendAudio(ArrayBuffer pcm16), sendText(text), sendToolResults([{ id, name, response }]), close().
// Ajouter OpenAI Realtime = écrire openaiRealtime(session, events) ici et sa création de session dans voice.cjs.
import { toBase64, fromBase64 } from './audio.js';

function geminiLive(session, on) {
  const ws = new WebSocket(session.url); ws.binaryType = 'arraybuffer';
  const decoder = new TextDecoder(); let closedByUs = false, ready = false;
  const send = message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
  ws.onopen = () => send({ setup: session.setup });
  ws.onmessage = event => {
    let m; try { m = JSON.parse(typeof event.data === 'string' ? event.data : decoder.decode(event.data)); } catch { return; }
    if (m.setupComplete) { ready = true; on.onReady(); }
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
    if (m.goAway) on.onClose('La session arrive à son terme : touchez « Reprendre » pour continuer.');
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

const ADAPTERS = { gemini: geminiLive };
export function connectProvider(session, events) {
  const adapter = ADAPTERS[session.provider];
  if (!adapter) throw new Error('Moteur vocal inconnu : ' + session.provider);
  return adapter(session, events);
}
