# Assistant général de Cockpit (CO-56)

Bouton en bas à droite (au-dessus de la barre d’onglets sur téléphone) → **conversation écrite** plein écran, façon
ChatGPT : liste des conversations (gardées par le serveur, communes aux appareils), réponses en flux, markdown léger,
pastilles des outils utilisés, sources en liens. C’est l’assistant complet de Cockpit (CO-134) : questions du
quotidien, actualité (recherche web), **questions sur Cockpit lui-même** (architecture, mode d’emploi, faisabilité, à
partir de sa documentation et de son code), actions (maison, radio, Spotify, To-do, Courses, projets) et données des
modules (À traiter, À venir, serveur). Une demande de changement devient des tâches de projet, proposées puis créées et
lancées après accord. La page Agents reste dédiée aux agents OpenClaw.

Le bouton micro du champ de saisie ouvre le **mode vocal** dans la même conversation : il reçoit le contexte écrit et,
au retour, sa transcription s’ajoute au fil (marquée 🎙).

Refermé puis rouvert dans le quart d’heure, l’assistant reprend où il en était : conversation, réponse arrivée
entre-temps, texte commencé. Une réponse reste dans la conversation où la question a été posée ; interrompue, ce qui est
déjà écrit est gardé et « Réessayer » relance la question.

## Mode vocal
Vue plein écran façon terminal avec un œil ASCII animé (écoute, réflexion, parole). L’assistant répond à voix haute ; parler pendant
qu’il répond le coupe (détection de voix côté fournisseur, lecture vidée aussitôt).

## Recherche web
Outils `web_rechercher` et `web_lire`, exécutés par le serveur. Moteurs : **SearXNG auto-hébergé** (recommandé, sans clé ;
recette `deploy/searxng/`), Brave Search ou Tavily (clé), Gemini avec recherche Google (offre payante de l’API), ou
Wikipédia seul. Si le moteur choisi ne répond pas, Wikipédia prend le relais. `web_lire` refuse toute adresse du réseau
local (vérification DNS à chaque redirection) et ne garde que le texte.

## Réglages (Paramètres › Assistant)
Tout se règle dans Cockpit, pour tous les appareils (fichier `voice-settings.json` du dossier d’état, 0600) :
- **Conversation écrite** : Gemini (même clé, modèle au choix, adresse compatible OpenAI) ou le modèle texte ci-dessous.
- **Recherche web** : moteur, adresse SearXNG, clé éventuelle.
- **Fournisseur** :
  - *Gemini Live* : audio natif temps réel. Modèle (bouton « Lister »), voix, version d’API.
  - *OpenAI Realtime* : audio natif temps réel, ou serveur compatible (adresse d’API réglable). Modèle, voix.
  - *Modèle texte compatible OpenAI* : Ollama ou LM Studio **en local**, vLLM, OpenAI, Mistral, OpenRouter, Gemini
    (`…/v1beta/openai`)… Cockpit relaie les échanges, donc une adresse locale ou du réseau maison fonctionne même
    depuis le téléphone en HTTPS. Écoute : reconnaissance du navigateur, service de transcription compatible Whisper
    (`/audio/transcriptions`, par ex. speaches en local) ou écrit seul. Voix : voix du navigateur (choisie par
    appareil) ou service `/audio/speech` compatible (Kokoro, Piper… en local).
- **Langue** et **consignes supplémentaires** (les confirmations des actions sensibles restent imposées).
- **Clés** : en écriture seule. Le navigateur voit seulement « clé enregistrée ici » ou « lue dans web.env ».
  Priorité : clé des Paramètres, puis variable `web.env` (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `COCKPIT_CHAT_API_KEY`,
  `COCKPIT_STT_API_KEY`, `COCKPIT_TTS_API_KEY`, ou leur variante `_FILE`).
- **Tester** vérifie la clé et la configuration du fournisseur choisi.

Sans clé, la vue affiche « Clé … manquante » et rien ne plante.

## Sécurité de la clé
`POST /api/voice/session` (protégé par le mot de passe du site) crée un **jeton éphémère** Gemini
(`/v1beta/auth_tokens`, 1 usage, 30 min, connexion à ouvrir sous 2 min) verrouillé sur le modèle, les consignes et
les outils. Le navigateur ouvre la WebSocket Live avec ce jeton ; la clé ne quitte jamais le serveur.

## Architecture
- `voice-settings.cjs` : réglages et clés. `voice-providers.cjs` : fournisseurs (`gemini`, `openai`, `chat`).
- `assistant-web.cjs` : recherche et lecture de pages. `cockpit-knowledge.cjs` : recherche et lecture de la documentation et du code de Cockpit (CO-134). `public/voice/chat.js` : conversation écrite.
- `voice.cjs` : routes (dont conversations et flux `/api/voice/chat`), consignes écrit/oral, déclaration
  unique des outils en JSON Schema neutre, exécution des outils Projets via `projects.voice` (API agents et gestes
  existants : `launch`, `accept`, `deployTask`, `deleteTask`).
- `public/voice/settings.js` : panneau Paramètres › Assistant.
- `public/voice/providers.js` : adaptateurs (Gemini Live, OpenAI Realtime, chaîne texte) avec une interface commune (audio, texte, outils,
  transcriptions, interruption). `audio.js` + `mic-worklet.js` : micro PCM 16 kHz, lecture PCM 24 kHz.
- `public/voice/tools.js` : outils exécutés dans la page avec la connexion Home Assistant (appareils, météo,
  transports, listes de courses) et le lecteur radio ; les outils Projets passent par `POST /api/voice/tool`.
- `public/voice/voice.js`, `public/voice.css` : vue plein écran façon terminal (CO-97) — pluie de chiffres et œil ASCII,
  visualiseur 32 barres sur panneau noir, terminal flottant repliable (Alt+T), bandeau de télémétrie (indicateurs par
  priorité selon la largeur de l’écran, glitch quand l’œil déraille).
- `public/voice/eye.js` : composant `<voice-eye>` (un canvas WebGL, atlas de glyphes) ; API `setState(état)`,
  `setAmplitude(0..1)`, `wake()`, `glance(x, y)`, `setFrame(zone)`, `metrics()`, `vanish()`. En connexion et en veille l’œil
  est caché dans le mur de chiffres ; il en sort en le déchirant. Clic sur l’œil : sursaut (3 clics : il s’agace) ;
  clic sur le mur : onde et coup d’œil. Rarement, une pupille en fente ou un glitch.
- `public/voice/gaze.js` : moteur de regard pur et testable (saccades, fixations, micro-tremblements, clignements,
  états écoute / réfléchit / parle / veille / erreur). `public/voice/hud.js`, `public/voice/terminal.js` : mise en forme
  et rendu du terminal (prompt, tag `#voix`, outils en arbre avec latence, réponses `>>`).

## Actions sensibles
Lancer, valider, déployer, supprimer une tâche, piloter un appareil, retirer un article : le premier appel répond
« confirmation_requise » et une carte Confirmer/Annuler s’affiche. L’action n’est exécutée que si, **après** la
question de l’assistant, l’utilisateur dit un « oui » explicite (transcription de sa voix, sans négation) ou touche
« Confirmer ». Le serveur refuse un outil sensible qui n’a pas suivi ce chemin.

## Assistant complet de Cockpit (CO-134)

### Questions sur Cockpit
`cockpit_chercher` (recherche plein texte, accents et casse ignorés, documentation d’abord) et `cockpit_lire` (passage
de 300 lignes au plus) lisent la documentation et le code **de l’instance qui tourne** (`cockpit-knowledge.cjs`). Le
sommaire de `docs/` est donné dans les consignes. Liste blanche en lecture seule : jamais `web.env`, les fichiers
`.env`, `data/`, `.git`, les dépendances embarquées, les jeux ni les tests.

L’assistant répond lui-même : « comment garder ma config d’un PC à l’autre ? » donne la réponse (les préférences sont
synchronisées par le compte Home Assistant) au lieu d’une tâche de documentation. Pour une question de faisabilité :
ce qui est possible aujourd’hui et comment (chemin dans l’interface), sinon ce qui manque et comment le faire ; il
propose seulement ensuite d’en faire des tâches, sans les créer.

### Listes du tableau de bord
- **To-do** (`todo_lire`, `todo_ajouter`, `todo_terminer`) : le module To-do (échéance, importance).
- **Courses** (`courses_lire`, `courses_ajouter`, `courses_retirer`) : le module Courses de Cockpit et les listes Home
  Assistant (Bring…). `courses_ajouter` accepte plusieurs articles séparés par des virgules ; il écrit dans la liste
  Home Assistant de courses quand elle existe (comme avant), sinon — ou si l’on dit « Cockpit » — dans le module Courses.
Ces outils s’exécutent dans la page (`sources.lists`, fourni par `app.js`) : même enregistrement, même
synchronisation entre appareils et même rendu que l’interface.

### Musique et données
- **Spotify** (`musique_etat`, `musique_jouer`, `musique_commande`) : par le Spotify relié à Cockpit
  (Paramètres › Spotify). `musique_jouer` cherche titre, artiste, album ou playlist et joue sur l’appareil actif, ou
  sinon le premier appareil Spotify Connect disponible.
- **À traiter**, **À venir**, **serveur Proxmox** (`cockpit_a_traiter`, `cockpit_a_venir`, `serveur_etat`) : mêmes
  données que les modules (cache des modules), allégées pour le modèle (sans liens d’action ni images).

### D’une demande à des tâches lancées
1. L’assistant reformule la demande, puis `projets_proposer_taches` propose 2 à 6 tâches (titre, consignes, attendu,
   priorité). Il réutilise la consigne du bouton « Découper » (`task-kit.cjs` : `splitPrompt`/`parseSplit`) avec le
   contexte du projet (`projects.voice.proposalContext` : description, CLAUDE.md, README, fichiers suivis, tâches déjà
   ouvertes). **Rien n’est créé.** Même proposition par `POST /api/voice/split-proposal` (`{ projet, demande }`).
2. L’utilisateur retient ou modifie les propositions ; `projets_creer_et_lancer` est une **action sensible** : carte
   Confirmer/Annuler, ou « oui » explicite après la question, exactement comme pour lancer ou déployer une tâche, y
   compris sur un projet sensible. Le serveur la refuse sans cette confirmation.
3. Les tâches sont toutes créées dans **À faire**, puis lancées **une seule à la fois par projet** : la file de Projets
   fait attendre les suivantes (Claude Code, Codex) ; sans file (OpenClaw), seule la première part — et si son
   lancement échoue, la suivante est essayée.
4. Réponse courte, sans jargon : codes créés, ce qu’on pourra tester (bouton, page, adresse), réglages utiles, détail
   dans la tâche.

Le **projet par défaut** des tâches se choisit dans Paramètres › Assistant (sinon l’assistant demande le projet).

## Limites connues
- Micro : HTTPS obligatoire ; refus ou absence de micro → message clair et mode écrit.
- Domotique, météo, trains et courses viennent de Home Assistant connecté sur l’appareil.
- Une session Live finit par expirer : « Reprendre » en ouvre une nouvelle (l’historique n’est pas transmis).
