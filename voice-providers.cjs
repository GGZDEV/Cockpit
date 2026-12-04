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
async function call(fetchImpl, url, options, label) {
  let response;
  try { response = await fetchImpl(url, { signal: AbortSignal.timeout(options.timeout || 20000), ...options }); }
  catch (error) { throw fail(502, label + ' ne répond pas à ' + new URL(url).host + (error.name === 'TimeoutError' ? ' (délai dépassé).' : '.')); }
  return response;
}
async function jsonOf(response, label) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw fail(502, (response.status === 401 || response.status === 403 ? label + ' refuse la clé' : label + ' a refusé la demande (' + response.status + ')') + reason(data) + '.');
  return data;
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
  async complete({ cfg, key, tools, instructions: text, messages, fetch: fetchImpl = fetch }) {
    const body = { model: cfg.model, messages: [{ role: 'system', content: text }, ...messages], tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto', stream: false };
    const data = await jsonOf(await call(fetchImpl, this.base(cfg) + '/chat/completions', { method: 'POST', headers: this.headers(key), body: JSON.stringify(body), timeout: 120000 }, 'Le modèle texte'), 'Le modèle texte');
    const message = data.choices?.[0]?.message;
    if (!message) throw fail(502, 'Le modèle texte n’a rien répondu.');
    return { content: typeof message.content === 'string' ? message.content : '', tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls : [] };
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
module.exports = { PROVIDERS, catalog, GEMINI_VOICES, OPENAI_VOICES };
