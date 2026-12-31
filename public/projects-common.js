// Onglet Projets : libellés, statuts et petites fonctions partagés par projects.js et ses parties (projects-*.js).

export const COLUMNS = [
  { id: 'todo', label: 'À faire', color: '#f5c542', ring: 'solid' },
  { id: 'doing', label: 'En cours', color: '#ff9f43', ring: 'half' },
  { id: 'review', label: 'À valider', color: '#b48cff', ring: 'solid' },
  { id: 'deployed', label: 'Déployé', color: '#34c77b', ring: 'fill' },
  { id: 'done', label: 'Terminé', color: '#4c9dff', ring: 'fill' },
];
export const PROJECT_STATUS = { prep: 'À préparer', active: 'Actif', paused: 'En pause', done: 'Terminé' };
export const RUN_STATUS = { pending: 'En attente de démarrage', started: 'Démarrée', succeeded: 'Réussie', failed: 'Échouée', interrupted: 'Interrompue' };
export const RUN_KIND = { initial: 'Lancement', reprise: 'Reprise', answer: 'Réponse à une question', retry: 'Relance', execute: 'Exécution du plan' };
export const ENGINE = { claude: 'Claude Code', codex: 'Codex', openclaw: 'OpenClaw' };
export const PALETTE = ['#3dd68c', '#b48cff', '#4c9dff', '#ff9f43', '#ff6b8a', '#22d3ee', '#f5c542'];
export const OPEN = ['pending', 'started'];
export const ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.zip,.txt,.md,.csv,.json,.log,.html,.htm';
export const MAX_FILE = 10 * 1024 * 1024;
export const WORKSPACE = { cloning: 'Clonage en cours…', ready: 'Copie locale prête', failed: 'Clonage échoué' };
export const DEPLOY_STATUS = { pending: ['En attente', 's-cloning'], running: ['En cours', 's-cloning'], succeeded: ['Réussi', 's-ready'], failed: ['Échoué', 's-failed'], rolled_back: ['Revenu en arrière', 's-warn'], unknown: ['État inconnu', 's-failed'] };
export const DEPLOY_ACTIVE = ['pending', 'running'];
// Tâche envoyée sur GitHub (« Déployer ») depuis moins de 30 min et pas encore vue en ligne : suivi rapproché jusqu'au résultat.
export const awaitingDeploy = t => (t.deploys || []).some(x => x.status === 'sent' && !x.rewound && !x.undone && Date.now() - Date.parse(x.at) < 30 * 60000);
export const BOOTSTRAP_STEP = { repo: 'Création du dépôt GitHub…', clone: 'Copie locale du dépôt…', push: 'Premier commit et envoi sur GitHub…', claudemd: 'Préparation du CLAUDE.md…', register: 'Enregistrement auprès du service de déploiement…', '': 'Création en cours…' };
export const fmtSize = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' Ko' : (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' Mo';
// Téléphone : une colonne, tâche ouverte en plein écran.
export const onPhone = () => document.body?.dataset?.profile === 'phone';
export const isGithub = value => /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+?(\.git)?\/?$/i.test(String(value || '').trim());

export const fmtDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
export const fmtTime = iso => iso ? new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
// CO-161 : âge court (« 5 min », « 3 h », « 8 j ») pour la liste, date relative pour le fil ; la date complète reste dans l'infobulle.
export function fmtAge(iso) {
  const min = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000)); if (!Number.isFinite(min)) return '';
  return min < 60 ? Math.max(1, min) + ' min' : min < 1440 ? Math.floor(min / 60) + ' h' : min < 43200 ? Math.floor(min / 1440) + ' j' : Math.floor(min / 43200) + ' mois';
}
export function fmtAgo(iso) {
  const d = new Date(iso), ms = Date.now() - d.getTime(); if (!Number.isFinite(ms)) return '';
  if (ms < 60000) return 'à l’instant';
  if (ms < 3600000 || d.toDateString() === new Date().toDateString()) return 'il y a ' + fmtAge(iso);
  return d.toDateString() === new Date(Date.now() - 864e5).toDateString() ? 'hier, ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : fmtTime(iso);
}
export const timeTag = iso => { const d = new Date(iso); return iso && Number.isFinite(d.getTime()) ? `<time datetime="${d.toISOString()}" title="${d.toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' })}">${fmtAgo(iso)}</time>` : ''; };
// Depuis quand le travail de la tâche est parti en production ; « deployedAt » avance à chaque déploiement du projet, même pour une autre tâche.
export const liveSince = t => (t.deploys || []).filter(x => !x.rewound && !x.undone).at(-1)?.at || t.published?.at || t.deployedAt || t.updatedAt;
export const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
export const lastRun = task => task.runs?.findLast(r => !r.rewound && !r.aux); // les échanges annulés par un retour arrière ne comptent plus ; les sessions auxiliaires (CO-129) non plus
export const openRun = task => task.runs?.find(r => OPEN.includes(r.status));
export const linksText = links => (links || []).map(l => l.label ? l.label + ' | ' + l.url : l.url).join('\n');
export const parseLinks = value => String(value || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => { const [a, b] = line.split('|').map(s => s.trim()); return b ? { label: a, url: b } : { url: a }; });
export const glyph = d => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const G = {
  filter: glyph('<path d="M4 5h16l-6 7.5V19l-4 1.5v-8Z"/>'),
  chevron: glyph('<path d="m9 6 6 6-6 6"/>'),
  menu: glyph('<path d="M4 7h16M4 12h11M4 17h16"/>'),
  compose: glyph('<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="m17 3 4 4-8 8H9v-4z"/>'),
  board: glyph('<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="16.5" y="4" width="4" height="7" rx="1.5"/>'),
  cards: glyph('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  launch: glyph('<path d="m8 5 11 7-11 7z"/>'),
  alert: glyph('<path d="M12 4 2.5 20h19Z"/><path d="M12 10v4m0 3h.01"/>'),
  archive: glyph('<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>'),
  clip: glyph('<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>'),
  trash: glyph('<path d="M4 7h16M9 7V4.5h6V7m-8.5 0 1 13h9l1-13"/>'),
  dots: '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  prompt: glyph('<path d="m5 8 4 4-4 4"/><path d="M12 16h7"/>'),
  up: glyph('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'),
  stop: '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  back: glyph('<path d="m15 6-6 6 6 6"/>'),
  chat: glyph('<path d="M5 5h14v10H9l-4 4z"/>'),
  done: glyph('<path d="m5 12 5 5 9-10"/>'),
  target: glyph('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
  links: glyph('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  clock: glyph('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  gauge: glyph('<path d="M4 17a8 8 0 1 1 16 0"/><path d="m12 17 3.5-5"/>'),
  repo: glyph('<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 8v8"/><path d="M18 10a6 6 0 0 1-6 6H8"/>'),
};
// Vue « conversations » : chaque tâche est un chat, regroupé par statut dans la barre latérale.
export const VIEWS = ['chat', 'board', 'grid'];
// Tableau : chaque colonne montre les tâches les plus récentes d’abord, 10 au plus ; le bouton + affiche le reste.
export const COL_LIMIT = 10;
// CO-89 : chaque groupe reprend la LED (couleur et forme) de sa colonne du tableau.
// CO-161 : « À vous de jouer » réunit tout ce qui attend une décision (question, blocage, échec, résultat à valider) ; une tâche va dans le premier groupe qui l'accepte.
const failedRun = t => ['failed', 'interrupted'].includes(lastRun(t)?.status);
export const needsYou = t => openRun(t) ? !!openRun(t).interactions?.length : t.status !== 'done' && !isCancelled(t) && (['review', 'blocked'].includes(t.status) || deployFailed(t) || failedRun(t));
export const CHAT_GROUPS = [
  { id: 'me', label: 'À vous de jouer', col: 'review', drop: 'review', dropLabel: 'Déposer ici : à valider', has: needsYou },
  { id: 'run', label: 'En cours', col: 'doing', drop: 'doing', has: t => t.status === 'doing' || !!openRun(t) },
  { id: 'deployed', label: 'Déployés · à vérifier', col: 'deployed', limit: 5, has: t => t.status === 'deployed' },
  { id: 'todo', label: 'Brouillons', col: 'todo', drop: 'todo', has: t => t.status === 'todo' && !isCancelled(t) },
  { id: 'done', label: 'Terminés', col: 'done', drop: 'done', limit: 5, has: () => true },
];
// Glisser-déposer : « Déployé » se remplit seul après un déploiement réussi, on n'y dépose rien à la main.
export const DROPPABLE = ['todo', 'doing', 'review', 'done'];
export const TASK_PILL = { todo: ['Brouillon', 'is-draft'], doing: ['En cours', 'is-run'], blocked: ['Bloqué', 'is-block'], review: ['À valider', 'is-review'], done: ['Terminé', 'is-done'], deployed: ['Déployé', 'is-live'] };
export const STEPS = ['Brouillon', 'En cours', 'À valider', 'Déployé', 'Terminé'];
export const STEP_OF = { todo: 0, doing: 1, blocked: 1, review: 2, deployed: 3, done: 4 };
// Close : Terminé (dernière étape, après Déployé). Déploiement échoué : la tâche reste dans sa colonne, bordée de rouge.
export const isClosed = t => t.status === 'done';
// Annulée (« Retirer de la production » a retiré son travail de la production) : revenue « À faire », tant qu'aucun échange n'a été relancé depuis.
export const isCancelled = t => t.status === 'todo' && !!t.rolledBack && !openRun(t) && !t.runs?.some(r => !r.rewound && String(r.createdAt || '') > String(t.rolledBack.at || ''));
// Largeur de la liste des tâches (vue conversations), réglable à la souris et mémorisée.
export const SIDE_W = 272, SIDE_MIN = 200, SIDE_MAX = 560;
export const sideWidth = w => Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, Number(w) || SIDE_W)));
export const deployFailed = t => !!t.deployError?.message;
// Pas de colonne « Bloqué » : une tâche bloquée reste dans « En cours », bordée de rouge.
// CO-81 : une tâche annulée (retirée de la production) se range dans « Terminé ».
export const colOf = t => t.status === 'blocked' ? 'doing' : isCancelled(t) ? 'done' : t.status;
// CO-78 : heures du quota Claude et des lancements programmés, toujours affichées à l'heure de Paris.
export const SCHEDULE_MODE = { session: 'Reset 5 h', weekly: 'Reset semaine', time: 'Programmée' };
export const TASK_EFFORTS = [['', 'Celui du projet'], ['minimal', 'Minimal'], ['low', 'Faible'], ['medium', 'Moyen'], ['high', 'Élevé'], ['xhigh', 'Très élevé'], ['max', 'Maximum']];
export const TZ = 'Europe/Paris';
export const parisParts = d => Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
export const parisDay = d => { const p = parisParts(d); return p.year + '-' + p.month + '-' + p.day; };
export const parisTime = iso => { const d = new Date(iso), p = parisParts(d); return p.hour + ':' + p.minute; };
// « 23:00 », « demain 05:00 » ou « jeu. 11 déc. 05:00 ».
export function parisWhen(iso) {
  const d = new Date(iso); if (!Number.isFinite(d.getTime())) return '';
  const day = parisDay(d), today = parisDay(new Date()), tomorrow = parisDay(new Date(Date.now() + 86400000));
  return (day === today ? '' : day === tomorrow ? 'demain ' : d.toLocaleDateString('fr-FR', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }) + ' ') + parisTime(iso);
}
export const parisLocalInput = d => { const p = parisParts(d); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
