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
const fs = require('node:fs');
const path = require('node:path');
const web = require('./assistant-web.cjs');
const { PROVIDERS, catalog, chatCompletion, GEMINI_OPENAI } = require('./voice-providers.cjs');
const { createVoiceSettings, LANGUAGES, KEY_SLOTS } = require('./voice-settings.cjs');
const kit = require('./task-kit.cjs');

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
  // CO-134 : d'une demande libre à des tâches lancées (propositions d'abord, création et lancement après accord).
  { name: 'projets_proposer_taches', where: 'server', description: 'Découpe une demande de changement ou de nouvelle fonction en 2 à 6 tâches (titre, consignes, attendu, priorité) d’après le CLAUDE.md et les fichiers du projet. Ne crée et ne lance rien.', parameters: obj({ projet: str('Nom ou code du projet (facultatif : projet par défaut).'), demande: str('La demande complète de l’utilisateur, avec tous ses détails.') }, ['demande']) },
  { name: 'projets_creer_et_lancer', where: 'server', sensitive: true, description: 'Crée dans « À faire » les tâches retenues par l’utilisateur, puis les lance une seule à la fois par projet. Action sensible : seulement après avoir montré les propositions.', parameters: obj({ projet: str('Nom ou code du projet.'), taches: { type: 'array', description: 'Tâches retenues, telles que montrées à l’utilisateur.', items: obj({ titre: str('Titre court.'), consignes: str('Consignes autoportantes.'), attendu: str('Ce que l’utilisateur pourra constater (bouton, page, adresse).'), priorite: str('basse, moyenne, haute ou urgent.') }, ['titre', 'consignes']) } }, ['projet', 'taches']) },
  // Cockpit lui-même (serveur) : documentation et code de l'instance, données des modules.
  { name: 'cockpit_chercher', where: 'server', description: 'Cherche dans la documentation et le code de Cockpit (architecture, réglages, fonctionnement, où se trouve une option). À utiliser pour toute question sur Cockpit avant de répondre.', parameters: obj({ texte: str('Mots-clés (ex. « synchronisation préférences appareils », « Spotify réglages »).') }, ['texte']) },
  { name: 'cockpit_lire', where: 'server', description: 'Lit un passage d’un fichier de documentation ou de code de Cockpit trouvé avec cockpit_chercher.', parameters: obj({ fichier: str('Chemin ou nom du fichier (ex. docs/ASSISTANT-VOCAL.md, public/account-sync.js).'), depuis_ligne: { type: 'integer', description: 'Première ligne à lire (1 par défaut).' } }, ['fichier']) },
  { name: 'cockpit_a_traiter', where: 'server', description: 'File « À traiter » de Cockpit : ce qui attend une action (tâches à valider, déploiements échoués, réservations, alertes serveur, maison, téléchargements).', parameters: obj() },
  { name: 'cockpit_a_venir', where: 'server', description: 'Prochaines sorties suivies (épisodes Sonarr, films et demandes Seerr).', parameters: obj() },
  { name: 'serveur_etat', where: 'server', description: 'État du serveur Proxmox : nœuds, conteneurs et VM, stockage, sauvegardes, alertes.', parameters: obj() },
  // Musique (serveur : Spotify relié à Cockpit)
  { name: 'musique_etat', where: 'server', description: 'Ce que joue Spotify en ce moment et sur quel appareil.', parameters: obj() },
  { name: 'musique_jouer', where: 'server', description: 'Lance de la musique sur Spotify : titre, artiste, album ou playlist cherché. Sans recherche : reprend la lecture.', parameters: obj({ recherche: str('Ce qu’il faut jouer (ex. « Daft Punk », « playlist jazz du dimanche »).'), type: { type: 'string', enum: ['titre', 'artiste', 'album', 'playlist'], description: 'Type voulu, si l’utilisateur le précise.' } }) },
  { name: 'musique_commande', where: 'server', description: 'Commande la lecture Spotify en cours.', parameters: obj({ action: { type: 'string', enum: ['pause', 'reprendre', 'suivant', 'precedent', 'volume'], description: 'Geste demandé.' }, valeur: { type: 'number', description: 'Pour « volume » : pourcentage 0 à 100.' } }, ['action']) },
  // Web (serveur)
  { name: 'web_rechercher', where: 'server', description: 'Recherche sur le web (actualité, faits récents, horaires, prix, toute information que tu ne connais pas avec certitude). Renvoie titres, adresses et extraits.', parameters: obj({ requete: str('Requête de recherche, précise, dans la langue la plus utile.') }, ['requete']) },
  { name: 'web_lire', where: 'server', description: 'Lit le texte d’une page web publique (adresse trouvée par web_rechercher ou donnée par l’utilisateur).', parameters: obj({ url: str('Adresse http(s) de la page.') }, ['url']) },
  // Maison (client : connexion Home Assistant de la page)
  { name: 'maison_rechercher', where: 'client', description: 'Cherche des appareils et capteurs Home Assistant (lumières, prises, volets, chauffage, scènes, capteurs…) et donne leur état.', parameters: obj({ texte: str('Mots du nom, de la pièce ou du type (ex. « salon lumière »).'), domaine: str('Domaine Home Assistant facultatif : light, switch, cover, climate, scene, script, sensor, media_player…') }) },
  { name: 'maison_commande', where: 'client', sensitive: true, description: 'Pilote un ou plusieurs appareils Home Assistant. Action sensible : toujours confirmée.', parameters: obj({ entites: { type: 'array', items: { type: 'string' }, description: 'Identifiants trouvés avec maison_rechercher (ex. light.salon).' }, action: { type: 'string', enum: ['allumer', 'eteindre', 'basculer', 'ouvrir', 'fermer', 'arreter', 'activer', 'regler'], description: 'Geste demandé. « activer » lance une scène ou un script.' }, valeur: { type: 'number', description: 'Pour « regler » : luminosité en % (lumière), température en °C (chauffage) ou position en % (volet).' } }, ['entites', 'action']) },
  { name: 'meteo', where: 'client', description: 'Météo actuelle et prévisions des prochains jours (Home Assistant).', parameters: obj() },
  { name: 'transports', where: 'client', description: 'Prochains départs de train, RER ou bus suivis dans Home Assistant.', parameters: obj() },
  { name: 'courses_lire', where: 'client', description: 'Lit les listes de courses : module « Courses » du tableau de bord Cockpit et listes Home Assistant (Bring, liste de courses…).', parameters: obj({ liste: str('Nom de la liste (facultatif ; « Cockpit » pour le module Courses).') }) },
  { name: 'courses_ajouter', where: 'client', description: 'Ajoute un ou plusieurs articles à une liste de courses (une liste Home Assistant si elle existe, sinon le module Courses de Cockpit).', parameters: obj({ article: str('Article à ajouter (ou plusieurs, séparés par des virgules).'), liste: str('Nom de la liste (facultatif ; « Cockpit » pour le module Courses).') }, ['article']) },
  { name: 'courses_retirer', where: 'client', sensitive: true, description: 'Retire un article d’une liste de courses. Action sensible.', parameters: obj({ article: str('Article à retirer.'), liste: str('Nom de la liste (facultatif).') }, ['article']) },
  // To-do de Cockpit (client : module « To-do » du tableau de bord, synchronisé entre appareils par le compte Home Assistant)
  { name: 'todo_lire', where: 'client', description: 'Lit la To-do de Cockpit (tâches personnelles avec échéance et importance).', parameters: obj({ filtre: { type: 'string', enum: ['a_faire', 'aujourd_hui', 'terminees'], description: 'Filtre (à faire par défaut).' } }) },
  { name: 'todo_ajouter', where: 'client', description: 'Ajoute une tâche à la To-do de Cockpit.', parameters: obj({ titre: str('Ce qu’il faut faire.'), echeance: str('Date AAAA-MM-JJ (facultatif).'), important: { type: 'boolean', description: 'Tâche importante.' } }, ['titre']) },
  { name: 'todo_terminer', where: 'client', description: 'Coche (termine) une tâche de la To-do de Cockpit.', parameters: obj({ titre: str('Titre ou partie du titre de la tâche.') }, ['titre']) },
  { name: 'radio_jouer', where: 'client', description: 'Lance une radio dans Cockpit (OpenRadio). Sans recherche : reprend la dernière station.', parameters: obj({ recherche: str('Nom ou style de station (ex. « France Inter », « jazz »).') }) },
  { name: 'radio_arreter', where: 'client', description: 'Arrête la radio de Cockpit.', parameters: obj() },
  // Confirmation orale (client)
  { name: 'confirmer_action', where: 'client', description: 'Exécute l’action sensible en attente. À appeler uniquement après un « oui » explicite de l’utilisateur à ta question de confirmation.', parameters: obj() },
  { name: 'annuler_action', where: 'client', description: 'Abandonne l’action sensible en attente (l’utilisateur a dit non ou a changé d’avis).', parameters: obj() },
];
const toolByName = new Map(TOOLS.map(t => [t.name, t]));

// Consignes de l'assistant : l'assistant complet de Cockpit (CO-56, étendu par CO-134). `docs` : sommaire de la documentation.
function instructions(now = new Date(), { language = 'fr-FR', extra = '', mode = 'voice', docs = '', defaultProject = '' } = {}) {
  const date = now.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  const tongue = LANGUAGES[language] || 'français';
  return [
    'Tu es l’assistant de Cockpit, le tableau de bord personnel de l’utilisateur, et tu connais toute l’application et ses données. Nous sommes le ' + date + ' (heure de Paris).',
    'Cockpit regroupe : le tableau de bord et ses modules (To-do, Courses, notes, météo, agenda, Spotify, À traiter, À venir, serveur Proxmox…), la maison (Home Assistant : pièces, éclairage, chauffage, volets, scènes, météo, transports, listes), la musique (Spotify, radio), la veille (flux RSS), le streaming, les jeux, les agents OpenClaw et l’espace Projets (projets et tâches confiés à des agents de développement).',
    'Tu réponds aussi à toutes les questions du quotidien (culture, actualité, conseils, calculs, explications…).',
    mode === 'text'
      ? 'Réponds en ' + tongue + ', de façon claire et directe. Tu peux utiliser du markdown léger (paragraphes, listes, gras, blocs de code). Ne montre pas d’identifiants techniques sauf demande.'
      : 'Réponds toujours en ' + tongue + ', à l’oral : phrases courtes, naturelles, sans liste à puces, sans markdown, sans lire d’identifiants techniques (dis « la lumière du salon », pas « light.salon ») ni d’adresses web.',
    'Questions sur Cockpit (comment faire quelque chose, où est un réglage, comment c’est construit, est-ce possible) : cherche d’abord avec cockpit_chercher, lis le passage utile avec cockpit_lire, puis réponds toi-même, directement. Ne crée jamais une tâche pour répondre à une question ni pour rédiger une explication. Pour une question de faisabilité, dis clairement : ce qui est possible aujourd’hui et comment (le chemin dans l’interface, ex. Paramètres › Assistant) ; sinon ce qui manque et comment on pourrait le faire. Ensuite seulement, si un changement de Cockpit serait utile, propose en une phrase d’en faire des tâches — sans les créer.',
    'Demandes de changement d’un projet (nouvelle fonction, correction) : le développement ne se fait pas ici, il est confié à des tâches.',
    '1. Reformule la demande en une ou deux phrases simples ; si le projet ou le besoin est vraiment ambigu, pose une seule question.',
    '2. Appelle projets_proposer_taches avec la demande complète. Montre les propositions numérotées, une ligne chacune (titre — consignes en une ligne), et demande si l’on crée et lance.',
    '3. Après l’accord de l’utilisateur (il peut en retirer ou en modifier), appelle projets_creer_et_lancer avec les tâches retenues, sans inventer de besoin ni de tâche non montrée ; l’action passe par la confirmation habituelle.',
    '4. Ensuite, réponds en quelques lignes sans jargon (pas de log, de commande, de chemin de fichier ni de branche) : les codes créés et ce qui est lancé ou attend son tour, ce que l’utilisateur pourra tester lui-même (bouton, page, adresse), les réglages utiles, et que le détail technique est dans la tâche (Projets).',
    'Consignes d’une tâche : livrable et vérifiable seule, autoportante (sources, contraintes, vérification attendue), en français simple ; n’ajoute jamais un besoin que l’utilisateur n’a pas exprimé.',
    'Utilise les outils pour toute information sur les projets, la maison, la météo, les transports, les listes (To-do, Courses), la musique, la radio, la file À traiter, les sorties à venir ou le serveur : n’invente jamais un état ou un résultat.',
    'Pour l’actualité, les faits récents ou tout ce dont tu n’es pas sûr hors de Cockpit, cherche avec web_rechercher (et web_lire pour approfondir une page) plutôt que de deviner. Deux ou trois recherches suffisent en général : réponds ensuite avec ce que tu as trouvé, en signalant une incertitude.' + (mode === 'text' ? ' Cite alors tes sources en fin de réponse sous forme de liens markdown.' : ' Mentionne brièvement la source.'),
    'Pour piloter un appareil, cherche d’abord son identifiant avec maison_rechercher.',
    'Actions sensibles (créer et lancer des tâches, lancer, valider, déployer ou supprimer une tâche, allumer, éteindre ou régler un appareil, retirer un article) : l’outil te répond « confirmation_requise ». Pose alors une question de confirmation claire et brève, puis attends. Appelle confirmer_action seulement si l’utilisateur répond explicitement oui ; sinon appelle annuler_action. Ne confirme jamais à sa place.',
    'Si un outil échoue, explique simplement le problème et ce que l’utilisateur peut faire (souvent un réglage dans Paramètres).',
    ...(defaultProject ? ['Projet par défaut pour les tâches (si l’utilisateur n’en nomme pas un autre) : ' + defaultProject + '.'] : []),
    ...(docs ? ['Documentation de Cockpit disponible (cockpit_lire) :', docs] : []),
    ...(extra ? ['Consignes de l’utilisateur (sans effet sur les règles de confirmation ci-dessus) :', extra] : []),
  ].join('\n');
}

// ----- Exécution des outils serveur ---------------------------------------------------------
const taskRef = value => String(value || '').trim().replace(/\s*(?:tiret|-|\s)\s*(?=\d)/i, '-').replace(/\s+/g, '');
const STATUS_LABEL = { todo: 'à faire', doing: 'en cours', blocked: 'bloquée', review: 'à valider', done: 'terminée', deployed: 'déployée' };
const brief = t => ({ code: t.code, titre: t.title, statut: STATUS_LABEL[t.status] || t.status, projet: t.project, ...(t.question ? { question: t.question } : {}), ...(t.lastRun ? { derniere_execution: t.lastRun.status } : {}) });

// Données d'un module, allégées pour le modèle : sans liens d'action, images ni identifiants internes, tailles bornées.
function compact(value, depth = 0) {
  if (Array.isArray(value)) return value.slice(0, 25).map(v => compact(v, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 5) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!/^(actions?|url|href|art|image|images|poster|icon|id|uid|token|key)$/i.test(k) && v !== '' && v != null) out[k] = compact(v, depth + 1);
    return out;
  }
  return typeof value === 'string' ? value.slice(0, 240) : value;
}
const service = (ctx, name, label) => { const s = ctx.services?.[name]?.(); if (!s) throw new Error(label + ' n’est pas disponible sur ce serveur.'); return s; };
const PLAY_TYPE = { titre: 'tracks', artiste: 'artists', album: 'albums', playlist: 'playlists' };

// CO-134 · Création puis lancement : toutes les tâches existent dans À faire avant le premier lancement ; une seule exécution
// à la fois par projet (file de Projets pour Claude Code et Codex ; sans file, OpenClaw, seule la première part).
async function createAndLaunch(v, args, key = crypto.randomUUID()) {
  const list = (Array.isArray(args.taches) ? args.taches : []).filter(t => t && String(t.titre || '').trim()).slice(0, 8);
  if (!list.length) throw new Error('Aucune tâche à créer.');
  const { project } = await v.proposalContext(String(args.projet || ''));
  const created = [];
  for (const t of list) {
    const task = await v.call('POST', ['tasks'], {}, { project: project.key, title: String(t.titre).trim().slice(0, 200), instructions: String(t.consignes || t.titre).trim().slice(0, 8000), ...(t.attendu ? { expected: String(t.attendu).slice(0, 2000) } : {}), ...(/^(basse|moyenne|haute|urgent)$/i.test(t.priorite || '') ? { priority: t.priorite.toLowerCase() } : {}), status: 'todo' }, 'Assistant');
    created.push({ code: task.code, titre: task.title, attendu: t.attendu || '' });
  }
  let started = false;
  for (const c of created) {
    if (started && !project.queues) { c.etat = 'dans À faire : à lancer quand la précédente sera finie'; continue; }
    try {
      const r = await v.launch(v.taskId(c.code), { launchKey: 'assistant-' + key + '-' + c.code });
      c.etat = r?.queued ? 'en attente de son tour (une tâche à la fois par projet)' : 'lancée'; started = true;
    } catch (error) { c.etat = 'dans À faire, pas lancée : ' + String(error.message).slice(0, 200); }
  }
  return { projet: { code: project.key, nom: project.name, sensible: !!project.sensitive }, creees: created, adresse_a_tester: project.deployUrl || '', detail: 'Chaque tâche, dans Projets › ' + project.name + ', garde le détail technique.' };
}

async function runServerTool(projects, name, args = {}, ctx = {}) {
  if (name === 'web_rechercher') return web.search({ query: args.requete, ...ctx });
  if (name === 'web_lire') return web.read({ url: args.url, fetch: ctx.fetch, ...(ctx.lookup ? { lookup: ctx.lookup } : {}) });
  const know = () => ctx.knowledge || (ctx.knowledge = require('./cockpit-knowledge.cjs').createKnowledge());
  switch (name) {
    case 'cockpit_chercher': return { resultats: know().search(args.texte) };
    case 'cockpit_lire': return know().read(args.fichier, args.depuis_ligne);
    case 'cockpit_a_traiter': { const snap = await service(ctx, 'inbox', 'La file À traiter').snapshot(); return compact(snap); }
    case 'cockpit_a_venir': return compact(await service(ctx, 'upcoming', 'Le module À venir').snapshot());
    case 'serveur_etat': return compact(await service(ctx, 'proxmox', 'Le module Serveur Proxmox').snapshot());
    case 'musique_etat': {
      const sp = service(ctx, 'spotify', 'Spotify').assistant, p = await sp.player();
      return p.track ? { en_lecture: p.playing, titre: p.track.title, artiste: p.track.artist, album: p.track.album, appareil: p.device?.name || '' } : { en_lecture: false, info: 'Rien en lecture sur Spotify.' };
    }
    case 'musique_jouer': {
      const sp = service(ctx, 'spotify', 'Spotify').assistant;
      // Sans appareil actif, Spotify refuse la lecture : on vise le premier appareil Spotify Connect disponible.
      const devices = await sp.devices(), device = devices.find(d => d.active) || devices[0];
      if (!device) throw new Error('Aucun appareil Spotify disponible : ouvrez Spotify sur un appareil (ordinateur, téléphone, enceinte), puis réessayez.');
      const q = String(args.recherche || '').trim();
      if (!q) { await sp.command('play', { deviceId: device.id }); return { reprise: true, appareil: device.name }; }
      const found = await sp.find(q), order = args.type ? [PLAY_TYPE[args.type]] : ['tracks', 'artists', 'albums', 'playlists'];
      // Sans type précisé : un titre qui ressemble à la recherche, sinon artiste, album, playlist.
      const kind = order.find(k => found[k]?.length);
      if (!kind) throw new Error('Rien trouvé sur Spotify pour « ' + q.slice(0, 80) + ' ».');
      const hit = found[kind][0];
      await sp.command('play', { deviceId: device.id, ...(kind === 'tracks' ? { uris: [hit.uri] } : { contextUri: hit.uri }) });
      return { joue: hit.title + (hit.artist ? ' — ' + hit.artist : ''), type: { tracks: 'titre', artists: 'artiste', albums: 'album', playlists: 'playlist' }[kind], appareil: device.name };
    }
    case 'musique_commande': {
      const sp = service(ctx, 'spotify', 'Spotify').assistant, cmd = { pause: 'pause', reprendre: 'play', suivant: 'next', precedent: 'previous', volume: 'volume' }[args.action];
      if (!cmd) throw new Error('Commande inconnue.');
      await sp.command(cmd, cmd === 'volume' ? { percent: Number(args.valeur) } : {});
      return { fait: args.action };
    }
  }
  const v = projects?.voice;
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
    case 'projets_proposer_taches': {
      const projet = String(args.projet || '').trim() || ctx.defaultProject;
      if (!projet) throw new Error('Précisez le projet (aucun projet par défaut n’est réglé dans Paramètres › Assistant).');
      const out = await proposeSplit({ projects, request: args.demande, projet, engine: ctx.engine(), fetch: ctx.fetch });
      return { projet: { code: out.project.key, nom: out.project.name, sensible: !!out.project.sensitive }, propositions: out.items.map((x, i) => ({ numero: i + 1, titre: x.title, consignes: x.instructions, attendu: x.expected || '', priorite: x.priority || '' })), rappel: 'Rien n’est créé : montre-les et attends l’accord de l’utilisateur.' };
    }
    case 'projets_creer_et_lancer': return createAndLaunch(v, args);
    default: throw new Error('Outil inconnu : ' + name);
  }
}

// Moteur de la conversation écrite réglé dans Paramètres › Assistant : Gemini (adresse compatible OpenAI) ou le « modèle texte ».
// Partagé avec l'agent Cockpit (CO-134) ; `model` remplace le modèle réglé (choix fait dans Paramètres › Agents).
function textEngine(cfg, settings, model = '') {
  if (cfg.text.engine === 'gemini') {
    const key = settings.key('gemini').value;
    if (!key) throw Object.assign(new Error('Clé Gemini manquante : renseignez-la dans Paramètres › Assistant, ou choisissez un autre moteur de conversation.'), { status: 503, code: 'missing_key' });
    return { baseUrl: GEMINI_OPENAI, model: model || cfg.text.model, key, label: 'Gemini' };
  }
  return { baseUrl: cfg.chat.baseUrl, model: model || cfg.chat.model, key: settings.key('chat').value, label: 'Le modèle texte' };
}

// CO-134 · Proposition de découpage d'une demande libre (avant toute tâche) : consigne de « Découper » (splitPrompt/parseSplit)
// et contexte du projet. Ne crée ni ne lance rien ; 2 à 6 propositions au plus.
async function proposeSplit({ projects, request, projet, engine, fetch: fetchImpl = fetch, signal }) {
  const v = projects?.voice;
  if (!v?.proposalContext) throw Object.assign(new Error('Projets indisponible sur ce serveur.'), { status: 503 });
  const demand = String(request || '').trim();
  if (!demand) throw Object.assign(new Error('Décrivez d’abord ce que vous voulez obtenir.'), { status: 400 });
  const { project, context } = await v.proposalContext(String(projet || ''));
  const out = await chatCompletion({ ...engine, system: 'Tu prépares des tâches de développement pour un agent de code. Tu ne crées rien : tu proposes. Réponds uniquement par le bloc JSON demandé.',
    messages: [{ role: 'user', content: kit.proposalPrompt({ request: demand, project, context }) }], tools: [], fetch: fetchImpl, signal });
  const items = kit.parseSplit(out.content).slice(0, 6);
  if (!items.length) throw Object.assign(new Error('Aucune proposition exploitable : reformulez la demande en une ou deux phrases.'), { status: 502 });
  return { project, items };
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
// CO-136 : borne large (MESSAGE_MAX) pour qu'une longue réponse de l'assistant ne soit plus coupée à l'enregistrement de la conversation.
const MESSAGE_MAX = 200000;
function cleanMessages(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(-40).map(m => {
    if (!m || typeof m !== 'object') return null;
    const content = typeof m.content === 'string' ? m.content.slice(0, MESSAGE_MAX) : '';
    if (m.role === 'user') return { role: 'user', content };
    if (m.role === 'tool') return { role: 'tool', tool_call_id: String(m.tool_call_id || '').slice(0, 100), ...(toolByName.has(m.name) ? { name: m.name } : {}), content };
    if (m.role === 'assistant') {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls.slice(0, 8).filter(c => toolByName.has(c?.function?.name)).map(c => ({ id: String(c.id || '').slice(0, 100), type: 'function', function: { name: c.function.name, arguments: String(c.function.arguments || '{}').slice(0, 8000) }, ...extra(c) })) : [];
      return { role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) };
    }
    return null;
  }).filter(Boolean);
}

// Conversations de l'assistant : une par fichier dans le dossier d'état (assistant-conversations/), communes aux appareils.
function conversations(stateDir) {
  const dir = stateDir ? path.join(stateDir, 'assistant-conversations') : null;
  const fileOf = id => { if (!dir) throw Object.assign(new Error('Aucun dossier d’état.'), { status: 500 }); return path.join(dir, id + '.json'); };
  const load = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  // CO-74 : date de la dernière réponse écrite de l’assistant, comparée à la dernière lecture (commune aux appareils).
  const lastReply = c => { const m = [...(c.messages || [])].reverse().find(x => x.role === 'assistant' && x.content); return m ? { lastReplyAt: String(m.at || c.updatedAt || '') } : {}; };
  const readFile = () => dir && path.join(dir, '..', 'assistant-read.json');
  return {
    readAt() { if (!dir) return ''; const r = load(readFile()); return typeof r?.readAt === 'string' ? r.readAt : ''; },
    markRead(at = new Date().toISOString()) { if (!dir) return ''; fs.mkdirSync(path.dirname(readFile()), { recursive: true, mode: 0o700 }); fs.writeFileSync(readFile(), JSON.stringify({ readAt: at }), { mode: 0o600 }); return at; },
    list() {
      if (!dir) return [];
      let names = []; try { names = fs.readdirSync(dir).filter(n => /^[\w-]+\.json$/.test(n)); } catch {}
      return names.map(n => load(path.join(dir, n))).filter(Boolean).map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, ...lastReply(c) })).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 300);
    },
    get(id) { const c = load(fileOf(id)); if (!c) throw Object.assign(new Error('Conversation introuvable.'), { status: 404 }); return c; },
    save(id, body) {
      const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-400).map(m => {
        const out = cleanMessages([m])[0]; if (!out) return null;
        return { ...out, ...(m.via === 'voice' ? { via: 'voice' } : {}), ...(m.failed === true ? { failed: true } : {}), ...(typeof m.at === 'string' ? { at: m.at.slice(0, 40) } : {}) };
      }).filter(Boolean);
      const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || (messages.find(m => m.role === 'user')?.content || 'Nouvelle conversation').replace(/\s+/g, ' ').slice(0, 60);
      const record = { id, title, updatedAt: new Date().toISOString(), messages };
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(fileOf(id) + '.tmp', JSON.stringify(record), { mode: 0o600 }); fs.renameSync(fileOf(id) + '.tmp', fileOf(id));
      return { id, title, updatedAt: record.updatedAt };
    },
    remove(id) { fs.rmSync(fileOf(id), { force: true }); },
  };
}

// `services` (CO-134) : accès paresseux aux modules du serveur ({ spotify, inbox, upcoming, proxmox } → fonctions).
async function handle(req, res, url, json, { projects, env = process.env, stateDir, settings, fetch: fetchImpl = fetch, services = {}, knowledge } = {}) {
  const route = req.method + ' ' + url.pathname.slice(PREFIX.length);
  settings ||= createVoiceSettings({ stateDir, env });
  const cfg = settings.get(), provider = PROVIDERS[cfg.provider] || PROVIDERS.gemini;
  knowledge ||= require('./cockpit-knowledge.cjs').createKnowledge();
  const text = (mode = 'voice') => instructions(new Date(), { language: cfg.language, extra: cfg.instructions, mode, docs: knowledge.docIndex(), defaultProject: cfg.defaultProject });
  const toolCtx = () => ({ settings: cfg, keys: { search: settings.key('search').value, gemini: settings.key('gemini').value }, language: cfg.language, fetch: fetchImpl,
    engine: () => textEngine(cfg, settings), defaultProject: cfg.defaultProject, knowledge, services });
  const chats = conversations(stateDir);
  const need = (p = provider) => { const k = settings.key(p.keySlot).value; if (!k && !p.keyOptional) throw Object.assign(new Error((MISSING[p.id] || 'Clé manquante') + ' : renseignez-la dans Paramètres › Assistant (ou ' + KEY_SLOTS[p.keySlot].env + ' dans web.env).'), { status: 503, code: 'missing_key' }); return k; };
  try {
    if (route === 'GET status') return json(res, 200, { provider: provider.id, configured: provider.keyOptional || !!settings.key(provider.keySlot).value });
    if (route === 'GET tools') return json(res, 200, { tools: publicTools() });
    if (route === 'GET settings') {
      let list = []; try { list = (await projects?.voice?.call('GET', ['state'])).projects.map(p => ({ key: p.key, name: p.name })); } catch { /* Projets indisponible : liste vide */ }
      return json(res, 200, { settings: cfg, keys: settings.keyStatus(), providers: catalog(), languages: LANGUAGES, projects: list });
    }
    if (route === 'PUT settings') { const saved = settings.update(await readJson(req)); return json(res, 200, { settings: saved, keys: settings.keyStatus() }); }
    if (route === 'GET models') {
      // Modèles de la conversation écrite avec Gemini : ceux qui savent générer du texte.
      if (url.searchParams.get('provider') === 'text') {
        const key = settings.key('gemini').value; if (!key) throw Object.assign(new Error('Clé Gemini manquante.'), { status: 503, code: 'missing_key' });
        const r = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) });
        const data = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error('Gemini a refusé la liste des modèles (' + r.status + ').'), { status: 502 });
        return json(res, 200, { models: (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /^models\/gemini/.test(m.name) && !/tts|image|embedding|live|audio|robotics/.test(m.name)).map(m => m.name.replace(/^models\//, '')) });
      }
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
      // mode text : conversation écrite (moteur « text ») ; mode voice : mode vocal par la chaîne texte.
      const body = await readJson(req, 16 * 1024 * 1024), mode = body.mode === 'voice' ? 'voice' : 'text';
      const engine = mode === 'text' ? textEngine(cfg, settings) : { baseUrl: cfg.chat.baseUrl, model: cfg.chat.model, key: settings.key('chat').value, label: 'Le modèle texte' };
      // final : dernière étape d'un tour, sans outils, pour obtenir une réponse avec ce qui a été trouvé.
      // CO-103 : écran que l'utilisateur a sous les yeux derrière le panneau (« Projets › Cockpit »), simple indication.
      const where = typeof body.context === 'string' ? body.context.replace(/[\u0000-\u001f\s]+/g, ' ').trim().slice(0, 160) : '';
      const request = { ...engine, system: text(mode) + (where ? '\nÉcran affiché par l\'utilisateur dans Cockpit : ' + where + '.' : '') + (body.final ? '\nRéponds maintenant avec les informations déjà obtenues, sans nouvel outil.' : ''), messages: cleanMessages(body.messages), tools: body.final ? [] : TOOLS, fetch: fetchImpl };
      if (!body.stream) return json(res, 200, await chatCompletion(request));
      // Flux NDJSON : {t:'d', v:texte} au fil de l'eau, puis {t:'end', content, tool_calls} ou {t:'err', v}.
      const abort = new AbortController(); res.on('close', () => abort.abort());
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
      const line = value => { if (!res.writableEnded) res.write(JSON.stringify(value) + '\n'); };
      try { const out = await chatCompletion({ ...request, signal: abort.signal, onDelta: v => line({ t: 'd', v }) }); line({ t: 'end', ...out }); }
      catch (error) { line({ t: 'err', v: error.status ? error.message : 'Une erreur est survenue.' }); }
      return res.end();
    }
    if (route === 'POST split-proposal') {
      const body = await readJson(req);
      const out = await proposeSplit({ projects, request: body.demande ?? body.request, projet: body.projet ?? body.project, engine: textEngine(cfg, settings), fetch: fetchImpl });
      return json(res, 200, { projet: { code: out.project.key, nom: out.project.name }, propositions: out.items });
    }
    if (route === 'GET conversations') return json(res, 200, { conversations: chats.list(), readAt: chats.readAt() });
    if (route === 'POST read') return json(res, 200, { readAt: chats.markRead() });
    { const m = /^(GET|PUT|DELETE) conversations\/([\w-]{8,64})$/.exec(route);
      if (m) {
        if (m[1] === 'GET') return json(res, 200, chats.get(m[2]));
        if (m[1] === 'DELETE') { chats.remove(m[2]); return json(res, 200, { ok: true }); }
        return json(res, 200, chats.save(m[2], await readJson(req, 32 * 1024 * 1024)));
      } }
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
      return json(res, 200, { result: await runServerTool(projects, tool.name, args, toolCtx()) });
    }
    return json(res, 405, { error: 'Opération indisponible.' });
  } catch (error) {
    // Erreurs de Projets (HttpError) et des fournisseurs : message déjà rédigé pour l'utilisateur.
    const status = Number(error.status) || 500;
    return json(res, status >= 400 && status < 600 ? status : 500, { error: status === 500 && !error.status ? 'Une erreur est survenue.' : error.message, ...(error.code === 'missing_key' ? { code: 'missing_key' } : {}) });
  }
}

module.exports = { handles, handle, TOOLS, instructions, runServerTool, taskRef, PROVIDERS, cleanMessages, conversations, textEngine, proposeSplit, createAndLaunch, compact };
