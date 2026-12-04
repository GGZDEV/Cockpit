# Assistant écrit et vocal (CO-56)

Bouton micro flottant (en bas à droite, au-dessus de la barre d’onglets sur téléphone) → vue plein écran :
bulle animée (écoute, réflexion, parole), fil de la conversation et saisie écrite. L’assistant répond à voix
haute en français ; parler pendant qu’il répond le coupe (détection de voix côté Gemini, lecture vidée aussitôt).

## Réglages (Paramètres › Assistant)
Tout se règle dans Cockpit, pour tous les appareils (fichier `voice-settings.json` du dossier d’état, 0600) :
- **Fournisseur** :
  - *Gemini Live* : audio natif temps réel. Modèle (bouton « Lister »), voix, version d’API.
  - *OpenAI Realtime* : audio natif temps réel, ou serveur compatible (adresse d’API réglable). Modèle, voix.
  - *Modèle texte compatible OpenAI* : Ollama ou LM Studio **en local**, vLLM, OpenAI, Mistral, OpenRouter, Gemini
    (`…/v1beta/openai`)… Cockpit relaie les échanges, donc une adresse locale ou du réseau maison fonctionne même
    depuis le téléphone en HTTPS. Écoute : reconnaissance du navigateur, service de transcription compatible Whisper
    (`/audio/transcriptions`, par ex. speaches en local) ou écrit seul. Voix : voix du navigateur (choisie par
    appareil) ou service `/audio/speech` compatible (Kokoro, Piper… en local).
- **Langue** et **consignes supplémentaires** (les confirmations des actions sensibles restent imposées).
- **Clés** : en écriture seule. Le navigateur voit seulement « clé enregistrée ici » ou « lue dans web.env ».
  Priorité : clé des Paramètres, puis variable `web.env` (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `COCKPIT_CHAT_API_KEY`,
  `COCKPIT_STT_API_KEY`, `COCKPIT_TTS_API_KEY`, ou leur variante `_FILE`).
- **Tester** vérifie la clé et la configuration du fournisseur choisi.

Sans clé, la vue affiche « Clé … manquante » et rien ne plante.

## Sécurité de la clé
`POST /api/voice/session` (protégé par le mot de passe du site) crée un **jeton éphémère** Gemini
(`/v1beta/auth_tokens`, 1 usage, 30 min, connexion à ouvrir sous 2 min) verrouillé sur le modèle, les consignes et
les outils. Le navigateur ouvre la WebSocket Live avec ce jeton ; la clé ne quitte jamais le serveur.

## Architecture
- `voice-settings.cjs` : réglages et clés. `voice-providers.cjs` : fournisseurs (`gemini`, `openai`, `chat`).
- `voice.cjs` : routes, consignes, déclaration
  unique des outils en JSON Schema neutre, exécution des outils Projets via `projects.voice` (API agents et gestes
  existants : `launch`, `accept`, `deployTask`, `deleteTask`).
- `public/voice/settings.js` : panneau Paramètres › Assistant.
- `public/voice/providers.js` : adaptateurs (Gemini Live, OpenAI Realtime, chaîne texte) avec une interface commune (audio, texte, outils,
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
