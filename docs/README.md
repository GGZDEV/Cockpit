# Documentation de Cockpit

Point de départ : le [README du dépôt](../README.md) (présentation, démarrage rapide, tests).

## Comprendre

- [Architecture](ARCHITECTURE.md) — composants, flux de données (schéma), structure des dossiers, points d’entrée HTTP, accès des agents, données.
- [Provenance](../ORIGINS.md) — ce qui a été repris des projets FeedMe et HomeDashboard.
- [État de la reprise](PARITY.md) — fonctions FeedMe et Home Assistant réintégrées (état au 30 octobre 2026).

## Installer et configurer

- [Configuration](CONFIGURATION.md) — variables d’environnement (noms et rôle), fichiers de configuration et secrets hors dépôt.
- [Serveur web permanent](SERVER-WEB.md) — mode `COCKPIT_SERVER_MODE`, connexion, installation du service systemd, vérification.
- [Passerelle agents autonome](agents-server.md) — service `cockpit-agents` relié à OpenClaw.

## Exploiter

- [Exploitation et dépannage](EXPLOITATION.md) — modes de fonctionnement, commandes du service, sauvegarde, clients (tablette, iPhone, Brave, Windows), problèmes courants.
- [Centre de notifications](NOTIFICATIONS.md) — cloche, journal sans IA, filtres, Paramètres › Notifications, routes `/api/notifications`.
- [Applications : développer, installer et publier](APPLICATIONS.md) — hébergement CT113, recettes Compose, `applicationctl`.
- [Projets : création et déploiement](PROJETS-DEPLOIEMENT.md) — dépôt GitHub, Deployer, boutons Déployer / Clore / Retirer de la production, API `/api/projects/…`.

## Fonctions

- [Moteurs directs Claude Code et Codex](DIRECT-ENGINES.md) — sessions par tâche, worktrees, `CLAUDE.md`, limites, catalogue des modèles.
- [Assistant écrit et vocal](ASSISTANT-VOCAL.md) — l’assistant complet de Cockpit : questions sur l’application, listes, musique, maison, tâches de projet ; fournisseurs, sécurité des clés, actions sensibles.
- [TV en direct et application Windows](TV-ET-WINDOWS.md) — sources M3U/Xtream, guide XMLTV, relais, construction Windows.
- [Alignements : la Règle et le garde-fou](ALIGNEMENT.md) — régler soi-même marges, tailles et alignements dans Cockpit (Alt+Maj+R) ; l’audit des 72 vues lancé par `check.sh`.
- [Jeux — « Steam Cockpit »](JEUX.md) — bibliothèque de jeux toutes sources, détection et lancement depuis l’application Windows, temps de jeu.
- [God’s Eye View et applications intégrées](godseye.md) — God’s Eye, World Monitor, OpenRadio, Excalidraw.

## Captures d’écran

Dans [screenshots/](screenshots/), prises avec `scripts/visual-check.cjs` sur une instance locale avec un projet fictif :

| Fichier | Contenu |
| --- | --- |
| [accueil-tablette.png](screenshots/accueil-tablette.png) | Accueil en disposition Tablette (sans Home Assistant connecté) |
| [accueil-bureau-colonne.png](screenshots/accueil-bureau-colonne.png) | Mon bureau en disposition Bureau (colonne de modules, mode local) |
| [projets-tableau-kanban.png](screenshots/projets-tableau-kanban.png) | Tableau des tâches À faire → Terminé |
| [projets-nouvelle-tache.png](screenshots/projets-nouvelle-tache.png) | Création d’une tâche (projet, moteur, modèle, effort) |
| [projets-telephone.png](screenshots/projets-telephone.png) | Projets sur téléphone |
| [parametres.png](screenshots/parametres.png) | Paramètres (disposition, thèmes, onglets par écran, Home Assistant, RSS, assistant) |
| [tv-sources.png](screenshots/tv-sources.png) | Page TV : ajout d’une source M3U ou Xtream |

## Historique

- [CHANGELOG](../CHANGELOG.md) — évolutions notables par date.
