# Projets : création, copie locale, développement, déploiement

Un projet Cockpit suit un chemin unique : **créer → copie locale → développer (Claude Code) → déployer**. Cockpit ne déploie rien lui-même :
il enregistre le projet auprès du **service de déploiement** (CT 113 `deployer`, API HTTP JSON sur le réseau local) et affiche son état.
Le service clone le dépôt depuis GitHub, teste, construit, publie, vérifie la santé du site et revient en arrière si elle échoue.

```
Cockpit (ce PC) ──PUT /projects/<id>──────────► service de déploiement (192.168.1.236:8080)
   │  bouton « Déployer » ──POST …/deploy──────►  clone GitHub → tests → build → publication → contrôle de santé
   │  état, journal court ◄──GET /projects/<id>──  (retour arrière automatique si la santé échoue)
   └─ copie locale ──git push──► GitHub ◄── sondage chaque minute (mode automatique)
```

Le contrat de l'API est écrit par le service (`deployer/CONTRAT.md`, version 1). Cockpit n'utilise que : `GET /health`, `PUT` / `GET /projects/<id>`,
`POST /projects/<id>/deploy`, `GET /projects/<id>/subdomain` et `…/subdomain/approve`. Les routes `rollback` et `DELETE` ne sont pas appelées.

## Réglages du serveur Cockpit (variables d'environnement)

| Variable | Rôle | Défaut |
|---|---|---|
| `COCKPIT_DEPLOYER_TOKEN` | jeton d'API du service (**obligatoire** pour déployer) | aucun : le bouton est désactivé et le dit |
| `COCKPIT_DEPLOYER_URL` | adresse du service | `http://192.168.1.236:8080` |
| `COCKPIT_GITHUB_TOKEN` | facultatif : jeton transmis au GitHub CLI (`gh`) pour créer un dépôt, si `gh` n'est pas déjà connecté (`gh auth login`) | aucun |
| `COCKPIT_PUBLIC_DOMAIN_SUFFIX` | seul suffixe accepté pour un nom public | `.ggz.ovh` |
| `COCKPIT_WORKSPACES` | dossier des copies locales (déjà existant) | dossier parent de Cockpit |

À définir comme variables d'environnement de l'utilisateur sur le PC où tourne Cockpit, puis relancer Cockpit. Le jeton n'est lu que par le serveur : il ne
figure ni dans l'interface, ni dans `data/projects.json`, ni dans les journaux, ni dans les messages d'erreur (ils sont expurgés avant affichage). Le jeton
du service est dans `/etc/deployer/api-token` sur le CT 113 ; ne le copiez pas dans un dépôt.

## Ce que l'utilisateur voit

- **Formulaire de projet → « Déploiement »** : URL de déploiement (`https://…` obligatoire), case « Déploiement automatique » (décochée par défaut)
  et branche de production (`main`). Le type et ses réglages ne sont plus demandés : la recette est préparée une seule fois dans le service
  (même dépôt GitHub) et Cockpit la reprend telle quelle, contrôle de santé compris. Sans recette, le projet reste « à compléter ».
- **« Déployer » (bouton de la tâche)** : si la branche de la tâche (`cockpit/<code>-…`) a des commits, Cockpit (un programme, sans agent) la fusionne dans la
  branche de production de la copie locale puis la pousse sur GitHub, **sans clore la tâche** : on vérifie le résultat en production, puis on clique
  **« Clore »** (qui ne publie rien de plus) ou **« Retirer de la production »** (menu « ⋯ »). « Redéployer » envoie les commits ajoutés depuis. Seuls les commits partent : une modification non committée du worktree
  (souvent un fichier réécrit par les tests) est laissée de côté et signalée. Refusé sans rien toucher si la copie locale a des modifications
  non committées, si `main` a divergé de GitHub ou en cas de conflit. Le déploiement suit ensuite : automatique, ou bouton « Déployer ».
- **Repères dans la conversation** : chaque « Déployer » ajoute un repère après l'échange déployé (« Envoyé sur GitHub · abc1234 · déploiement
  en attente », puis « Déployé pour essai » quand un déploiement réussi le contient, ou « Déploiement échoué »). Si la conversation continue
  ensuite, le dernier repère l'indique (« la suite de la conversation n'est pas déployée ») et l'en-tête affiche « Modifiée depuis le dernier déploiement ».
- **Savoir quand c'est en ligne** : tant qu'un repère est « en attente », Cockpit relit le service de déploiement toutes les 15 s (au lieu
  d'une fois par minute) et la page toutes les 2,5 s, pendant 30 min au plus. Le repère passe à « déploiement en cours (étape)… » pendant
  le travail du service, puis à « Déployé pour essai » avec un bouton **Ouvrir** ; un message signale « CO-xx est en ligne sur … » (ou l'échec).
- **« Revenir ici »** (sur un repère suivi d'autres échanges ou déploiements) : la tâche revient à ce déploiement, partout.
  Production : les fusions de la tâche postérieures sont retirées par un commit « Retour de CODE au déploiement du … », poussé sur GitHub,
  puis redéployé. Code : la branche de la tâche revient au commit déployé (`git reset --hard` dans son worktree) ; l'état abandonné, modifications
  non committées comprises, reste dans `refs/cockpit/retours/CODE-<horodatage>`. Conversation : les échanges suivants restent visibles, grisés,
  et l'agent repart d'une **nouvelle session** prévenue du retour (il ne se souvient pas de ce qui a été abandonné).
- **« Retirer de la production » (rollback)** : visible dès que la tâche a été envoyée sur GitHub, close ou non. Cockpit retrouve les fusions `CODE · …` de la tâche
  dans la branche de production, les annule par **un seul commit** « Annulation de CODE · … » (jamais de réécriture d'historique), le pousse, puis le
  déploiement suit (automatique, ou lancé par l'interface en mode manuel). La tâche repasse « À faire » ; sa branche est conservée et la redéployer
  annule l'annulation. Refusé sans rien toucher en cas de conflit (une tâche plus récente modifie les mêmes lignes).
- **Ordre des colonnes** : À faire → En cours → À valider → **Déployé** → **Terminé**. On déploie pour vérifier, puis on clôt.
  Une tâche publiée passe seule en « Déployé » dès qu'un déploiement réussi contient sa dernière version (pas si la conversation a continué
  depuis, ni pendant qu'un agent y travaille) : c'est le signal « c'est en ligne, à vérifier ». « Redéployer » la remet « À valider » jusqu'à la
  mise en ligne suivante. Un échec reste visible sur la tâche (bordée de rouge, message du service). « Clore » la passe en « Terminé », sans retour.
  Migration (version 2 de `projects.json`) : les tâches « Déployé » de l'ancien ordre, déjà closes, passent une fois en « Terminé ».
- **Bloc « Déploiement » du projet** (tableau et fiche) : lien vers l'URL, mode, dernier déploiement (**en attente / en cours / réussi / échoué / revenu en arrière**),
  commit, étape, message, **journal court** (40 lignes), boutons **Déployer** (devient **Redéployer** en mode automatique) et **Actualiser**.
  Désactivé avec la raison écrite à côté si l'URL, le dépôt ou le type manquent, si le service n'a pas de jeton, ou si un déploiement est en cours.
- **Erreurs** : service injoignable, délai dépassé, jeton refusé, réglages refusés (message du service), déploiement déjà en cours : chacune a un message en français.
  Un projet non enregistré affiche la raison et un bouton **Réenregistrer** ; une panne passagère est réessayée toutes les minutes.
- **Nom public** : si le service attend l'accord de l'utilisateur, le bouton **« Valider la mise en ligne publique de x.ggz.ovh »** apparaît ; il demande une
  confirmation, vérifie que le nom correspond à celui du service, puis appelle `subdomain/approve`. C'est le seul chemin vers cet appel. Cockpit ne touche ni au DNS ni au proxy.

## Contrôle des tâches (CO-129)

Ce qui vérifie, autorise et bloque vit dans le code et dans le dépôt, pas dans les consignes données à l'agent :

- **Check** : quand l'agent a fini, la tâche est « À valider » et Cockpit lance lui-même `scripts/check.sh` dans le worktree (sans agent ni jeton,
  15 min au plus, environnement sans secrets). Rouge → **Bloqué**, avec la raison, la sortie du check et l'historique des checks. Vert → déploiement
  automatique (même chemin que « Déployer »), ou attente de votre clic si le projet est **sensible**. « Déployer » et « Clore » refusent toute
  publication tant que le dernier check de la dernière exécution n'est pas vert (`409 check-required`). Sans `scripts/check.sh`, rien ne change.
- **Bloqué** : boutons « Relancer en Sonnet », « Relancer en Opus » (même session, modèle forcé pour cette relance, consigne = la sortie du check),
  « Relancer le check » (sans agent) et « Abandonner » (close sans rien publier, la branche reste).
- **Hook Stop du dépôt** (`.claude/hooks/on-stop.sh`) : actif seulement si `COCKPIT_TASK=1` (posé par Cockpit), il relance Claude sur un check rouge
  au plus `COCKPIT_STOP_RETRIES` fois (réglage du projet, 0 à 2, défaut 2). Chaque essai consomme des jetons : 0 pour comparer.
- **Projet sensible** : `--permission-mode auto` (le classifieur de Claude Code juge les actions à risque, ce qui consomme des jetons) ; une action
  refusée met la tâche en Bloqué. Les autres projets restent en `bypassPermissions` avec les interdits fixes.
- **Une tâche à la fois par projet** : un lancement pendant qu'une autre tâche du projet travaille ou passe son check attend dans une file
  (« Retirer de la file » possible) et part seul ensuite. Écrire une tâche ne la lance jamais.
- **Base à jour** : un nouveau worktree part de la branche de production locale, ou de celle de GitHub si elle est en avance ; avant chaque
  exécution, Cockpit pousse la branche de la tâche sur GitHub (jamais bloquant).
- **Jetons** : chaque carte affiche les jetons de la tâche (entrée + sortie + écriture de cache ; la relecture du cache et le coût estimé au prix
  de l'API sont dans l'infobulle), chaque projet son total sur 7 jours glissants. Calculé sur les exécutions déjà enregistrées : rétroactif.
- **Boutons manuels** (une session Claude Code Sonnet neuve, seulement au clic ; ses jetons comptent dans la tâche) :
  - **Review** (« Relire le code », menu « ⋯ ») : relecteur en lecture seule qui n'a pas vu le travail ; il reçoit le diff et le `REVIEW.md` du dépôt et ne corrige jamais. S'il relève
    un problème « Important », l'agent de la tâche reçoit la liste et corrige (une seule ronde) ; des remarques mineures seules ne relancent rien.
  - **Verify** (« Vérifier que ça marche ») : le skill `verify` du dépôt, dans le dossier de la tâche ; texte par défaut, captures jointes avec « Vérifier avec captures ».
    S'il modifie un fichier, la publication attend un nouveau check.
  - **Découper** (brouillon jamais lancé) : proposition de sous-tâches en lecture seule ; vous cochez et renommez, « Créer les tâches » les met
    dans « À faire » sans rien lancer, et le brouillon d'origine passe « Découpée ».
  - **Préparer le repo** (projet) : une tâche écrit `scripts/check.sh`, le skill verify, `REVIEW.md` et un `CLAUDE.md` court ; Cockpit ajoute
    lui-même `.claude/settings.json` (hook Stop et règles deny), `.claude/hooks/on-stop.sh` et la CI GitHub (aucun jeton), lance le check, pousse la
    branche et **ouvre une PR** (jamais de fusion par Cockpit ; « Déployer » est refusé). La PR signale si la branche de production n'est pas protégée.
  - **Rétro** (projet) : Cockpit rassemble sans jeton les 20 dernières PR fusionnées, les fusions et corrections de la branche de production, les
    checks rouges et les problèmes de relecture de ses tâches ; une tâche en tire des tests, règles de lint ou lignes de `REVIEW.md`, livrés par PR.
  - Quand le dépôt suit désormais un `CLAUDE.md` (après la PR du kit), le fichier généré par Cockpit dans la copie locale est retiré avant la fusion.
- **Retour arrière** : décocher « Check obligatoire » dans un projet, ou `COCKPIT_CHECK_GATE=0` pour tout couper.

## Créer un projet

1. **À partir d'un dépôt existant** : comme avant (clone dans le dossier des projets, `CLAUDE.md` court généré). Le déploiement est facultatif et se règle plus tard.
2. **Projet neuf** (« Créer le dépôt GitHub… ») : Cockpit crée le dépôt (**privé** sauf case « Dépôt public »), le clone, écrit `README.md` et `.gitignore`,
   fait le premier commit et le pousse, prépare le `CLAUDE.md`, puis enregistre le projet auprès du service. L'avancement s'affiche dans le projet ; chaque étape
   est reprenable avec **Réessayer** (le dépôt n'est jamais recréé, un fichier existant jamais écrasé, un commit jamais refait).

Capacités GitHub : Cockpit n'a **aucun identifiant GitHub propre**. Le clone et les `git push` utilisent les accès Git déjà enregistrés sur le PC. La création d'un
dépôt passe par le **GitHub CLI** (`gh`, argument en tableau, sans shell), connecté sur le PC ou alimenté par `COCKPIT_GITHUB_TOKEN`. Sans `gh` ou sans droit « repo »,
le projet est créé quand même, l'interface dit précisément ce qui manque, et « Réessayer » reprend après correction. Le push exige aussi une identité Git (`user.name`,
`user.email`) et un accès en écriture (`gh auth setup-git`) sur le PC ; leur absence est expliquée de la même façon.

## Données (rétrocompatibles)

Ajouts sur un projet, tous facultatifs ; un projet sans ces champs se lit avec les valeurs par défaut et n'est jamais migré ni écrit :

- `deployment` : `{ url, auto, branch, type, config, buildCmd, testCmd, publicDomain, publicUpstream }` (réglages saisis, validés).
- `deployState` : `{ slug, registered, last, subdomain, checkedAt, error }` (état relu auprès du service ; jamais de secret).
- `bootstrap` : `{ status, step, error, request }` (création d'un projet neuf).

L'identifiant côté service (`slug`) vient du nom du projet, est figé à la première réussite et ne reprend jamais un projet du service qui pointe vers un autre dépôt.

## API de l'interface (`/api/projects/…`)

| Route | Effet |
|---|---|
| `GET deploy-config` | service configuré/joignable, GitHub utilisable (aucun secret) |
| `POST projects` / `PATCH projects/<id>` | corps : `deployment`, et `newRepository: { name?, owner?, private? }` à la création |
| `GET projects/<id>/deploy` | relit l'état auprès du service |
| `POST projects/<id>/deploy` | déploiement manuel ; `202 { project, warnings }` (avertissement si des commits locaux ne sont pas sur GitHub) |
| `POST projects/<id>/deploy-register` | (ré)enregistre auprès du service |
| `POST projects/<id>/deploy-public` | `{ name }` : accord sur le nom public |
| `POST projects/<id>/bootstrap` | relance la création d'un projet neuf |

L'accès des agents (`/agent/v1/`) ne reçoit que la **lecture** (`deploy`, `newRepository` dans `state`) ; déployer, activer l'automatique, régler un déploiement ou valider
un nom public leur est refusé (403). La compétence OpenClaw générée (`npm run agents:openclaw-skill`) le dit.

## Documenter sur GitHub (CO-76)

Bouton « Documenter sur GitHub » (en-tête d'une nouvelle tâche, fiche du projet), visible quand la copie locale d'un dépôt GitHub est prête.
Après confirmation, Cockpit lance tout de suite le moteur du projet avec une consigne fixe (`project-docs.cjs`) : README, `docs/`
(architecture, configuration, exploitation), captures dans `docs/screenshots/`, CHANGELOG, et la ligne « Documentation à jour au <date> ».
Aucune tâche n'apparaît au tableau (tâche interne `hidden: 'docs'`, code `<CLÉ>-DOC<n>`). Dès que l'agent rend son résultat, Cockpit publie
seul, comme « Clore » : fusion dans la branche de production puis envoi sur GitHub ; Deployer suit ensuite les réglages du projet.
Le projet garde `docs.last` (date, commit) : la mise à jour suivante repart de `git log <commit>..HEAD`. Une question, un échec ou un
redémarrage est affiché sur le projet (« Documentation non publiée ») et le bouton reste utilisable. API : `POST /api/projects/projects/:id/docs`.

## Mode automatique

Cockpit enregistre `auto: true` ; le service sonde GitHub chaque minute et déploie quand la branche de production reçoit un nouveau commit. Cockpit relit l'état
(toutes les minutes en tâche de fond, toutes les 15 s pendant un déploiement). **Les moteurs directs ne poussent jamais** (`git push` leur est interdit) : une tâche terminée ne
déclenche donc un déploiement qu'une fois son commit arrivé sur la branche de production de GitHub, c'est-à-dire après le clic sur « Déployer » de la tâche (fusion et push faits par Cockpit).

## Retour arrière de cette fonctionnalité

- Avant fusion : revenir à la branche de production avec `git checkout main`.
- Après fusion : `git revert` des commits de la branche. Les champs ajoutés (`deployment`, `deployState`, `bootstrap`) sont simplement ignorés par l'ancienne version ; aucun
  fichier de données n'est transformé.
- Côté service : les projets enregistrés restent connus du service ; `DELETE /projects/<id>` (non utilisé par Cockpit) les retire sans toucher aux fichiers déployés.
- Retour arrière d'un **déploiement** : automatique si la santé échoue (statut « revenu en arrière ») ; manuel via `POST /projects/<id>/rollback` du service (pas de bouton dans Cockpit).

## Tests

`tests/deployer-client.test.js`, `tests/project-deploy.test.js`, `tests/project-bootstrap.test.js`, `tests/projects-ui-deploy.test.js` : faux service conforme au contrat
(`tests/helpers/fake-deployer.js`), vrai Git local pour la création, aucun réseau réel. Lancer un seul fichier : `node --test tests/project-deploy.test.js`.
