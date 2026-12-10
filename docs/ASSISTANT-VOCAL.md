# Assistant général de Cockpit (CO-56)

Bouton en bas à droite (au-dessus de la barre d’onglets sur téléphone) → **conversation écrite** plein écran, façon
ChatGPT : liste des conversations (gardées par le serveur, communes aux appareils), réponses en flux, markdown léger,
pastilles des outils utilisés, sources en liens. Pour tout ce qui n’est pas le travail d’une tâche de projet :
questions du quotidien, actualité (recherche web), questions sur Cockpit et actions (maison, radio, courses, point sur
les projets, création de tâche). Une demande de développement est redirigée vers une tâche du bon projet.

Le bouton micro du champ de saisie ouvre le **mode vocal** dans la même conversation : il reçoit le contexte écrit et,
au retour, sa transcription s’ajoute au fil (marquée 🎙).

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
- `assistant-web.cjs` : recherche et lecture de pages. `public/voice/chat.js` : conversation écrite.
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

- `public/easter-egg/boss-eye/` (CO-100) : easter egg « Boss Eye ». 10 clics sur la pupille (< 1,2 s d’écart, hors parole
  et outil en cours) — l’œil se plisse, tressaute, rougit, le terminal avertit — puis boss fight dans la vue vocale.
  Commandes (écran affiché avant le premier combat et en pause) : ZQSD ou flèches (touches physiques, donc WASD en
  QWERTY), clic gauche maintenu = tir, clic droit = missile vers le curseur (souffle, recharge 4 s, efface les balles),
  Espace = dash invulnérable ; tactile : glisser + boutons dash / missile. Boucliers bleus à ramasser (2 max, un coup
  chacun). Trois phases : vert (pluie ciblée, laser, larmes), rouge (plus rapide, parfois deux attaques, spirale, mur de
  code, mini-yeux), rage (iris fissuré qui perd des éclats, laser balayant, clignements fréquents) ; plafond de
  projectiles par phase. L’œil dérive, puis se téléporte (repère à l’arrivée) ; il ne s’endort jamais pendant le jeu.
  `trigger.js` (compteur, seul fichier chargé d’avance), `game.js` (importé au lancement : boucle 60 Hz, rendu rAF, calque
  2D sur la grille de l’œil), `rules.js` (zones, dégâts, phases, machine à états, HUD, déplacements), `patterns.js`
  (attaques déclaratives `{ telegraph, duration, setup, spawn }`), `sfx.js` (sons synthétisés, coupés de 21 h à 8 h),
  `pool.js`, `bossConfig.js` (tout l’équilibrage). L’œil est piloté par `eye.control({ cx, cy, scale, pupil, tint, irr, … })`,
  le regard par `gaze.track(x, y)`. Après une victoire, `./boss` dans le terminal relance le jeu. `?bossdebug` : hitbox,
  zone de l’œil, phases 1/2/3, invincibilité (I), bouclier (B), explosion au curseur (X).
## Actions sensibles
Lancer, valider, déployer, supprimer une tâche, piloter un appareil, retirer un article : le premier appel répond
« confirmation_requise » et une carte Confirmer/Annuler s’affiche. L’action n’est exécutée que si, **après** la
question de l’assistant, l’utilisateur dit un « oui » explicite (transcription de sa voix, sans négation) ou touche
« Confirmer ». Le serveur refuse un outil sensible qui n’a pas suivi ce chemin.

## Limites connues
- Micro : HTTPS obligatoire ; refus ou absence de micro → message clair et mode écrit.
- Domotique, météo, trains et courses viennent de Home Assistant connecté sur l’appareil.
- Une session Live finit par expirer : « Reprendre » en ouvre une nouvelle (l’historique n’est pas transmis).
