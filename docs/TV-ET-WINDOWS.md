# TV en direct et application Windows (CO-72)

## TV en direct — `/iptv.html`

Lecteur de chaînes façon « guide TV » intégré à Cockpit : groupes, liste des chaînes avec programme en cours,
lecteur avec bandeau d'information, guide des programmes (en cours et à suivre), favoris, récents, recherche,
zapping au clavier, plein écran et image dans l'image. Lien « TV en direct » 📺 proposé une fois dans le dock (mode serveur).

**Sources** (bouton ⚙ de la page) :
- liste **M3U/M3U8** (adresse), avec guide XMLTV éventuel (`url-tvg` de la liste ou adresse saisie, `.xml` ou `.xml.gz`) ;
- compte **Xtream Codes** (serveur, identifiant, mot de passe) : chaînes en direct et guide `xmltv.php`.

**Fonctionnement** (`iptv.cjs`, routes `/api/iptv/*`) :
- Les sources sont enregistrées dans le dossier d'état (`$COCKPIT_STATE_DIR/iptv.json`, droits 0600). Les adresses
  et identifiants ne sont jamais renvoyés au navigateur.
- Flux, segments HLS, clés et logos HTTP passent par `/api/iptv/s/<jeton>` : jeton signé par le serveur (HMAC, 12 h,
  renouvelé à chaque redémarrage). Les listes HLS sont réécrites pour que chaque segment repasse par le relais.
  Cela évite le blocage du contenu HTTP dans une page HTTPS et les refus CORS.
- Les adresses du réseau local ne sont relayées que pour l'hôte configuré dans la source (ex. un Tvheadend local).
- Le contenu relayé qui n'est pas un média est servi en `application/octet-stream` avec `CSP: sandbox`.
- Lecture : HLS par `public/vendor/hls.min.js` (hls.js 1.7.4), MPEG-TS par `public/vendor/mpegts.min.js`
  (mpegts.js 1.8.2), fichiers par le lecteur natif. Les deux bibliothèques (Apache-2.0) sont chargées à la demande.
  Si une adresse sans extension échoue dans un format, l'autre est tenté une fois.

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
