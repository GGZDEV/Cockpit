# Jeux — « Steam Cockpit » (CO-115)

Page **Jeux** du rail (icône manette) : un lanceur façon Steam qui réunit tous les jeux, quelle que soit leur source
(Steam, Epic Games, GOG, Ubisoft Connect, EA, Battle.net, Xbox/Game Pass, itch.io, émulateurs, exécutables, jeux web).

## Utilisation

- **Bibliothèque** (colonne de gauche) : recherche (`/`), filtres Tous · Favoris · Joués · Sur ce PC (application Windows),
  choix de la source, favoris en tête de liste.
- **Accueil** : « Récemment joués » (bannière du dernier jeu puis jaquettes), puis tous les jeux en jaquettes, triés par
  dernière partie, nom, temps de jeu ou date d'ajout. Le bouton ▶ d'une jaquette lance le jeu.
- **Fiche d'un jeu** : bannière, logo, bouton **Jouer**, dernière partie, temps de jeu, source, favori, modifier,
  retirer (le jeu n'est pas désinstallé), notes, étiquettes, détails du lancement. `Échap` revient à la bibliothèque.
- **Ajouter un jeu** (`+`) : titre, source, lancement, visuels, étiquettes, notes.
  - *Steam* : l'App ID ou le lien du magasin suffit (`https://store.steampowered.com/app/1145360/…`) : lien
    `steam://rungameid/…` et visuels (jaquette, bannière, logo) automatiques.
  - *Lien de lanceur* : `steam://…`, `com.epicgames.launcher://apps/…?action=launch`, `uplay://launch/…`, `goggalaxy://…`…
  - *Exécutable ou raccourci* (`.exe`, `.lnk`, `.url`, `.bat`, `.cmd`) avec arguments et dossier de lancement ; dans
    l'application, « Parcourir… » ouvre le sélecteur de fichiers. Émulateur : l'exécutable de l'émulateur, la ROM en
    argument (`-L cores\snes9x_libretro.dll "C:\Roms\jeu.sfc"`).
  - *Page web* : jeu dans le navigateur, GeForce NOW, Xbox Cloud…
  - *Visuels* : adresse d'une image ou fichier envoyé (PNG, JPEG, WebP, GIF, 8 Mo au plus) ; sans visuel, initiales
    sur un dégradé. Jaquette 600 × 900, bannière 1920 × 620, logo PNG transparent (formats de Steam).
- **Détecter les jeux de ce PC** (application Windows) : Steam (`libraryfolders.vdf` et `appmanifest_*.acf` de chaque
  bibliothèque), Epic Games (manifestes `.item` de `ProgramData`), GOG (registre `GOG.com\Games`) et Ubisoft Connect
  (registre `Ubisoft\Launcher\Installs`). Les jeux trouvés sont cochés ; un jeu déjà présent garde ses réglages et
  seuls son lancement et son dossier sont mis à jour.

## Où jouer

| | Navigateur / téléphone | Application Windows |
| --- | --- | --- |
| Jeu web | ✓ (nouvel onglet) | ✓ (navigateur par défaut) |
| Lien de lanceur (`steam://`…) | ✓ (le navigateur demande d'ouvrir le lanceur) | ✓ |
| Exécutable, émulateur | — (« Via l'app Windows ») | ✓ |
| Détection des jeux installés | — | ✓ |
| Temps de jeu mesuré | — (le lancement compte comme partie) | ✓ |

## Temps de jeu

L'application lance le jeu puis relève toutes les 15 s les processus Windows dont l'exécutable se trouve dans le
**dossier d'installation** du jeu (rempli par la détection, par « Parcourir… », ou à la main). Le jeu a 5 minutes pour
apparaître (mise à jour du lanceur…) ; la partie se termine quand plus aucun de ses processus ne tourne. Les sessions
terminées sont gardées par l'application (`game-sessions.json` du profil) jusqu'à ce que la page les ait enregistrées
sur le serveur : rien n'est perdu si Cockpit est fermé entre-temps. Sans dossier d'installation, seul le lancement est
compté. Limite : un jeu lancé en administrateur peut masquer le chemin de son processus (durée non mesurée).

## Sécurité

La bibliothèque vit sur le serveur, mais **c'est le PC qui décide** de ce qu'il exécute (`desktop-games.cjs`) :
- lanceurs connus (`steam`, `com.epicgames.launcher`, `goggalaxy`, `uplay`, `origin`, `origin2`, `battlenet`, `itch`,
  `heroic`, `xbox`…) et pages `http(s)` : ouverts directement ;
- `javascript:`, `file:`, `data:`, `vbscript:`, `ms-msdt:`, `search-ms:`… : toujours refusés (aussi par le serveur) ;
- exécutable ou autre lien : lancé sans question seulement s'il vient de ce PC (détection, « Parcourir… ») ; sinon une
  boîte de dialogue Windows montre la commande exacte et demande l'accord, mémorisé ensuite
  (`approved-games.json` du profil, empreinte de type + cible + arguments + dossier : toute modification redemande).
Un serveur compromis ne peut donc pas faire exécuter en silence un programme sur le PC. Les visuels envoyés sont
vérifiés (signature du format) et servis avec `CSP: sandbox`.

## Fonctionnement

- Serveur : `games.cjs`, `$COCKPIT_STATE_DIR/games.json` (0600) et `$COCKPIT_STATE_DIR/games/` (visuels envoyés).
- Routes (derrière la connexion du site) : `GET/POST /api/games`, `POST /api/games/import`,
  `GET/PATCH/DELETE /api/games/<id>`, `POST /api/games/<id>/session` (`startedAt`, `endedAt`, 7 jours au plus),
  `GET/PUT/DELETE /api/games/<id>/image/<cover|hero|logo>`.
- Page : `public/games.js`, `public/games.css` ; filtre, tri et jeu ouvert sont gardés dans ce navigateur
  (`cockpit.games.*`).
- Application : `desktop-games.cjs` (IPC `meta:games`, exposé à la page par `desktop-preload.cjs` sous
  `metaDesktop.games`). Ce fichier fait partie de la fenêtre : le modifier demande de **reconstruire l'exe**
  (Projets › Cockpit › « Reconstruire l'exe ») ; l'application installée propose ensuite la mise à jour.
