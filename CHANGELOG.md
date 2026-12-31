# Journal des évolutions

Résumé des évolutions notables, tiré de l’historique Git (`git log`). Les codes `CO-xx` sont ceux des tâches Cockpit correspondantes.

## 2026-12-31

- **CO-163** · Audit complet, côté fonctions. **Maison** : une commande s'affiche aussitôt et revient en arrière si elle échoue ; pendant une reconnexion elle attend et part une seule fois (jamais pour une serrure ou un volet). Une liaison morte est détectée et signalée (« Maison hors ligne · Réessayer »), les dernières valeurs restent affichées, les curseurs suivent le doigt et un appareil garde sa place. **Annuler** pendant 8 s après un retrait : module, tâche, course, flux, raccourci du dock ou de l'en-tête. **Retour** : le geste ferme ce qui est ouvert par-dessus la page ; chaque page retrouve sa position ; une saisie n'est jamais jetée sans demander. **Projets** : brouillons gardés, carte déplacée qui reste en place, boutons de nouveau utilisables après un refus. **Assistant** : reprise dans le quart d'heure, réponse interrompue gardée, « Réessayer ». **Agents** : brouillons et messages en attente conservés. **Veille** : favoris et articles enregistrés gardés après leur sortie du flux, vraie actualisation avec le nombre de nouveautés. **Jeux** : bibliothèque visible pendant une panne. **TV en direct** : une chaîne coupée revient toute seule ; après une chaîne lancée depuis le programme foot, le menu du téléphone permet de nouveau de changer de catégorie. **Tablette** publiée dans Home Assistant : la mise à jour automatique attend la fin d'une lecture, d'une conversation ou d'une saisie.
- **CO-163** · Audit complet, côté interface et téléphone. **Bords** de chaque carte et de chaque fenêtre mesurés au pixel, sur téléphone, tablette et ordinateur : mêmes marges, mêmes arrondis, une seule flèche de liste, une seule croix de recherche. **TV en direct** : police, marges et boutons du reste de Cockpit, catégories dans l'en-tête de la liste, fenêtre des sources refaite. **Téléphone** : page vidéo sur toute la largeur en paysage, avec les chaînes à côté du lecteur ; projet replié sur une ligne, tableau à la hauteur de la colonne affichée, date courte, clavier qui ne s'ouvre plus tout seul, bouton Lancer réservé aux jeux web. **Projets** : une seule action principale sous le fil. **Bibliothèque** de modules en lignes, par catégorie. **Paramètres** : textes raccourcis. Icônes à la place des émojis, disposition Compacte réparée.
- **CO-163** · Modules de toutes tailles : le contenu suit la vraie largeur de la tuile, d'une colonne à la page entière ; rien n'est plus coupé, recouvert ni sorti du cadre. **Agenda** : les 7 jours tiennent dans la tuile par défaut. **Horloge** : les grands chiffres partent exactement du bord. **Proxmox** : libellés courts (« 2/2 nœuds », « Stockage », « Sauvegarde »), actualisation en bas, badge « via HA ». **Radio** basse : le lecteur seul. **Veille** : les actions d'un article restent entières. **Quotas** : même police que le reste, dernière barre visible. Vue Compacte et téléphone couché calés au pixel. Le garde-fou accepte un gros chiffre calé sur son dessin.
- **CO-163** · Code allégé : 32 Ko de styles inutilisés, l'ancienne fenêtre de chat, les branches de démonstration et le code Electron du cadre Agents sont retirés. Un module inchangé n'est plus redessiné, et rien ne l'est quand la page est cachée. L'audit d'alignement ignore les blocs repliés ; la Règle ignore un réglage sans classe ni identifiant.

## 2026-12-30

- **CO-162** · **Projets** : Fable 5.2 rejoint Opus 5.6 et Sonnet 5.6 dans le choix du modèle Claude Code, par projet et par tâche. Sonnet 5.6 reste le modèle par défaut.
- **CO-161** · **Projets**, page d'une tâche revue. **Liste** : « À vous de jouer » en tête (questions, blocages, échecs, résultats à valider), groupes repliables, cinq tâches déployées visibles, âge de chaque tâche, pastille du projet ; la tâche ouverte reste visible même hors du filtre. « Clore plusieurs… » ferme les tâches déployées d'un coup, celles de plus de 7 jours étant cochées. **En-tête** sur une ligne, avec une seule action mise en avant selon l'état (Déployer, Redéployer, « Ça marche, clore »…) ; Review (« Relire le code »), Verify (« Vérifier que ça marche »), programmation et détails passent dans le menu « ⋯ », ainsi que l'ancien « Annuler », devenu « Retirer de la production ». **Fil** : paragraphes espacés, dates relatives, fichiers modifiés en liste compacte. **Correction** : les fichiers et commits d'une tâche ne comptent plus ceux des autres tâches quand sa branche a récupéré `main`.
- **CO-160** · Alignement des modules : même marge interne pour tous (18 px en haut et en bas, 20 px sur les côtés), titres sur la même ligne, icônes et textes du lecteur, de la radio, des pièces et de l'horloge sur les bords du module. La **Règle** ne déplace ni ne redimensionne plus un module entier : sa place et sa taille viennent de la grille (Personnaliser), les anciens réglages de ce type sont ignorés.
- **CO-159** · Module **Éclairage** : 13 teintes au lieu de 4 (bougie, trois blancs, rouge, orange, jaune, vert, turquoise, bleu, violet, magenta, rose) et une pastille « + » pour choisir n'importe quelle couleur. La pastille entourée correspond à la couleur réelle de la lampe ; une couleur libre s'affiche « Couleur personnalisée ». Seules les teintes gérées par les lampes sont proposées.
- **CO-158** · Audit complet de la version téléphone. **Projets** : les boutons de l'en-tête partagent une même ligne, toutes les colonnes du tableau ont la même hauteur, le « + » d'une colonne est visible au doigt, un quota illisible n'élargit plus la page. **Modules** : la date et le soleil de l'Horloge ne se chevauchent plus, le Thermostat et l'heure de l'en-tête sont centrés. **Dock** : l'onglet affiché n'est plus sous le dégradé du bord. **Fenêtres et Paramètres** : poignée toujours visible à l'ouverture, bouton Fermer de 40 px, boutons d'un groupe alignés d'un bord à l'autre, un seul arrondi. Titres et marges de page identiques partout. L'audit d'alignement contrôle aussi la page Projets remplie (`projects@tableau`, `projects@grille`).

## 2026-12-25

- **CO-157** · Nouveau module **YouTube** (bibliothèque, « Quotidien ») : collez un lien, choisissez MP4 ou MP3 et la qualité (celles de la vidéo, ou 128 à 320 kbit/s), le fichier s'enregistre sur l'appareil. Il repose sur un service compagnon (`deploy/youtube`, yt-dlp et ffmpeg) à déployer une fois ; les fichiers y sont effacés après une heure.

## 2026-12-23

- **CO-156** · Module **Marque-page** : aperçu du site dans la tuile, mis à l'échelle de sa taille (version téléphone si elle est étroite ou en hauteur). Le site est isolé et non interactif, un clic l'ouvre toujours dans un nouvel onglet. S'il refuse d'être affiché, son image de présentation le remplace, ou la raison est indiquée ; un site injoignable est retenté. Les petites tuiles gardent l'icône et le nom.
- **CO-155** · Nouveau module **Marque-page** (bibliothèque, « Quotidien ») : un lien vers le site de votre choix, ouvert dans un nouvel onglet. L'adresse et le nom se règlent dans ses paramètres. La tuile s'adapte de 1×1 à la page entière ; glissée dans l'en-tête, elle reste un lien.

## 2026-12-22

- **CO-150** · Page Agents, usage revu. **Sessions** : elles s'affichent sous chaque agent (titre, origine, date, non lus) et s'ouvrent séparément ; le « Fil personnel » qui les mélangeait disparaît. **Mise en forme** : gras, italique, titres, tableaux, listes imbriquées, cases, citations et blocs de code (bouton Copier), aussi dans les Projets et l'assistant. **Lecture** : une session s'ouvre au premier message non lu, à l'endroit quitté ou à la dernière question ; repères de jour, bouton « Derniers messages ». **Défilement** : la conversation n'est plus reconstruite à chaque événement ; la molette marche pendant que l'agent écrit et au-dessus de la saisie.
- **CO-154** · Module **À venir** : le compteur en tête disparaît (tuile et détail). Une seule écriture des dates, « Vendredi 25 Décembre », et des épisodes, « Saison 3 épisode 5 ». L'heure de diffusion d'aujourd'hui et de demain se lit dans le détail ; « Actualiser », retards et pannes passent en bas.
- **CO-153** · **Projets** : en-tête allégé. Le dépôt passe à côté du statut ; l'état de l'application Windows et « Reconstruire l'exe » passent en bas à droite. Chemin local, « Copie locale prête » et `CLAUDE.md` (avec « Régénérer ») ne sont plus que dans « Projet et contexte » ; un clonage en cours ou échoué reste signalé.
- **CO-151** · Page **Veille** : les flux RSS occupent toute la page, sans module à poser ni à personnaliser (ordinateur, téléphone et disposition compacte). Liste en colonnes, tri Récent / Tendances et filtre « Enregistrés » directement visibles, article ouvert à côté de la liste. Le module Flux RSS reste disponible pour les autres pages ; les autres modules posés sur l'ancienne page (Notes…) ne s'affichent plus, leur contenu reste enregistré.
- **CO-150** · Page **Agents** : la messagerie occupe toute la page, sans module à poser ni à personnaliser (ordinateur, téléphone et disposition compacte). Le module Agents reste disponible pour les autres pages ; les autres modules posés sur l'ancienne page Agents ne s'affichent plus, leur disposition reste enregistrée.
- **CO-149** · Suite de l'audit. **Pièces** : la disposition d'une pièce ne dépend plus de l'adresse de Home Assistant ; les dispositions existantes sont reprises. **Accueil** : le titre de la radio, la météo et la To-do ne sont plus coupés dans les petites tuiles. **Couleurs** : « Connecté » et un quota disponible sont verts, plus rouges. **Ancienne app PC** : « À garder de côté » et « Météo par ville » disent qu'ils ne fonctionnent plus et proposent de les retirer ; la page Agents ne demande plus ses données.
- **CO-149** · Audit avec les vraies connexions : une source en panne se voit. **Agenda** : les agendas qui ne répondent pas sont comptés, plus de « Semaine libre » à tort. **Proxmox** : un jeton sans droit de lecture affiche « Droits manquants » (tuile, Paramètres, « À traiter ») au lieu de « Aucune alerte ». **VM et conteneurs** lit la connexion Proxmox de Cockpit. **Caméra** : si le direct échoue, image fixe toutes les 10 s. **Agents** : ouverture sur la connexion qui a des messages non lus, avec leur nombre. **Images** réduites avant l'envoi (1920 px, WebP). **À traiter** n'affiche plus les infos trafic. **Notifications** : une seule non lue par tâche, l'historique reste complet.
- **CO-148** · Derniers points de l'audit CO-147. **Relecture, vérification et découpage** tournent aussi hors du service : un redémarrage de Cockpit ne les coupe plus. **Contrôle d'alignement** : 12 vues de plus, avec une maison de démonstration connectée ; les défauts qu'il a révélés sont corrigés (ampoule qui débordait des pièces en tuile étroite, titre « Pièces », prévisions horaires, commandes de Spotify, courses, mises à jour). **Polices** servies par Cockpit, plus aucune demande à Google Fonts. Textes « Ouvrez Cockpit » remplacés par l'endroit exact dans Paramètres.
- **CO-147** · Suite de l'audit. **Agents** : ils tournent hors du service Cockpit, un redémarrage ne les coupe plus et leur suivi reprend. **Données** : les échanges des tâches terminées depuis 3 jours sont rangés dans `data/archive/` et relus à l'ouverture. **Paramètres** en quatre sections (Affichage, Maison et services, Assistant et agents, Notifications et application). **iPhone** : l'assistant est au bout droit de la barre du bas, plus de bouton flottant sur les modules. **Allégé** : thèmes Graphite et Verre et jeux cachés retirés ; `projects.cjs` et `public/projects.js` découpés.
- **CO-147** · Corrections de l'audit. **Vitesse** : fichiers et grosses réponses compressés, fichiers inchangés non retéléchargés, l'état des Projets n'envoie que la conversation ouverte ; la Veille n'attend plus une minute quand Home Assistant se connecte ; la radio en panne n'est plus redemandée en boucle. **Publication de Cockpit** : refusée (avec confirmation possible) si une autre tâche est en cours, car le redémarrage la couperait ; un déploiement automatique attend la fin des autres tâches. **Dispositions** : « Grand écran » remplace Bureau et Tablette. Aussi : tableaux Markdown dans les conversations, couleur de fond avec accent, module Image vide, « À venir » appelé d'abord par l'assistant, messages d'erreur réseau en français, erreurs du serveur journalisées.
- **CO-146** · Réglages pour Opus 5.6 : le `CLAUDE.md` généré dose les vérifications (tests ciblés une fois, `check.sh` laissé au hook de fin) et borne le périmètre ; l'agent juge lui-même les remarques d'une relecture ; le relecteur est averti quand le diff est coupé. **Limites par projet supprimées** : coût par lancement et par tâche, nombre de lancements, durée. `claude-caveman.md`, inutilisé, est retiré. Le hook de fin saute `check.sh` quand la tâche n'a rien modifié (question, avis).

## 2026-12-21

- **CO-141** · Alignements au pixel. **La Règle** (Paramètres › Apparence › Règle d’alignement, Alt+Maj+R) : défauts de la vue dessinés sur la page (bords presque alignés, centres décalés, espacements irréguliers, débordements, chevauchements, textes coupés), inspection façon logiciel de maquette (boîte, marges, repères prolongés, distances entre deux éléments), grille de 8 px, et réglage de chaque élément — décalage aux flèches, marges, remplissage, tailles, alignements — pour lui seul, ses semblables ou partout, par thème et par écran ; enregistré dans Cockpit pour tous les appareils (`/api/ui-overrides`), copiable en CSS. **Le garde-fou** : `scripts/check.sh` audite 72 vues (3 thèmes × téléphone, tablette, bureau × 8 pages) sur une veille figée ; tout défaut nouveau fait échouer la tâche. Défauts corrigés : modules décalés de 2 px par rapport à la barre d’onglets et à l’en-tête, poignée et bouton de repli des modules hors des bords du contenu, colonnes d’icônes du lecteur Spotify et de la veille, dernier pixel du panneau rogné en bas, page Jeux (en-tête de la bibliothèque, marges, « Aucun jeu »), modules du téléphone 2 px plus larges que l’en-tête, état vide « Aucune pièce » coincé dans une colonne sur la tablette, titres sans espace coupés net, logo du rail, badge « données HA », lien « Régler Proxmox ». Voir [docs/ALIGNEMENT.md](docs/ALIGNEMENT.md).
- **CO-141** · La Règle se manie à la souris (ou au doigt) : glisser-déposer direct dans la page, aimantation aux bords et aux axes des voisins et des conteneurs (guides roses, Alt pour s’en passer), poignées de taille, double-clic pour descendre dans un élément, Ctrl+Z / Ctrl+Maj+Z. Plus besoin de saisir des pixels.

## 2026-12-20

- **CO-135** · Centre de notifications interne, sans IA : une cloche dans le rail (et le dock du téléphone, l’en-tête de la veille) avec la pastille du nombre non lu. Le serveur tient un journal persistant (`<dossier d’état>/notifications.json`, 200 entrées au plus, purgé après 30 jours, sans doublon) alimenté par comparaison d’état : changements de colonne des tâches (à valider, bloquée, terminée, déployée), fins d’exécution (réussie, bloquée, échec, avec les jetons consommés), déploiements réussis, échoués ou annulés, et alertes Proxmox, Seerr, Home Assistant et Cal.com au moment où elles apparaissent. Panneau filtrable par source et sévérité, lu / non lu, « Tout marquer comme lu », suppression ; un clic ouvre la tâche, le projet ou l’élément. Nouvelle carte **Paramètres › Notifications** (familles, sévérités des notifications système, bulles du bureau Windows, qui remplacent le bouton de la carte Fenêtre). « À traiter » est inchangé. Routes `/api/notifications`. Voir [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).
- **CO-134** · L’assistant (bouton en bas à droite, écrit et vocal) devient l’assistant complet de Cockpit : il répond aux questions sur Cockpit lui-même (architecture, mode d’emploi, faisabilité) en cherchant dans sa documentation et son code, au lieu de proposer une tâche de documentation ; il écrit dans la **To-do** et les **Courses** du tableau de bord (plusieurs articles d’un coup), pilote **Spotify** (jouer un titre, un artiste, une playlist ; pause, suivant, volume) et lit **À traiter**, **À venir** et le **serveur Proxmox**. Une demande de changement devient 2 à 6 tâches proposées (consigne de « Découper » + CLAUDE.md et fichiers du projet), puis, après confirmation, créées dans À faire et lancées une à la fois par projet, avec un récapitulatif sans jargon. Projet par défaut dans **Paramètres › Assistant**. Nouvelle route `POST /api/voice/split-proposal`. La page Agents reste celle d’OpenClaw.

## 2026-12-19

- **CO-128** · Tuile « Serveur Proxmox » v2 (bureau) : données directes de l’API Proxmox via `/api/proxmox` (lecture seule, jeton PVEAuditor côté serveur, cache 30 s, SMART/apt/archives 10 min, relecture 45 s). Compact : nœuds en ligne, compteurs d’alertes, CPU/RAM par nœud, stockage le plus plein, sauvegarde la plus ancienne, alertes (nœud hors ligne, datastore > 85 %, pool ZFS dégradé, SMART en échec, sauvegarde > 7 j ou en échec). Détail (panneau du module) : nœuds (CPU, RAM, swap, charge, uptime, température HA si disponible), CT/VM (statut, RAM, disque, uptime, démarrage, dernière sauvegarde), datastores et pools ZFS, disques SMART, sauvegardes vzdump, mises à jour apt. Repli sur le rendu Home Assistant avec badge « données HA » si l’API est absente ou injoignable. Aucune nouvelle page. Tout se règle dans **Paramètres › Serveur Proxmox** (adresse, jeton vérifié avant enregistrement, certificat autosigné, seuils, VM/CT ignorés), aussi utilisé par « À traiter » ; plus besoin de fichier ni de variable d’environnement.
- **CO-127** · Module « À venir » (bibliothèque › Quotidien) : les 3 à 4 prochaines sorties sur la tuile — date (« ce soir », « demain », date courte), type (épisode/film), titre et SxxEyy, badge « en retard » pour un épisode diffusé mais pas téléchargé — avec lien direct vers Sonarr, Seerr ou la recherche Jellyfin de la page Streaming. « Tout voir » (ou une tuile agrandie, ≥ 4 × 4) regroupe la liste complète en « En retard », « Aujourd’hui », « Cette semaine », « Plus tard ». Sources : calendrier Sonarr (±30 jours) et demandes + watchlist Seerr avec les dates TMDB servies par Seerr. Servi par `/api/upcoming` (cache 20 min, aucune clé dans le navigateur). Tout se règle dans **Paramètres › Médias** : la seule clé Seerr suffit, les serveurs Sonarr déclarés dans Seerr (HD, 4K…) sont détectés et lus automatiquement, doublons fusionnés ; un Sonarr hors Seerr peut s’y ajouter (clés en écriture seule, bouton Tester), enregistrés côté serveur et partagés avec « À traiter » ; `web.env` reste un repli. Page Streaming inchangée.
- **CO-126** · Module « À traiter » (bibliothèque › Quotidien) : la file unique de ce qui attend une action — tâches à valider, déploiements échoués ou annulés, réservations Cal.com du jour et des 48 h, alertes Proxmox (CT/VM arrêté, disque > 85 %, sauvegarde > 7 jours), échecs Seerr et téléchargements bloqués, alertes Home Assistant — triée par gravité puis ancienneté. Chaque ligne ouvre l’endroit exact (tâche, journal de déploiement, pièce, tuile serveur, recherche Streaming) ou agit en un clic (Relancer) ; « Tout voir » ouvre la liste complète dans le panneau du module. Servi par `/api/inbox` (cache 60 s, aucune clé dans le navigateur).

## 2026-12-18

- **CO-120** · Mode agents OpenClaw rendu au mode serveur : Cockpit parle lui-même à la passerelle OpenClaw (WebSocket, identité d’appareil chiffrée dans `<COCKPIT_STATE_DIR>/agents`), sans FeedMe ni PC. Nouvelle carte **Paramètres › Agents · OpenClaw** (adresse `ws://` en réseau local/Tailscale ou `wss://`, accès par mot de passe ou jeton, état, commande d’approbation de l’appareil). Page Agents : conversations en direct, boîte de réception, et **sessions par agent** (fil personnel fusionné, session principale, sessions Telegram et autres canaux, « Nouvelle session »). Backend FeedMe porté sans Express dans `agents/` ; la passerelle autonome `agents-hub.cjs` l’utilise aussi.

## 2026-12-16

- **CO-116** · Jeux, collection automatique façon Playnite : l'application Windows détecte seule les jeux (au démarrage puis toutes les 6 h) — Steam, Epic, GOG, Ubisoft, et désormais Riot (LoL, Teamfight Tactics, VALORANT), les dossiers de jeux (`C:\Jeux`…, titres nettoyés), les jeux reconnus par la Game Bar de Windows et les programmes installés (EA, Battle.net, lanceurs propres comme The Bazaar). Un jeu qui quitte le PC passe « Désinstallé » et garde son historique ; ajout d'un jeu par simple recherche (aussi pour garder une trace). Catalogue Steam : temps de jeu et jeux déjà joués lus sur le PC, bibliothèque complète avec une clé Steam Web API. Fiches recoupées en arrière-plan avec Steam (visuels à jour dont les logos manquants, description, étiquettes, avis, captures, bandes-annonces, Metacritic) et Backloggd (note des joueurs, jaquettes des jeux hors Steam), y compris pour les jeux d'autres sources associés par leur nom. Ma note en demi-étoiles, statut (à faire, en cours, terminé…), nouveaux filtres et tris, bouton « Installer » pour un jeu Steam absent. Nécessite de reconstruire l'exe.

## 2026-12-15

- **CO-115** · « Steam Cockpit » : nouvelle page **Jeux** (manette dans le rail), un lanceur façon Steam pour tous les jeux quelle que soit leur source — bibliothèque avec recherche, favoris, filtres par source, « Récemment joués », jaquettes en grille et fiche à bannière avec bouton Jouer, temps de jeu et dernière partie. Dans l'application Windows : détection des jeux installés (Steam, Epic Games, GOG, Ubisoft Connect), lancement direct (lanceurs, exécutables, émulateurs, jeux web) et temps de jeu mesuré. Visuels Steam automatiques, ou image envoyée / adresse pour les autres jeux. Nécessite de reconstruire l'exe.
- **CO-114** · Application Windows : bouton « Reconstruire l’exe » dans le projet Cockpit (construction sans IA depuis le code en service, état « à jour / à reconstruire », journal), entrée « Application Windows » dans le panneau Réglages et outils du rail (téléchargement de l’installateur ou de la version portable), et bandeau « mise à jour disponible » dans l’application installée, qui se met à jour seule (téléchargement vérifié, installation silencieuse, relance). La fenêtre perd sa barre système et sa barre de menus au profit d’une fine barre de titre aux couleurs de la page (logo, menu « ⋯ », plein écran, boutons Windows intégrés).

## 2026-12-14

- **CO-113** · Déploiement des Applications revu : avant d'envoyer une fusion sur GitHub, Cockpit construit l'image exactement comme Deployer ; une fusion qui ne construit pas n'est jamais publiée (erreur affichée dans la tâche, bouton pour demander la correction à l'agent), et une fusion qui construit laisse l'image en cache, si bien que Deployer n'a plus qu'à redémarrer le conteneur. L'adresse interne d'un nom public est réalignée sur celle que Deployer publie réellement.

## 2026-12-13

- **CO-111** · Version mobile : Cockpit se comporte comme une application sur téléphone — plus de zoom (pincement, double toucher, agrandissement au focus d’un champ), fenêtres en feuilles posées en bas de l’écran qu’on referme en les tirant, titre de la page à la place de la bande vide en haut, en-tête d’une tâche sur deux lignes (titre lisible, Déployer / Clore / Annuler entiers), dock en carrousel avec bords en dégradé et onglet actif toujours visible, dock masqué quand le clavier est ouvert, bouton de l’assistant qui s’efface pendant le défilement, colonnes du Kanban à la hauteur de leurs cartes, liste d’articles RSS plus haute, capteurs horodatés lisibles (« 12:42 » au lieu d’une date ISO qui débordait), boutons « au survol » visibles au doigt. Corrige aussi l’interrupteur « Se souvenir du jeton », la ligne Streaming sans nom des onglets par écran et le « Programme » foot vide quand on le choisit dans le menu des catégories (téléphone).

## 2026-12-08

- **CO-80** · Documentation du dépôt : README refondu, sommaire `docs/README.md`, architecture, configuration, exploitation et dépannage, nouvelles captures d’écran, ce journal.
- **CO-73** · Modèle et effort de réflexion de Claude réglables par tâche, sur la ligne Projet / Moteur.
- **CO-81** · Corrections d’interface : alignements, pastilles de statut, couleurs, en-têtes de colonnes identiques.

## 2026-12-07

- **CO-72** · Page **TV en direct** (M3U/M3U8, Xtream Codes, guide XMLTV, relais signé des flux) et **application Windows** (installateur et version portable, mode client).
- **CO-78** · Quota de l’abonnement Claude en tête des projets ; **lancement programmé** des tâches.
- **CO-76** · Bouton « Documenter sur GitHub » qui prépare une tâche de documentation.
- **CO-74** · Rail réorganisé (assistant, personnaliser, plein écran, Paramètres), bas du rail regroupé dans un panneau, pastille de l’assistant seulement pour une réponse non lue.
- **CO-75** · Plus de limite de 30 min par lancement (0 = sans limite, nouveau défaut).
- **CO-67** · Module To-do : échéance, priorité et filtres.
- **CO-69** · Flux RSS : lecture de l’article en écran scindé.
- **CO-68** · Glisser-déposer d’une tâche d’une colonne à l’autre.
- **CO-63** · Messages au-dessus des fenêtres modales ; conflit avec `main` affiché dans la conversation avec relance de l’agent en un clic.
- **CO-70**, **CO-71** · Pied du panneau de tâche sur une ligne ; création de tâche simplifiée.
- **CO-79** · En-têtes de colonnes opaques lors du défilement des tâches.

## 2026-12-06

- **CO-66** · Tâche annulée renvoyée dans « À faire » avec le statut « Annulé ».
- CO-64 et CO-65 (refontes de l’assistant sur téléphone et de l’agent vocal) ont été livrées puis annulées.

## 2026-12-04 – 2026-12-05

- **CO-56** · **Assistant général écrit et vocal** : conversations conservées par le serveur, recherche web, actions Cockpit et Home Assistant avec confirmation, fournisseurs Gemini Live, OpenAI Realtime ou modèle compatible OpenAI.
- **CO-53** · **Déployer sans clore**, puis **Clore** ou **Annuler** (rollback) ; repères de déploiement dans la conversation, « Revenir ici », suivi jusqu’à la mise en ligne ; colonnes À valider → Déployé → Terminé.
- **CO-57** · Fonctions Spotify ; **CO-59** · suppression de l’en-tête ; **CO-60** · nouvelle tuile météo ; **CO-58** · l’accueil s’ouvre sur la première page ; **CO-62** · nouvelle tâche épurée sur mobile.

## 2026-12-01 – 2026-12-03

- **CO-52** · Direction artistique 3.0 : thème **Instrument** par défaut.
- **CO-50**, **CO-51** · Module Radio (lecteur OpenRadio), station au hasard et favoris ; Excalidraw en sombre.
- **CO-48** · **Excalidraw auto-hébergé** (recette CT113, page cadrée, module du tableau de bord).
- **CO-45** · **Mise en ligne automatique** : l’URL suffit, Claude prépare la recette, Cockpit publie le domaine et déploie.
- **CO-47** · Clôture d’une tâche déjà contenue dans le dernier déploiement réussi.
- **CO-46** · Autoriser / refuser une demande de Claude depuis l’interface.
- **CO-44** · Captures collées : miniature agrandissable et retrait.
- **CO-43** · Bouton « Nouvelle tâche » centré.

## 2026-11-13 – 2026-11-14

- Moteur Claude Code **natif** : capacités, réglages et configuration du projet hérités ; questions et demandes d’autorisation relayées dans l’interface ; limites d’exécution exposées ; retrait du style « caveman ».
- Catalogue des modèles lu depuis le CLI Claude authentifié.
- **CO-42** · Horaires de train réarrangés (départs compacts, nom de gare, « À quai » selon IDFM).

## 2026-11-10 – 2026-11-12

- **Applications** : droits Claude (réseau, Docker local) et recettes Deployer pour les projets ; migration de World Monitor vers CT113.
- **CO-40** · **OpenRadio** auto-hébergé intégré (remplace Radio Garden), session par jeton à usage unique.
- Pages **God’s Eye View** et **World Monitor** (application complète auto-hébergée) derrière l’authentification Cockpit.
- **CO-36** · Dock éditable (ordre, icônes, liens, séparateurs) ; Paramètres devient une entrée du dock.
- **CO-37** · Accueil tablette : placement libre sur une grille 8 × 8 par page.
- **CO-38** · Module Pièces responsive ; **CO-33** · choix des pièces pour la température intérieure ; **CO-34** · retrait de « Tout éteindre ».
- **CO-41** · Bouton « Clore » sans publication et « Clore et déployer ».
- **CO-23**, **CO-26** · Environnement de travail complet par tâche ; nombre d’exécutions simultanées réglable (`COCKPIT_MAX_PARALLEL`).
- **CO-24** · Déploiement d’un projet existant a posteriori.

## 2026-11-08 – 2026-11-09

- **Connexion persistante** : page de connexion et cookie de session signé (secret hors du dépôt), HTTP Basic conservé pour les scripts.
- Jeton Home Assistant mémorisé par le serveur et partagé entre appareils.
- `scripts/visual-check.cjs` : captures Chromium headless, inspection des erreurs et étapes `--click`/`--type`/`--eval`.
- **CO-20** · Manifeste et icônes PWA servis sans authentification (ajout à l’écran d’accueil iOS).
- **CO-17**, **CO-18**, **CO-19**, **CO-21**, **CO-22** · Gestion de projet, versionnement, barres de défilement masquées, corrections mobiles.

## 2026-11-05 – 2026-11-06

- **Mode serveur web permanent** (`COCKPIT_SERVER_MODE`) servant interface et API sur la même origine.
- **CO-3** · Projets en interface de conversation : une tâche = un chat.
- **CO-6**, **CO-11** · Refonte visuelle (verre sombre, halos) et Paramètres sur une page.
- **CO-1**, **CO-5** · Pièces jointes HTML et pièces jointes pendant la conversation.
- **CO-4** · Jeton Home Assistant mémorisé sur l’appareil.
- Clore une tâche la publie sur GitHub ; colonne « Déployé » ; file d’attente de publication par dépôt.
- Veille RSS servie par Cockpit lui-même ; **CO-16** · bouton pour vider les articles cochés des courses ; **CO-13** · météo sur autant de jours que possible.

## 2026-11-03 – 2026-11-04

- **Moteurs directs Claude Code et Codex** : une session par tâche, sans OpenClaw.
- **Déploiement par le service dédié (Deployer)** : enregistrement, bouton Déployer, nom public, création d’un dépôt GitHub.
- Passerelle agents autonome séparée du PC.

## 2026-10-30 – 2026-11-01

- Première version : tableau de bord personnel (bureau, tablette, agents) issu de FeedMe et HomeDashboard.
- Projets : agent OpenClaw par projet, dépôt GitHub cloné, pièces jointes, continuation d’une tâche, publication par projet.
- iPhone : application écran d’accueil (PWA) et disposition Téléphone ; publication tablette depuis le serveur OpenClaw.
