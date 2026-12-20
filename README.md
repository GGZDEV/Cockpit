# Cockpit

Cockpit est un tableau de bord personnel, en français, qui réunit dans une seule application web :

- **la maison** (Home Assistant : pièces, éclairage, température, scènes, caméras, courses, agenda, transports…) ;
- **la veille** (flux RSS lus par le serveur Cockpit, collections) ;
- **les projets** : un tableau de tâches confiées à des agents de développement (**Claude Code**, **Codex**, ou OpenClaw), avec publication par un service de déploiement dédié (Deployer) ;
- un **assistant** écrit et vocal, une page **TV en direct** et des applications auto-hébergées (God’s Eye, World Monitor, OpenRadio, Excalidraw).

Il est conçu pour un usage personnel sur un réseau domestique : un serveur Node.js sans dépendance npm, consulté depuis un PC, une tablette murale, un téléphone (application écran d’accueil iOS), un panneau latéral Brave ou une application Windows.

![Accueil en disposition Tablette](docs/screenshots/accueil-tablette.png)

| Projets : tableau des tâches | Projets : nouvelle tâche |
| --- | --- |
| ![Tableau Kanban des projets](docs/screenshots/projets-tableau-kanban.png) | ![Création d’une tâche pour Claude Code](docs/screenshots/projets-nouvelle-tache.png) |
| **Paramètres** | **Téléphone** |
| ![Paramètres](docs/screenshots/parametres.png) | ![Projets sur téléphone](docs/screenshots/projets-telephone.png) |

Les captures ont été prises sur une instance locale avec un projet fictif, sans Home Assistant connecté (d’où les modules vides). Autres captures : [docs/screenshots/](docs/screenshots/).

## Fonctionnalités

**Tableau de bord**
- Bibliothèque de 31 modules (`public/modules.js`), répartis en univers Maison, Quotidien, Veille, Agents et Système ; plusieurs instances d’un même module possibles.
- Quatre dispositions enregistrées séparément par navigateur : **Bureau**, **Tablette** (grille libre), **Téléphone** et **Compact** (panneau Brave).
- Trois thèmes : **Instrument** (par défaut), **Graphite** et **Verre**, avec couleur d’accent. Le thème ne change que couleurs, polices et fond.
- Mode édition : déplacement et redimensionnement des cartes, dock éditable (ordre, icônes, liens, séparateurs), onglets visibles par écran.
- Dispositions et préférences synchronisées dans le compte Home Assistant (clé `metaboard_dashboard_v1`), export/import JSON.

**Maison (Home Assistant)**
- Connexion directe du navigateur à Home Assistant par WebSocket (jeton longue durée ou session HA). Le jeton peut être mémorisé par le serveur pour les autres appareils.
- Pièces, éclairage, climat, capteurs, scènes, automatismes, caméras, lecteurs multimédias, listes de courses, agenda, transports, mises à jour, VM Proxmox.

**Projets et agents**
- Projets reliés à un dépôt GitHub (cloné sur le serveur, ou créé par Cockpit via le GitHub CLI).
- Chaque tâche est une conversation avec son agent, exécutée dans **sa propre branche et son propre worktree Git** (`cockpit/<code>-…`).
- Moteurs : Claude Code (choix du modèle et de l’effort), Codex, OpenClaw (mode local uniquement). Lancement programmé, pièces jointes, questions/autorisations de Claude relayées dans l’interface.
- Colonnes **À faire → En cours → À valider → Déployé → Terminé**, glisser-déposer.
- **Déployer** (fusion + push vers la branche de production, puis Deployer), **Clore**, **Annuler** (rollback par un commit d’annulation), **Revenir ici**.
- Quota de l’abonnement Claude affiché en tête des projets.
- Bouton « Documenter sur GitHub » qui prépare une tâche de documentation.
- Accès des agents (API `/agent/v1/` et serveur MCP `mcp/cockpit-projets.cjs`).

**Autres pages**
- Assistant écrit et vocal (Gemini Live, OpenAI Realtime ou modèle compatible OpenAI), recherche web via SearXNG.
- TV en direct (M3U/M3U8 ou Xtream Codes, guide XMLTV) relayée par le serveur.
- Pages God’s Eye, World Monitor, OpenRadio et Excalidraw (applications auto-hébergées affichées derrière l’authentification de Cockpit).

## Démarrage rapide

### Prérequis

- **Node.js 22 ou ultérieur** (aucune dépendance npm à installer, aucun `npm install` nécessaire).
- Facultatif selon les fonctions : Git, GitHub CLI (`gh`) authentifié, Claude Code CLI (`claude`) authentifié, Codex CLI, Chromium (captures), Docker (applications auto-hébergées).

### Mode local (poste de travail)

```bash
npm start
```

Ouvrir **http://127.0.0.1:3888** (`PORT` choisit un autre port). En mode local, le serveur écoute sur `127.0.0.1` et démarre aussi le relais tablette (port 3889) et l’accès des agents (port 3890, boucle locale et adresse Tailscale).

Autres lanceurs :

| Commande | Effet |
| --- | --- |
| `npm run desktop` (ou `Ouvrir Cockpit.cmd`) | Fenêtre Electron (Electron pris dans `../FeedMe/node_modules`, ou `npm install --no-save electron`) |
| `npm run browser` (ou `Cockpit pour Brave.vbs`) | Service en arrière-plan pour le panneau latéral Brave (`extensions/brave/`, à charger comme extension non empaquetée) |
| `npm run build:windows` | Installateur et version portable Windows dans `dist/windows/` (voir [TV et Windows](docs/TV-ET-WINDOWS.md)) |

### Mode serveur web (installation permanente)

Le mode `COCKPIT_SERVER_MODE=1` sert l’interface et les API sur une même origine, protégées par un mot de passe. Installation en service systemd utilisateur :

```bash
./scripts/install-web-service.sh --allowed-hosts <IP_DE_L_HOTE>,<NOM_DNS> --deployer-token-file <fichier-du-jeton>
```

Détails, connexion, vérification : [docs/SERVER-WEB.md](docs/SERVER-WEB.md).

### Configuration

Toute la configuration passe par des variables d’environnement (en mode serveur, fichier `~/.config/cockpit/web.env`, modèle dans [`deploy/cockpit-web.env.example`](deploy/cockpit-web.env.example)). Les secrets sont lus dans des fichiers hors du dépôt. Liste complète : [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

Home Assistant se connecte depuis **Paramètres → Home Assistant** (adresse et jeton longue durée).

## Tests

```bash
npm test                                  # tous les tests (node --test tests/*.test.js)
node --test tests/project-deploy.test.js  # un seul fichier
```

Les tests utilisent le lanceur de tests intégré à Node, de faux binaires Claude/Codex et un faux Deployer (`tests/helpers/`) : aucun appel réseau réel ni quota consommé.

Vérification visuelle (Chromium headless, mobile 390×844 et bureau 1440×900) :

```bash
node scripts/visual-check.cjs --out /tmp/captures --path / -- npm start
```

## Déploiement

- **Cockpit lui-même** tourne en service `cockpit-web.service` (unité générée depuis [`deploy/cockpit-web.service.in`](deploy/cockpit-web.service.in)). Sa publication est pilotée par Deployer, comme les autres projets.
- **Projets des utilisateurs** : Cockpit enregistre chaque projet auprès de **Deployer** (API HTTP sur le réseau local) qui clone, construit, publie et vérifie. Voir [docs/PROJETS-DEPLOIEMENT.md](docs/PROJETS-DEPLOIEMENT.md) et [docs/APPLICATIONS.md](docs/APPLICATIONS.md).
- **Interface tablette servie par Home Assistant** : `npm run deploy:tablet` (ou `publier.cmd`) exporte `public/` et le publie dans un sous-dossier `metaboard` du dépôt HomeDashboard (configuration dans [`deploy/config.json`](deploy/config.json)). `npm run export:tablet` produit seulement `dist/tablet`.
- **Applications compagnons** (recettes Docker Compose) : `deploy/excalidraw/`, `deploy/openradio/`, `deploy/searxng/`, `deploy/worldmonitor/`.

Exploitation courante et dépannage : [docs/EXPLOITATION.md](docs/EXPLOITATION.md).

## Documentation

Sommaire complet : **[docs/README.md](docs/README.md)**.

| Sujet | Document |
| --- | --- |
| Architecture, dossiers, points d’entrée | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Variables d’environnement et fichiers d’état | [docs/CONFIGURATION.md](docs/CONFIGURATION.md) |
| Exploitation et dépannage | [docs/EXPLOITATION.md](docs/EXPLOITATION.md) |
| Serveur web permanent | [docs/SERVER-WEB.md](docs/SERVER-WEB.md) |
| Projets, création de dépôt, déploiement | [docs/PROJETS-DEPLOIEMENT.md](docs/PROJETS-DEPLOIEMENT.md) |
| Moteurs Claude Code et Codex | [docs/DIRECT-ENGINES.md](docs/DIRECT-ENGINES.md) |
| Hébergement des applications (CT113) | [docs/APPLICATIONS.md](docs/APPLICATIONS.md) |
| Assistant écrit et vocal | [docs/ASSISTANT-VOCAL.md](docs/ASSISTANT-VOCAL.md) |
| Agent Cockpit (tâches en langage naturel) | [docs/AGENT-COCKPIT.md](docs/AGENT-COCKPIT.md) |
| TV en direct et application Windows | [docs/TV-ET-WINDOWS.md](docs/TV-ET-WINDOWS.md) |
| God’s Eye et applications intégrées | [docs/godseye.md](docs/godseye.md) |
| Passerelle agents autonome | [docs/agents-server.md](docs/agents-server.md) |
| Reprise de FeedMe / HomeDashboard | [docs/PARITY.md](docs/PARITY.md), [ORIGINS.md](ORIGINS.md) |
| Schéma vulgarisé (Excalidraw) | [docs/schema/](docs/schema/README.md) |
| Historique des évolutions | [CHANGELOG.md](CHANGELOG.md) |

## Licence

Projet privé (`"private": true` dans `package.json`), sans licence de diffusion déclarée. Les bibliothèques tierces embarquées gardent leur licence (voir [docs/TV-ET-WINDOWS.md](docs/TV-ET-WINDOWS.md) pour hls.js et mpegts.js, [ORIGINS.md](ORIGINS.md) pour les reprises).
