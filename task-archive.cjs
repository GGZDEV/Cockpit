'use strict';
// CO-147 · Archive des échanges : une tâche terminée depuis quelques jours garde sa fiche et ses compteurs dans projects.json, mais le
// contenu de ses exécutions (consignes, réponses, journal, fichiers) part dans data/archive/<id>.json. projects.json, réécrit en entier
// à chaque changement, reste léger. Rien n'est perdu : la conversation est relue à l'ouverture, et remise en place dès qu'on modifie la tâche.
const fs = require('node:fs'), path = require('node:path');

const HEAVY = ['prompt', 'result', 'liveText', 'summary', 'interactionHistory'];
const DAY = 24 * 3600000;

function createArchive({ dir, days = 3, log = () => {} }) {
  const fileOf = task => path.join(dir, String(task.id).replace(/[^\w-]/g, '') + '.json');
  const eligible = (task, at = Date.now()) => task.status === 'done' && !task.hidden && !task.archived && !task.checking && !task.publishing && !task.queued && !task.schedule && !task.deployAfter
    && (task.runs || []).length > 0 && !task.runs.some(r => ['pending', 'started', 'unknown'].includes(r.status)) && at - Date.parse(task.updatedAt || task.createdAt) > days * DAY;
  // Le contenu est écrit, relu et comparé avant d'être retiré de la tâche.
  function store(task) {
    const runs = {};
    for (const run of task.runs) { const kept = runs[run.id] = {}; for (const key of HEAVY) if (run[key] !== undefined) kept[key] = run[key]; kept.events = run.events || []; }
    const body = JSON.stringify({ version: 1, id: task.id, code: task.code, runs }), file = fileOf(task);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', body, { mode: 0o600 });
    if (fs.readFileSync(file + '.tmp', 'utf8') !== body) throw new Error('relecture différente de l’écriture');
    fs.renameSync(file + '.tmp', file);
    for (const run of task.runs) { for (const key of HEAVY) delete run[key]; run.events = (run.events || []).slice(-1); }
    task.archived = new Date().toISOString();
  }
  function contents(task) {
    try { return JSON.parse(fs.readFileSync(fileOf(task), 'utf8')).runs || {}; }
    catch (error) { log(`Archive de ${task.code} illisible : ${error.message}`); if (error.code === 'ENOENT') return {}; throw error; }
  }
  // Copie complète pour l'affichage : la tâche enregistrée reste allégée.
  function full(task) {
    if (!task.archived) return task;
    const kept = contents(task), { archived, ...rest } = task;
    return { ...rest, runs: task.runs.map(run => ({ ...run, ...kept[run.id] })) };
  }
  // Remise en place avant une modification ; le fichier reste jusqu'au prochain archivage, qui le remplace.
  function restore(task) {
    if (!task.archived) return task;
    const kept = contents(task);
    for (const run of task.runs) Object.assign(run, kept[run.id]);
    delete task.archived; return task;
  }
  return { eligible, store, full, restore, remove: task => fs.rmSync(fileOf(task), { force: true }), started: () => fs.existsSync(dir) };
}

module.exports = { createArchive, HEAVY };
