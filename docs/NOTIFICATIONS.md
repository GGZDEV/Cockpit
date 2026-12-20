# Centre de notifications

La cloche de Cockpit (rail du bureau et de la tablette, dock du téléphone, en-tête de la veille) raconte **ce qui vient de se passer**, avec une pastille du nombre non lu. Elle complète le module « À traiter », qui reste la liste de **ce qui attend une action** : une notification lue reste dans l’historique, un élément « À traiter » disparaît une fois traité.

Aucune notification n’est produite ni affichée par une IA : le serveur compare l’état actuel à l’état précédent et ne consomme aucun jeton.

## Ce qui est notifié

| Famille | Événement | Sévérité |
| --- | --- | --- |
| Tâches | Tâche passée « À valider », « Bloquée », « Terminée » ou « Déployée » (code, titre, projet) | Info, Attention, Réussi |
| Tâches | Fin d’exécution d’un agent : réussie, bloquée (question), interrompue ou en échec, avec les jetons consommés s’ils sont connus | Réussi, Attention, Urgent |
| Déploiements | Déploiement réussi, échoué, ou annulé (retour à la version précédente) | Réussi, Urgent, Attention |
| Serveur | Alerte Proxmox qui apparaît (CT/VM arrêté, disque plein, sauvegarde trop ancienne) | selon l’alerte |
| Streaming | Demande Seerr en échec, téléchargement bloqué | Attention |
| Maison | Alerte Home Assistant (fuite, fumée, porte restée ouverte…) | selon l’alerte |
| Réservations | Nouvelle réservation Cal.com | Info, Attention si à confirmer |

Une fin d’exécution qui fait passer la tâche « À valider » ou « Bloquée » donne une seule notification (la colonne est rappelée dans le détail). Les alertes des quatre dernières familles reprennent les sources de « À traiter », avec les mêmes réglages et secrets : une alerte est notifiée quand elle **apparaît**, une seule fois tant qu’elle reste présente ; une source en panne n’efface rien. Si elle disparaît puis revient, elle est notifiée de nouveau.

Chaque notification a un identifiant stable (le même événement revu ne crée pas de doublon), une date, une sévérité, une source, un titre court, un détail et un lien : un clic ouvre la tâche, le projet et son bloc Déploiement, la tuile serveur, la pièce, la recherche Streaming ou l’adresse externe, et marque la notification comme lue.

## Panneau

- Filtres par source et par sévérité (un second clic retire le filtre).
- « Tout marquer comme lu » (s’applique au filtre affiché), lu / non lu par ligne, suppression par ligne, « Effacer les lues ».
- Historique borné à **200 entrées** (les plus anciennes partent d’abord) et purgé après **30 jours**.
- Le compteur se met à jour sans recharger la page, au rythme du rafraîchissement existant (chaque minute et au retour sur l’onglet) et après chaque geste.

## Réglages : Paramètres › Notifications

Tout se règle dans l’interface ; aucune variable d’environnement ni commande :

- **Familles** : tâches, déploiements, serveur, streaming, maison, réservations. Une famille coupée n’ajoute plus rien au journal (et ne rejoue pas le passé une fois réactivée).
- **Sévérités système** : celles qui déclenchent une notification système (par défaut Urgent et Attention).
- **Notifications du bureau Windows** : bulles système de l’application Windows pour ces sévérités, et pour les messages des agents. Ce réglage remplace l’ancien bouton « Notifications des agents » de la carte Fenêtre Windows (qui ne sert plus que de repli avec un serveur ancien). Désactivées par défaut. L’application doit être à jour (bouton « Reconstruire l’exe »).

## Fonctionnement côté serveur

- Module `notifications.cjs`, routes `/api/notifications` :
  - `GET /api/notifications?source=tasks,deploy&severity=critical&unread=1` — liste filtrée, compteurs non lus par source, réglages ;
  - `GET /api/notifications/summary` — compteur non lu (pastille) ;
  - `GET /api/notifications/desktop` — non lues des sévérités système, pour l’application Windows ;
  - `POST /api/notifications/item/<id>/read` (`{ "read": false }` pour repasser non lue), `DELETE /api/notifications/item/<id>` ;
  - `POST /api/notifications/read-all` (`{ source, severity }` facultatifs), `DELETE /api/notifications?read=1` (efface les lues) ;
  - `GET` / `PUT /api/notifications/settings`.
- Journal : `<dossier d’état>/notifications.json` (réglages, notifications, état de référence), écrit d’un bloc. Il fait partie du dossier d’état à sauvegarder. Au tout premier démarrage, l’état existant est appris sans rien notifier ; ensuite, l’état de référence gardé dans le fichier évite toute répétition après un redémarrage.
- Observation : à chaque enregistrement du service Projets, toutes les 15 secondes par sécurité et à chaque lecture de la liste ; sources de « À traiter » toutes les 5 minutes (cache de 60 s de la file) et à chaque lecture de la file.
