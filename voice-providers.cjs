'use strict';
// CO-56 : fournisseurs de l'assistant. Chaque fournisseur reçoit les réglages et la clé (côté serveur seulement) et
// renvoie au navigateur de quoi ouvrir la session : jeton éphémère (temps réel) ou chemin de relais (chaîne texte).
//   gemini : Gemini Live (audio natif), jeton éphémère /auth_tokens.
//   openai : OpenAI Realtime (ou serveur compatible), clé éphémère /realtime/client_secrets.
//   chat   : tout serveur compatible OpenAI /chat/completions (Ollama, LM Studio, vLLM, OpenAI, Mistral…), relayé par
//            Cockpit ; voix par le navigateur ou par des services /audio/transcriptions et /audio/speech compatibles.

const GEMINI_VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'];
const OPENAI_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];
const fail = (status, message) => Object.assign(new Error(message), { status });
const reason = data => Array.isArray(data) ? reason(data[0]) : data?.error?.message ? ' (' + String(data.error.message).slice(0, 200) + ')' : typeof data?.error === 'string' ? ' (' + data.error.slice(0, 200) + ')' : '';
// options.idle : délai de silence (ms) au lieu d'un délai global, pour un flux long qui peut durer plusieurs minutes ;
// la réponse porte alors touch() (à appeler à chaque morceau reçu) et done() (fin de lecture).
async function call(fetchImpl, url, options, label) {
  let response, timer;
  const idle = options.idle ? new AbortController() : null;
  const touch = () => { if (!idle) return; clearTimeout(timer); timer = setTimeout(() => idle.abort(new DOMException('Délai dépassé', 'TimeoutError')), options.idle); timer.unref?.(); };
  const timeout = idle ? idle.signal : AbortSignal.timeout(options.timeout || 20000), signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const { idle: _i, timeout: _t, ...init } = options;
  touch();
  try { response = await fetchImpl(url, { ...init, signal }); }
  catch (error) { clearTimeout(timer); if (options.signal?.aborted) throw fail(499, 'Demande annulée.'); throw fail(502, label + ' ne répond pas à ' + new URL(url).host + (error.name === 'TimeoutError' || idle?.signal.aborted ? ' (délai dépassé).' : '.')); }
  if (idle) Object.assign(response, { touch, done: () => clearTimeout(timer) });
  return response;
}
async function jsonOf(response, label) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw fail(502, (response.status === 401 || response.status === 403 ? label + ' refuse la clé' : label + ' a refusé la demande (' + response.status + ')') + reason(data) + '.');
  return data;
}

// Appel /chat/completions compatible OpenAI, avec ou sans flux (onDelta reçoit le texte au fil de l'eau).
// Les appels d'outils sont reconstitués morceau par morceau ; extra_content (ex. thought_signature de Gemini) est conservé.
// CO-136 : une réponse arrêtée par la limite de longueur du serveur (finish_reason « length ») n'est plus rendue coupée :
// Cockpit demande la suite (jusqu'à CONTINUATIONS fois) et la colle au texte déjà reçu, au fil du même flux.
const CONTINUATIONS = 6;
const CONTINUE_PROMPT = 'Ta réponse précédente a été coupée par la limite de longueur. Continue exactement là où tu t’es arrêté, sans rien répéter ni ajouter d’introduction.';
async function chatCompletion({ baseUrl, model, key, system, messages, tools, onDelta, signal, label = 'Le modèle texte', fetch: fetchImpl = fetch }) {
  if (!baseUrl) throw fail(400, 'Indiquez l’adresse du serveur de modèle texte dans Paramètres › Assistant.');
  if (!model) throw fail(400, 'Choisissez un modèle dans Paramètres › Assistant.');
  let out = await completionOnce({ baseUrl, model, key, system, messages, tools, onDelta, signal, label, fetchImpl });
  for (let round = 0; out.finish === 'length' && out.content && !out.tool_calls.length && round < CONTINUATIONS; round++) {
    const next = await completionOnce({ baseUrl, model, key, system, messages: [...messages, { role: 'assistant', content: out.content }, { role: 'user', content: CONTINUE_PROMPT }], tools: [], onDelta, signal, label, fetchImpl });
    out = { ...next, content: out.content + next.content };
    if (!next.content) break;
  }
  return { content: out.content, tool_calls: out.tool_calls, ...(out.finish === 'length' ? { truncated: true } : {}) };
}
async function completionOnce({ baseUrl, model, key, system, messages, tools, onDelta, signal, label, fetchImpl }) {
  const body = { model, messages: [{ role: 'system', content: system }, ...messages], ...(tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' } : {}), stream: !!onDelta };
  // 3 min pour la première réponse du serveur, puis 3 min de silence au plus entre deux morceaux : un long flux n'est plus coupé à 3 min.
  const response = await call(fetchImpl, baseUrl.replace(/\/+$/, '') + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) }, body: JSON.stringify(body), idle: 180000, signal }, label);
  const interrupted = error => {
    if (error.status) return error;
    if (signal?.aborted) return fail(499, 'Demande annulée.');
    return fail(504, label + ' s’est interrompu en cours de réponse' + (error.name === 'TimeoutError' || error.name === 'AbortError' ? ' (aucune donnée pendant 3 min).' : '.'));
  };
  if (!response.ok || !onDelta || !/event-stream/.test(response.headers.get('content-type') || '')) {
    let data; try { data = await jsonOf(response, label); } catch (error) { throw interrupted(error); } finally { response.done?.(); }
    const choice = data.choices?.[0], message = choice?.message;
    if (!message) throw fail(502, label + ' n’a rien répondu.');
    const content = typeof message.content === 'string' ? message.content : '';
    if (content && onDelta) onDelta(content);
    return { content, tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls : [], finish: choice.finish_reason || '' };
  }
  const decoder = new TextDecoder(), calls = []; let content = '', buffer = '', finish = '';
  const take = line => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim(); if (!payload || payload === '[DONE]') return;
    let chunk; try { chunk = JSON.parse(payload); } catch { return; }
    if (chunk.error) throw fail(502, label + ' : ' + String(chunk.error.message || chunk.error).slice(0, 200));
    if (chunk.choices?.[0]?.finish_reason) finish = chunk.choices[0].finish_reason;
    const delta = chunk.choices?.[0]?.delta || {};
    if (typeof delta.content === 'string' && delta.content) { content += delta.content; onDelta(delta.content); }
    (delta.tool_calls || []).forEach(tc => {
      // Sans index (Gemini), un nouvel identifiant ouvre un nouvel appel ; sinon on complète le dernier.
      const at = Number.isInteger(tc.index) ? tc.index : tc.id ? (calls.findIndex(c => c?.id === tc.id) + 1 || calls.length + 1) - 1 : Math.max(0, calls.length - 1);
      const slot = calls[at] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.function.name += tc.function.name;
      if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
      if (tc.extra_content) slot.extra_content = tc.extra_content;
    });
  };
  try {
    for await (const part of response.body) {
      response.touch?.();
      buffer += decoder.decode(part, { stream: true });
      let at; while ((at = buffer.indexOf('\n')) >= 0) { take(buffer.slice(0, at).trim()); buffer = buffer.slice(at + 1); }
    }
    take((buffer + decoder.decode()).trim());
  } catch (error) { throw interrupted(error); } finally { response.done?.(); }
  return { content, finish, tool_calls: calls.filter(c => c && c.function.name).map((c, i) => ({ ...c, id: c.id || 'appel-' + i, function: { ...c.function, arguments: c.function.arguments || '{}' } })) };
}

const geminiType = schema => {
  if (!schema || typeof schema !== 'object') return schema;
  const out = { ...schema, type: String(schema.type || 'object').toUpperCase() };
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, geminiType(v)]));
  if (schema.items) out.items = geminiType(schema.items);
  return out;
};

const gemini = {
  id: 'gemini', label: 'Gemini Live (Google)', keySlot: 'gemini', voices: GEMINI_VOICES, realtime: true,
  setup(cfg, tools, text, language) {
    const model = cfg.model || 'gemini-4-live';
    const speechConfig = { ...(cfg.voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: cfg.voice } } } : {}), ...(/^gemini-(?:4|3\.8)/.test(model) ? { languageCode: language } : {}) };
    return {
      model: 'models/' + model,
      generationConfig: { responseModalities: ['AUDIO'], ...(Object.keys(speechConfig).length ? { speechConfig } : {}) },
      systemInstruction: { parts: [{ text }] },
      tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: geminiType(t.parameters) })) }],
      inputAudioTranscription: {}, outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
    };
  },
  async createSession({ cfg, key, tools, instructions: text, language, fetch: fetchImpl = fetch }) {
    const version = cfg.apiVersion || 'v1beta', setup = this.setup(cfg, tools, text, language), now = Date.now();
    const request = lock => call(fetchImpl, 'https://generativelanguage.googleapis.com/' + version + '/auth_tokens', {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uses: 1, expireTime: new Date(now + 30 * 60000).toISOString(), newSessionExpireTime: new Date(now + 2 * 60000).toISOString(), bidiGenerateContentSetup: lock }),
    }, 'Gemini');
    let response = await request(setup);
    // Verrou complet refusé (format évolutif de l'API) : jeton lié au seul modèle, la configuration part dans le premier message.
    if (response.status === 400) response = await request({ model: setup.model });
    const data = await jsonOf(response, 'Gemini');
    if (typeof data.name !== 'string') throw fail(502, 'Gemini n’a pas délivré de jeton.');
    return { provider: 'gemini', url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.' + version + '.GenerativeService.BidiGenerateContentConstrained?access_token=' + encodeURIComponent(data.name), setup, inputRate: 16000, outputRate: 24000 };
  },
  async models({ key, fetch: fetchImpl = fetch }) {
    const data = await jsonOf(await call(fetchImpl, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': key } }, 'Gemini'), 'Gemini');
    return (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('bidiGenerateContent') || /live|native-audio/.test(m.name)).map(m => m.name.replace(/^models\//, ''));
  },
};

const openai = {
  id: 'openai', label: 'OpenAI Realtime (ou compatible)', keySlot: 'openai', voices: OPENAI_VOICES, realtime: true,
  session(cfg, tools, text) {
    return {
      type: 'realtime', model: cfg.model || 'gpt-realtime-2.1', instructions: text, output_modalities: ['audio'],
      audio: {
        input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'semantic_vad', interrupt_response: true, create_response: true }, noise_reduction: { type: 'near_field' } },
        output: { format: { type: 'audio/pcm', rate: 24000 }, ...(cfg.voice ? { voice: cfg.voice } : {}) },
      },
      tools: tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })), tool_choice: 'auto',
    };
  },
  async createSession({ cfg, key, tools, instructions: text, fetch: fetchImpl = fetch }) {
    const base = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''), session = this.session(cfg, tools, text);
    const data = await jsonOf(await call(fetchImpl, base + '/realtime/client_secrets', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 }, session }) }, 'OpenAI'), 'OpenAI');
    const secret = data.value || data.client_secret?.value;
    if (typeof secret !== 'string') throw fail(502, 'OpenAI n’a pas délivré de clé éphémère.');
    const ws = base.replace(/^http/, 'ws') + '/realtime?model=' + encodeURIComponent(session.model);
    return { provider: 'openai', url: ws, secret, session, inputRate: 24000, outputRate: 24000 };
  },
  async models({ cfg, key, fetch: fetchImpl = fetch }) {
    const data = await jsonOf(await call(fetchImpl, (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '') + '/models', { headers: { Authorization: 'Bearer ' + key } }, 'OpenAI'), 'OpenAI');
    return (data.data || []).map(m => m.id).filter(id => /realtime/.test(id)).sort();
  },
};

const chat = {
  id: 'chat', label: 'Modèle texte compatible OpenAI (local ou en ligne)', keySlot: 'chat', voices: [], realtime: false, keyOptional: true,
  base: cfg => (cfg.baseUrl || '').replace(/\/+$/, ''),
  headers: key => ({ 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) }),
  async createSession({ cfg }) {
    if (!this.base(cfg)) throw fail(400, 'Indiquez l’adresse du serveur de modèle texte dans Paramètres › Assistant.');
    if (!cfg.model) throw fail(400, 'Choisissez un modèle texte dans Paramètres › Assistant.');
    return { provider: 'chat', model: cfg.model, stt: cfg.stt || 'browser', tts: cfg.tts || 'browser', inputRate: 16000 };
  },
  complete({ cfg, key, tools, instructions: text, messages, fetch: fetchImpl = fetch }) {
    return chatCompletion({ baseUrl: this.base(cfg), model: cfg.model, key, system: text, messages, tools, fetch: fetchImpl });
  },
  async transcribe({ cfg, key, audio, language, fetch: fetchImpl = fetch }) {
    const base = (cfg.sttBaseUrl || this.base(cfg)).replace(/\/+$/, ''), boundary = '----cockpit' + Date.now().toString(36);
    const field = (name, value) => Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n');
    const body = Buffer.concat([field('model', cfg.sttModel || 'whisper-1'), field('language', language.slice(0, 2)), field('response_format', 'json'),
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="voix.wav"\r\nContent-Type: audio/wav\r\n\r\n'), audio, Buffer.from('\r\n--' + boundary + '--\r\n')]);
    const data = await jsonOf(await call(fetchImpl, base + '/audio/transcriptions', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, ...(key ? { Authorization: 'Bearer ' + key } : {}) }, body, timeout: 60000 }, 'La transcription'), 'La transcription');
    return String(data.text || '').trim();
  },
  async speak({ cfg, key, text, fetch: fetchImpl = fetch }) {
    const base = (cfg.ttsBaseUrl || this.base(cfg)).replace(/\/+$/, '');
    const response = await call(fetchImpl, base + '/audio/speech', { method: 'POST', headers: this.headers(key), body: JSON.stringify({ model: cfg.ttsModel || 'tts-1', voice: cfg.ttsVoice || 'alloy', input: text, response_format: 'wav' }), timeout: 60000 }, 'La synthèse vocale');
    if (!response.ok) await jsonOf(response, 'La synthèse vocale');
    return { type: response.headers.get('content-type') || 'audio/wav', data: Buffer.from(await response.arrayBuffer()) };
  },
  async models({ cfg, key, fetch: fetchImpl = fetch }) {
    if (!this.base(cfg)) throw fail(400, 'Indiquez d’abord l’adresse du serveur.');
    const data = await jsonOf(await call(fetchImpl, this.base(cfg) + '/models', { headers: this.headers(key) }, 'Le serveur de modèle texte'), 'Le serveur de modèle texte');
    return (data.data || data.models || []).map(m => m.id || m.name).filter(Boolean).sort();
  },
};

const PROVIDERS = { gemini, openai, chat };
const catalog = () => Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, voices: p.voices, realtime: p.realtime, keyOptional: !!p.keyOptional }));
module.exports = { PROVIDERS, catalog, chatCompletion, GEMINI_VOICES, OPENAI_VOICES, GEMINI_OPENAI: 'https://generativelanguage.googleapis.com/v1beta/openai' };
