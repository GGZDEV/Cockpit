# Jeux — « Steam Cockpit » (CO-115, CO-116)

Page **Jeux** du rail (icône manette) : une collection façon Steam/Playnite qui réunit tous les jeux, quelle que soit
leur source (Steam, Epic Games, GOG, Ubisoft Connect, Riot, EA, Battle.net, dossiers de jeux, émulateurs, exécutables,
jeux web), **y compris ceux qui ne sont plus installés**. Elle se remplit toute seule depuis l'application Windows et
complète chaque fiche en ligne (visuels, description, avis, bandes-annonces).

## Utilisation

- **Bibliothèque** (colonne de gauche) : recherche (`/` ; titre, étiquettes, studio) et bouton **Filtres** (pastille =
  nombre de filtres actifs), onglets Tous · Installés · Favoris (avec leur nombre), puis la liste des jeux avec leur
  temps de jeu. Le panneau Filtres (CO-121) choisit la **source**, le **statut** (À faire, En cours, Terminé,
  Complété 100 %, Abandonné, Jamais lancé), **ma note minimale** (1 à 5 étoiles) et le tri ; « Voir N jeux » le
  referme (clic à côté ou Échap aussi). Les filtres actifs restent affichés en pastilles sous les onglets (× pour en
  retirer un, « Tout effacer »). Les jeux absents du PC sont grisés.
- **Accueil** : « Récemment joués » (sans filtre), puis les jeux en jaquettes (ma note ou statut, note des joueurs),
  triés par dernière partie, nom, temps de jeu, ma note, note des joueurs, date de sortie, date d'ajout ou statut ; le
  bouton à côté du tri l'inverse (moins joués, moins bien notés, plus anciens, Z → A…). Les jeux sans valeur (jamais
  joués, non notés…) restent en fin de liste dans les deux sens.
- **Fiche d'un jeu** : bannière (la courte boucle vidéo de Steam s'y joue en fond), logo, bouton **Jouer** — ou
  **Installer** pour un jeu Steam absent du PC (`steam://install/…`) —, dernière partie, temps de jeu, état.
  - *À propos* : description (et texte complet), genres et étiquettes Steam.
  - *Bandes-annonces* et *Captures* (agrandies d'un clic, flèches du clavier).
  - *Ma note* en demi-étoiles (clic sur la moitié gauche d'une étoile) et *Statut* : À faire, En cours, Terminé,
    Complété 100 %, Abandonné (« En cours » se pose seul à la première partie).
  - *Note des joueurs* : avis Steam (% positifs), Metacritic, Backloggd (sur 5, lien vers la fiche).
  - *Infos* (développeur, éditeur, sortie), *Installation et lancement* (état, détecteur, cible, dossier), *Fiche*
    (« Ce n'est pas le bon jeu » pour choisir une autre fiche Steam, ou aucune ; « Mettre à jour »), mes notes.
- **Ajouter un jeu** (`+`) : on tape le nom, on choisit dans le magasin Steam — tout est rempli. « Je l'ai sur Steam »
  (lancement par Steam) ou non (le jeu est gardé comme trace, à compléter avec « Modifier ») ; « Installé sur ce PC ».
  « Ajout manuel… » ouvre l'ancien formulaire (exécutable, émulateur, lien de lanceur, page web, visuels envoyés).
- **Retirer** un jeu : il n'est pas désinstallé et la détection ne le rajoute plus (« Réafficher les jeux retirés »
  dans les réglages). Inutile de retirer un jeu désinstallé : il passe seul en « Désinstallé » et garde son historique.

## Détection automatique (application Windows)

Au démarrage de l'application (après 15 s), puis toutes les 6 h, sans fenêtre ; un message résume les jeux ajoutés
ou désinstallés. Le bouton de détection (colonne de gauche) lance la même chose avec le détail.

| Détecteur | Ce qui est lu |
| --- | --- |
| Steam | `libraryfolders.vdf`, `appmanifest_*.acf` ; compte (`config\loginusers.vdf`), temps de jeu et dernière partie de tous les jeux lancés avec ce compte (`userdata\<compte>\config\localconfig.vdf`) |
| Epic Games | manifestes `.item` de `ProgramData\Epic\EpicGamesLauncher\Data\Manifests` |
| GOG, Ubisoft Connect | registre (`GOG.com\Games`, `Ubisoft\Launcher\Installs`) |
| Riot | `ProgramData\Riot Games\RiotClientInstalls.json` et `Metadata\*\*.product_settings.yaml` : League of Legends, Teamfight Tactics, VALORANT, Legends of Runeterra, 2XKO (lancés par `RiotClientServices.exe --launch-product=…`) |
| Dossiers de jeux | chaque sous-dossier contenant un `.exe` (par défaut `C:\Jeux`, `C:\Games` et sur D:, E:, F:, plus les jeux itch.io ; réglable). Titre tiré du nom du dossier (versions, numéros de build et suffixes retirés), exécutable principal choisi en écartant installateurs, outils et rapports de plantage |
| Game Bar de Windows | `HKCU\System\GameConfigStore\Children` : exécutables que Windows a reconnus comme jeux (encore présents) |
| Programmes installés | liste de désinstallation de Windows : éditeur de jeux connu (EA, Blizzard, Riot, Tempo…) → jeu ; autre programme → ajouté seulement si Steam le connaît comme **jeu** sous le même nom, sinon proposé (à cocher) dans la fenêtre de détection |

- Un même jeu vu par plusieurs détecteurs (même dossier) n'apparaît qu'une fois ; un jeu déjà présent garde ses
  réglages, seuls son lancement et son dossier sont mis à jour.
- **Désinstallé** : un jeu absent d'un détecteur qui a fonctionné passe « Désinstallé » (date gardée) ; s'il revient,
  il redevient installé. Pour un dossier de jeux, seulement si le dossier racine a été parcouru (disque externe
  débranché : rien ne change). Les jeux ajoutés à la main ne sont jamais changés par la détection.
- Non couverts : Xbox / Game Pass (paquets du Microsoft Store), Amazon Games — à ajouter par la recherche.

## Steam : catalogue et temps de jeu

- Sans réglage : jeux installés, temps de jeu Steam (le plus grand entre Cockpit et Steam est affiché, car ils comptent
  les mêmes parties) et **jeux déjà lancés avec ce compte même désinstallés** (ajoutés comme « Non installé » si Steam
  les classe comme jeux).
- **Tout le catalogue** (même jamais lancé) : réglages › Steam › clé Steam Web API
  (<https://steamcommunity.com/dev/apikey>) puis « Importer ma bibliothèque Steam » ; ensuite une fois par jour après
  une détection. Le SteamID64 est trouvé par la détection. Le profil Steam doit avoir « Détails du jeu » public.
  La clé reste sur le serveur (`games.json`, 0600, jamais renvoyée à la page) ; variante : `STEAM_API_KEY` dans
  `web.env`.

## Fiches (recoupement en ligne)

Sur le serveur, en arrière-plan, sans clé (`games-meta.cjs`, cache `$COCKPIT_STATE_DIR/games-meta.json`) :
- **Magasin Steam** (`IStoreBrowseService/GetItems` par lots de 50, `api/appdetails` à l'ouverture d'une fiche) :
  visuels de bibliothèque à jour (les jeux récents ont des adresses avec empreinte, d'où des logos et jaquettes qui
  manquaient), logo vérifié, description, développeurs, éditeurs, date, étiquettes, avis des joueurs, captures,
  bandes-annonces (MP4 complet pour les anciens jeux, HLS ou courte boucle sinon, avec un lien vers Steam), Metacritic.
- **Jeux hors Steam** (dossiers, Epic, GOG, Riot…) : associés par leur nom à un **jeu** Steam (jamais un DLC, une
  bande-son ni un logiciel ; une extension ramène à son jeu). Un titre tiré d'un nom de dossier prend le nom Steam.
- **Backloggd** : note moyenne des joueurs (sur 5) et jaquette IGDB des jeux absents de Steam (League of Legends,
  Teamfight Tactics…). Backloggd n'a pas d'API : `autocomplete.json` et le bloc JSON-LD des pages de jeux ; les
  profils (donc les notes personnelles) sont protégés contre les robots, d'où « Ma note » dans Cockpit.
- Appels espacés (Steam ~200 fiches / 5 min), fiches gardées 14 jours, nouvel essai d'association au bout d'une
  semaine ; si un service ne répond plus, la dernière fiche reste. Réglages › « Recouper toutes les fiches ».

## Où jouer

| | Navigateur / téléphone | Application Windows |
| --- | --- | --- |
| Jeu web | ✓ (nouvel onglet) | ✓ (navigateur par défaut) |
| Lien de lanceur (`steam://`…), installation Steam | ✓ (le navigateur demande d'ouvrir le lanceur) | ✓ |
| Exécutable, émulateur, Riot | — (« Via l'app Windows ») | ✓ |
| Détection des jeux installés | — | ✓ |
| Temps de jeu mesuré | — (le lancement compte comme partie) | ✓ (+ temps Steam, + jeux lancés hors de Cockpit) |

## Temps de jeu

L'application lance le jeu puis relève toutes les 15 s les processus Windows dont l'exécutable se trouve dans le
**dossier d'installation** du jeu (rempli par la détection, par « Parcourir… », ou à la main). Le jeu a 5 minutes pour
apparaître (mise à jour du lanceur…) ; la partie se termine quand plus aucun de ses processus ne tourne. Les sessions
terminées sont gardées par l'application (`game-sessions.json` du profil) jusqu'à ce que la page les ait enregistrées
sur le serveur : rien n'est perdu si Cockpit est fermé entre-temps. Sans dossier d'installation, seul le lancement est
compté. Limite : un jeu lancé en administrateur peut masquer le chemin de son processus (durée non mesurée).

**Jeux lancés hors de Cockpit** (CO-121 ; Epic, GOG, Riot, raccourci du bureau, Steam…) : tant que l'application
Windows est ouverte, elle relève les processus chaque minute et compte une partie pour le jeu installé dont le
dossier d'installation contient un processus en cours (puis toutes les 15 s jusqu'à la fin de la partie). Le temps
compte donc à partir de l'activation, sans historique. Règles :
- le dossier le plus précis l'emporte (jeux imbriqués) ; un dossier générique (`C:\Games`, `steamapps\common`,
  `Program Files`…) n'est pas suivi, ni un dossier partagé par plusieurs jeux (League of Legends et Teamfight Tactics) ;
- les outils (crash handler, updater, helper, éditeur, serveur dédié…) ne comptent pas, ni une partie de moins
  d'une minute ;
- pour un jeu Steam, le plus grand temps entre Cockpit et Steam reste affiché (pas de double compte) ;
- réglages › « Compter le temps de jeu des jeux lancés hors de Cockpit » (`autoTrack`, actif par défaut). La liste
  surveillée est gardée par l'application (`watched-games.json` du profil).

## Sécurité

La bibliothèque vit sur le serveur, mais **c'est le PC qui décide** de ce qu'il exécute (`desktop-games.cjs`) :
- lanceurs connus (`steam`, `com.epicgames.launcher`, `goggalaxy`, `uplay`, `origin`, `origin2`, `battlenet`, `itch`,
  `heroic`, `xbox`…) et pages `http(s)` : ouverts directement ;
- `javascript:`, `file:`, `data:`, `vbscript:`, `ms-msdt:`, `search-ms:`… : toujours refusés (aussi par le serveur) ;
- exécutable ou autre lien : lancé sans question seulement s'il vient de ce PC (détection, « Parcourir… ») ; sinon une
  boîte de dialogue Windows montre la commande exacte et demande l'accord, mémorisé ensuite
  (`approved-games.json` du profil, empreinte de type + cible + arguments + dossier : toute modification redemande).
Un serveur compromis ne peut donc pas faire exécuter en silence un programme sur le PC. Les visuels envoyés sont
vérifiés (signature du format) et servis avec `CSP: sandbox`. La clé Steam Web API ne quitte pas le serveur.

## Fonctionnement

- Serveur : `games.cjs` (bibliothèque, import des détections, catalogue Steam, recoupement en arrière-plan),
  `games-meta.cjs` (Steam, Backloggd, cache) ; `$COCKPIT_STATE_DIR/games.json` (jeux, réglages, jeux retirés ; 0600),
  `games-meta.json` (fiches) et `games/` (visuels envoyés).
- Champs d'un jeu ajoutés par CO-116 : `installed` / `uninstalledAt`, `detectedBy`, `rating` (0 à 10), `status`,
  `steamAppId` + `metaMatch` (`auto`, `manual`, `none`), `steamPlaytime` / `steamLastPlayed`, `owned`. Les anciennes
  fiches restent valides (état d'installation déduit du dossier ou de l'exécutable).
- Routes (derrière la connexion du site) : `GET/POST /api/games`, `POST /api/games/import`,
  `GET /api/games/search?q=`, `GET/PUT /api/games/settings`, `POST /api/games/steam/sync`, `POST /api/games/refresh`,
  `GET/PATCH/DELETE /api/games/<id>`, `GET /api/games/<id>/details`, `POST /api/games/<id>/refresh`,
  `POST /api/games/<id>/session` (`startedAt`, `endedAt`, 7 jours au plus),
  `GET/PUT/DELETE /api/games/<id>/image/<cover|hero|logo>`.
- Page : `public/games.js`, `public/games.css` ; filtres (CO-121 : statut, note), tri et son sens, jeu ouvert et date de la dernière détection sont gardés
  dans ce navigateur (`cockpit.games.*`).
- Application : `desktop-games.cjs` (IPC `meta:games`, exposé à la page par `desktop-preload.cjs` sous
  `metaDesktop.games`). Ce fichier fait partie de la fenêtre : le modifier demande de **reconstruire l'exe**
  (Projets › Cockpit › « Reconstruire l'exe ») ; l'application installée propose ensuite la mise à jour.
- Pistes : historique du temps de jeu GOG Galaxy (`galaxy-2.0.db`) ou Epic (compte), sauvegardes des parties (manifeste Ludusavi / PCGamingWiki), Xbox / Game Pass, Amazon Games.
