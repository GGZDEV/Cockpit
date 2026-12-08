'use strict';
// CO-76 · « Documenter sur GitHub » : une tâche prête à lancer qui fait rédiger (ou mettre à jour) la documentation du dépôt —
// README, doc technique, captures d'écran — par le moteur du projet. Rien n'est poussé par ce module : le résultat suit le circuit
// Cockpit l'exécute sans tâche visible, puis publie seul le résultat (comme « Clore » : fusion dans la branche de production, envoi
// sur GitHub ; Deployer suit ensuite les réglages du projet). Ce module ne fait que rédiger la consigne.
const path = require('node:path');
const VISUAL_CHECK = path.join(__dirname, 'scripts', 'visual-check.cjs');
const TITLE = 'Documentation du projet sur GitHub';
const SHA = /^[0-9a-f]{7,40}$/i;

function instructions(project, { since = '', sinceAt = '', today = '' } = {}) {
  const lines = [
    `Mets à jour la documentation du dépôt GitHub du projet « ${project.name} » pour qu’une personne qui découvre le projet sache tout ce qu’il faut savoir, et que tout soit exact à la date d’aujourd’hui.`,
    '',
    '## Ce qu’il faut produire (dans le dépôt, en Markdown, en français)',
    '1. README.md à la racine : présentation (à quoi sert le projet, pour qui), captures principales, fonctionnalités, démarrage rapide (installation, configuration, lancement), tests, déploiement, liens vers la doc détaillée. Garde et actualise ce qui est déjà juste.',
    '2. docs/ : documentation technique — architecture (composants, flux de données, schéma Mermaid si utile), structure des dossiers, configuration (variables d’environnement : noms et rôle uniquement, jamais de valeur secrète), API ou points d’entrée, exploitation et déploiement, dépannage. Complète les fichiers existants plutôt que d’en créer des doublons ; ajoute un docs/README.md qui sert de sommaire.',
    '3. Captures d’écran (si le projet a une interface) : enregistre-les dans docs/screenshots/ en PNG, avec des noms parlants, et référence-les depuis le README et la doc. Pour un site web, utilise l’outil de captures de Cockpit : `node ' + VISUAL_CHECK + ' --out docs/screenshots --path / -- <commande de lancement>` (ou `--url` si le serveur tourne déjà ; `--help` pour les options) contre le serveur du projet lancé en local. Ne capture ni donnée personnelle ni secret ; si une capture est impossible ici, dis-le et explique pourquoi.',
    '4. CHANGELOG.md : résumé des évolutions notables, regroupées par date, tiré de l’historique Git.',
    `5. Date : en tête du README et de docs/README.md, une ligne « Documentation à jour au ${today || 'jour de la rédaction'} ».`,
    '',
    '## Méthode',
    '- Lis le code avant d’écrire : chaque affirmation doit être vérifiable dans le dépôt. Pas d’invention, pas de fonctionnalité supposée.',
    since ? `- La documentation a déjà été mise à jour ${sinceAt ? 'le ' + sinceAt.slice(0, 10) + ' ' : ''}(commit ${since}) : pars de \`git log ${since}..HEAD\` et de \`git diff --stat ${since}..HEAD\` pour repérer ce qui a changé, puis vérifie aussi que le reste est toujours exact.`
      : '- Première passe : parcours tout le dépôt et l’historique Git (`git log --oneline`) pour comprendre le projet.',
    '- Supprime ou corrige ce qui est devenu faux ; ne laisse pas de section vide ou « à compléter ».',
    '- Ne modifie pas le code de l’application, ni CLAUDE.md, ni la configuration de déploiement : uniquement la documentation et les captures.',
    '- Personne ne suivra la rédaction en direct : ne pose pas de question, fais des choix raisonnables et signale-les dans ton compte rendu.',
    '- Commit dans la branche de travail. Ne pousse rien toi-même : Cockpit publie sur GitHub dès que tu as rendu ton compte rendu.',
    '',
    '## Compte rendu attendu',
    'Liste les fichiers créés ou modifiés, les captures produites, et ce que tu n’as pas pu documenter ou vérifier.'
  ];
  return lines.join('\n');
}

// Contenu de la tâche à créer. `previous` = dernière documentation enregistrée sur le projet ({ commit, at }).
function docsTask(project, previous = {}, { today = '' } = {}) {
  const since = SHA.test(String(previous.commit || '')) ? String(previous.commit).slice(0, 12) : '';
  return {
    title: TITLE,
    instructions: instructions(project, { since, sinceAt: since ? String(previous.at || '') : '', today: /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : '' }),
    expected: 'README.md, docs/ (sommaire, architecture, configuration, exploitation), docs/screenshots/, CHANGELOG.md — exacts et à jour, publiés automatiquement sur GitHub.',
    criteria: 'Chaque affirmation est vérifiable dans le code ; aucun secret ; liens et images relatifs valides ; code de l’application inchangé.',
    includeContext: true
  };
}

module.exports = { docsTask, TITLE };
