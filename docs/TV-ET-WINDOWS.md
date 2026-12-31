# TV en direct et application Windows (CO-72)

## TV — page de Cockpit

Page « TV » du dock (et onglet TV en profil Bureau), d'après la maquette « App IPTV – UI nettoyée » :
- **Catégories** (repliables) avec nombre de chaînes ; **chaînes** : logo sur fond clair, programme en cours, heures de
  début/fin et barre d'avancement, étoile favori, tri A–Z ;
- **lecteur** en carte : en-tête (logo, n° · nom, horaire · programme, pastille « EN DIRECT »), vidéo 16:9, barre
  d'avancement du programme puis commandes sous la vidéo (pause, chaîne ±, durée, volume, favori, image dans l'image,
  plein écran) ;
- **guide** en carte : titre et résumé du programme choisi, « revenir au direct », jour précédent/suivant, puis grille de
  4 h (chaîne en cours puis les suivantes de la liste, 12 lignes) avec repère « maintenant » ; ←/→ sur la grille décale
  d'une heure, un clic sur une chaîne la lance, un clic sur un programme affiche son résumé.
Couleurs, police et accent du thème Cockpit ; seules les heures sont en JetBrains Mono, pour garder la même largeur d'une
ligne à l'autre. Sous 1300 px les catégories deviennent un menu ; sur
téléphone, lecteur puis chaînes (à côté du lecteur en paysage), sans grille. `public/tv.js` + `public/tv.css` ; `#tv-root` porte `data-morph-keep`.
L'ancienne adresse `/iptv.html` ouvre cette page.

**Sources** (bouton réglages de la barre latérale) :
- liste **M3U/M3U8** (adresse), avec guide XMLTV éventuel (`url-tvg` de la liste ou adresse saisie, `.xml` ou `.xml.gz`) ;
- compte **Xtream Codes** (serveur, identifiant, mot de passe). Une liste `…/get.php?username=…&password=…` est reconnue
  comme Xtream : chaînes en direct, catégories, logos et guide viennent de l'API `player_api.php` (l'export M3U simple n'a
  ni groupes ni films/séries séparés). Si l'API ne répond pas, la liste M3U est lue telle quelle.
La fenêtre se ferme comme les autres (bouton, geste « retour », toucher à côté) et demande avant de jeter une saisie.

**Guide des programmes** : heures XMLTV avec leur fuseau (`+0100`), affichées dans celui du navigateur. Les fournisseurs
relient souvent une chaîne au guide d'une autre (ex. `FR:Canal+Foot.SD` → `Studio_Comedy.fr`). `repairGuideIds` donne à
chaque variante (SD/HD/FHD/QHD/4K/H265) l'identifiant de guide qui ressemble à son nom (mêmes numéro et pays), et retire
un identifiant manifestement étranger : mieux vaut « pas d'information » qu'un faux programme. Les identifiants sont
comparés sans tenir compte de la casse (`CANALplusSPORT.fr` = `CanalPlusSport.fr`), et une chaîne sans identifiant peut
trouver son guide par son nom. `?from=…&to=…` (≤ 48 h, 40 chaînes) renvoie les programmes d'une plage horaire pour la grille ; `?full=1` toute la fenêtre d'une chaîne.

**Fonctionnement** (`iptv.cjs`, routes `/api/iptv/*`) :
- Les sources sont enregistrées dans le dossier d'état (`$COCKPIT_STATE_DIR/iptv.json`, droits 0600). Les adresses
  et identifiants ne sont jamais renvoyés au navigateur.
- Flux, segments HLS, clés et logos HTTP passent par `/api/iptv/s/<jeton>` : jeton signé par le serveur (HMAC, 12 h,
  renouvelé à chaque redémarrage). Les listes HLS sont réécrites pour que chaque segment repasse par le relais.
  Cela évite le blocage du contenu HTTP dans une page HTTPS et les refus CORS.
- Les adresses du réseau local ne sont relayées que pour l'hôte configuré dans la source (ex. un Tvheadend local).
- Le contenu relayé qui n'est pas un média est servi en `application/octet-stream` avec `CSP: sandbox`.
- Lecture : MPEG-TS par `public/vendor/mpegts.min.js` (mpegts.js 1.8.2), HLS par `public/vendor/hls.min.js` (hls.js 1.7.4),
  fichiers par le lecteur natif ; bibliothèques Apache-2.0 chargées à la demande. Xtream : flux `.ts`, puis `.m3u8` si échec,
  puis l'autre lecteur. L'adresse passée à mpegts.js est absolue (il lit depuis un worker).
- Direct coupé : sans image ni donnée depuis 12 s, ou flux terminé, la chaîne qui jouait est rappelée toute seule (aussitôt,
  puis après 2, 4, 8 et 15 s) ; 10 s de lecture remettent le compte à zéro. Une chaîne qui n'a jamais démarré passe
  directement à l'adresse ou au lecteur suivant.
- Fournisseurs limités à une connexion : pendant un zapping, la chaîne précédente reste comptée quelques instants ; le relais
  réessaie alors (jusqu'à 4 fois, 1 s d'écart) sur une réponse 429/456/458/503/509.

**Clavier** : ↑/↓ dans la liste puis Entrée ; sur le lecteur ou en plein écran ↑/↓ (ou Page/Chaîne ±) pour zapper ;
chiffres pour aller à un numéro ; `F` plein écran ; `M` muet ; `I` bandeau d'information.

**Limites** : tout le débit vidéo transite par le serveur Cockpit. Les codecs dépendent du navigateur (HEVC et audio
AC-3/E-AC-3 souvent non lus dans Chrome/Edge). Pas encore de films/séries Xtream, de rattrapage (catch-up) ni de grille EPG complète.

## Application Windows

`desktop.cjs` a deux modes :
- **local** (inchangé) : `npm run desktop` / `Ouvrir Cockpit.cmd` sert Cockpit depuis ce PC ;
- **client** : l'application installée ouvre le Cockpit hébergé. L'adresse est demandée au premier lancement
  (enregistrée dans `%APPDATA%\Cockpit\cockpit-server.json`), ou fournie par `COCKPIT_URL`. Pour la changer,
  lancer `Cockpit.exe --reset-server`. Si l'adresse est injoignable, l'écran de connexion réapparaît.

Construction : `npm run build:windows` → `dist/windows/Cockpit-Setup-<version>.exe` (installateur) et
`Cockpit-<version>-win-x64.zip` (version portable). Electron et electron-builder sont pris à la volée par `npx`
(aucune dépendance ajoutée). Sous Linux sans Wine (CT113), la construction passe par l'image Docker
`electronuserland/builder:wine` (cache Electron dans le volume `cockpit-electron-cache`). L'exécutable n'est pas signé :
Windows SmartScreen affiche un avertissement au premier lancement (« Informations complémentaires › Exécuter quand même »).

### Construction, téléchargement et mises à jour (CO-114)

**Quand reconstruire ?** L'application n'embarque que la fenêtre (`desktop.cjs`, `desktop-preload.cjs`,
`desktop-features.cjs`, `desktop-games.cjs` (CO-115), `desktop-titlebar.html` et `desktop-titlebar-preload.cjs`, l’icône) : tout le reste est la page du Cockpit hébergé, qui se met à jour seule
(`public/updates.js`). Une nouvelle fonction de la page n'exige donc **pas** de nouvel exe ; seul un changement de ces
fichiers l'exige. Le serveur compare leur empreinte à celle de la dernière construction : « À jour » ou « À reconstruire ».

**Reconstruire** : page Projets › Cockpit (en bas à droite de l'en-tête du projet, ou carte « Application Windows » dans
« Projet et contexte ») › « Reconstruire l'exe ». Aucune IA : `windows-app.cjs` copie la fenêtre du code en service (le commit
déployé par Deployer) dans `$COCKPIT_STATE_DIR/windows-app/work`, lance `scripts/build-windows.js` (Docker
`electronuserland/builder:wine`, quelques minutes, la première fois l'image est téléchargée), puis range
`Cockpit-Setup-<version>.exe`, la version portable et `latest.json` (version, commit, sha512) dans
`$COCKPIT_STATE_DIR/windows-app/`. La carte affiche l'avancement et le journal ; une seule construction à la fois.
La version vaut `majeure.mineure` de `package.json` puis le nombre de commits (toujours au-dessus de la précédente).

**Télécharger** : panneau Réglages et outils du bas du rail › « Application Windows » (installateur ou .zip portable),
ou bouton « Télécharger » de la carte du projet. Routes : `GET /api/windows-app` (état), `POST /api/windows-app/build`,
`GET /api/windows-app/download[?kind=portable]` — derrière la connexion du site comme le reste de `/api`.

**Mettre à jour l'application installée** : dans l'application, un bandeau « Mise à jour de l'application Windows
disponible » apparaît quand une version plus récente est construite (vérifié au lancement puis toutes les 30 min ;
« × » le masque pour cette version). « Mettre à jour » télécharge l'installateur avec la session de la fenêtre, vérifie son
sha512, le lance en silencieux (`/S --force-run`) et ferme Cockpit : l'installateur remplace l'application en place
puis la relance ; l'adresse du serveur et les réglages sont conservés. Les applications construites avant CO-114
(0.1.0) ne savent pas s'installer seules : leur bandeau propose « Télécharger » (ouvre le navigateur), à installer une
dernière fois à la main.

**Barre de titre** : ni barre système ni barre de menus. Une bande fine (34 px, `desktop-titlebar.html`) aux couleurs du
fond de la page (relues au chargement puis toutes les 4 s : elles suivent le thème), avec le logo, « ⋯ » (recharger,
zoom, outils de développement), le plein écran, puis les boutons Windows dessinés par le système (`titleBarOverlay`).
Toute la bande déplace la fenêtre ; double-clic pour agrandir. La page Cockpit est dans une vue (`WebContentsView`) posée
sous la bande ; en plein écran (F11, bouton, ou lecteur TV) la bande disparaît. Raccourcis conservés : F11, Échap,
Ctrl+R/F5, Ctrl+0/+/-, Ctrl+Maj+I.
