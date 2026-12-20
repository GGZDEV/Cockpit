'use strict';
// CO-134 · Agent « Cockpit » : un agent local de la page Agents, sans passerelle ni commande, qui transforme une demande
// en tâches de projet. Il parle avec le fournisseur de conversation de Paramètres › Assistant (voice.cjs › textEngine) et
// agit par l'API Projets (projects.voice). Le fil est gardé par le service agents (agents/service.cjs), commun aux appareils.
// Règle d'or : rien n'est créé ni lancé sans un accord explicite écrit APRÈS les propositions ; le serveur le vérifie
// lui-même (outil creer_et_lancer refusé sinon), quelle que soit la réponse du modèle.
const fs = require('node:fs');
const path = require('node:path');
const { chatCompletion } = require('./voice-providers.cjs');
const { createVoiceSettings } = require('./voice-settings.cjs');

const SETTINGS_DEFAULTS = { enabled: true, project: '', model: '' };
const MAX_STEPS = 6;
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const firstLine = value => clip(String(value || '').split(/\n|(?<=\.)\s/)[0], 160);

// Accord explicite : « ok », « oui », « vas-y », « c'est bon »… (éventuellement suivi de retraits : « ok sauf la 2 »).
// Une réponse qui commence par un refus ou une hésitation n'en est jamais un.
function isApproval(text) {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’`]/g, "'").trim();
  if (!t || /^(non|no|pas|attends?|stop|annule|laisse tomber|surtout pas|hmm?)\b/.test(t)) return false;
  if (/\b(pas ok|pas d'accord|ne (?:cree|lance)|n'y va pas)\b/.test(t)) return false;
  return /(^|[^a-z])(ok|okay|oki|oui|ouais|yes|d'accord|dac|vas-y|vas y|go|valide|je valide|c'est bon|parfait|lance|lance-les|feu vert|banco|ca me va|allez)([^a-z]|$)/.test(t);
}

function instructions({ now = new Date(), defaultProject = '', pending = null } = {}) {
  const date = now.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  return [
    'Tu es « Cockpit », l’agent de l’application Cockpit qui transforme les demandes de l’utilisateur en tâches de projet confiées à des agents de développement. Nous sommes le ' + date + '.',
    'Tu écris en français simple, court et chaleureux, sans jargon inutile. Écris en texte brut : la page Agents n’affiche pas le markdown (pas d’astérisques, de titres ni de tableaux) ; les listes numérotées et les tirets sont bienvenus.',
    'Démarche pour une nouvelle demande :',
    '1. Reformule la demande en une ou deux phrases simples, pour montrer que tu l’as comprise. Si le projet ou le besoin est vraiment ambigu, pose une seule question courte au lieu de deviner.',
    '2. Appelle proposer_taches avec la demande complète (tous les détails donnés par l’utilisateur) et le projet. Il renvoie 2 à 6 propositions : n’en invente pas d’autres.',
    '3. Montre les propositions numérotées, chacune sur une ligne : « 1. Titre — une ligne de consignes ». Termine par : « Répondez « ok » pour que je les crée dans À faire et que je les lance, ou dites-moi lesquelles retirer ou changer. »',
    '4. Si l’utilisateur demande un changement, utilise modifier_proposition puis remontre la liste et redemande son accord.',
    '5. Seulement après un accord explicite écrit par l’utilisateur après la liste (« ok », « oui », « vas-y »…), appelle creer_et_lancer avec les numéros retenus (tous si rien n’est retiré). Ne confirme jamais à sa place ; le serveur refuse sinon. Même règle sur un projet sensible.',
    'Règles des consignes : chaque tâche est livrable et vérifiable seule ; ses consignes sont autoportantes (sources, contraintes, vérification attendue). N’ajoute jamais un besoin que l’utilisateur n’a pas exprimé.',
    'Après creer_et_lancer, réponds en 4 à 8 lignes, sans aucun détail technique (pas de log, de commande, de chemin de fichier ni de nom de branche) :',
    '- ce qui a été créé (codes CO-… et titres) et ce qui est lancé ou attend son tour ;',
    '- ce que l’utilisateur pourra tester lui-même une fois les tâches terminées (bouton, page, adresse), d’après le champ « attendu » ;',
    '- les réglages ou paramètres qui comptent, s’il y en a ;',
    '- où voir le détail technique : la tâche dans Projets.',
    'Tu peux aussi lister les projets et les tâches (lister_projets, lister_taches) et lire une tâche (lire_tache). Le développement lui-même ne se fait pas ici.',
    'Si un outil échoue, explique simplement le problème et ce que l’utilisateur peut faire.',
    defaultProject ? 'Projet par défaut (si l’utilisateur n’en nomme pas un autre) : ' + defaultProject + '.' : 'Aucun projet par défaut : si l’utilisateur ne précise pas le projet, demande-le (lister_projets aide à proposer les noms).',
    ...(pending ? ['Propositions en attente d’accord pour le projet ' + pending.project.name + ' :', ...pending.items.map((x, i) => (i + 1) + '. ' + x.title + ' — ' + firstLine(x.instructions))] : []),
  ].join('\n');
}

const str = description => ({ type: 'string', description });
const TOOLS = [
  { name: 'lister_projets', description: 'Liste les projets de Cockpit (code, nom, statut, nombre de tâches).', parameters: { type: 'object', properties: {} } },
  { name: 'lister_taches', description: 'Liste les tâches d’un projet, avec filtre de statut facultatif.', parameters: { type: 'object', properties: { projet: str('Nom ou code du projet.'), statut: str('à faire, en cours, bloqué, à valider ou terminé (facultatif).') }, required: ['projet'] } },
  { name: 'lire_tache', description: 'Détail d’une tâche : consignes, attendu, statut, question en attente.', parameters: { type: 'object', properties: { tache: str('Code de la tâche, par exemple CO-12.') }, required: ['tache'] } },
  { name: 'proposer_taches', description: 'Propose un découpage de la demande en 2 à 6 tâches (titre, consignes, attendu, priorité), d’après le code et le CLAUDE.md du projet. Ne crée et ne lance rien.', parameters: { type: 'object', properties: { projet: str('Nom ou code du projet.'), demande: str('La demande complète de l’utilisateur, avec tous ses détails.') }, required: ['demande'] } },
  { name: 'modifier_proposition', description: 'Modifie une proposition en attente (titre, consignes, attendu, priorité) à la demande de l’utilisateur. Ne crée rien ; un nouvel accord sera nécessaire.', parameters: { type: 'object', properties: { numero: { type: 'integer', description: 'Numéro de la proposition (1, 2…).' }, titre: str('Nouveau titre.'), consignes: str('Nouvelles consignes complètes.'), attendu: str('Nouveau résultat attendu.'), priorite: str('basse, moyenne, haute ou urgent.') }, required: ['numero'] } },
  { name: 'creer_et_lancer', description: 'Après l’accord explicite de l’utilisateur : crée les propositions retenues dans À faire puis les lance, une seule à la fois par projet.', parameters: { type: 'object', properties: { numeros: { type: 'array', items: { type: 'integer' }, description: 'Numéros retenus (toutes les propositions si absent).' } } } },
];

const STATUS_LABEL = { todo: 'à faire', doing: 'en cours', blocked: 'bloquée', review: 'à valider', done: 'terminée', deployed: 'déployée' };
const brief = t => ({ code: t.code, titre: t.title, statut: STATUS_LABEL[t.status] || t.status, ...(t.question ? { question: t.question } : {}) });

function createCockpitAgent({ dataDir, stateDir, projects, env = process.env, fetch: fetchImpl = fetch, voiceSettings } = {}) {
  const file = dataDir ? path.join(dataDir, 'cockpit-agent.json') : null;
  const svc = () => (typeof projects === 'function' ? projects() : projects)?.voice || null;
  const assistant = () => voiceSettings || createVoiceSettings({ stateDir, env });
  const readSettings = () => { let saved = {}; try { saved = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}; } catch {} return { ...SETTINGS_DEFAULTS, ...saved }; };
  function updateSettings(body = {}) {
    if (!file) throw new Error('Aucun dossier pour enregistrer les réglages.');
    const next = readSettings();
    if ('enabled' in body) next.enabled = body.enabled === true;
    if ('project' in body) next.project = clip(body.project, 80);
    if ('model' in body) { const m = clip(body.model, 120); if (m && !/^[\w.:/@+-]+$/.test(m)) throw new Error('Nom de modèle invalide.'); next.model = m; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 1), { mode: 0o600 }); fs.renameSync(file + '.tmp', file);
    return next;
  }
  // Moteur de conversation de Paramètres › Assistant (même résolution que la conversation écrite de l'assistant).
  function engine() {
    const settings = assistant(), cfg = settings.get();
    return require('./voice.cjs').textEngine(cfg, settings, readSettings().model);
  }
  async function status() {
    const s = readSettings();
    let provider = { configured: false, label: '', model: '' };
    try { const e = engine(); provider = { configured: !!(e.baseUrl && e.model), label: e.label === 'Gemini' ? 'Gemini' : 'Modèle texte compatible OpenAI', model: e.model }; }
    catch (error) { provider = { configured: false, label: 'Gemini', model: '', message: error.message }; }
    let list = [];
    try { list = (await svc()?.call('GET', ['state'], {}, {}, 'Agent Cockpit'))?.projects?.map(p => ({ key: p.key, name: p.name })) || []; } catch {}
    return { ...s, provider, projects: list };
  }

  // ----- Outils -----
  async function proposals(conversation, args, ctx) {
    const v = svc(); if (!v) throw new Error('Projets indisponible sur ce serveur.');
    const projet = clip(args.projet, 80) || readSettings().project;
    if (!projet) throw new Error('Précisez le projet : aucun projet par défaut n’est réglé (Paramètres › Agents).');
    const { proposeSplit } = require('./voice.cjs');
    const out = await proposeSplit({ projects: { voice: v }, request: String(args.demande || '').slice(0, 8000), projet, engine: ctx.engine, fetch: fetchImpl, signal: ctx.signal });
    const state = conversation.cockpit ||= {};
    state.pending = { project: out.project, items: out.items, turn: ctx.answerIndex, at: new Date().toISOString() };
    return { projet: { code: out.project.key, nom: out.project.name, sensible: !!out.project.sensitive },
      propositions: out.items.map((x, i) => ({ numero: i + 1, titre: x.title, consignes_en_une_ligne: firstLine(x.instructions), attendu: x.expected || '', priorite: x.priority || '' })),
      rappel: 'Rien n’est créé. Montre ces propositions puis attends un « ok » explicite de l’utilisateur.' };
  }
  function modify(conversation, args, ctx) {
    const pending = conversation.cockpit?.pending; if (!pending) throw new Error('Aucune proposition en attente : commencez par proposer_taches.');
    const item = pending.items[Number(args.numero) - 1]; if (!item) throw new Error('Numéro de proposition inconnu.');
    if (args.titre) item.title = clip(args.titre, 200);
    if (args.consignes) item.instructions = String(args.consignes).trim().slice(0, 8000);
    if (args.attendu) item.expected = String(args.attendu).trim().slice(0, 2000);
    if (['basse', 'moyenne', 'haute', 'urgent'].includes(String(args.priorite || '').toLowerCase())) item.priority = String(args.priorite).toLowerCase();
    pending.turn = ctx.answerIndex; // toute modification demande un nouvel accord
    return { modifiee: args.numero, propositions: pending.items.map((x, i) => ({ numero: i + 1, titre: x.title, consignes_en_une_ligne: firstLine(x.instructions) })), rappel: 'Remontre la liste et redemande l’accord.' };
  }
  // Création puis lancement, dans cet ordre : toutes les tâches existent dans À faire avant le premier lancement.
  async function createAndLaunch(conversation, args, ctx) {
    const v = svc(); if (!v) throw new Error('Projets indisponible sur ce serveur.');
    const pending = conversation.cockpit?.pending;
    if (!pending) throw new Error('Aucune proposition en attente : proposez d’abord des tâches.');
    if (!(ctx.userIndex > pending.turn && isApproval(ctx.userText))) {
      const error = new Error('Accord manquant : montre les propositions et attends que l’utilisateur réponde « ok ». Rien n’a été créé.');
      error.refused = true; throw error;
    }
    const wanted = Array.isArray(args.numeros) && args.numeros.length ? [...new Set(args.numeros.map(Number))].filter(n => pending.items[n - 1]) : pending.items.map((_, i) => i + 1);
    if (!wanted.length) throw new Error('Aucune proposition retenue.');
    const project = pending.project, created = [];
    for (const n of wanted) {
      const x = pending.items[n - 1];
      const t = await v.call('POST', ['tasks'], {}, { project: project.key, title: x.title, instructions: x.instructions || x.title, ...(x.expected ? { expected: x.expected } : {}), ...(x.priority ? { priority: x.priority } : {}), status: 'todo' }, 'Agent Cockpit');
      created.push({ code: t.code, titre: t.title, attendu: x.expected || '' });
    }
    delete conversation.cockpit.pending;
    conversation.cockpit.created = [...(conversation.cockpit.created || []), ...created.map(c => c.code)].slice(-100);
    ctx.persist?.();
    // Une seule exécution à la fois par projet : la file de Projets (moteurs directs) fait attendre les suivantes ;
    // sans file (OpenClaw), seule la première part, les autres restent dans À faire.
    let started = false;
    for (const c of created) {
      if (started && !project.queues) { c.etat = 'créée dans À faire : à lancer quand la précédente sera finie'; continue; }
      try {
        const r = await v.launch(v.taskId(c.code), { launchKey: 'cockpit-agent-' + conversation.id + '-' + c.code });
        c.etat = r?.queued ? 'en attente de son tour (une tâche à la fois par projet)' : 'lancée';
        started = true;
      } catch (error) { c.etat = 'créée dans À faire, pas lancée : ' + clip(error.message, 200); }
    }
    return { projet: { code: project.key, nom: project.name, sensible: !!project.sensitive }, creees: created,
      adresse_a_tester: project.deployUrl || '', ou_voir_le_detail: 'Projets › ' + project.name + ' : ouvrez la tâche (code) pour le détail technique.' };
  }
  async function runTool(conversation, name, args, ctx) {
    const v = svc();
    switch (name) {
      case 'lister_projets': {
        const state = await v.call('GET', ['state'], {}, {}, 'Agent Cockpit');
        return { projets: state.projects.map(p => ({ code: p.key, nom: p.name, statut: p.status, taches_ouvertes: (p.tasks?.todo || 0) + (p.tasks?.doing || 0) + (p.tasks?.blocked || 0) + (p.tasks?.review || 0) })), projet_par_defaut: readSettings().project || '' };
      }
      case 'lister_taches': {
        const state = await v.call('GET', ['state'], { project: args.projet || readSettings().project, status: args.statut }, {}, 'Agent Cockpit');
        return { taches: state.tasks.slice(0, 40).map(brief), total: state.tasks.length };
      }
      case 'lire_tache': {
        const t = await v.call('GET', ['tasks', String(args.tache || '').trim()], {}, {}, 'Agent Cockpit');
        return { ...brief(t), consignes: String(t.instructions || '').slice(0, 1500), attendu: t.expected || '', projet: t.project };
      }
      case 'proposer_taches': return proposals(conversation, args, ctx);
      case 'modifier_proposition': return modify(conversation, args, ctx);
      case 'creer_et_lancer': return createAndLaunch(conversation, args, ctx);
      default: throw new Error('Outil inconnu : ' + name);
    }
  }

  // Réponse aux problèmes de fournisseur : un renvoi vers Paramètres › Assistant, jamais une erreur technique.
  function providerHelp(error) {
    if (error.code === 'missing_key') return 'Je ne peux pas encore vous répondre : la clé du fournisseur de conversation n’est pas renseignée.\n\nOuvrez Paramètres › Assistant, renseignez la clé (et le modèle) de la conversation écrite, puis réécrivez-moi.';
    if (error.status === 400 && /Paramètres › Assistant/.test(error.message)) return 'Je ne peux pas encore vous répondre : le fournisseur de conversation n’est pas complètement réglé.\n\n' + error.message;
    if (/refuse la clé/.test(error.message)) return 'Le fournisseur de conversation refuse la clé enregistrée. Vérifiez-la dans Paramètres › Assistant, puis réécrivez-moi.';
    if (error.status === 502) return 'Le fournisseur de conversation ne répond pas pour le moment. Réessayez dans un instant ; s’il reste muet, vérifiez son réglage dans Paramètres › Assistant.';
    return '';
  }
  // Réponse finale de secours si le modèle se tait après la création : codes, attendu, où voir le détail.
  function summary(result) {
    const lines = ['Voici ce que j’ai fait dans ' + result.projet.nom + ' :', ...result.creees.map(c => '- ' + c.code + ' · ' + c.titre + ' — ' + c.etat)];
    const tests = result.creees.filter(c => c.attendu).map(c => '- ' + c.attendu);
    if (tests.length) lines.push('', 'Ce que vous pourrez tester une fois terminé :', ...tests);
    if (result.adresse_a_tester) lines.push('', 'Adresse : ' + result.adresse_a_tester);
    lines.push('', 'Le détail technique est dans chaque tâche, page Projets.');
    return lines.join('\n');
  }

  // Un tour de conversation : `conversation.messages` se termine par le message de l'utilisateur puis la réponse en cours.
  async function reply(conversation, { onDelta = () => {}, signal, persist } = {}) {
    const answerIndex = conversation.messages.length - 1, userIndex = answerIndex - 1, user = conversation.messages[userIndex];
    let eng;
    try { eng = engine(); } catch (error) { const help = providerHelp(error); if (help) { onDelta(help); return help; } throw error; }
    const history = conversation.messages.slice(0, answerIndex).filter(m => (m.role === 'user' || m.role === 'assistant') && m.status === 'complete' && m.content).slice(-30)
      .map(m => ({ role: m.role, content: String(m.content).slice(0, 8000) }));
    const ctx = { engine: eng, signal, answerIndex, userIndex, userText: user?.content || '', persist };
    let text = '', lastCreation = null;
    const say = chunk => { text += chunk; onDelta(chunk); };
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const final = step === MAX_STEPS - 1;
        const out = await chatCompletion({ ...eng, system: instructions({ defaultProject: readSettings().project, pending: conversation.cockpit?.pending }) + (final ? '\nRéponds maintenant avec ce que tu as, sans nouvel outil.' : ''),
          messages: history, tools: final ? [] : TOOLS, fetch: fetchImpl, signal, onDelta: chunk => say(chunk) });
        if (!out.tool_calls?.length) break;
        history.push({ role: 'assistant', content: out.content || '', tool_calls: out.tool_calls });
        if (out.content && !/\n$/.test(text)) say('\n\n');
        for (const call of out.tool_calls) {
          let args = {}; try { args = JSON.parse(call.function.arguments || '{}') || {}; } catch {}
          let result;
          try { result = await runTool(conversation, call.function.name, args, ctx); if (call.function.name === 'creer_et_lancer') lastCreation = result; }
          catch (error) { result = { erreur: clip(error.message, 400) }; }
          history.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: JSON.stringify(result).slice(0, 12000) });
        }
        persist?.();
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      const help = providerHelp(error);
      if (lastCreation) { say((text ? '\n\n' : '') + summary(lastCreation)); return text; }
      if (help) { say((text ? '\n\n' : '') + help); return text; }
      throw error;
    }
    if (!text.trim()) say(lastCreation ? summary(lastCreation) : 'Je n’ai pas de réponse à donner. Pouvez-vous reformuler votre demande ?');
    return text;
  }

  return { reply, settings: readSettings, updateSettings, status, enabled: () => readSettings().enabled !== false, runTool, TOOLS };
}

module.exports = { createCockpitAgent, isApproval, instructions, TOOLS };
