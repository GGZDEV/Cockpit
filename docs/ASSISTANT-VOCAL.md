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

- `public/easter-egg/boss-eye/` (CO-100) : easter egg « Boss Eye ». 10 clics sur la pupille (< 1,2 s d’écart, hors parole
  et outil en cours) — l’œil se plisse, tressaute, rougit, le terminal avertit — puis boss fight dans la vue vocale.
  Commandes (écran affiché avant le premier combat et en pause) : ZQSD ou flèches (touches physiques), clic gauche
  maintenu = tir, clic droit = missile (souffle multicolore, recharge 4 s), Espace = dash ; tactile : glisser + gros
  boutons regroupés en bas à droite (CO-108 : missile dans le coin avec anneau de recharge et visée automatique, dash à
  sa gauche, super au-dessus ; PV de l’œil × `INFINITE.touchHp`). Boucliers bleus à ramasser.
  Vies en grands cœurs ASCII en haut. Jeu infini orienté score (CO-106) : des phases générées à la suite
  (`procgen.js`, graine aléatoire à chaque partie, affichée en fin de partie). CO-108 : cycles de trois phases — deux
  yeux puis un élite ; le premier cycle est scripté : œil vert, puis il s’énerve sur place (rugissement, ondes de
  choc en anneaux, écran qui tremble) et devient vert piqué de rouge comme au déclenchement (`ctl.red`), puis la
  même chose en plus fort et il devient vraiment rouge : un élite sans design, qui bat comme un cœur
  (`look.pulse` : il gonfle, tremble, veines au même rythme, glitch bref) ; les flammes viennent aux élites suivants. Ensuite
  chaque œil tire au hasard sa couleur (`PALETTES`, parfois bicolore : iris d’une autre teinte) et, sans lien avec
  elle, trois attaques parmi les 50 de `patterns.js` (cinq pour un élite) ; son script les joue en boucle. Chaque
  attaque a une fiche (niveau 1–3 débloqué au fil des cycles, placement, règles d’équité : quadrillage seul, jamais
  deux rayons ensemble, seconde attaque toujours « légère »). Élites : trois designs dans le shader de l’œil
  (`ctl.aura` : flammes, orage d’éclairs, couronne de pointes), déclinés dans la couleur tirée (`ctl.auraColor`) ;
  abattu au ralenti, l’élite rend une vie. Œil rare multicolore (un élite sur ~`INFINITE.elite.rare`) : iris, design
  et tirs arc-en-ciel, score × `bonus.rareMul`, feu d’artifice multicolore quand il tombe. Difficulté croissante
  (`INFINITE` dans `bossConfig.js` : vitesse, cadence, PV, et attaques dures de plus en plus fréquentes). Arrivée
  d’un œil (`phase.entry`, `shift()` dans `game.js`) : il craque, le mur de chiffres se déchire sur le nouvel œil, ou
  il déboule en trombe de la gauche / droite / du haut / du bas ; un élite revient parfois par la fausse mort. Après
  le premier et le deuxième élite seulement (`INFINITE.fakeEnds`) : fausse fin (écran « TERMINÉ » avec score, « merci d’avoir joué », compte à rebours qui
  déraille, en-tête masqué) puis le mur se redéchire. Bonus de fin de phase (phase, sans dégât, rapidité), record
  dans `localStorage.bossEyeBest`. Attaques régulières, chacune avec sa « tête » d’œil et ses repères à l’écran.
  Rendu interpolé, œil à 60 im/s en jeu. Le shader de l’œil prend une teinte (`ctl.tintColor`, `ctl.tintColor2`).
  `trigger.js` (seul fichier chargé d’avance), `game.js` (importé au lancement), `rules.js`, `procgen.js`,
  `patterns.js` (attaques `{ telegraph, duration, eye, setup, spawn }`), `sfx.js`, `pool.js`, `bossConfig.js`
  (équilibrage). `./boss` relance une fois la phase 3 passée. `?bossdebug` : hitbox, 1 ou K achever l’œil
  (phase suivante), 2 élite ensuite, 3 œil rare ensuite, 4 transition suivante (les fait défiler), O game over,
  I invincible, B bouclier, X explosion, F figer ; `__bossEye.setNext(fn)` retouche l’œil suivant.
  Fausse fin (CO-105, CO-108) : la pluie se fige, le mur de chiffres se redéchire (`ctl.reveal`), +1 vie.
  Difficulté graduelle (CO-105) : les bornes de `INFINITE` reprennent ses paliers (pause 1200 → 620 ms, plafond
  60 → 96 balles, vitesse ×1,3), atteintes progressivement, sans marche brutale d’une phase à l’autre.
  Game feel : tirs ennemis en glyphes denses (● O 0 ✦ ◉ ■ #, jamais de caractère fin), couleur pleine de la phase,
  lueur, halo sombre qui atténue la pluie autour (sprites pré-rendus) ; explosions en rampe @ # * + :, glyphes qui
  se transforment (O o ° ·), étincelles d’impact, traînées ; coup reçu : seulement une vignette rouge sur les
  bords (CO-108) ; œil touché : petite réaction de l’œil seul (éclat discret, recul, plisse), sans secousse ni
  vignette (le missile garde une légère secousse et un bref arrêt sur image), onde de choc qui déforme la grille (shader) ; bouton
  « CRT » (scanlines, vignette, rémanence du phosphore). Effets de mouvement coupés avec prefers-reduced-motion.
  Élite : œil enflammé (braises et flammes calculées dans le shader, par cellule) et quadrillage (traits
  horizontaux puis verticaux, seul à l’écran ; plus serré pour l’élite et les phases avancées). L’élite revient de la
  fausse mort directement en feu. Impacts : ✱ et tir écrasé, critique ✹ doré avec anneau, ricochet dévié sur la sclère,
  « clank » sur la paupière, barre de vie qui tressaute (et flashe sur un critique). Super (E / ★ / manette Y) : jauge remplie par frôlements et critiques,
  arrêt 200 ms, balles changées en bonus aspirés, rayon vers l’œil. Balles annulées en chaîne (onde depuis l’œil) au
  changement de phase, transformées en bonus aimantés (« ding » qui monte). Combo sonore (+1 demi-ton par coup),
  tir ±5 %, barre de vie à deux couches, chiffres cumulés avec « pop », œil qui plisse / serre la pupille / détourne
  le regard. Dernière vie : battement de cœur et musique étouffée ; œil < 10 % : tempo plus rapide, larmes rouges.
  Élite abattu : ralenti ×0,2, zoom, silence, explosion, averse de chiffres. Record battu : l’agent le commente. Tampon d’entrée 100 ms, manette (Gamepad
  API, vibrations), musique en couches avec ducking. Boucliers rares (1 max). `?bossdebug` : G remplit la super.
- Mode édition du Boss Eye (CO-109) : touche V en jeu, bouton « [V] apparence » de la pause (tactile), `./boss edit`
  dans le terminal (sans avoir débloqué `./boss`) ou `?bossedit`. Panneau de curseurs à droite, le jeu tourne derrière
  en écran test (invincible tant que le panneau est ouvert) : image (contraste, luminosité, saturation, teinte, flou,
  négatif), lueur (tirs, cœur blanc des balles, halo de l’œil, ombre des balles, bloom), œil & pluie (luminosités,
  vitesse de la pluie, glitch permanent et aléatoire), CRT (scanlines et leur pas, vignette, courbure, lueur des bords,
  rémanence, scintillement, grain, aberration chromatique), mouvement (vitesse du jeu, secousses, aberration des
  impacts), taille des balles (visuel seul). Écran test : mire (palettes, dégradé de gris, balles, glyphes), figer,
  coup, explosion, onde, glitch, salve, œil suivant / élite / œil rare. Préréglages, double-clic = valeur d’origine,
  copier / coller en JSON ; sauvegarde automatique dans `localStorage.bossEyeLook` (seules les différences), appliquée
  aussi en partie normale. `look.js` (paramètres, variables CSS `--bl-*`), `editor.js` (panneau), uniform `uLook` du
  shader (`eye.look`). Les valeurs par défaut reproduisent le rendu d’origine.
- Arcade cachée (CO-112) : `./arcade` (ou `./jeux`) dans le terminal de la vue vocale ouvre le hub — borne ASCII
  avec la liste des jeux et leurs records, jeux pas encore révélés en `??????` avec un indice, **indice d’omniscience**
  (0–100 points par jeu selon le record, rangs AVEUGLE → OMNISCIENT, l’œil prend la couleur du rang), **défi du jour**
  (D : même graine pour tout le monde ce jour-là, record du jour à part), mode attente qui fait défiler les records.
  ↑ ↓ choisir, Entrée jouer, E apparence, Échap fermer ; au doigt : toucher une ligne. Un jeu choisi dans le hub y
  revient en quittant. Chaque jeu se lance aussi directement (`./<cmd>`, `./<cmd> edit`, `./<cmd> daily`), même caché.
  `public/easter-egg/arcade/` : `registry.js` (jeux, commandes, records, révélation, omniscience, défi : pur, testé),
  `kit.js` (moteur commun : œil piloté, calque de glyphes, pas fixe 60/s, en-tête, journal, pause, fin, record,
  particules, sons, boutons tactiles, saisie mobile), `look.js` (réglages par jeu), `hub.js`. Jeux (règles pures dans
  `rules.js`, testées ; `?<id>debug` : `__arcade.advance(ms)`, `__arcade.game`) :
  - IRIS.BREAKER (`breakout`, `./breakout` `./casse-brique` `./iris`, CO-110 refondu) : casse-briques contre l’œil,
    briques à rôles (`@` explosive en chaîne, `#` acier, `0/1` binaire, `?` surprise, `%` qui se divise), lettres à
    collecter (EYE laser, OMNI aimant, SCAN efface une rangée), regard qui fait fondre la raquette immobile, briques
    invisibles pendant le clignement, combo géant au centre, boss tous les 5 niveaux (anneau de briques qui tourne
    autour de la pupille), ralenti sur la dernière brique. Record toujours dans `localStorage.breakoutBest`.
  - RÉTINE (`retina`, `./retine`) : Missile Command — l’œil fait pleuvoir du code sur six cellules, interceptions dont
    le souffle détruit le code en réactions en chaîne (×2, ×3…), souffle qui aveugle l’œil, bonus de vague.
  - PING-ŒIL (`pong`, `./pong`) : pong vertical contre la paupière de l’œil, qui prédit les trajectoires droites ;
    on marque avec l’effet, les rebonds, la frappe chargée ou pendant ses clignements.
  - TYPE://EYE (`type`, `./type`) : jeu de frappe, mots qui tombent dans la pluie, multiplicateur sans faute, mots
    corrompus / blindés / `sudo`, phrases-boss, accents pliés ; champ de saisie sur téléphone.
  - CORPS.FLOTTANTS (`floaters`, `./flottants`) : Asteroids dans un globe oculaire (sortie au point opposé du cercle),
    pupille trou noir, hyperespace = clignement.
  - NERF.OPTIQUE (`snake`, `./nerf`) : snake qui fuit le regard de l’œil (brûlure de la queue, multiplicateur de
    discrétion).
  - PANOPTIQUE (`panoptique`, `./panoptique`) : Pac-Man d’infiltration, gardiens à cône de vision, paupières qui
    ferment tous les yeux, balayage du grand œil, bonus discrétion.
  - HYPNOSE (`simon`, `./hypnose`) : Simon où l’œil regarde les zones (4, 6 puis 8) et triche (fausse piste,
    inversion, miroir, silence).
  - IRIS-TRIS (`tetris`, `./iristris`) : Tetris en puits carré ; l’œil fait pivoter la gravité de 90°, le tas
    retombe en cascade (lignes en chaîne).
  Révélation dans le hub : jeux de départ (IRIS.BREAKER, RÉTINE, PING-ŒIL), les autres par un score sur un autre jeu,
  par l’indice, ou dès qu’on les a lancés ; annoncée dans le journal en fin de partie (`[ UNLOCK ]`). Records sous
  `localStorage["arcade:<id>:best"]`, méta sous `arcade:meta`, défi sous `arcade:daily`.
- Mode édition par jeu (CO-112) : touche V, bouton « [V] apparence » de la pause ou de la fin, `./<cmd> edit`. Même
  panneau que le Boss Eye, mais réglages propres à chaque jeu (`localStorage["arcade:<id>:look"]`, seules les
  différences) : rendu (image, lueur, œil & pluie, CRT, mouvement) + groupe **perso** commun (couleur du jeu dont
  arc-en-ciel, taille des glyphes, volume, particules, taille de l’œil) et propre au jeu (skins de raquette, de balle,
  de blocs, de vaisseau, glyphes du code, styles de traînée, de murs, gammes…), préréglages, outils d’écran test.
  Le Boss Eye garde sa clé `bossEyeLook` et gagne aussi un groupe perso (vaisseau, tirs, couleur des tirs, volume).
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
