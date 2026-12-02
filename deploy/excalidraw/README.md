# Excalidraw dans Applications

Hébergement : **CT113 application, 192.168.1.236**, comme OpenRadio et World Monitor (pas CT114/OpenClaw).
Adresse : `https://excalidraw.ggz.ovh`, protégée par la connexion Cockpit. Source : https://github.com/excalidraw/excalidraw (MIT).

`application.json` épingle Excalidraw à un commit complet. `Dockerfile` (ce dossier) reproduit la construction officielle sans BuildKit, absent de CT113 : `pnpm build:app:docker` (sans Sentry ni suivi), puis nginx. Il sert les polices depuis l'application elle-même au lieu du CDN d'Excalidraw ou d'esm.sh et retire le script d'analytics. Compose démarre l'image `${APP_IMAGE}` sur `192.168.1.236:3400`. Aucun volume : les dessins restent dans le navigateur (stockage local) ou dans les fichiers `.excalidraw` exportés.

Restent des services externes, uniquement sur action explicite : « Share »/lien partageable (json.excalidraw.com, chiffré de bout en bout), « Live collaboration » (oss-collab.excalidraw.com), bibliothèques publiques et IA. Le dessin seul ne contacte aucun serveur tiers.

Après « Clore et déployer » (la recette doit être sur `main`), avec la demande utilisateur :

```
node scripts/applicationctl.cjs register-app excalidraw deploy/excalidraw/application.json
node scripts/applicationctl.cjs domain excalidraw excalidraw.ggz.ovh
node scripts/applicationctl.cjs deploy-app excalidraw
node scripts/applicationctl.cjs status excalidraw
```

Puis dans `~/.config/cockpit/web.env` : `COCKPIT_EXCALIDRAW_HOST=excalidraw.ggz.ovh`, `COCKPIT_EXCALIDRAW_UPSTREAM=http://192.168.1.236:3400`, et ajouter `excalidraw.ggz.ovh` à `COCKPIT_ALLOWED_HOSTS` ; redémarrer Cockpit. Tant que ce n'est pas fait, `/excalidraw.html` affiche un message : jamais de renvoi vers excalidraw.com.

État 2026-12-02 : compagnon `excalidraw` enregistré, domaine validé, premier déploiement réussi, `web.env` complété ; la prise en compte demande le redémarrage de Cockpit (fait par le prochain « Clore et déployer »).

Dans Cockpit, le module « Excalidraw » (bibliothèque des modules, catégorie Quotidien) affiche le tableau blanc dans une tuile du tableau de bord, avec « Ouvrir en grand ». Le dock propose aussi « Excalidraw » (✏️), ajouté une seule fois aux docks déjà enregistrés. `/excalidraw.html` affiche l'application dans un cadre ; `/excalidraw-frame` ouvre la session sur l'hôte Excalidraw par jeton à usage unique (même mécanisme qu'OpenRadio). Les identifiants Cockpit ne sont jamais transmis à Excalidraw. CSP : scripts inline et WebAssembly autorisés (index.html et sous-ensemble des polices), uniquement sur cet hôte.

Vérifier après publication : chargement sans erreur console, dessin d'une forme conservée après rechargement, export PNG/`.excalidraw`. Mettre à jour la source uniquement en changeant le commit épinglé après essais.

Voir [le fonctionnement commun](../../docs/APPLICATIONS.md).
