# Service YouTube (module « YouTube » du tableau de bord)

Hébergement : **CT113 application, 127.0.0.1:3420**, joignable seulement par Cockpit (aucun domaine, aucune clé).
`server.cjs` lance yt-dlp et ffmpeg : 2 téléchargements à la fois, 6 heures de vidéo au plus, fichiers effacés après une heure
(et au redémarrage). yt-dlp se met à jour au démarrage puis chaque jour, car YouTube change souvent.

Après accord de l'utilisateur, une fois la recette publiée sur `main` :

```
node scripts/applicationctl.cjs register-app youtube deploy/youtube/application.json
node scripts/applicationctl.cjs deploy-app youtube
node scripts/applicationctl.cjs status youtube
```

« YouTube bloque momentanément… » : l'adresse du serveur est limitée par YouTube, réessayer plus tard. Si toutes les vidéos
échouent, redémarrer le conteneur pour forcer la mise à jour de yt-dlp.
