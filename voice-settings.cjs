'use strict';
// CO-56 : réglages de l'assistant (fournisseur, modèles, voix, langue, consignes), modifiables dans Paramètres.
// Rangés dans le dossier d'état du serveur (voice-settings.json, 0600), hors du clone.
// Les clés d'API sont en écriture seule : le navigateur sait seulement si une clé existe et d'où elle vient.
// Ordre de priorité d'une clé : réglage enregistré, puis variable d'environnement (web.env), puis fichier *_FILE.
const fs = require('node:fs');
const path = require('node:path');

const LANGUAGES = { 'fr-FR': 'français', 'en-US': 'anglais', 'es-ES': 'espagnol', 'de-DE': 'allemand', 'it-IT': 'italien' };
const KEY_SLOTS = {
  gemini: { label: 'Gemini', env: 'GEMINI_API_KEY' },
  openai: { label: 'OpenAI Realtime', env: 'OPENAI_API_KEY' },
  chat: { label: 'Modèle texte', env: 'COCKPIT_CHAT_API_KEY' },
  stt: { label: 'Transcription', env: 'COCKPIT_STT_API_KEY' },
  tts: { label: 'Synthèse vocale', env: 'COCKPIT_TTS_API_KEY' },
  search: { label: 'Recherche web', env: 'COCKPIT_SEARCH_API_KEY' },
};
const defaults = (env = {}) => ({
  provider: ['gemini', 'openai', 'chat'].includes(env.COCKPIT_VOICE_PROVIDER) ? env.COCKPIT_VOICE_PROVIDER : 'gemini',
  language: 'fr-FR',
  instructions: '',
  defaultProject: '', // CO-134 : projet des tâches proposées quand l'utilisateur n'en nomme pas
  // Conversation écrite : Gemini (même clé, adresse compatible OpenAI) ou le « modèle texte » ci-dessous.
  text: { engine: env.COCKPIT_TEXT_ENGINE === 'chat' ? 'chat' : 'gemini', model: env.COCKPIT_TEXT_MODEL || 'gemini-3.5-flash-lite' },
  search: { engine: env.COCKPIT_SEARCH_ENGINE || 'searxng', url: env.COCKPIT_SEARXNG_URL || 'http://192.168.1.236:3410' },
  gemini: { model: env.GEMINI_LIVE_MODEL || 'gemini-4-live', voice: env.GEMINI_LIVE_VOICE || '', apiVersion: env.GEMINI_LIVE_API_VERSION || 'v1beta' },
  openai: { model: env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1', voice: env.OPENAI_REALTIME_VOICE || 'marin', baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1' },
  // Chaîne « texte » : tout serveur compatible OpenAI (Ollama, LM Studio, vLLM, OpenAI, Mistral, OpenRouter…), en local ou non.
  chat: { baseUrl: env.COCKPIT_CHAT_BASE_URL || 'http://127.0.0.1:11434/v1', model: env.COCKPIT_CHAT_MODEL || '',
    stt: 'browser', sttBaseUrl: '', sttModel: 'whisper-1', tts: 'browser', ttsBaseUrl: '', ttsModel: 'tts-1', ttsVoice: '' },
});

const text = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const httpUrl = value => { const v = text(value, 500).replace(/\/+$/, ''); if (!v) return ''; try { const u = new URL(v); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? v : null; } catch { return null; } };
const bad = message => Object.assign(new Error(message), { status: 400 });

function createVoiceSettings({ stateDir, env = process.env }) {
  const file = stateDir ? path.join(stateDir, 'voice-settings.json') : null;
  const read = () => { if (!file) return {}; try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } };
  function write(data) {
    if (!file) throw Object.assign(new Error('Aucun dossier d’état pour enregistrer les réglages.'), { status: 500 });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.chmodSync(file + '.tmp', 0o600); fs.renameSync(file + '.tmp', file);
  }
  // Réglages effectifs (sans les clés).
  function get() {
    const saved = read(), base = defaults(env), out = { ...base, ...pick(saved, ['provider', 'language', 'instructions', 'defaultProject']) };
    for (const p of ['text', 'search', 'gemini', 'openai', 'chat']) out[p] = { ...base[p], ...(saved[p] && typeof saved[p] === 'object' ? saved[p] : {}) };
    return out;
  }
  function key(slot) {
    const saved = read().keys?.[slot]; if (saved) return { value: String(saved), source: 'Paramètres' };
    const name = KEY_SLOTS[slot]?.env; if (!name) return { value: '', source: '' };
    if (env[name]) return { value: String(env[name]).trim(), source: 'web.env' };
    if (env[name + '_FILE']) try { const v = fs.readFileSync(env[name + '_FILE'], 'utf8').trim(); if (v) return { value: v, source: 'web.env (fichier)' }; } catch {}
    return { value: '', source: '' };
  }
  const keyStatus = () => Object.fromEntries(Object.entries(KEY_SLOTS).map(([slot, def]) => { const k = key(slot); return [slot, { label: def.label, set: !!k.value, source: k.source, env: def.env }]; }));
  function update(body) {
    if (!body || typeof body !== 'object') throw bad('Réglages invalides.');
    const saved = read(), next = { ...saved };
    if ('provider' in body) { if (!['gemini', 'openai', 'chat'].includes(body.provider)) throw bad('Fournisseur inconnu.'); next.provider = body.provider; }
    if ('language' in body) { if (!LANGUAGES[body.language]) throw bad('Langue non prise en charge.'); next.language = body.language; }
    if ('instructions' in body) next.instructions = text(body.instructions, 4000);
    if ('defaultProject' in body) next.defaultProject = text(body.defaultProject, 80);
    const section = (name, fields) => {
      if (!body[name] || typeof body[name] !== 'object') return;
      const cur = { ...(saved[name] || {}) };
      for (const [field, kind] of Object.entries(fields)) {
        if (!(field in body[name])) continue;
        const raw = body[name][field];
        if (kind === 'url') { const v = httpUrl(raw); if (v === null) throw bad('Adresse invalide pour ' + field + ' : http(s)://… attendu.'); cur[field] = v; }
        else if (Array.isArray(kind)) { if (!kind.includes(raw)) throw bad('Valeur invalide pour ' + field + '.'); cur[field] = raw; }
        else { const v = text(raw, 120); if (v && !/^[\w.:/@+-]+$/.test(v)) throw bad('Valeur invalide pour ' + field + '.'); cur[field] = v; }
      }
      next[name] = cur;
    };
    section('text', { engine: ['gemini', 'chat'], model: 'id' });
    section('search', { engine: ['searxng', 'brave', 'tavily', 'gemini', 'wikipedia', 'none'], url: 'url' });
    section('gemini', { model: 'id', voice: 'id', apiVersion: ['v1beta', 'v1alpha'] });
    section('openai', { model: 'id', voice: 'id', baseUrl: 'url' });
    section('chat', { baseUrl: 'url', model: 'id', stt: ['browser', 'server', 'none'], sttBaseUrl: 'url', sttModel: 'id', tts: ['browser', 'server'], ttsBaseUrl: 'url', ttsModel: 'id', ttsVoice: 'id' });
    // Clés : chaîne = remplacer, null = effacer, absente = garder.
    if (body.keys && typeof body.keys === 'object') {
      const keys = { ...(saved.keys || {}) };
      for (const [slot, value] of Object.entries(body.keys)) {
        if (!KEY_SLOTS[slot]) continue;
        if (value === null || value === '') delete keys[slot];
        else { const v = text(value, 500); if (!/^[\x21-\x7e]{8,500}$/.test(v)) throw bad('Clé ' + KEY_SLOTS[slot].label + ' invalide.'); keys[slot] = v; }
      }
      next.keys = keys;
    }
    write(next);
    return get();
  }
  return { get, key, keyStatus, update, file };
}
function pick(source, names) { const out = {}; for (const n of names) if (source && n in source) out[n] = source[n]; return out; }

module.exports = { createVoiceSettings, defaults, LANGUAGES, KEY_SLOTS };
