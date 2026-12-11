# Spotify dans Cockpit

Depuis CO-102, Cockpit parle directement à l’API Web de Spotify, sans passer par Home Assistant. Le widget Spotify et le blind test secret l’utilisent. Le serveur garde l’appli et le compte ; le navigateur ne voit jamais ni secret ni jeton.

## Mise en route (une fois)

1. Sur [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), reprendre l’appli utilisée par Home Assistant, ou en créer une (API « Web API »). Il faut Spotify Premium.
2. Dans ses *Settings*, ajouter l’adresse de redirection affichée dans **Paramètres › Spotify** : `https://<adresse de Cockpit>/spotify-callback`. Elle doit correspondre exactement : HTTPS, même hôte, sans barre finale.
3. Dans **Paramètres › Spotify**, coller le *Client ID* et le *Client secret*, puis « Enregistrer ». Cockpit vérifie la clé auprès de Spotify avant de la garder.
4. Cliquer sur « Relier mon compte Spotify » et accepter les autorisations.

L’appli personnelle de Spotify accepte son propriétaire et 5 autres comptes, à ajouter dans *User Management*.

## Ce qui est stocké

- Fichier `COCKPIT_STATE_DIR/spotify.json`, en mode 0600 : identifiant, secret, jeton de renouvellement, nom du compte.
- Variante : `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` dans `web.env`. Le compte reste à relier depuis les Paramètres.
- « Délier » oublie le compte. « Tout oublier » efface aussi l’appli.

## Fonctionnement

- **Widget** : si Spotify est relié, il passe avant le lecteur Home Assistant. Sinon, le widget garde le chemin Home Assistant. L’état de lecture est relu toutes les 3 s pendant la lecture, toutes les 10 s sinon. Le serveur le garde 1,5 s en cache, partagé entre les écrans.
- **Commandes** : lecture, titre suivant ou précédent, aléatoire, répétition, volume, position, appareil Spotify Connect, favori, choix d’une de vos playlists.
- **Blind test** : 10 clics rapprochés sur « Lecture aléatoire ». Il cherche dans vos playlists et dans tout Spotify. L’artiste et le titre viennent de la playlist : aucune attente du lecteur.
  - Depuis CO-104 : 10 manches de 30 s. Artiste et titre se trouvent séparément, en plusieurs essais. Chaque élément trouvé rapporte `(50 + secondes restantes × 2) × multiplicateur`. Le multiplicateur vaut ×1,5 après 3 manches parfaites consécutives et ×2 après 5. Deux indices par manche (−20 chacun). Un record perso est gardé par playlist (`localStorage`, clé `mb.blindtest.best.<id>`). « Ajouter à mes titres likés » utilise la portée `user-library-modify` déjà demandée. Il n'y a pas d'ajout à une playlist : il faudrait une portée `playlist-modify` en plus.
  - Code : `public/easter-egg/blind-test/` — `store.js` (logique, chrono), `components.js` (RoundHeader, Player, AnswerInput, RevealCard, ResultsScreen), `game.js` (BlindTestModal : playlist, musique, événements), `match.js` (correspondance ; `TYPO_TOLERANCE` coupe la tolérance aux fautes).

## Limites imposées par Spotify (2026)

- Les playlists éditées par Spotify (Top 50, Daily Mix…) ne donnent pas leurs titres aux applis personnelles. Elles apparaissent grisées.
- La recherche renvoie au plus 10 résultats par page ; Cockpit en lit 2 pages.
- Quotas non publiés, partagés par toutes les applis du compte développeur, Home Assistant compris. En cas de `429`, Cockpit attend le délai demandé.
