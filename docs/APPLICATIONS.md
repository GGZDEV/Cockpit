# Applications : développer, installer et publier

Le conteneur **CT113 application**, `192.168.1.236`, héberge Cockpit, Claude Code, Deployer, God's Eye, World Monitor, OpenRadio et Excalidraw. OpenClaw est un client facultatif extérieur. CT114 n'est plus la cible par défaut.

## Droits effectifs des tâches

Sur cette installation, `COCKPIT_APPLICATIONS=1` autorise les outils réseau et Docker local pour les tâches Claude existantes et nouvelles, y compris les sessions reprises. Le contexte serveur est ajouté au lancement, même si un ancien `CLAUDE.md` parle encore d'interdiction réseau. Attention : une session créée avant cette politique peut conserver son instantané système natif ; la reprise seule ne garantit pas son remplacement. L'utilisateur a autorisé ces droits pour son usage personnel. L'accès au socket Docker donne de larges droits sur le conteneur Applications : ce n'est pas une isolation de sécurité face à du code malveillant.

Ne pas modifier les conteneurs en ligne pour essayer une tâche : construire une image et démarrer un conteneur temporaire nommé avec le code de tâche, sur un port libre. Les dépôts/worktrees restent séparés du code servi. Ne pas utiliser CT104/OpenClaw comme dépendance d'hébergement.

## Publication : conserver les règles du projet

`Clore` ne publie pas. `Déployer` (bouton de la tâche, sans la clore) fusionne/pousse selon le fonctionnement existant ; `Retirer de la production` (menu « ⋯ ») retire ensuite ce que la tâche a fusionné ; le mode automatique ou manuel reste inchangé. L'agent peut préparer une recette et tout vérifier sans publier. Un lancement explicite de Deployer ou une création de domaine par l'agent requiert que la demande utilisateur autorise cette opération ; ne pas remplacer la validation par un `git push` ou un `docker compose up` directement sur la production.

Outil disponible sur le serveur :

```
node /home/openclaw/services/cockpit/scripts/applicationctl.cjs help
node /home/openclaw/services/cockpit/scripts/applicationctl.cjs state
node /home/openclaw/services/cockpit/scripts/applicationctl.cjs configure <id-projet> deploy/application.json
```

`configure` enregistre une recette sans lancer de publication et conserve branche/mode automatique. Il utilise les identifiants serveur sans les afficher. Pour les compagnons (OpenRadio par exemple), `register-app <slug> <recette>`, `deploy-app <slug>`, `status <slug>` et `domain <slug> <nom-exact>` s'adressent au même Deployer. Ne jamais mettre une clé dans le JSON.

## Mise en ligne automatique (l'utilisateur ne renseigne que l'URL)

Un projet en mode **Automatique**, avec une URL, un dépôt GitHub et une copie locale prête, mais sans recette, reçoit une tâche Claude « Mise en ligne automatique de <nom> », créée et lancée par Cockpit (une seule fois par URL ; si elle est supprimée, elle n'est pas recréée pour la même URL). Claude prépare et teste `Dockerfile`, `compose.yaml` et `deploy/application.json` (avec `upstream`), puis commite dans sa branche sans publier. Dès son résultat, si la recette est commitée, Cockpit clôt la tâche (fusion et push sur la branche de production), adopte la recette, renseigne le nom public d'après l'URL (domaine `.ggz.ovh`) et son adresse interne, enregistre le projet, valide ce nom (c'est l'URL saisie par l'utilisateur) et lance le premier déploiement. Sans recette commitée, la tâche reste « À valider » avec l'explication de Claude. Les déploiements suivants suivent le mode automatique habituel. Un projet en mode manuel n'est jamais pris en charge ainsi.

## Construction préalable : une fusion qui ne construit pas ne part pas

Pour une Application (commande Deployer `/usr/local/bin/application-deploy <app> . <recette> "$DEPLOY_COMMIT"`), « Déployer » fusionne la branche de la tâche dans la copie locale, puis **construit l'image du commit fusionné avant tout envoi sur GitHub** (`prebuild.cjs`) : copie propre (`git worktree`), même fichier Compose, même projet `application-<app>`, même `APP_IMAGE`.

- Échec (ex. deux tâches correctes séparément mais incompatibles une fois réunies) : la branche de production locale revient à son état d'avant la fusion, rien n'est envoyé, la production n'est pas touchée. L'erreur de construction s'affiche dans la conversation, avec « Demander à l'agent de corriger ».
- Réussite : l'image reste dans le cache Docker local, partagé avec Deployer (même machine) ; sa construction devient quasi immédiate et le déploiement se réduit au redémarrage du conteneur.
- Au-delà de 8 s, la réponse revient tout de suite et la tâche affiche « Construction… » ; un redémarrage de Cockpit pendant la construction retire la fusion locale non vérifiée.
- `COCKPIT_PREBUILD=0` désactive l'étape. Cockpit lui-même (déployé par ssh) n'est pas concerné.

Dockerfile d'une Application Next.js : préférer la sortie `standalone` et placer les étapes qui ne dépendent pas du code (paquets système, script de démarrage, `ENV`/`USER`/`CMD`) avant les `COPY` du code. Avec le constructeur Docker classique, chaque étape située après une copie qui change est refaite et recopie toute l'image.

## Recette Compose pour les projets futurs

Ajouter au dépôt `deploy/application.json` :

```json
{
  "compose": "compose.yaml",
  "healthUrl": "http://192.168.1.236:3200/",
  "expect": "Mon application"
}
```

Le Compose expose ce port sur `192.168.1.236`, possède une politique de redémarrage, limite mémoire et journaux. Les volumes nommés conservent les données entre publications ; une migration destructive de données exige un plan de sauvegarde/retour arrière. Le runner installé `/usr/local/bin/application-deploy <slug> . deploy/application.json "$DEPLOY_COMMIT"` construit/démarre puis vérifie l'URL interne. Deployer exécute la même recette au commit précédent en cas d'échec, sans toucher les volumes.

Pour une source externe épinglée : voir `deploy/openradio/application.json`, `source.repository`, `source.commit` complet et `dockerfile` du dépôt. L'image est étiquetée par commit de livraison et injectée dans Compose via `${APP_IMAGE}`. Pour un compagnon, ajouter `repository` (`owner/repo`), `url`, `recipe`, et éventuellement `domain`/`upstream`. Les domaines protégés passent par Cockpit et ne transmettent jamais ses identifiants à l'application.

## Résultat attendu

Ne pas annoncer « déployé » pour un simple commit ou des tests du dashboard. Construire réellement, vérifier HTTP et API, puis lecture/interactions et capture si interface. Dire explicitement ce qui reste non vérifié. Ne pas fournir des commandes administrateur à l'utilisateur lorsqu'elles peuvent être exécutées ici.

## Migration World Monitor 2026-11-12

Transfert des images déjà en service, configurations et volume Redis vers CT113, sans changement de domaine ou d'identifiants. L'ancienne installation CT114 est conservée arrêtée pour retour arrière, jamais supprimée automatiquement. La configuration Cockpit pointe désormais vers `http://192.168.1.236:3000`. Les recettes Deployer utilisent Applications, pas CT114.
