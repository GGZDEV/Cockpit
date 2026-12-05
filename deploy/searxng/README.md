# SearXNG (recherche web de l'assistant)

Hébergement : **CT113 application, 192.168.1.236:3410**, réseau maison uniquement (aucun domaine public, aucune clé).
L'assistant de Cockpit l'interroge côté serveur (`/search?format=json`). Image officielle épinglée par empreinte,
réglages dans `settings.yml` intégrés à l'image ; la clé de session est tirée au hasard à chaque démarrage.

Après accord de l'utilisateur, depuis Cockpit :

```
node scripts/applicationctl.cjs register-app searxng deploy/searxng/application.json
node scripts/applicationctl.cjs deploy-app searxng
node scripts/applicationctl.cjs status searxng
```

Puis Paramètres › Assistant › Recherche web : SearXNG, adresse `http://192.168.1.236:3410`.
Mettre à jour : changer l'empreinte `FROM` du Dockerfile après essai.
