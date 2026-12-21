// CO-56 : Paramètres › Assistant — fournisseur, modèle, voix, langue, consignes et clés (écriture seule).
// Les réglages vivent sur le serveur Cockpit (communs à tous les appareils) ; seule la voix du navigateur est propre à l’appareil.
import { esc, icon } from '../core.js';

const BROWSER_VOICE = 'mb.voice.browserVoice';
const CHAT_PRESETS = [['http://127.0.0.1:11434/v1', 'Ollama sur le serveur Cockpit'], ['http://127.0.0.1:1234/v1', 'LM Studio sur le serveur Cockpit'], ['https://api.openai.com/v1', 'OpenAI'], ['https://api.mistral.ai/v1', 'Mistral'], ['https://openrouter.ai/api/v1', 'OpenRouter'], ['https://api.groq.com/openai/v1', 'Groq']];

async function api(method, path, body) {
  const r = await fetch('/api/voice/' + path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').');
  return data;
}

export function voiceSettingsCard() {
  return `<section class="settings-card"><div class="settings-service"><span class="settings-service-icon">${icon('sparkle')}</span><div><h4>Assistant</h4><p>Moteur, modèle, voix et clés de l’assistant écrit et vocal.</p></div></div><button type="button" class="button settings-pill" data-action="voice-settings">Configurer l’assistant ${icon('chevron')}</button></section>`;
}

const field = (label, control, help = '') => `<label class="settings-field">${label}${control}${help ? `<small class="settings-help">${help}</small>` : ''}</label>`;
const input = (name, value, attrs = '') => `<input name="${name}" value="${esc(value || '')}" autocomplete="off" ${attrs}>`;
const select = (name, options, value) => `<select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
function keyField(slot, status, label) {
  const k = status[slot] || {};
  const state = k.set ? 'Clé ' + (k.source === 'Paramètres' ? 'enregistrée ici' : 'lue dans ' + k.source) : 'Aucune clé';
  return `<label class="settings-field">${label}<input type="password" name="key:${slot}" autocomplete="new-password" placeholder="${esc(state)} · coller pour remplacer"></label>${k.source === 'Paramètres' ? `<label class="settings-row"><span>Effacer la clé enregistrée</span><input type="checkbox" name="clear:${slot}"></label>` : ''}`;
}
function modelField(provider, value) {
  return `<label class="settings-field">Modèle<span class="voice-model-row"><input name="${provider}.model" value="${esc(value || '')}" list="voice-models-${provider}" autocomplete="off"><button type="button" class="button settings-pill" data-voice-models="${provider}">Lister</button></span><datalist id="voice-models-${provider}"></datalist></label>`;
}

function render(data) {
  const { settings: s, keys, providers, languages } = data, byId = Object.fromEntries(providers.map(p => [p.id, p]));
  const voices = id => [['', 'Par défaut'], ...byId[id].voices.map(v => [v, v])];
  const synthVoices = (globalThis.speechSynthesis?.getVoices() || []).filter(v => v.lang?.slice(0, 2) === s.language.slice(0, 2));
  const browserVoice = localStorage.getItem(BROWSER_VOICE) || '';
  return `<form class="voice-settings" novalidate>
<section class="settings-card"><h3>Conversation écrite</h3><p class="settings-help">Le chat de l’assistant (bouton en bas à droite). Le mode vocal se règle plus bas.</p><div class="settings-list">
${field('Moteur', select('text.engine', [['gemini', 'Gemini (clé Gemini ci-dessous)'], ['chat', 'Modèle texte compatible OpenAI (local ou en ligne, réglé plus bas)']], s.text.engine))}
<div data-voice-text="gemini">${modelField('text', s.text.model)}</div>
${field('Langue', select('language', Object.entries(languages).map(([code, name]) => [code, name[0].toUpperCase() + name.slice(1)]), s.language))}
${field('Projet par défaut des tâches', select('defaultProject', [['', 'Aucun (l’assistant demande le projet)'], ...(data.projects || []).map(p => [p.key, p.key + ' · ' + p.name]), ...(s.defaultProject && !(data.projects || []).some(p => p.key === s.defaultProject) ? [[s.defaultProject, s.defaultProject]] : [])], s.defaultProject || ''), 'Quand vous demandez une évolution, l’assistant propose des tâches dans ce projet, puis les crée et les lance après votre accord.')}
${field('Consignes supplémentaires', `<textarea name="instructions" rows="3" maxlength="4000" placeholder="Ex. : tutoie-moi, sois bref, appelle-moi Guillaume.">${esc(s.instructions || '')}</textarea>`, 'Ajoutées aux consignes de base ; les confirmations des actions sensibles restent obligatoires.')}
</div></section>
<section class="settings-card"><h3>Recherche web</h3><p class="settings-help">Utilisée par l’assistant pour l’actualité et les faits récents. SearXNG auto-hébergé : sans clé ni compte. Si le moteur ne répond pas, Wikipédia prend le relais.</p><div class="settings-list">
${field('Moteur', select('search.engine', Object.entries({ searxng: 'SearXNG (auto-hébergé)', brave: 'Brave Search (clé)', tavily: 'Tavily (clé)', gemini: 'Gemini · recherche Google (offre payante)', wikipedia: 'Wikipédia seulement', none: 'Désactivée' }), s.search.engine))}
<div data-voice-search="searxng">${field('Adresse SearXNG', input('search.url', s.search.url, 'type="url" placeholder="http://192.168.1.236:3410"'))}</div>
<div data-voice-search="brave tavily">${keyField('search', keys, 'Clé du moteur de recherche')}</div>
</div></section>
<section class="settings-card"><h3>Mode vocal</h3><div class="settings-list">
${field('Fournisseur', select('provider', providers.map(p => [p.id, p.label]), s.provider))}
</div></section>
<section class="settings-card" data-voice-provider="gemini"><h3>Gemini Live</h3><p class="settings-help">Audio natif temps réel de Google. Clé sur aistudio.google.com/apikey.</p><div class="settings-list">
${modelField('gemini', s.gemini.model)}
${field('Voix', select('gemini.voice', voices('gemini'), s.gemini.voice))}
${field('Version d’API', select('gemini.apiVersion', [['v1beta', 'v1beta'], ['v1alpha', 'v1alpha']], s.gemini.apiVersion))}
${keyField('gemini', keys, 'Clé Gemini')}
</div></section>
<section class="settings-card" data-voice-provider="openai"><h3>OpenAI Realtime</h3><p class="settings-help">Audio natif temps réel d’OpenAI, ou d’un serveur compatible (adresse ci-dessous).</p><div class="settings-list">
${field('Adresse de l’API', input('openai.baseUrl', s.openai.baseUrl, 'type="url" placeholder="https://api.openai.com/v1"'))}
${modelField('openai', s.openai.model)}
${field('Voix', select('openai.voice', voices('openai'), s.openai.voice))}
${keyField('openai', keys, 'Clé OpenAI')}
</div></section>
<section class="settings-card" data-voice-provider="chat"><h3>Modèle texte (local ou en ligne)</h3><p class="settings-help">Tout serveur compatible OpenAI : Ollama ou LM Studio en local, vLLM, OpenAI, Mistral, OpenRouter… Cockpit relaie les échanges : une adresse 127.0.0.1 désigne le serveur Cockpit lui-même. Le modèle doit savoir appeler des outils.</p><div class="settings-list">
${field('Adresse du serveur', input('chat.baseUrl', s.chat.baseUrl, 'type="url" list="voice-chat-presets" placeholder="http://127.0.0.1:11434/v1"') + `<datalist id="voice-chat-presets">${CHAT_PRESETS.map(([u, l]) => `<option value="${u}">${esc(l)}</option>`).join('')}</datalist>`)}
${modelField('chat', s.chat.model)}
${keyField('chat', keys, 'Clé (facultative en local)')}
${field('Écoute', select('chat.stt', [['browser', 'Reconnaissance du navigateur'], ['server', 'Service de transcription (Whisper compatible)'], ['none', 'Désactivée (écrit seulement)']], s.chat.stt))}
<div data-voice-stt="server">
${field('Adresse de la transcription', input('chat.sttBaseUrl', s.chat.sttBaseUrl, 'type="url" placeholder="Vide = même serveur que le modèle"'))}
${field('Modèle de transcription', input('chat.sttModel', s.chat.sttModel, 'placeholder="whisper-1"'))}
${keyField('stt', keys, 'Clé de transcription (facultative)')}
</div>
${field('Voix', select('chat.tts', [['browser', 'Voix du navigateur (locale)'], ['server', 'Service de synthèse (compatible /audio/speech)']], s.chat.tts))}
<div data-voice-tts="browser">${field('Voix de cet appareil', `<select name="browserVoice"><option value="">Automatique</option>${synthVoices.map(v => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === browserVoice ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>`, 'Propre à cet appareil.')}</div>
<div data-voice-tts="server">
${field('Adresse de la synthèse', input('chat.ttsBaseUrl', s.chat.ttsBaseUrl, 'type="url" placeholder="Vide = même serveur que le modèle"'))}
${field('Modèle de synthèse', input('chat.ttsModel', s.chat.ttsModel, 'placeholder="tts-1"'))}
${field('Voix de synthèse', input('chat.ttsVoice', s.chat.ttsVoice, 'placeholder="alloy"'))}
${keyField('tts', keys, 'Clé de synthèse (facultative)')}
</div>
</div></section>
<p class="form-status" role="status"></p>
<div class="settings-buttons"><button type="button" class="button settings-pill" data-voice-test>Tester</button><button class="button primary">Enregistrer</button></div>
</form>`;
}

function collect(form) {
  const fd = new FormData(form), body = { keys: {} };
  for (const [name, value] of fd) {
    if (name.startsWith('key:')) { if (String(value).trim()) body.keys[name.slice(4)] = String(value).trim(); continue; }
    if (name.startsWith('clear:')) { if (!body.keys[name.slice(6)]) body.keys[name.slice(6)] = null; continue; }
    if (name === 'browserVoice') continue;
    const [group, key] = name.split('.');
    if (key) (body[group] ||= {})[key] = String(value); else body[group] = String(value);
  }
  return body;
}

export async function openVoiceSettings({ showModal, modal, toast }) {
  let data;
  try { data = await api('GET', 'settings'); } catch (error) { toast(error.message); return; }
  showModal('Assistant', 'Moteur, modèle, voix et clés', render(data), 'voice-settings', true);
  const form = modal.querySelector('form.voice-settings'), status = form.querySelector('.form-status');
  const sync = () => {
    const provider = form.provider.value, stt = form['chat.stt'].value, tts = form['chat.tts'].value;
    for (const el of form.querySelectorAll('[data-voice-provider]')) el.hidden = el.dataset.voiceProvider !== provider;
    for (const el of form.querySelectorAll('[data-voice-stt]')) el.hidden = el.dataset.voiceStt !== stt;
    for (const el of form.querySelectorAll('[data-voice-tts]')) el.hidden = el.dataset.voiceTts !== tts;
    for (const el of form.querySelectorAll('[data-voice-text]')) el.hidden = el.dataset.voiceText !== form['text.engine'].value;
    for (const el of form.querySelectorAll('[data-voice-search]')) el.hidden = !el.dataset.voiceSearch.split(' ').includes(form['search.engine'].value);
    // Gemini sert aussi à la conversation écrite : sa carte (et sa clé) reste visible dans ce cas.
    const geminiCard = form.querySelector('[data-voice-provider="gemini"]'); if (form['text.engine'].value === 'gemini' || form['search.engine'].value === 'gemini') geminiCard.hidden = false;
    const chatCard = form.querySelector('[data-voice-provider="chat"]'); if (form['text.engine'].value === 'chat') chatCard.hidden = false;
  };
  sync(); form.addEventListener('change', sync);
  // Les voix du navigateur arrivent parfois après coup (Chrome).
  globalThis.speechSynthesis?.addEventListener?.('voiceschanged', () => { const sel = form.browserVoice; if (sel && sel.options.length <= 1) { const lang = form.language.value.slice(0, 2); for (const v of speechSynthesis.getVoices().filter(v => v.lang?.slice(0, 2) === lang)) sel.add(new Option(v.name, v.voiceURI)); } }, { once: true });
  const save = async () => {
    const saved = await api('PUT', 'settings', collect(form));
    localStorage.setItem(BROWSER_VOICE, form.browserVoice?.value || '');
    for (const input of form.querySelectorAll('input[type=password]')) input.value = '';
    return saved;
  };
  form.addEventListener('submit', async event => {
    event.preventDefault(); event.stopPropagation(); status.textContent = 'Enregistrement…';
    try { await save(); modal.close(); toast('Réglages de l’assistant enregistrés.'); } catch (error) { status.textContent = error.message; }
  });
  form.addEventListener('click', async event => {
    const list = event.target.closest('[data-voice-models]'), test = event.target.closest('[data-voice-test]');
    if (!list && !test) return;
    event.preventDefault(); event.stopPropagation();
    try {
      if (list) {
        const provider = list.dataset.voiceModels; status.textContent = 'Recherche des modèles…';
        await save(); // la liste utilise l’adresse et la clé saisies
        const { models } = await api('GET', 'models?provider=' + encodeURIComponent(provider));
        const dl = form.querySelector('#voice-models-' + provider); dl.replaceChildren(...models.map(m => new Option(m, m)));
        status.textContent = models.length ? models.length + ' modèle(s) : choisissez dans la liste du champ Modèle.' : 'Aucun modèle trouvé.';
        form.querySelector(`[name="${provider}.model"]`).focus();
      } else { status.textContent = 'Test en cours…'; await save(); const r = await api('POST', 'test'); status.textContent = 'Connexion réussie : ' + r.provider + '.'; }
    } catch (error) { status.textContent = error.message; }
  });
}
