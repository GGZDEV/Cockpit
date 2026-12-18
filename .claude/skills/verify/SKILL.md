---
name: verify
description: Lancer Cockpit pour de vrai dans un bac à sable et prouver qu'un changement marche (texte par défaut, capture sur demande).
---

# Vérifier un changement de Cockpit

Aucune installation : Node 24, aucune dépendance npm.

1. Bac à sable sans danger (ne jamais toucher au Cockpit en production, lancé depuis `~/services/cockpit`) :
   - `X=$(mktemp -d)`, puis copie de `projects.json` réel si les données comptent : `mkdir -p $X/data && cp ~/services/cockpit/data/projects.json $X/data/`.
   - Variables qui neutralisent toute publication : `COCKPIT_DEPLOYER_URL=http://127.0.0.1:9 COCKPIT_DEPLOYER_TOKEN=x COCKPIT_DIRECT=0 COCKPIT_WORKSPACES=$X/ws`.
2. Démarrage : `PORT=<port libre> HOST=127.0.0.1 node server.js` (affiche « Cockpit prêt »). Le serveur réécrit `public/runtime.json` : `git checkout public/runtime.json` ensuite.
3. Preuve en texte (par défaut) : appeler la route touchée, par exemple `curl -s http://127.0.0.1:<port>/api/projects/state | head -c 2000`, et montrer la valeur qui prouve le changement.
4. Essaie aussi un cas qui doit échouer (entrée invalide, route refusée) et montre l'erreur obtenue.
5. Capture (seulement si elle est demandée) : `node scripts/visual-check.cjs --inspect --click "<sélecteur de l’onglet>" -- node server.js` ; les onglets (Projets, Pièces…) ne sont pas des URL, repère le sélecteur dans `public/app.js`. `--inspect` relève aussi les erreurs JavaScript.
6. Arrête le serveur par son PID, jamais par `pkill node`.

Termine par : ce qui a été lancé, ce qui a été observé, ce qui n'a pas pu être vérifié.
