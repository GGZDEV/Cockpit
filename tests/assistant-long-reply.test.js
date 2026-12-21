'use strict';
// CO-137 · Une longue réponse de l'assistant arrive entière, du modèle jusqu'à la page :
// flux SSE du modèle (morceaux coupés n'importe où, y compris au milieu d'un caractère accentué ou d'un emoji),
// reprise sur la limite de longueur, flux NDJSON du serveur, lecture par la page, puis enregistrement de la conversation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const voice = require('../voice.cjs');

const KEY = 'test-key-not-a-secret-0000';

// Texte long et varié (~120 000 caractères) : paragraphes, accents, emoji, guillemets, code, sauts de ligne.
function longReply(size = 120000) {
  const parts = ['## Plan détaillé\n\n'];
  for (let i = 0; parts.join('').length < size; i++) {
    parts.push(`${i + 1}. Étape « ${i} » : vérifier l’état — ça marche ✅ 🚀 été/œuvre/naïve.\n`);
    if (i % 25 === 0) parts.push('```js\nconst x = "\\n" + `ligne ${i}`;\n```\n\n');
  }
  parts.push('\nFIN-DE-LA-RÉPONSE 🏁');
  return parts.join('');
}

// Découpe des octets en morceaux de tailles irrégulières (1 à max octets), sans respecter les frontières UTF-8 ni les lignes.
function chop(buffer, max = 97) {
  const out = []; let seed = 7;
  for (let at = 0; at < buffer.length;) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; const n = 1 + (seed % max); out.push(buffer.subarray(at, at + n)); at += n; }
  return out;
}

// Faux modèle compatible OpenAI : le texte est réparti en deltas, la réponse s'arrête sur « length » au milieu,
// puis la suite est servie à la demande de reprise.
function fakeModel(full, cut) {
  const sse = (text, finish) => {
    const events = [];
    for (let i = 0; i < text.length; i += 333) events.push({ choices: [{ delta: { content: text.slice(i, i + 333) } }] });
    events.push({ choices: [{ delta: {}, finish_reason: finish }] });
    return Buffer.from(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n');
  };
  const replies = [sse(full.slice(0, cut), 'length'), sse(full.slice(cut), 'stop')], bodies = [];
  const fetch = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    const chunks = chop(replies.shift());
    return { ok: true, status: 200, headers: new Map([['content-type', 'text/event-stream']]), body: (async function* () { for (const c of chunks) yield c; })() };
  };
  return { fetch, bodies };
}

// Appelle la route en flux et récupère les octets exacts écrits par le serveur.
function streamRoute(body, { fetch, stateDir }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]); req.method = 'POST';
  return new Promise((resolve, reject) => {
    const written = [];
    const res = { writableEnded: false, on() {}, writeHead(status, headers) { this.status = status; this.headers = headers; },
      write(data) { written.push(Buffer.from(data)); return true; },
      end() { this.writableEnded = true; resolve({ status: this.status, headers: this.headers, bytes: Buffer.concat(written) }); } };
    voice.handle(req, res, new URL('http://x/api/voice/chat'), (r, status, value) => reject(new Error('réponse JSON inattendue ' + status + ' ' + JSON.stringify(value))),
      { env: { GEMINI_API_KEY: KEY }, fetch, stateDir }).catch(reject);
  });
}
function call(method, pathname, { body, stateDir }) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method;
  return new Promise((resolve, reject) => voice.handle(req, {}, new URL('http://x' + pathname), (r, status, value) => resolve({ status, value }), { env: { GEMINI_API_KEY: KEY }, stateDir }).catch(reject));
}

test('CO-137: a long assistant reply reaches the page whole, through the model stream, the server and the page reader', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-co137-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const full = longReply();
  assert.ok(full.length > 100000);
  const cut = Math.floor(full.length * 0.6);
  const model = fakeModel(full, cut);

  // 1. Serveur : flux NDJSON complet, deltas + fin, aucune erreur, aucune marque de troncature.
  const out = await streamRoute({ mode: 'text', stream: true, messages: [{ role: 'user', content: 'Donne-moi un plan très détaillé.' }] }, { fetch: model.fetch, stateDir });
  assert.equal(out.status, 200);
  assert.match(out.headers['Content-Type'], /ndjson/);
  const lines = out.bytes.toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(!lines.some(l => l.t === 'err'), 'aucune erreur dans le flux');
  const end = lines.at(-1);
  assert.equal(end.t, 'end');
  assert.equal(end.truncated, undefined, 'la réponse n’est pas marquée coupée');
  assert.equal(lines.filter(l => l.t === 'd').map(l => l.v).join(''), full, 'les deltas reconstituent exactement le texte');
  assert.equal(end.content.length, full.length);
  assert.equal(end.content, full);
  assert.ok(end.content.endsWith('FIN-DE-LA-RÉPONSE 🏁'));
  assert.equal(model.bodies.length, 2, 'la coupe « length » déclenche une demande de suite');
  assert.equal(model.bodies[1].messages.at(-2).content, full.slice(0, cut), 'la suite part du texte déjà reçu, entier');

  // 2. Page : lecture du flux NDJSON en morceaux irréguliers (coupés au milieu des lignes et des caractères).
  const { streamChat, apiMessages } = await import('../public/voice/chat.js');
  const saved = globalThis.fetch;
  globalThis.fetch = async () => { const chunks = chop(out.bytes, 4096); return { ok: true, status: 200, body: { getReader: () => ({ read: async () => chunks.length ? { value: new Uint8Array(chunks.shift()), done: false } : { value: undefined, done: true } }) } }; };
  t.after(() => { globalThis.fetch = saved; });
  let shown = '';
  const got = await streamChat([{ role: 'user', content: 'Plan ?' }], undefined, d => { shown += d; });
  assert.equal(shown, full, 'le texte affiché au fil de l’eau est complet');
  assert.equal(got.content, full, 'le message final de la page est complet');

  // 3. Tour suivant et enregistrement : la longue réponse est renvoyée et conservée telle quelle.
  const conv = [{ role: 'user', content: 'Plan ?' }, { role: 'assistant', content: got.content }];
  assert.equal(apiMessages(conv)[1].content, full);
  assert.equal(voice.cleanMessages(apiMessages(conv))[1].content, full);
  await call('PUT', '/api/voice/conversations/co137-long', { stateDir, body: { messages: conv } });
  assert.equal((await call('GET', '/api/voice/conversations/co137-long', { stateDir })).value.messages[1].content, full);
});

test('CO-137: the page reports a stream that ends without its final line instead of keeping a cut reply', async t => {
  const { streamChat } = await import('../public/voice/chat.js');
  const saved = globalThis.fetch;
  t.after(() => { globalThis.fetch = saved; });
  const bytes = Buffer.from(JSON.stringify({ t: 'd', v: 'Début de réponse…' }) + '\n');
  globalThis.fetch = async () => { const chunks = [bytes]; return { ok: true, status: 200, body: { getReader: () => ({ read: async () => chunks.length ? { value: new Uint8Array(chunks.shift()), done: false } : { done: true } }) } }; };
  await assert.rejects(streamChat([], undefined, () => {}), /Réponse interrompue/);
});
