# Architecture

Cockpit est un unique processus Node.js (`server.js`) sans dépendance npm. Il sert les fichiers de `public/` (modules JavaScript natifs, sans étape de construction) et des API JSON. L’état est conservé dans des fichiers JSON (`data/`, et un dossier d’état hors du dépôt) : il n’y a pas de base de données.

## Vue d’ensemble

```mermaid
flowchart LR
  subgraph Clients
    B[Navigateur / PWA iOS]
    T[Tablette<br/>page servie par HA]
    W[Application Windows<br/>Electron]
    X[Panneau Brave]
  end
  subgraph Serveur["server.js (Node)"]
    S[Fichiers statiques<br/>public/]
    P["/api/projects/*<br/>projects.cjs"]
    V["/api/voice/*<br/>voice.cjs"]
    I["/api/iptv/*<br/>iptv.cjs"]
    R["/api/feedme/*<br/>rss.cjs + passerelle FeedMe"]
    H[Applications hébergées<br/>hosted-apps.cjs, godseye.cjs]
    A["/agent/v1/<br/>agent-access.cjs :3890"]
  end
  HA[(Home Assistant)]
  GH[(GitHub)]
  D[(Deployer)]
  CL[[Claude Code / Codex CLI]]
  OC[(OpenClaw)]
  B & W & X --> S
  B -- WebSocket direct --> HA
  T -- WebSocket direct --> HA
  T -- relay.cjs :3889 --> Serveur
  P --> CL
  P -- git clone / push --> GH
  P -- HTTP + jeton --> D
  D -- clone --> GH
  P -. mode local .-> OC
  A --> P
  MCP[mcp/cockpit-projets.cjs] --> A
```

- **Home Assistant** est joint directement par le navigateur (client WebSocket `public/vendor/ha.js`) : le serveur ne relaie pas les commandes de la maison. Il ne garde que le jeton mémorisé (`/api/ha-session`).
- **Projets** : le serveur lance lui-même les CLI Claude Code ou Codex dans un worktree Git par tâche, suit leur flux, puis fusionne/pousse vers GitHub au clic « Déployer ». Deployer clone ensuite depuis GitHub et publie.
- **Mode local / mode serveur** : `COCKPIT_SERVER_MODE=1` impose le mot de passe, désactive le moteur OpenClaw des Projets, la passerelle FeedMe (les agents OpenClaw sont alors servis par `agents/`), le relais tablette et l’accès agents sur 3890 (voir [SERVER-WEB.md](SERVER-WEB.md)).

## Composants serveur (racine du dépôt)

| Fichier | Rôle |
| --- | --- |
| `server.js` | Serveur HTTP : authentification (mode serveur), contrôle hôte/origine, routage vers les modules ci-dessous, fichiers statiques de `public/` |
| `web-session.cjs` | Page de connexion, cookie de session signé `cockpit_session`, limitation des essais |
| `projects.cjs` | Projets, tâches, exécutions, déploiement, rollback, programmation, routes `/api/projects/*` et `/agent/v1/` |
| `projects-publish.cjs`, `projects-deployer.cjs`, `projects-manual.cjs`, `projects-agent-api.cjs`, `projects-common.cjs` | Parties de `projects.cjs` : publication et retours en arrière, service de déploiement, boutons manuels (relecture, vérification, découpage), API des agents, constantes communes |
| `direct-harness.cjs` | Préparation des worktrees, limites d’exécution, parallélisme (`COCKPIT_MAX_PARALLEL`) |
| `agent-runner.cjs` | Exécuteur détaché : garde un agent en marche pendant un redémarrage de Cockpit (échanges par fichiers dans `data/agent-runs/`) |
| `task-archive.cjs` | Rangement des échanges des tâches terminées depuis 3 jours dans `data/archive/` |
| `claude-direct.cjs`, `codex-direct.cjs` | Lancement des CLI `claude -p --output-format stream-json` et `codex exec --json` |
| `claude-models.cjs`, `claude-usage.cjs` | Catalogue des modèles du CLI, quota de l’abonnement Claude |
| `task-env.cjs`, `applications-runtime.cjs` | Environnement des exécutions, contexte « Applications » (`COCKPIT_APPLICATIONS=1`) |
| `project-claudemd.cjs`, `project-docs.cjs`, `project-agent.cjs` | `CLAUDE.md` généré, tâche « Documenter sur GitHub », profil des agents OpenClaw |
| `workspace.cjs`, `github-repos.cjs`, `project-bootstrap.cjs` | Clone des dépôts, création de dépôt via `gh`, squelette d’un projet neuf |
| `deployer-client.cjs`, `project-deploy.cjs` | Client de l’API Deployer, validation des réglages de déploiement |
| `attachments.cjs` | Pièces jointes des tâches (`data/attachments/`) |
| `agents/` | Service agents OpenClaw intégré (CO-120) : client de passerelle, conversations et sessions, boîte de réception, quotas ; servi sous `/api/feedme/agents/*` et `/api/feedme/ai-usage*` en mode serveur (ou `COCKPIT_AGENTS=native` en local), données dans `<COCKPIT_STATE_DIR>/agents` |
| `agent-access.cjs`, `agents-hub.cjs` | Accès des agents sur le port 3890 ; passerelle agents autonome (voir [agents-server.md](agents-server.md)) |
| `voice.cjs`, `voice-settings.cjs`, `voice-providers.cjs`, `assistant-web.cjs` | Assistant écrit/vocal, réglages, fournisseurs, recherche web |
| `rss.cjs` | Lecture des flux RSS par le serveur |
| `iptv.cjs` | Sources TV, guide XMLTV, relais signé des flux |
| `games.cjs` | Bibliothèque de jeux (page Jeux), visuels envoyés, temps de jeu ; routes `/api/games/*` (voir [JEUX.md](JEUX.md)) |
| `hosted-apps.cjs`, `godseye.cjs`, `openradio.cjs` | Applications auto-hébergées derrière l’authentification Cockpit |
| `relay.cjs` | Relais authentifié pour la tablette (mode local, port 3889) |
| `desktop.cjs`, `desktop-preload.cjs`, `desktop-features.cjs`, `desktop-games.cjs`, `launch-desktop.js` | Application Electron (modes local et client) |
| `mcp/cockpit-projets.cjs` | Serveur MCP (stdio) donnant à Claude Code/Codex les outils `projets_*` |

## Interface (`public/`)

| Fichier | Rôle |
| --- | --- |
| `index.html`, `app.js` | Point d’entrée, navigation, composition des pages, paramètres |
| `shell.js`, `dock.js` | Structure de page par profil, rail/dock éditable |
| `modules.js`, `native-renderers.js`, `feedme-components.js` | Catalogue des modules et leurs rendus |
| `data.js`, `ha-actions.js`, `ha-session.js`, `rooms.js`, `proxmox.js` | Sources de données, commandes et pièces Home Assistant |
| `expected-state.js` | État affiché dès l’envoi d’une commande, remplacé par l’état réel ou annulé si elle échoue |
| `layers.js` | Ce qui s’ouvre par-dessus une page (fenêtre, article, jeu, conversation) : geste « retour », toucher à côté, saisie en cours |
| `home-grid.js`, `home-editor.js`, `home-display.js` | Grille tablette, mode édition, en-tête |
| `preferences.js`, `account-sync.js` | Préférences par profil, synchronisation dans le compte HA (horodatage par jeu de données : la version la plus récente l’emporte en cas de conflit ; une modification en attente après une coupure ou une erreur est renvoyée d’elle-même) |
| `projects.js`, `projects-*.js`, `task-chat.js`, `todo.js` | Page Projets (conversations, fil d’une tâche, déploiement), conversation d’une tâche, module To-do |
| `settings.js` | Paramètres, en quatre sections |
| `voice/` | Assistant écrit et vocal (`chat.js`, `voice.js`, `providers.js`, `tools.js`, `settings.js`, audio) |
| `tv.js`, `radio.js` | Pages TV et lecteur radio |
| `games.js`, `games.css` | Page Jeux (lanceur façon Steam) |
| `themes.css`, `instrument.css`, `styles.css`, `design/` | Thèmes et feuilles de style (copies des projets d’origine dans `design/`) |
| `vendor/` | Client HA et rendus repris de HomeDashboard, `hls.min.js`, `mpegts.min.js` |
| `integrations/feedme/` | Composants repris de FeedMe |
| `login-guard.js`, `boot-guard.js` | Rechargement vers la connexion, garde de démarrage |
| `touch-guard.js` | Écran tactile : pas de zoom de page (pincement Safari), feuilles refermables en les tirant, `body.kb-open` quand le clavier est ouvert |
| `manifest.json`, `brand/`, `pwa.css` | Application écran d’accueil (PWA) |

## Structure du dépôt

```text
.
├── server.js, *.cjs        serveur et modules métier (voir ci-dessus)
├── public/                 interface servie telle quelle
├── mcp/                    serveur MCP des agents
├── scripts/                installation, publication tablette, captures, construction Windows
├── deploy/                 service systemd, modèle d’environnement, recettes Compose des applications
├── extensions/brave/       extension du panneau latéral Brave
├── tests/                  tests node:test, faux binaires et faux Deployer (helpers/, fixtures/)
├── docs/                   documentation
├── ORIGINS.md              provenance des éléments repris de FeedMe et HomeDashboard
└── data/                   état local (ignoré par Git)
```

`scripts/` :

| Script | Rôle |
| --- | --- |
| `install-web-service.sh` | Installation idempotente du service `cockpit-web` (voir [SERVER-WEB.md](SERVER-WEB.md)) |
| `start-service.js` | Démarrage en arrière-plan (`npm run browser`) |
| `export-tablet.js`, `publish-tablet.js`, `relay-runtime.js` | Export et publication de l’interface tablette, `public/runtime.json` |
| `visual-check.cjs` | Captures Chromium headless et inspection (erreurs console, débordements) |
| `applicationctl.cjs` | Pilotage de Deployer pour les applications (voir [APPLICATIONS.md](APPLICATIONS.md)) |
| `openclaw-skill.js` | Génère la compétence OpenClaw `cockpit-projets` |
| `build-windows.js`, `pwa-icons.js` | Construction Windows, icônes PWA |

## Points d’entrée HTTP

Toutes les routes passent par `server.js`. En mode serveur, tout (sauf manifeste et icônes PWA) exige la session ou HTTP Basic ; les écritures d’API exigent une origine de confiance.

| Route | Rôle |
| --- | --- |
| `GET /` et fichiers de `public/` | Interface |
| `POST /login`, `POST /logout` | Connexion par mot de passe (mode serveur) |
| `GET /server-config.js` | Indique au navigateur si le mode serveur est actif |
| `GET /api/status` | État du serveur (mode, FeedMe détecté, adresse HA suggérée) |
| `GET/PUT/DELETE /api/ha-session` | Jeton Home Assistant mémorisé par le serveur |
| `/api/projects/*` | Projets et tâches (liste des routes ci-dessous) |
| `/api/voice/*` | Assistant : session, conversations, flux `/api/voice/chat`, outils |
| `/api/iptv/*` | Sources TV, chaînes, guide, relais `/api/iptv/s/<jeton>` |
| `/api/games/*` | Bibliothèque de jeux, sessions de jeu, visuels |
| `/api/feedme/*` | Veille RSS (servie par `rss.cjs`) ; agents et quotas servis par `agents/` en mode serveur ; en mode local, autres lectures relayées vers FeedMe (liste blanche `READS`/`allowed`) |
| `/openradio.html`, `/excalidraw.html`, `/worldmonitor.html`, `/godseye.html` | Pages des applications hébergées |
| `/agent/v1/*` (port 3890, mode local) | API des agents, clé par agent |

Routes `/api/projects/*` acceptées (`allowedRoute` dans `projects.cjs`) :

| Méthode | Chemin |
| --- | --- |
| GET | `state` (`?slim=1&full=<ids>` : contenu des échanges seulement pour les tâches citées), `agents`, `deploy-config`, `usage` |
| POST | `projects`, `tasks` |
| PATCH | `projects/<id>` |
| GET, POST | `projects/<id>/deploy` |
| POST | `projects/<id>/clone`, `agent-request`, `claude-md`, `docs`, `bootstrap`, `deploy-register`, `deploy-public` |
| GET, PATCH, DELETE | `tasks/<id>` |
| POST | `tasks/<id>/launch`, `accept`, `deploy`, `rollback`, `rewind`, `stop`, `respond` |
| POST, DELETE | `tasks/<id>/schedule` |
| POST | `tasks/<id>/attachments` ; GET, DELETE `tasks/<id>/attachments/<id>` |

Le détail fonctionnel du déploiement est dans [PROJETS-DEPLOIEMENT.md](PROJETS-DEPLOIEMENT.md).

## Accès des agents aux projets

Un agent (Claude, Codex, OpenClaw) peut créer et modifier projets et tâches, changer une tâche de colonne, archiver un projet et joindre des fichiers. Il ne peut ni lancer une exécution, ni valider, ni supprimer, ni déployer : ces gestes restent dans l’interface.

- **API** : `http://127.0.0.1:3890/agent/v1/` et l’adresse Tailscale de la machine sur le même port (mode local uniquement). Une clé par agent dans `data/agent-access.json` ; supprimer une entrée puis relancer le service régénère la clé.
- **MCP** : `node mcp/cockpit-projets.cjs --client claude|codex` expose `projets_ici`, `projets_lister`, `projets_agents`, `projets_tache`, `projets_creer_projet`, `projets_modifier_projet`, `projets_creer_tache`, `projets_modifier_tache`, `projets_joindre_fichier`.
- **OpenClaw** : `npm run agents:openclaw-skill` génère `data/openclaw-skill/cockpit-projets/SKILL.md`, à copier dans `~/.openclaw/skills/` du serveur OpenClaw.

## Données

| Emplacement | Contenu |
| --- | --- |
| `data/projects.json` | Projets, tâches, exécutions, état de déploiement (format versionné, migration automatique) |
| `data/archive/<tâche>.json` | Échanges des tâches terminées depuis 3 jours, relus à l’ouverture (copie d’avant le premier rangement : `projects.json.avant-archive`) |
| `data/agent-runs/` | Exécutions en cours hors du service, effacées une fois leur résultat enregistré |
| `data/attachments/` | Pièces jointes des tâches (10 Mo par fichier, 20 par tâche) |
| `data/agent-access.json` | Clés d’accès des agents |
| `data/claude-usage.json` | Cache du quota Claude |
| `data/feeds.json` | Flux RSS suivis par `rss.cjs` |
| `$COCKPIT_STATE_DIR` (défaut `~/.config/cockpit`) | `session-secret`, `ha-session.json`, `voice-settings.json`, `iptv.json`, `games.json` et `games/` (visuels), `assistant-conversations/`, `assistant-read.json` |
| Navigateur (`localStorage`, clés `mb.*`) | Dispositions, thème, dock, notes, préférences par appareil |
| Compte Home Assistant (`metaboard_dashboard_v1`) | Dispositions et préférences synchronisées |

`data/`, `dist/`, `.deploy/`, `.env*` et `node_modules/` sont ignorés par Git (`.gitignore`).
