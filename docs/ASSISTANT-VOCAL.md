# Assistant écrit et vocal (CO-56)

Bouton micro flottant (en bas à droite, au-dessus de la barre d’onglets sur téléphone) → vue plein écran :
bulle animée (écoute, réflexion, parole), fil de la conversation et saisie écrite. L’assistant répond à voix
haute en français ; parler pendant qu’il répond le coupe (détection de voix côté Gemini, lecture vidée aussitôt).

## Configuration du serveur
Dans `~/.config/cockpit/web.env` : `GEMINI_API_KEY=…` (ou `GEMINI_API_KEY_FILE`), puis redémarrer le service.
Sans clé, la vue affiche « Clé Gemini manquante » et rien ne plante. Options : `GEMINI_LIVE_MODEL`
(défaut `gemini-4-live`), `GEMINI_LIVE_VOICE`, `GEMINI_LIVE_API_VERSION` (défaut `v1beta`).

## Sécurité de la clé
`POST /api/voice/session` (protégé par le mot de passe du site) crée un **jeton éphémère** Gemini
(`/v1beta/auth_tokens`, 1 usage, 30 min, connexion à ouvrir sous 2 min) verrouillé sur le modèle, les consignes et
les outils. Le navigateur ouvre la WebSocket Live avec ce jeton ; la clé ne quitte jamais le serveur.

## Architecture
- `voice.cjs` : fournisseurs (`PROVIDERS.gemini` ; OpenAI Realtime s’ajoute à côté), consignes, déclaration
  unique des outils en JSON Schema neutre, exécution des outils Projets via `projects.voice` (API agents et gestes
  existants : `launch`, `accept`, `deployTask`, `deleteTask`).
- `public/voice/providers.js` : adaptateurs temps réel avec une interface commune (audio, texte, outils,
  transcriptions, interruption). `audio.js` + `mic-worklet.js` : micro PCM 16 kHz, lecture PCM 24 kHz.
- `public/voice/tools.js` : outils exécutés dans la page avec la connexion Home Assistant (appareils, météo,
  transports, listes de courses) et le lecteur radio ; les outils Projets passent par `POST /api/voice/tool`.
- `public/voice/voice.js`, `public/voice.css` : vue plein écran.

## Actions sensibles
Lancer, valider, déployer, supprimer une tâche, piloter un appareil, retirer un article : le premier appel répond
« confirmation_requise » et une carte Confirmer/Annuler s’affiche. L’action n’est exécutée que si, **après** la
question de l’assistant, l’utilisateur dit un « oui » explicite (transcription de sa voix, sans négation) ou touche
« Confirmer ». Le serveur refuse un outil sensible qui n’a pas suivi ce chemin.

## Limites connues
- Micro : HTTPS obligatoire ; refus ou absence de micro → message clair et mode écrit.
- Domotique, météo, trains et courses viennent de Home Assistant connecté sur l’appareil.
- Une session Live finit par expirer : « Reprendre » en ouvre une nouvelle (l’historique n’est pas transmis).
