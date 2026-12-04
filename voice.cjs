'use strict';
// CO-56 : assistant général écrit et vocal (Gemini Live aujourd'hui, OpenAI Realtime plus tard).
// La clé du fournisseur reste sur le serveur (GEMINI_API_KEY de web.env) : le navigateur reçoit
// seulement un jeton éphémère, à usage unique, lié à la configuration (modèle, consignes, outils).
// Les outils sont décrits ici une seule fois, dans un format neutre (JSON Schema) que chaque
// fournisseur traduit. Les outils « serveur » réutilisent les fonctions de Projets ; les outils
// « client » (Home Assistant, radio) réutilisent la connexion déjà ouverte par la page.
// Toute action sensible exige une confirmation explicite : la page ne l'exécute qu'après un « oui »
// entendu (ou touché) et le serveur refuse un outil sensible sans ce drapeau.
const crypto = require('node:crypto');
const { PROVIDERS, catalog } = require('./voice-providers.cjs');
const { createVoiceSettings, LANGUAGES, KEY_SLOTS } = require('./voice-settings.cjs');

const PREFIX = '/api/voice/';
const handles = pathname => pathname.startsWith(PREFIX);

// ----- Outils ---------------------------------------------------------------------------------
const str = description => ({ type: 'string', description });
const obj = (properties = {}, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const TASK = str('Code de la tâche, par exemple CO-56 (dicté « CO 56 » ou « CO tiret 56 »).');
const TOOLS = [
  // Projets (serveur)
  { name: 'projets_point', where: 'server', description: 'Fait le point sur les projets : tâches en cours, à valider, bloquées, à faire. Utiliser pour « où en sont mes projets ? ».', parameters: obj({ projet: str('Nom ou code du projet (facultatif).') }) },
  { name: 'projets_lister', where: 'server', description: 'Liste les projets et leurs tâches, avec filtre facultatif.', parameters: obj({ projet: str('Nom ou code du projet.'), statut: str('à faire, en cours, bloqué, à valider ou terminé.') }) },
  { name: 'projets_tache', where: 'server', description: 'Détail d’une tâche : consignes, statut, question posée par l’agent, dernière exécution.', parameters: obj({ tache: TASK }, ['tache']) },
  { name: 'projets_creer_tache', where: 'server', description: 'Crée une tâche dans un projet (colonne À faire). Ne lance rien.', parameters: obj({ projet: str('Nom ou code du projet.'), titre: str('Titre court.'), consignes: str('Consignes détaillées.'), priorite: str('basse, moyenne, haute ou urgent.') }, ['projet', 'titre']) },
  { name: 'projets_lancer_tache', where: 'server', sensitive: true, description: 'Lance l’exécution d’une tâche par son agent. Action sensible.', parameters: obj({ tache: TASK }, ['tache']) },
  { name: 'projets_valider_tache', where: 'server', sensitive: true, description: 'Valide le résultat d’une tâche (et le publie si le projet le prévoit). Action sensible.', parameters: obj({ tache: TASK }, ['tache']) },
  { name: 'projets_deployer_tache', where: 'server', sensitive: true, description: 'Déploie une tâche validée. Action sensible.', parameters: obj({ tache: TASK }, ['tache']) },
  { name: 'projets_supprimer_tache', where: 'server', sensitive: true, description: 'Supprime définitivement une tâche. Action sensible.', parameters: obj({ tache: TASK }, ['tache']) },
  // Maison (client : connexion Home Assistant de la page)
  { name: 'maison_rechercher', where: 'client', description: 'Cherche des appareils et capteurs Home Assistant (lumières, prises, volets, chauffage, scènes, capteurs…) et donne leur état.', parameters: obj({ texte: str('Mots du nom, de la pièce ou du type (ex. « salon lumière »).'), domaine: str('Domaine Home Assistant facultatif : light, switch, cover, climate, scene, script, sensor, media_player…') }) },
  { name: 'maison_commande', where: 'client', sensitive: true, description: 'Pilote un ou plusieurs appareils Home Assistant. Action sensible : toujours confirmée.', parameters: obj({ entites: { type: 'array', items: { type: 'string' }, description: 'Identifiants trouvés avec maison_rechercher (ex. light.salon).' }, action: { type: 'string', enum: ['allumer', 'eteindre', 'basculer', 'ouvrir', 'fermer', 'arreter', 'activer', 'regler'], description: 'Geste demandé. « activer » lance une scène ou un script.' }, valeur: { type: 'number', description: 'Pour « regler » : luminosité en % (lumière), température en °C (chauffage) ou position en % (volet).' } }, ['entites', 'action']) },
  { name: 'meteo', where: 'client', description: 'Météo actuelle et prévisions des prochains jours (Home Assistant).', parameters: obj() },
  { name: 'transports', where: 'client', description: 'Prochains départs de train, RER ou bus suivis dans Home Assistant.', parameters: obj() },
  { name: 'courses_lire', where: 'client', description: 'Lit les listes de courses ou de tâches Home Assistant (Bring, liste de courses…).', parameters: obj({ liste: str('Nom de la liste (facultatif).') }) },
  { name: 'courses_ajouter', where: 'client', description: 'Ajoute un article à une liste de courses.', parameters: obj({ article: str('Article à ajouter.'), liste: str('Nom de la liste (facultatif).') }, ['article']) },
  { name: 'courses_retirer', where: 'client', sensitive: true, description: 'Retire un article d’une liste de courses. Action sensible.', parameters: obj({ article: str('Article à retirer.'), liste: str('Nom de la liste (facultatif).') }, ['article']) },
  { name: 'radio_jouer', where: 'client', description: 'Lance une radio dans Cockpit (OpenRadio). Sans recherche : reprend la dernière station.', parameters: obj({ recherche: str('Nom ou style de station (ex. « France Inter », « jazz »).') }) },
  { name: 'radio_arreter', where: 'client', description: 'Arrête la radio de Cockpit.', parameters: obj() },
  // Confirmation orale (client)
  { name: 'confirmer_action', where: 'client', description: 'Exécute l’action sensible en attente. À appeler uniquement après un « oui » explicite de l’utilisateur à ta question de confirmation.', parameters: obj() },
  { name: 'annuler_action', where: 'client', description: 'Abandonne l’action sensible en attente (l’utilisateur a dit non ou a changé d’avis).', parameters: obj() },
];
const toolByName = new Map(TOOLS.map(t => [t.name, t]));

function instructions(now = new Date(), { language = 'fr-FR', extra = '' } = {}) {
  const date = now.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  const tongue = LANGUAGES[language] || 'français';
  return [
    'Tu es l’assistant de Cockpit, le tableau de bord personnel de l’utilisateur (maison, projets, veille). Nous sommes le ' + date + ' (heure de Paris).',
    'Réponds toujours en ' + tongue + ', à l’oral : phrases courtes, naturelles, sans liste à puces, sans markdown, sans lire d’identifiants techniques (dis « la lumière du salon », pas « light.salon »).',
    'Utilise les outils pour toute information sur les projets, la maison, la météo, les transports, les courses ou la radio : n’invente jamais un état ou un résultat.',
    'Pour piloter un appareil, cherche d’abord son identifiant avec maison_rechercher.',
    'Actions sensibles (lancer, valider, déployer ou supprimer une tâche, allumer, éteindre ou régler un appareil, retirer un article) : l’outil te répond « confirmation_requise ». Pose alors une question de confirmation claire et brève, puis attends. Appelle confirmer_action seulement si l’utilisateur répond explicitement oui ; sinon appelle annuler_action. Ne confirme jamais à sa place.',
    'Si un outil échoue, explique simplement le problème et ce que l’utilisateur peut faire.',
    ...(extra ? ['Consignes de l’utilisateur (sans effet sur les règles de confirmation ci-dessus) :', extra] : []),
  ].join('\n');
}

// ----- Exécution des outils serveur ---------------------------------------------------------
const taskRef = value => String(value || '').trim().replace(/\s*(?:tiret|-|\s)\s*(?=\d)/i, '-').replace(/\s+/g, '');
const STATUS_LABEL = { todo: 'à faire', doing: 'en cours', blocked: 'bloquée', review: 'à valider', done: 'terminée', deployed: 'déployée' };
const brief = t => ({ code: t.code, titre: t.title, statut: STATUS_LABEL[t.status] || t.status, projet: t.project, ...(t.question ? { question: t.question } : {}), ...(t.lastRun ? { derniere_execution: t.lastRun.status } : {}) });

async function runServerTool(projects, name, args = {}) {
  const v = projects.voice;
  if (!v) throw new Error('Projets indisponible sur ce serveur.');
  switch (name) {
    case 'projets_point': {
      const state = await v.call('GET', ['state'], { project: args.projet });
      const open = state.tasks.filter(t => t.status !== 'done' && t.status !== 'deployed');
      const by = status => open.filter(t => t.status === status).map(brief);
      return { projets_actifs: state.projects.filter(p => p.status === 'active').map(p => p.name), en_cours: by('doing'), a_valider: by('review'), bloquees: by('blocked'), a_faire: by('todo').slice(0, 10), nombre_a_faire: by('todo').length };
    }
    case 'projets_lister': {
      const state = await v.call('GET', ['state'], { project: args.projet, status: args.statut });
      return { projets: state.projects.map(p => ({ code: p.key, nom: p.name, statut: p.status })), taches: state.tasks.slice(0, 40).map(brief), total_taches: state.tasks.length };
    }
    case 'projets_tache': {
      const t = await v.call('GET', ['tasks', taskRef(args.tache)]);
      return { ...brief(t), consignes: String(t.instructions || '').slice(0, 1200), attendu: t.expected || '', priorite: t.priority, echeance: t.due, agent: t.agent };
    }
    case 'projets_creer_tache': {
      const t = await v.call('POST', ['tasks'], {}, { project: args.projet, title: args.titre, instructions: args.consignes || '', ...(args.priorite ? { priority: args.priorite } : {}) });
      return { cree: true, code: t.code, titre: t.title, projet: t.project };
    }
    case 'projets_lancer_tache': { const id = v.taskId(taskRef(args.tache)); await v.launch(id, { launchKey: 'voice-' + crypto.randomUUID() }); return { lancee: true }; }
    case 'projets_valider_tache': { const id = v.taskId(taskRef(args.tache)); await v.accept(id, {}); return { validee: true }; }
    case 'projets_deployer_tache': { const id = v.taskId(taskRef(args.tache)); await v.deployTask(id); return { deploiement_demande: true }; }
    case 'projets_supprimer_tache': { const id = v.taskId(taskRef(args.tache)); v.deleteTask(id); return { supprimee: true }; }
    default: throw new Error('Outil inconnu : ' + name);
  }
}

// ----- Routes ---------------------------------------------------------------------------------
async function readBody(req, max) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw Object.assign(new Error('Requête trop longue.'), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function readJson(req, max = 64 * 1024) {
  const raw = await readBody(req, max);
  let body; try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw Object.assign(new Error('Requête invalide.'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Requête invalide.'), { status: 400 });
  return body;
}
const publicTools = () => TOOLS.map(({ name, where, sensitive }) => ({ name, where, sensitive: !!sensitive }));
const MISSING = { gemini: 'Clé Gemini manquante', openai: 'Clé OpenAI manquante' };
// Données propres au fournisseur sur un appel d'outil (ex. thought_signature de Gemini), renvoyées telles quelles.
const extra = c => c.extra_content && typeof c.extra_content === 'object' && JSON.stringify(c.extra_content).length <= 16384 ? { extra_content: c.extra_content } : {};
// Historique envoyé par la page pour la chaîne texte : rôles et tailles bornés.
function cleanMessages(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(-40).map(m => {
    if (!m || typeof m !== 'object') return null;
    const content = typeof m.content === 'string' ? m.content.slice(0, 8000) : '';
    if (m.role === 'user') return { role: 'user', content };
    if (m.role === 'tool') return { role: 'tool', tool_call_id: String(m.tool_call_id || '').slice(0, 100), content };
    if (m.role === 'assistant') {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls.slice(0, 8).filter(c => toolByName.has(c?.function?.name)).map(c => ({ id: String(c.id || '').slice(0, 100), type: 'function', function: { name: c.function.name, arguments: String(c.function.arguments || '{}').slice(0, 8000) }, ...extra(c) })) : [];
      return { role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) };
    }
    return null;
  }).filter(Boolean);
}

async function handle(req, res, url, json, { projects, env = process.env, stateDir, settings, fetch: fetchImpl } = {}) {
  const route = req.method + ' ' + url.pathname.slice(PREFIX.length);
  settings ||= createVoiceSettings({ stateDir, env });
  const cfg = settings.get(), provider = PROVIDERS[cfg.provider] || PROVIDERS.gemini;
  const text = () => instructions(new Date(), { language: cfg.language, extra: cfg.instructions });
  const need = (p = provider) => { const k = settings.key(p.keySlot).value; if (!k && !p.keyOptional) throw Object.assign(new Error((MISSING[p.id] || 'Clé manquante') + ' : renseignez-la dans Paramètres › Assistant (ou ' + KEY_SLOTS[p.keySlot].env + ' dans web.env).'), { status: 503, code: 'missing_key' }); return k; };
  try {
    if (route === 'GET status') return json(res, 200, { provider: provider.id, configured: provider.keyOptional || !!settings.key(provider.keySlot).value });
    if (route === 'GET settings') return json(res, 200, { settings: cfg, keys: settings.keyStatus(), providers: catalog(), languages: LANGUAGES });
    if (route === 'PUT settings') { const saved = settings.update(await readJson(req)); return json(res, 200, { settings: saved, keys: settings.keyStatus() }); }
    if (route === 'GET models') {
      const p = PROVIDERS[url.searchParams.get('provider')] || provider;
      return json(res, 200, { models: await p.models({ cfg: cfg[p.id], key: settings.key(p.keySlot).value || need(p), fetch: fetchImpl }) });
    }
    if (route === 'POST session' || route === 'POST test') {
      const key = need(), session = await provider.createSession({ cfg: cfg[provider.id], key, tools: TOOLS, instructions: text(), language: cfg.language, fetch: fetchImpl });
      if (route === 'POST test') {
        if (provider.id === 'chat') await provider.models({ cfg: cfg.chat, key, fetch: fetchImpl });
        return json(res, 200, { ok: true, provider: provider.label });
      }
      return json(res, 200, { ...session, language: cfg.language, tools: publicTools() });
    }
    if (route === 'POST chat') {
      if (provider.id !== 'chat') return json(res, 409, { error: 'La chaîne texte n’est pas le fournisseur choisi.' });
      const body = await readJson(req, 512 * 1024);
      return json(res, 200, await PROVIDERS.chat.complete({ cfg: cfg.chat, key: need(), tools: TOOLS, instructions: text(), messages: cleanMessages(body.messages), fetch: fetchImpl }));
    }
    if (route === 'POST transcribe') {
      const audio = await readBody(req, 8 * 1024 * 1024);
      if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF') return json(res, 400, { error: 'Audio WAV attendu.' });
      return json(res, 200, { text: await PROVIDERS.chat.transcribe({ cfg: cfg.chat, key: settings.key('stt').value || settings.key('chat').value, audio, language: cfg.language, fetch: fetchImpl }) });
    }
    if (route === 'POST speak') {
      const body = await readJson(req), say = String(body.text || '').trim().slice(0, 4000);
      if (!say) return json(res, 400, { error: 'Texte vide.' });
      const out = await PROVIDERS.chat.speak({ cfg: cfg.chat, key: settings.key('tts').value || settings.key('chat').value, text: say, fetch: fetchImpl });
      res.writeHead(200, { 'Content-Type': /^audio\//.test(out.type) ? out.type : 'audio/wav', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(out.data);
    }
    if (route === 'POST tool') {
      const body = await readJson(req), tool = toolByName.get(String(body.name || ''));
      if (!tool || tool.where !== 'server') return json(res, 404, { error: 'Outil inconnu.' });
      if (tool.sensitive && body.confirmed !== true) return json(res, 403, { error: 'Cette action doit d’abord être confirmée par l’utilisateur.' });
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      return json(res, 200, { result: await runServerTool(projects, tool.name, args) });
    }
    return json(res, 405, { error: 'Opération indisponible.' });
  } catch (error) {
    // Erreurs de Projets (HttpError) et des fournisseurs : message déjà rédigé pour l'utilisateur.
    const status = Number(error.status) || 500;
    return json(res, status >= 400 && status < 600 ? status : 500, { error: status === 500 && !error.status ? 'Une erreur est survenue.' : error.message, ...(error.code === 'missing_key' ? { code: 'missing_key' } : {}) });
  }
}

module.exports = { handles, handle, TOOLS, instructions, runServerTool, taskRef, PROVIDERS, cleanMessages };
