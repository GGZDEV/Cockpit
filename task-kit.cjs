'use strict';
// CO-129 · Boutons manuels (Préparer le repo, Review, Verify, Découper, Rétro) : consignes envoyées à Claude Code et fichiers fixes du kit.
// Ce qui ne dépend pas du dépôt (réglages Claude, hook Stop, CI) est écrit par Cockpit lui-même, sans jeton ; l'agent n'écrit que ce qui
// demande de lire le code (check.sh, skill verify, REVIEW.md, CLAUDE.md).
const fs = require('node:fs');
const path = require('node:path');

const clip = (value, max) => String(value ?? '').slice(0, max);
// Les fichiers fixes viennent du dépôt Cockpit lui-même : une seule source, déjà éprouvée sur Cockpit.
const own = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

function workflow(repo) {
  const node = fs.existsSync(path.join(repo, 'package.json'));
  const python = ['pyproject.toml', 'requirements.txt', 'setup.py'].some(f => fs.existsSync(path.join(repo, f)));
  return ['name: check', 'on:', '  pull_request:', 'permissions:', '  contents: read', 'jobs:', '  check:', '    runs-on: ubuntu-latest', '    timeout-minutes: 20', '    steps:',
    '      - uses: actions/checkout@v4',
    ...(node ? ['      - uses: actions/setup-node@v4', '        with:', '          node-version: 24'] : []),
    ...(python ? ['      - uses: actions/setup-python@v5', '        with:', "          python-version: '3.12'"] : []),
    '      - run: git config --global user.name ci && git config --global user.email ci@example.com',
    '      - run: bash scripts/check.sh', ''].join('\n');
}
// Fichiers écrits par Cockpit après le travail de l'agent (les règles deny l'empêcheraient ensuite de toucher check.sh). Jamais écrasés.
function fixedFiles(repo) {
  return { '.claude/settings.json': own('.claude/settings.json'), '.claude/hooks/on-stop.sh': own('.claude/hooks/on-stop.sh'), '.github/workflows/check.yml': workflow(repo) };
}
function writeFixed(repo) {
  const written = [];
  for (const [rel, body] of Object.entries(fixedFiles(repo))) {
    const file = path.join(repo, rel);
    if (fs.existsSync(file)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { mode: rel.endsWith('.sh') ? 0o755 : 0o644 });
    written.push(rel);
  }
  return written;
}

const KIT = `Prépare ce dépôt pour des tâches lancées sans surveillance. Lis d'abord le code (manifestes, scripts, configuration, tests existants) : tout doit coller au vrai stack de ce dépôt, pas à un modèle générique.

Écris exactement ces fichiers, puis committe-les :
1. \`scripts/check.sh\` (bash, exécutable) : lint, vérification de types et tests du projet, seulement ceux qui existent vraiment ici, sans rien installer de nouveau. S'il n'y a pas de tests, limite-toi au lint et au build. Il doit finir en moins de 2 minutes environ, sortir en code non nul au premier échec et se terminer par un \`echo\` final qui dit « check.sh : OK ». Lance-le et fais-le passer sans toucher au code de l'application ; si un vrai échec préexistant t'en empêche, laisse-le échouer et explique-le.
2. \`.claude/skills/verify/SKILL.md\` (front matter \`name: verify\` et \`description\`) : comment installer, démarrer l'application avec des données de test depuis un clone neuf, sans écran, et prouver qu'un changement marche (sortie texte par défaut, capture seulement sur demande), en essayant aussi un cas qui doit échouer. Commandes exactes de ce dépôt.
3. \`REVIEW.md\` : ce qui compte comme un vrai échec dans ce dépôt (toujours « Important »), preuve exigée (fichier et ligne), 5 remarques mineures au plus, ignorer ce que scripts/check.sh vérifie déjà.
4. \`CLAUDE.md\` court : uniquement ce que Claude ne peut pas deviner en lisant le code (commande exacte des tests, pièges, dépendances cachées), chaque règle avec son pourquoi. Pas d'arborescence, pas de description du stack, pas de « think hard », pas de majuscules d'insistance. Reprends ce qui est utile dans le CLAUDE.md actuel. Ce fichier est ignoré localement : committe-le avec \`git add -f CLAUDE.md\`.

Ne génère pas de suite de tests et n'ajoute aucune dépendance. Ne crée pas .claude/settings.json, le hook ni la CI : Cockpit les ajoute lui-même. Termine par un résumé court de ce que fait check.sh et de ce que tu n'as pas pu vérifier.`;

const RETRO = digest => `Rétro : voici les dernières modifications fusionnées dans ce dépôt et les échecs relevés par Cockpit sur ses tâches.

${clip(digest, 24000)}

Repère les bugs ou échecs qui reviennent (au moins deux fois, ou un seul s'il est grave et facile à prévenir). Pour chacun, propose la protection la moins chère qui l'aurait arrêté, dans cet ordre de préférence : un test ciblé, une règle de lint déjà disponible dans l'outillage du dépôt, une ligne dans REVIEW.md. Écris-les et committe-les. Pas de nouvelle dépendance, ne touche ni scripts/check.sh ni .claude/. S'il n'y a rien de récurrent, ne modifie rien et dis-le. Termine par la liste : problème récurrent → protection ajoutée (fichier).`;

const DIFF_MAX = 40000;
function reviewPrompt({ stat, diff, rules }) {
  return `Tu relis un changement que tu n'as pas écrit. Tu ne modifies rien : tu signales seulement.

## Règles de relecture de ce dépôt
${rules ? clip(rules, 6000) : 'Pas de REVIEW.md : signale seulement les vrais bugs, failles et pertes de données ; 5 remarques mineures au plus ; ignore le style.'}

## Changement (branche de la tâche par rapport à son point de départ)
${clip(stat, 3000)}

\`\`\`diff
${clip(diff, DIFF_MAX)}
\`\`\`
${String(diff).length > DIFF_MAX ? `\nAttention : ce diff est coupé (${DIFF_MAX} caractères sur ${String(diff).length}). Lis avec Read les fichiers de la liste ci-dessus qui n’y figurent pas ou pas en entier.\n` : ''}
Lis les fichiers concernés avec Read si le diff ne suffit pas. Pour chaque problème : une ligne « - [Important] fichier:ligne — problème — scénario concret qui échoue » (ou [Mineur]). Pas de remarque sans preuve. Termine par une ligne seule : « VERDICT: OK » s'il n'y a aucun problème Important, sinon « VERDICT: À CORRIGER ».`;
}
function parseReview(text) {
  const body = String(text || '');
  const verdict = [...body.matchAll(/VERDICT\s*:\s*(OK|[ÀA] CORRIGER)/gi)].at(-1)?.[1] || '';
  const findings = body.split('\n').map(l => l.trim()).filter(l => /^[-*]\s*\[(Important|Mineur)\]/i.test(l));
  const important = findings.filter(l => /\[Important\]/i.test(l));
  return { ok: /^OK$/i.test(verdict) || (!verdict && !important.length), findings, important };
}
const fixFromReview = findings => `Une relecture indépendante (nouvelle session, qui n'a pas vu ton travail) a relevé ces problèmes. Elle peut se tromper : vérifie chaque remarque par toi-même dans le code. Corrige celles qui sont fondées, explique précisément pourquoi les autres ne le sont pas, puis committe :\n\n${findings.join('\n')}`;

const verifyPrompt = ({ stat, capture }) => `/verify
Prouve que le changement de cette branche fonctionne vraiment, en suivant le skill verify de ce dépôt.
${clip(stat, 3000)}
${capture ? 'Ajoute des captures : `node "$COCKPIT_VISUAL_CHECK" … ` si le dépôt n’a pas son propre outil ; enregistre les PNG dans le dossier $COCKPIT_VISUAL_DIR.' : 'Sortie texte seulement, pas de capture.'}
Ne modifie et ne committe aucun fichier. Termine par : lancé, observé, non vérifié, puis une ligne seule « VÉRIFIÉ: OUI » ou « VÉRIFIÉ: NON ».`;
const verifyVerdict = text => [...String(text || '').matchAll(/V[ÉE]RIFI[ÉE]\s*:\s*(OUI|NON)/gi)].at(-1)?.[1]?.toUpperCase() || '';

// `full` (agent Cockpit, CO-134) : chaque proposition porte aussi son résultat attendu et sa priorité.
const splitPrompt = (task, { full = false } = {}) => `Découpe cette tâche en sous-tâches indépendantes, chacune livrable et vérifiable seule (2 à 6). Lis seulement le code utile. Ne modifie rien.

Tâche « ${clip(task.title, 200)} »
${clip(task.instructions, full ? 40000 : 8000)}${task.expected ? '\n\nRésultat attendu :\n' + clip(task.expected, 2000) : ''}${task.criteria ? '\n\nCritères :\n' + clip(task.criteria, 2000) : ''}

${full
    ? 'Réponds uniquement par un bloc JSON : [{"title": "…", "instructions": "…", "expected": "…", "priority": "basse|moyenne|haute"}]. Consignes autoportantes en français simple : sources et fichiers concernés, contraintes, comportement attendu, comment vérifier. « expected » : ce que l’utilisateur pourra constater lui-même (bouton, page, adresse). N’ajoute aucun besoin que la demande n’exprime pas.'
    : 'Réponds uniquement par un bloc JSON : [{"title": "…", "instructions": "…"}], consignes précises (fichiers concernés, comportement attendu, comment vérifier).'}`;
const PRIORITIES = ['basse', 'moyenne', 'haute', 'urgent'];
function parseSplit(text) {
  const raw = String(text || ''), start = raw.indexOf('['), end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const list = JSON.parse(raw.slice(start, end + 1));
    return (Array.isArray(list) ? list : []).filter(x => x && typeof x.title === 'string' && x.title.trim())
      .slice(0, 8).map(x => {
        const item = { title: clip(x.title.trim(), 200), instructions: clip(String(x.instructions || '').trim(), 8000) };
        if (typeof x.expected === 'string' && x.expected.trim()) item.expected = clip(x.expected.trim(), 2000);
        const priority = String(x.priority || '').trim().toLowerCase();
        if (PRIORITIES.includes(priority)) item.priority = priority;
        return item;
      });
  } catch { return []; }
}
// CO-134 · Proposition de découpage à partir d'une demande libre, avant toute tâche : même consigne que « Découper »,
// avec le contexte du projet (CLAUDE.md, README, fichiers suivis) à la place de la lecture du dépôt.
function proposalPrompt({ request, project = {}, context = '' }) {
  const demand = String(request || '').trim();
  const title = clip(demand.split('\n')[0], 120) || 'Demande';
  return splitPrompt({ title, instructions: 'Demande de l’utilisateur pour le projet ' + clip(project.name || project.key || '', 120) + ' :\n' + clip(demand, 8000)
    + (context ? '\n\n## Contexte du projet (lecture seule)\n' + clip(context, 30000) : '') }, { full: true });
}

module.exports = { KIT, RETRO, fixedFiles, writeFixed, workflow, reviewPrompt, parseReview, fixFromReview, verifyPrompt, verifyVerdict, splitPrompt, parseSplit, proposalPrompt };
