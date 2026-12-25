# Configuration

Cockpit se configure uniquement par variables d’environnement. En mode serveur, elles sont lues dans `~/.config/cockpit/web.env` (fichier hors du dépôt, référencé par l’unité systemd ; modèle : [`deploy/cockpit-web.env.example`](../deploy/cockpit-web.env.example)). Aucune valeur secrète ne doit figurer dans le dépôt : les secrets sont donnés par des fichiers (`*_FILE`) en mode 0600.

Les réglages de l’assistant (fournisseur, modèles, voix, clés) se font de préférence dans **Paramètres › Assistant** ; les variables ci-dessous servent de valeurs par défaut.

## Serveur web

| Variable | Rôle |
| --- | --- |
| `PORT` | Port d’écoute (défaut 3888) |
| `HOST` | Adresse d’écoute (défaut `127.0.0.1` en mode local, `0.0.0.0` en mode serveur) |
| `COCKPIT_SERVER_MODE` | `1` = mode serveur web permanent (mot de passe, OpenClaw et services PC désactivés) |
| `COCKPIT_ALLOWED_HOSTS` | Noms/IP autorisés dans l’en-tête `Host`, séparés par des virgules |
| `COCKPIT_WEB_PASSWORD_FILE` | Fichier du mot de passe du site (**obligatoire** en mode serveur) |
| `COCKPIT_WEB_PASSWORD` | Mot de passe fourni directement (alternative au fichier, déconseillée) |
| `COCKPIT_STATE_DIR` | Dossier d’état hors du clone (défaut `~/.config/cockpit`) |

## Projets et moteurs

| Variable | Rôle |
| --- | --- |
| `COCKPIT_WORKSPACES` | Dossier des copies locales des dépôts (défaut : dossier parent de Cockpit) |
| `COCKPIT_CLAUDE_WORKTREES` | Dossier des worktrees de tâches (défaut `<COCKPIT_WORKSPACES>/.cockpit-worktrees`) |
| `COCKPIT_DIRECT` | `0` désactive les moteurs directs Claude Code et Codex (actifs par défaut) |
| `COCKPIT_CHECK_GATE` | `0` coupe tout le contrôle des tâches de CO-129 (check, file par projet, poussée de branche, déploiement automatique) : retour au comportement précédent |
| `COCKPIT_CODEX_DIRECT` | `0` désactive seulement Codex |
| `COCKPIT_MAX_PARALLEL` | Exécutions simultanées (1 à 8, défaut 2) |
| `COCKPIT_CLAUDE_BIN` | Chemin du CLI Claude Code (défaut `claude`) |
| `COCKPIT_CODEX_BIN` | Chemin du CLI Codex |
| `COCKPIT_CODEX_HOME` | `CODEX_HOME` dédié à Cockpit (défaut `~/.cockpit/codex-home`) |
| `CLAUDE_CONFIG_DIR` | Dossier de configuration Claude ; sert à lire le quota de l’abonnement (`.credentials.json`) |
| `COCKPIT_APPLICATIONS` | `1` = contexte d’hébergement « Applications » (réseau et Docker local pour les tâches Claude, mise en ligne automatique) ; voir [APPLICATIONS.md](APPLICATIONS.md) |
| `COCKPIT_CHROMIUM` | Chemin de Chromium pour `scripts/visual-check.cjs` (défaut `/usr/bin/chromium`) |
| `COCKPIT_VISUAL_DIR`, `COCKPIT_VISUAL_MIN_MB` | Dossier de sortie des captures (posé par Cockpit pour une exécution) et mémoire minimale requise |

## Déploiement et GitHub

| Variable | Rôle |
| --- | --- |
| `COCKPIT_DEPLOYER_URL` | Adresse de l’API Deployer |
| `COCKPIT_DEPLOYER_TOKEN_FILE` | Fichier du jeton d’API Deployer (sans jeton, le bouton Déployer est désactivé) |
| `COCKPIT_DEPLOYER_TOKEN` | Jeton fourni directement (alternative au fichier) |
| `COCKPIT_GITHUB_TOKEN` | Jeton facultatif transmis au GitHub CLI pour créer un dépôt, si `gh` n’est pas déjà connecté |
| `COCKPIT_PUBLIC_DOMAIN_SUFFIX` | Seul suffixe accepté pour un nom public (défaut `.ggz.ovh`) |

## Applications intégrées

| Variable | Rôle |
| --- | --- |
| `COCKPIT_GODSEYE_PORT` | Port local de God’s Eye View (active son proxy en mode serveur) |
| `COCKPIT_WORLDMONITOR_HOST`, `COCKPIT_WORLDMONITOR_UPSTREAM` | Nom public et adresse interne de World Monitor |
| `COCKPIT_OPENRADIO_HOST`, `COCKPIT_OPENRADIO_UPSTREAM` | Nom public et adresse interne d’OpenRadio (sinon renvoi vers openradio.space) |
| `COCKPIT_YOUTUBE_UPSTREAM` | Adresse du service du module YouTube (`deploy/youtube`), `http://127.0.0.1:3420` par défaut |
| `COCKPIT_EXCALIDRAW_HOST`, `COCKPIT_EXCALIDRAW_UPSTREAM` | Nom public et adresse interne d’Excalidraw (sinon message d’indisponibilité) |

## Module « À traiter » (CO-126)

File unique servie par `GET /api/inbox` (`inbox.cjs`, cache 60 s). Les tâches « À valider », les déploiements en échec et les alertes Home Assistant (session HA du serveur) fonctionnent sans réglage ; les autres sources restent « non configurées » tant que leurs variables manquent. Les clés sont des fichiers lus par le serveur, jamais envoyées au navigateur.

| Variable | Rôle |
| --- | --- |
| `COCKPIT_CAL_API_URL`, `COCKPIT_CAL_API_KEY_FILE`, `COCKPIT_CAL_URL` | API v2 de Cal.com (ex. `http://192.168.1.236:3321`), fichier de la clé `cal_…`, adresse publique pour les liens `/booking/<uid>` |
| `COCKPIT_PROXMOX_URL`, `COCKPIT_PROXMOX_TOKEN_FILE` | API Proxmox (ex. `https://192.168.1.253:8006`) et fichier du jeton `USER@REALM!ID=SECRET` (rôle PVEAuditor suffit) |
| `COCKPIT_PROXMOX_INSECURE=1`, `COCKPIT_PROXMOX_IGNORE` | Accepter le certificat autosigné de Proxmox ; vmid ignorés (`101,102`) pour les invités arrêtés volontairement |
| `COCKPIT_SEERR_URL`, `COCKPIT_SEERR_API_KEY_FILE`, `COCKPIT_SEERR_WEB_URL` | API Seerr (ex. `http://192.168.1.235:5055`), fichier de la clé API, adresse publique pour « Voir la demande » |

## Tuile « Serveur Proxmox » (CO-128)

Tout se règle dans **Paramètres › Serveur Proxmox** : adresse, identifiant et secret du jeton, certificat autosigné, seuil d’alerte stockage, ancienneté maximale des sauvegardes, VM/CT sans alerte de sauvegarde. Cockpit vérifie l’accès (`/version` puis `/cluster/resources`) avant d’enregistrer dans `<COCKPIT_STATE_DIR>/proxmox.json` (mode 600) ; le secret n’est jamais renvoyé au navigateur (champ vide = secret conservé). Ces réglages servent aussi au module « À traiter » et passent avant les variables d’environnement (`COCKPIT_PROXMOX_URL`, `COCKPIT_PROXMOX_TOKEN_FILE`, `COCKPIT_PROXMOX_INSECURE`, `COCKPIT_PROXMOX_IGNORE`), qui ne servent plus que de repli. Routes : `GET /api/proxmox` (données de la tuile), `GET|PUT|DELETE /api/proxmox/settings`, `POST /api/proxmox/settings/test`. Instantané gardé 30 s (`?refresh=1` au plus toutes les 10 s), SMART, mises à jour apt et contenu des stockages de sauvegarde gardés 10 min ; la tuile relit toutes les 45 s tant qu’elle est affichée.

- Jeton, depuis l’interface Proxmox : Datacenter › Permissions › API Tokens › Add (Token ID `cockpit`, « Privilege Separation » cochée), puis Datacenter › Permissions › Add › API Token Permission : chemin `/`, rôle **PVEAuditor** (lecture seule : Sys.Audit pour SMART/ZFS/apt, Datastore.Audit pour les archives vzdump). La même aide est dépliable dans la carte des Paramètres.
- Routes lues : `/cluster/resources`, `/nodes/<n>/status`, `/nodes/<n>/disks/{zfs,list,smart}`, `/nodes/<n>/tasks?typefilter=vzdump`, `/nodes/<n>/apt/update`, `/nodes/<n>/storage/<s>/content?content=backup`. Une route refusée n’empêche pas l’affichage : elle est listée sous « Données partielles » dans le détail.
- Alertes : nœud hors ligne, datastore au-delà du seuil réglé (85 % par défaut ; > 95 % critique), pool ZFS ≠ ONLINE, disque SMART FAILED, sauvegarde absente, en échec ou plus ancienne que le nombre de jours réglé (7 par défaut), sauf VM/CT ignorés.
- Température du nœud : l’API Proxmox ne la fournit pas ; affichée si Home Assistant expose un capteur de température du nœud.
- API absente ou injoignable : rendu Home Assistant d’origine avec le badge « données HA » (raison au survol).

## Module « À venir » (CO-127)

Prochains épisodes et sorties servis par `GET /api/upcoming` (`upcoming.cjs`, cache 20 min, `?refresh=1` au plus toutes les 30 s). Le navigateur ne reçoit que titres, dates, statuts et liens.

**Réglage sans ligne de commande : Paramètres › Médias.** Seul Seerr est nécessaire : adresse de l’API (proposée : `http://192.168.1.235:5055`), adresse publique facultative pour les liens, clé API (collée une fois, en écriture seule : le formulaire ne la renvoie jamais), bouton **Tester**. Avec cette clé (celle de l’administrateur), Cockpit lit `GET /api/v1/settings/sonarr` de Seerr et interroge **tous les serveurs Sonarr qui y sont déclarés** (HD, 4K…), avec leurs propres clés, qui restent sur le serveur. L’adresse est celle que voit Seerr ; un nom local (`localhost`, nom de conteneur sans point) est remplacé par l’hôte de Seerr ; `externalUrl` sert aux liens. Liste gardée 5 minutes. Un même épisode suivi par deux serveurs ne fait qu’une ligne (non « en retard » s’il est téléchargé sur l’un d’eux), avec un lien vers chaque serveur. Un serveur en panne n’empêche pas les autres (note dans « Sources »). Un Sonarr que Seerr ne connaît pas peut être ajouté dans le volet replié « Sonarr non relié à Seerr ». Enregistré sur le serveur dans `<COCKPIT_STATE_DIR>/media-settings.json` (0600, hors du clone), commun à tous les appareils, pris en compte immédiatement (caches de « À venir » et « À traiter » vidés). Routes : `GET|PUT /api/media-settings`, `POST /api/media-settings/test`. Ces réglages sont aussi ceux de la source « Streaming » du module « À traiter ».

Repli facultatif dans `web.env` (utilisé seulement pour ce qui n’est pas réglé dans les Paramètres) :

| Variable | Rôle |
| --- | --- |
| `COCKPIT_SONARR_URL`, `COCKPIT_SONARR_API_KEY_FILE` (ou `COCKPIT_SONARR_API_KEY`), `COCKPIT_SONARR_WEB_URL` | API Sonarr (ex. `http://192.168.1.235:8989`), fichier de la clé API (Sonarr › Settings › General), adresse publique pour les liens `/series/<slug>` (sinon l’adresse de l’API) |
| `COCKPIT_SEERR_URL`, `COCKPIT_SEERR_API_KEY_FILE`, `COCKPIT_SEERR_WEB_URL` | Les mêmes que pour « À traiter » : API Seerr, fichier de la clé (Seerr › Paramètres › Général), adresse publique pour `/movie/<id>` et `/tv/<id>` |

- **Sonarr** (chaque serveur) : `/api/v3/calendar?start&end&includeSeries=true` de J-30 à J+30, séries et épisodes suivis seulement. Un épisode diffusé sans fichier porte le badge « en retard » ; plusieurs épisodes d’une même saison publiés ensemble forment une ligne (`S01E01–E08`).
- **Seerr** : demandes (`/api/v1/request?filter=all`, sauf refusées) et watchlist (`/api/v1/discover/watchlist`, celle du compte de la clé API, c’est-à-dire l’administrateur Seerr). Les dates viennent des fiches TMDB que Seerr sert lui-même (`/api/v1/movie/:id` : sortie ou sortie numérique/physique à venir ; `/api/v1/tv/:id` : `nextEpisodeToAir`) — aucune clé TMDB n’est nécessaire. Si la watchlist échoue, les demandes restent affichées avec une note dans « Sources ». Une série suivie dans Sonarr n’apparaît qu’une fois (Sonarr donne l’heure exacte).
- Lien **Jellyfin** : ouvre la page Streaming de Cockpit sur la recherche du titre, seulement si la série ou le film y est déjà (au moins un épisode téléchargé, ou disponible selon Seerr).

## Assistant écrit et vocal

| Variable | Rôle |
| --- | --- |
| `GEMINI_API_KEY` / `GEMINI_API_KEY_FILE` | Clé Gemini (jamais envoyée au navigateur : jeton éphémère) |
| `OPENAI_API_KEY`, `COCKPIT_CHAT_API_KEY`, `COCKPIT_STT_API_KEY`, `COCKPIT_TTS_API_KEY` (ou `*_FILE`) | Clés des autres fournisseurs |
| `COCKPIT_VOICE_PROVIDER` | Fournisseur vocal par défaut : `gemini`, `openai` ou `chat` |
| `GEMINI_LIVE_MODEL`, `GEMINI_LIVE_VOICE`, `GEMINI_LIVE_API_VERSION` | Réglages par défaut de Gemini Live |
| `OPENAI_REALTIME_MODEL`, `OPENAI_REALTIME_VOICE`, `OPENAI_BASE_URL` | Réglages par défaut d’OpenAI Realtime |
| `COCKPIT_TEXT_ENGINE`, `COCKPIT_TEXT_MODEL` | Moteur (`gemini` ou `chat`) et modèle de la conversation écrite |
| `COCKPIT_CHAT_BASE_URL`, `COCKPIT_CHAT_MODEL` | Serveur compatible OpenAI (Ollama, LM Studio…) |
| `COCKPIT_SEARCH_ENGINE`, `COCKPIT_SEARXNG_URL` | Moteur de recherche web et adresse SearXNG |

Les clés saisies dans les Paramètres ont priorité sur ces variables. Détails : [ASSISTANT-VOCAL.md](ASSISTANT-VOCAL.md).

## Publication tablette, clients et passerelles

| Variable | Rôle |
| --- | --- |
| `COCKPIT_PUBLIC_SOURCE` | Export propre des fichiers publics d’un commit pour `npm run deploy:tablet` |
| `COCKPIT_URL` | Application Windows : adresse du Cockpit hébergé (sinon demandée au premier lancement) |
| `COCKPIT_TOKEN`, `COCKPIT_CLIENT` | Serveur MCP : clé d’accès agent et nom du client (`claude` ou `codex`) |
| `BACKEND_DIR`, `AGENTS_DATA_DIR`, `HA_ORIGIN`, `AGENTS_HOST`, `AGENTS_PORT` | Passerelle agents autonome `agents-hub.cjs` (voir [agents-server.md](agents-server.md)) |
| `ELECTRON_VERSION`, `ELECTRON_BUILDER_VERSION` | Versions utilisées par `npm run build:windows` |

## Fichiers de configuration du dépôt

| Fichier | Rôle |
| --- | --- |
| `deploy/cockpit-web.env.example` | Modèle de `web.env` (valeurs d’exemple, aucun secret) |
| `deploy/cockpit-web.service.in` | Modèle de l’unité systemd, complété par `scripts/install-web-service.sh` |
| `deploy/cockpit-agents.service` | Unité de la passerelle agents autonome |
| `deploy/config.json` | Cible de la publication tablette (dépôt HomeDashboard, sous-dossier `metaboard`) |
| `public/runtime.json` | Adresses HA/relais propres à chaque machine (réécrit au démarrage en mode local) |
| `deploy/<application>/application.json` | Recettes Deployer des applications compagnons |

## Fichiers secrets (hors dépôt)

| Fichier | Contenu |
| --- | --- |
| `~/.config/cockpit/web-password` | Mot de passe du site |
| `~/.config/cockpit/deployer-token` | Jeton d’API Deployer |
| `~/.config/cockpit/session-secret` | Secret de signature des sessions (créé par le serveur) |
| `~/.config/cockpit/ha-session.json` | Jeton Home Assistant mémorisé |
| `~/.config/cockpit/voice-settings.json`, `iptv.json` | Réglages et clés de l’assistant, sources TV |
| `data/agent-access.json` | Clés des agents |

Les authentifications `gh`, `claude` et `codex` restent dans leurs emplacements habituels ; Cockpit ne les copie pas.
