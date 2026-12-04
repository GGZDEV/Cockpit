'use strict';
// CO-56 : assistant général écrit et vocal (Gemini Live aujourd'hui, OpenAI Realtime plus tard).
// La clé du fournisseur reste sur le serveur (GEMINI_API_KEY de web.env) : le navigateur reçoit
// seulement un jeton éphémère, à usage unique, lié à la configuration (modèle, consignes, outils).
// Les outils sont décrits ici une seule fois, dans un format neutre (JSON Schema) que chaque
// fournisseur traduit. Les outils « serveur » réutilisent les fonctions de Projets ; les outils
// « client » (Home Assistant, radio) réutilisent la connexion déjà ouverte par la page.
// Toute action sensible exige une confirmation explicite : la page ne l'exécute qu'après un « oui »
// entendu (ou touché) et le serveur refuse un outil sensible sans ce drapeau.
const fs = require('node:fs');
const crypto = require('node:crypto');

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

function instructions(now = new Date()) {
  const date = now.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  return [
    'Tu es l’assistant de Cockpit, le tableau de bord personnel de l’utilisateur (maison, projets, veille). Nous sommes le ' + date + ' (heure de Paris).',
    'Réponds toujours en français, à l’oral : phrases courtes, naturelles, sans liste à puces, sans markdown, sans lire d’identifiants techniques (dis « la lumière du salon », pas « light.salon »).',
    'Utilise les outils pour toute information sur les projets, la maison, la météo, les transports, les courses ou la radio : n’invente jamais un état ou un résultat.',
    'Pour piloter un appareil, cherche d’abord son identifiant avec maison_rechercher.',
    'Actions sensibles (lancer, valider, déployer ou supprimer une tâche, allumer, éteindre ou régler un appareil, retirer un article) : l’outil te répond « confirmation_requise ». Pose alors une question de confirmation claire et brève, puis attends. Appelle confirmer_action seulement si l’utilisateur répond explicitement oui ; sinon appelle annuler_action. Ne confirme jamais à sa place.',
    'Si un outil échoue, explique simplement le problème et ce que l’utilisateur peut faire.',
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

// ----- Fournisseurs -------------------------------------------------------------------------
// Chaque fournisseur : { configured(env), createSession({ env, tools, instructions, fetch }) } → données publiques pour le navigateur.
const geminiType = schema => {
  if (!schema || typeof schema !== 'object') return schema;
  const out = { ...schema, type: String(schema.type || 'object').toUpperCase() };
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, geminiType(v)]));
  if (schema.items) out.items = geminiType(schema.items);
  return out;
};
const gemini = {
  id: 'gemini',
  key(env) {
    if (env.GEMINI_API_KEY) return String(env.GEMINI_API_KEY).trim();
    if (env.GEMINI_API_KEY_FILE) try { return fs.readFileSync(env.GEMINI_API_KEY_FILE, 'utf8').trim(); } catch { return ''; }
    return '';
  },
  setup(env, tools, text) {
    const model = env.GEMINI_LIVE_MODEL || 'gemini-4-live';
    const speechConfig = { ...(env.GEMINI_LIVE_VOICE ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: env.GEMINI_LIVE_VOICE } } } : {}), ...(/^gemini-(?:4|3\.8)/.test(model) ? { languageCode: 'fr-FR' } : {}) };
    return {
      model: 'models/' + model,
      generationConfig: { responseModalities: ['AUDIO'], ...(Object.keys(speechConfig).length ? { speechConfig } : {}) },
      systemInstruction: { parts: [{ text }] },
      tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: geminiType(t.parameters) })) }],
      inputAudioTranscription: {}, outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
    };
  },
  async createSession({ env, tools, instructions: text, fetch: fetchImpl = fetch }) {
    const key = this.key(env), version = env.GEMINI_LIVE_API_VERSION || 'v1beta', setup = this.setup(env, tools, text), now = Date.now();
    const request = lock => fetchImpl('https://generativelanguage.googleapis.com/' + version + '/auth_tokens', {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ uses: 1, expireTime: new Date(now + 30 * 60000).toISOString(), newSessionExpireTime: new Date(now + 2 * 60000).toISOString(), bidiGenerateContentSetup: lock }),
    });
    let response = await request(setup);
    // Verrou complet refusé (format évolutif de l'API) : jeton lié au seul modèle, la configuration part dans le premier message.
    if (response.status === 400) response = await request({ model: setup.model });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.name !== 'string') {
      const reason = data.error?.message ? ' (' + String(data.error.message).slice(0, 200) + ')' : '';
      throw Object.assign(new Error(response.status === 400 || response.status === 403 ? 'Gemini a refusé la clé ou la configuration' + reason + '.' : 'Gemini ne répond pas (' + response.status + ').'), { status: 502 });
    }
    return { provider: 'gemini', url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.' + version + '.GenerativeService.BidiGenerateContentConstrained?access_token=' + encodeURIComponent(data.name), setup, inputRate: 16000, outputRate: 24000 };
  },
};
// OpenAI Realtime se branchera ici (POST /v1/realtime/client_secrets + adaptateur public/voice/openai-realtime.js).
const PROVIDERS = { gemini };

// ----- Routes ---------------------------------------------------------------------------------
async function readJson(req, max = 64 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw Object.assign(new Error('Requête trop longue.'), { status: 413 }); chunks.push(chunk); }
  let body; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw Object.assign(new Error('Requête invalide.'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Requête invalide.'), { status: 400 });
  return body;
}
const publicTools = () => TOOLS.map(({ name, where, sensitive }) => ({ name, where, sensitive: !!sensitive }));

async function handle(req, res, url, json, { projects, env = process.env, fetch: fetchImpl } = {}) {
  const route = req.method + ' ' + url.pathname.slice(PREFIX.length);
  const provider = PROVIDERS[env.COCKPIT_VOICE_PROVIDER || 'gemini'] || gemini;
  try {
    if (route === 'GET status') return json(res, 200, { provider: provider.id, configured: !!provider.key(env) });
    if (route === 'POST session') {
      if (!provider.key(env)) return json(res, 503, { code: 'missing_key', error: 'Clé Gemini manquante : ajoutez GEMINI_API_KEY dans le fichier web.env du serveur Cockpit, puis redémarrez-le.' });
      const session = await provider.createSession({ env, tools: TOOLS, instructions: instructions(), fetch: fetchImpl });
      return json(res, 200, { ...session, tools: publicTools() });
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
    // Erreurs de Projets (HttpError) : message déjà rédigé pour l'utilisateur.
    const status = Number(error.status) || 500;
    return json(res, status >= 400 && status < 600 ? status : 500, { error: status === 500 && !error.status ? 'Une erreur est survenue.' : error.message });
  }
}

module.exports = { handles, handle, TOOLS, instructions, runServerTool, taskRef, PROVIDERS };
