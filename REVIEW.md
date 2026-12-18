# Relecture de Cockpit

## Ce qui compte comme un vrai problème (toujours « Important »)
- Une donnée de `data/projects.json` perdue, corrompue ou écrite sans `save()` : c'est l'unique source de vérité des projets et des tâches.
- Un secret qui atteint un journal, un message d'erreur, l'interface ou l'environnement d'un agent sans passer par `redact()` / `childEnv()`.
- Une commande lancée par un shell ou avec des arguments concaténés au lieu d'un tableau (`execFile`, `spawn`).
- Une publication (fusion, push, déploiement) qui contourne le check, la file de publication (`inQueue`) ou le clic de l'utilisateur sur un projet sensible.
- Un état « en cours » qui peut rester bloqué après un redémarrage de Cockpit ou un arrêt demandé.
- Une dépendance npm ajoutée.
- Une interface qui casse la direction Instrument ou ignore l'accent réglable (`var(--accent)`).

## Exigences
- Chaque remarque cite le fichier et la ligne, et décrit le scénario concret qui échoue.
- Style et nommage sont des remarques mineures : 5 au plus.
- Ne relève pas ce que `scripts/check.sh` vérifie déjà : syntaxe JavaScript et tests.
- Ignore `public/fonts/`, les captures et les fichiers générés.
