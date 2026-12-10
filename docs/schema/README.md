# Schéma vulgarisé de Cockpit

`public/schema/cockpit-vulgarise.excalidraw` (servi par Cockpit) : vue d’ensemble grand public de Cockpit (fonctions et technologies), à ouvrir dans l’Excalidraw hébergé par Cockpit (dock ✏️ ou `/excalidraw.html`) : menu ☰ → **Ouvrir** (Ctrl+O), choisir le fichier. Pour le récupérer : lien **Schéma Cockpit ⤓** sous le module Excalidraw du tableau de bord ou en haut de la page Excalidraw (`/schema/cockpit-vulgarise.excalidraw`). Le dessin reste ensuite dans le navigateur ; l’exporter à nouveau en `.excalidraw` pour mettre à jour ce fichier.

Contenu du schéma :

| Zone | Ce qu’elle résume |
| --- | --- |
| Cœur | Serveur Node.js maison, sans dépendance, état en fichiers JSON |
| Écrans | PC, tablette murale, téléphone (PWA), panneau Brave, application Windows |
| Tableau de bord | 31 modules, 4 dispositions, 3 thèmes, mode édition, synchronisation HA |
| Maison | Home Assistant en WebSocket direct : pièces, climat, caméras, courses, agenda, trains IDFM, Proxmox |
| Veille | RSS lu par le serveur, lecture en écran scindé |
| Assistant | Écrit et vocal (Gemini Live, OpenAI Realtime), recherche web SearXNG, actions confirmées |
| Détente | TV en direct (IPTV, guide XMLTV), programme foot Footao + scores ESPN, OpenRadio, Spotify |
| Projets & agents IA | Kanban, une tâche = une conversation avec Claude Code / Codex / OpenClaw dans sa branche Git |
| Mise en ligne | « Déployer » : fusion → GitHub → Deployer (Docker) avec vérification et retour arrière |
| Applis auto-hébergées | Excalidraw, World Monitor, God’s Eye, OpenRadio, SearXNG derrière l’authentification Cockpit |
| Sécurité | Mot de passe, session signée, secrets hors dépôt, jetons à usage unique |
| Briques techniques | Node.js 22, JS natif sans build, Proxmox CT113, systemd, Docker Compose, Git worktrees, MCP, node:test, Tailscale |
