// CO-56 : exécution des appels de fonctions de l’assistant.
// Outils « serveur » → /api/voice/tool (fonctions de Projets) ; outils « client » → connexion Home Assistant
// et lecteur radio déjà présents dans la page. Les actions sensibles passent par une confirmation explicite.
// CO-134 : To-do et Courses du tableau de bord via `sources.lists` (fourni par app.js, synchronisé comme le reste du compte).
import { addTask, updateTask, filterTasks, sortTasks } from '../todo.js';

const fold = value => String(value ?? '').replace(/[’‘]/g, "'").normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// « oui » explicite, sans négation dans la même réponse.
export const isYes = text => /\b(oui|ouais|ouai|confirme|confirmer|vas[- ]y|allez[- ]y|d'?accord|ok|okay|c'?est bon|bien sur|exactement|valide|go)\b/.test(fold(text));
export const isNo = text => /\b(non|nan|annule|annuler|attends?|stop|surtout pas|pas maintenant|ne fais pas|laisse tomber)\b/.test(fold(text));
export const confirmedBy = text => isYes(text) && !isNo(text);

// Geste vocal → service Home Assistant pour un domaine donné.
export function serviceFor(domain, action, valeur) {
  const v = Number(valeur);
  const table = {
    allumer: { cover: 'open_cover', lock: 'unlock', scene: 'turn_on', script: 'turn_on', button: 'press', valve: 'open_valve', default: 'turn_on' },
    eteindre: { cover: 'close_cover', lock: 'lock', valve: 'close_valve', default: 'turn_off' },
    basculer: { default: 'toggle' },
    ouvrir: { cover: 'open_cover', lock: 'unlock', valve: 'open_valve' },
    fermer: { cover: 'close_cover', lock: 'lock', valve: 'close_valve' },
    arreter: { cover: 'stop_cover', media_player: 'media_stop', default: 'turn_off' },
    activer: { scene: 'turn_on', script: 'turn_on', button: 'press', input_button: 'press', automation: 'trigger', default: 'turn_on' },
  };
  if (action === 'regler') {
    if (!Number.isFinite(v)) return null;
    if (domain === 'light') return { service: 'turn_on', data: { brightness_pct: Math.max(0, Math.min(100, Math.round(v))) } };
    if (domain === 'climate') return { service: 'set_temperature', data: { temperature: v } };
    if (domain === 'cover') return { service: 'set_cover_position', data: { position: Math.max(0, Math.min(100, Math.round(v))) } };
    if (domain === 'media_player') return { service: 'volume_set', data: { volume_level: Math.max(0, Math.min(1, v / 100)) } };
    if (domain === 'fan') return { service: 'set_percentage', data: { percentage: Math.max(0, Math.min(100, Math.round(v))) } };
    return null;
  }
  const row = table[action]; if (!row) return null;
  const service = row[domain] || row.default;
  return service ? { service, data: {} } : null;
}

const VERB = { allumer: 'allumer', eteindre: 'éteindre', basculer: 'basculer', ouvrir: 'ouvrir', fermer: 'fermer', arreter: 'arrêter', activer: 'activer', regler: 'régler' };

export function createToolRunner({ sources, radio, tools, fetchImpl = fetch }) {
  const meta = new Map(tools.map(t => [t.name, t]));
  let pending = null; // { name, args, label, armed, heard }

  const ha = () => { if (!sources?.ha || sources.status?.ha !== 'connected') throw new Error('Home Assistant n’est pas connecté sur cet appareil : connectez-le dans les réglages de Cockpit.'); return sources; };
  const name = st => st.attributes?.friendly_name || st.entity_id;
  const stateOf = id => (sources?.data?.states || []).find(s => s.entity_id === id);
  const roomOf = id => (sources?.data?.rooms || []).find(r => r.ids?.includes(id))?.name || '';
  const lists = () => ha().states('todo');
  const haLists = () => sources?.ha && sources.status?.ha === 'connected' ? sources.states('todo') : [];
  const board = () => { if (!sources?.lists) throw new Error('Les listes du tableau de bord ne sont pas disponibles sur cet écran.'); return sources.lists; };
  const newId = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
  // Module « Courses » de Cockpit : demandé par son nom, ou seule liste quand Home Assistant n'en a pas.
  const cockpitCourses = wanted => /cockpit|module|tableau|bureau/.test(fold(wanted)) || !haLists().length;
  const findTask = (list, wanted) => { const w = fold(wanted).trim(); return list.find(t => fold(t.title) === w) || list.find(t => fold(t.title).includes(w)); };
  function pickList(wanted) {
    const all = lists(); if (!all.length) throw new Error('Aucune liste de courses dans Home Assistant.');
    if (wanted) { const hit = all.find(s => fold(name(s)).includes(fold(wanted)) || fold(s.entity_id).includes(fold(wanted))); if (hit) return hit; }
    return all.find(s => /course|shopping|bring/.test(fold(name(s) + ' ' + s.entity_id))) || all[0];
  }

  async function server(tool, args, confirmed = false) {
    const r = await fetchImpl('/api/voice/tool', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: tool, args, confirmed }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Cockpit a refusé la demande (' + r.status + ').');
    return data.result;
  }

  const client = {
    maison_rechercher({ texte = '', domaine = '' }) {
      const words = fold(texte).split(/\s+/).filter(w => w.length > 1);
      const hits = (ha().data.states || []).filter(s => {
        if (domaine && !s.entity_id.startsWith(fold(domaine) + '.')) return false;
        const hay = fold(name(s) + ' ' + s.entity_id + ' ' + roomOf(s.entity_id));
        return words.every(w => hay.includes(w) || hay.includes(w.replace(/s$/, '')));
      });
      return { resultats: hits.slice(0, 25).map(s => ({ id: s.entity_id, nom: name(s), etat: s.state, ...(s.attributes?.unit_of_measurement ? { unite: s.attributes.unit_of_measurement } : {}), ...(roomOf(s.entity_id) ? { piece: roomOf(s.entity_id) } : {}) })), total: hits.length };
    },
    async maison_commande({ entites = [], action, valeur }) {
      const ids = [].concat(entites).map(String), byDomain = {};
      for (const id of ids) { if (!stateOf(id)) throw new Error('Appareil inconnu : ' + id + '. Cherchez-le d’abord.'); (byDomain[id.split('.')[0]] ||= []).push(id); }
      if (!ids.length) throw new Error('Aucun appareil indiqué.');
      for (const [domain, list] of Object.entries(byDomain)) {
        const call = serviceFor(domain, action, valeur);
        if (!call) throw new Error('Impossible de « ' + (VERB[action] || action) + ' » ce type d’appareil (' + domain + ').');
        await ha().action(domain, call.service, list, call.data);
      }
      return { fait: true, appareils: ids.map(id => name(stateOf(id))) };
    },
    async meteo() {
      const st = ha().states('weather')[0]; if (!st) throw new Error('Aucune météo dans Home Assistant.');
      let slot = ha().forecastFor?.(st, 'daily');
      if (slot && !slot.items.length) { await new Promise(r => setTimeout(r, 1500)); slot = ha().forecastFor(st, 'daily'); }
      const a = st.attributes || {};
      return { lieu: name(st), ciel: st.state, temperature: a.temperature, unite: a.temperature_unit || '°C', humidite: a.humidity, vent_kmh: a.wind_speed,
        previsions: (slot?.items || a.forecast || []).slice(0, 4).map(f => ({ date: f.datetime, ciel: f.condition, max: f.temperature, min: f.templow, pluie_mm: f.precipitation, pluie_pct: f.precipitation_probability })) };
    },
    transports() {
      const list = ha().states('sensor').filter(s => /rer|train|idfm|departure|depart|bus|metro|tram/i.test(s.entity_id + name(s)));
      if (!list.length) throw new Error('Aucun capteur de transport dans Home Assistant.');
      return { departs: list.slice(0, 10).map(s => ({ nom: name(s), valeur: s.state, unite: s.attributes?.unit_of_measurement || '' })) };
    },
    async courses_lire({ liste }) {
      const out = [];
      if (sources?.lists && (!liste || cockpitCourses(liste))) out.push({ liste: 'Courses (Cockpit)', a_acheter: board().todos().filter(t => !t.done).map(t => t.title) });
      if (!liste || !cockpitCourses(liste)) for (const st of (liste ? [pickList(liste)] : haLists()).slice(0, 4)) { const items = await ha().ha.listTodo(st.entity_id); out.push({ liste: name(st), a_acheter: items.filter(i => i.status !== 'completed').map(i => i.summary) }); }
      if (!out.length) throw new Error('Aucune liste de courses : ajoutez le module Courses au tableau de bord ou connectez Home Assistant.');
      return { listes: out };
    },
    async courses_ajouter({ article, liste }) {
      const items = String(article || '').split(/\s*[,;\n]\s*/).map(a => a.trim().slice(0, 200)).filter(Boolean).slice(0, 30);
      if (!items.length) throw new Error('Aucun article indiqué.');
      if (cockpitCourses(liste)) {
        const l = board(), current = l.todos();
        l.setTodos([...current, ...items.map(title => ({ id: newId(), title, done: false }))]);
        return { ajoute: items, liste: 'Courses (Cockpit)' };
      }
      const st = pickList(liste);
      for (const item of items) await ha().action('todo', 'add_item', st.entity_id, { item });
      return { ajoute: items, liste: name(st) };
    },
    async courses_retirer({ article, liste }) {
      if (cockpitCourses(liste)) {
        const l = board(), hit = findTask(l.todos(), article);
        if (!hit) throw new Error('« ' + article + ' » n’est pas dans la liste Courses de Cockpit.');
        l.setTodos(l.todos().filter(t => t.id !== hit.id)); return { retire: hit.title, liste: 'Courses (Cockpit)' };
      }
      const st = pickList(liste), items = await ha().ha.listTodo(st.entity_id);
      const hit = items.find(i => fold(i.summary) === fold(article)) || items.find(i => fold(i.summary).includes(fold(article)));
      if (!hit) throw new Error('« ' + article + ' » n’est pas dans la liste ' + name(st) + '.');
      await ha().action('todo', 'remove_item', st.entity_id, { item: hit.uid || hit.summary }); return { retire: hit.summary, liste: name(st) };
    },
    todo_lire({ filtre = 'a_faire' }) {
      const f = { a_faire: 'active', aujourd_hui: 'today', terminees: 'done' }[filtre] || 'active';
      const list = sortTasks(filterTasks(board().tasks(), f));
      return { taches: list.slice(0, 40).map(t => ({ titre: t.title, ...(t.due ? { echeance: t.due } : {}), ...(t.important ? { importante: true } : {}), ...(t.done ? { faite: true } : {}) })), total: list.length };
    },
    todo_ajouter({ titre, echeance = '', important = false }) {
      const l = board(), before = l.tasks(), next = addTask(before, { title: titre, due: echeance, important }, newId());
      if (next === before) throw new Error('Tâche vide ou To-do pleine.');
      l.setTasks(next); return { ajoutee: String(titre).trim().slice(0, 200), ...(next.at(-1).due ? { echeance: next.at(-1).due } : {}) };
    },
    todo_terminer({ titre }) {
      const l = board(), hit = findTask(l.tasks().filter(t => !t.done), titre);
      if (!hit) throw new Error('Aucune tâche à faire ne correspond à « ' + titre + ' ».');
      l.setTasks(updateTask(l.tasks(), hit.id, { done: true })); return { terminee: hit.title };
    },
    radio_jouer: ({ recherche = '' }) => radio.play(recherche),
    radio_arreter: () => radio.stop(),
  };

  function label(tool, args) {
    if (tool === 'maison_commande') return (VERB[args.action] || args.action) + ' ' + [].concat(args.entites || []).map(id => stateOf(String(id)) ? name(stateOf(String(id))) : id).join(', ') + (args.action === 'regler' && args.valeur != null ? ' à ' + args.valeur : '');
    if (tool === 'courses_retirer') return 'retirer « ' + args.article + ' » de la liste de courses';
    if (tool === 'projets_creer_et_lancer') { const list = [].concat(args.taches || []); return 'créer et lancer ' + list.length + ' tâche' + (list.length > 1 ? 's' : '') + ' dans ' + (args.projet || 'le projet') + ' : ' + list.map(t => t?.titre).filter(Boolean).join(' ; '); }
    const verb = { projets_lancer_tache: 'lancer', projets_valider_tache: 'valider', projets_deployer_tache: 'déployer', projets_supprimer_tache: 'supprimer définitivement' }[tool] || tool;
    return verb + ' la tâche ' + (args.tache || '');
  }
  const execute = (tool, args) => meta.get(tool)?.where === 'server' ? server(tool, args, !!meta.get(tool).sensitive) : Promise.resolve().then(() => client[tool](args || {}));

  return {
    pending: () => pending,
    // Fin du tour de l’assistant : la question de confirmation est posée, la réponse suivante compte.
    // L’assistant a parlé (sa question) depuis la mise en attente.
    assistantSpoke() { if (pending) pending.spoke = true; },
    // Fin d’un tour où l’assistant a posé sa question : seule la réponse qui suit compte.
    turnEnded() { if (pending && pending.spoke && !pending.armed) { pending.armed = true; pending.heard = ''; } },
    heard(text) { if (pending?.armed) pending.heard += ' ' + text; },
    // Confirmation touchée à l’écran : geste explicite équivalent.
    async confirmByTouch() { if (!pending) return null; const p = pending; pending = null; return { label: p.label, result: await execute(p.name, p.args) }; },
    cancel() { const p = pending; pending = null; return p; },
    async run(tool, args = {}) {
      try {
        if (tool === 'confirmer_action') {
          if (!pending) return { erreur: 'Aucune action en attente de confirmation.' };
          if (!pending.armed || !confirmedBy(pending.heard)) return { refuse: true, consigne: 'Aucun « oui » explicite n’a été entendu après ta question. Repose la question de confirmation et attends la réponse.' };
          const p = pending; pending = null;
          return { execute: p.label, resultat: await execute(p.name, p.args) };
        }
        if (tool === 'annuler_action') { const p = pending; pending = null; return p ? { annule: p.label } : { info: 'Rien à annuler.' }; }
        const def = meta.get(tool);
        if (!def) return { erreur: 'Outil inconnu : ' + tool };
        if (def.sensitive) {
          pending = { name: tool, args, label: label(tool, args), spoke: false, armed: false, heard: '' };
          return { statut: 'confirmation_requise', action: pending.label, consigne: 'Demande à l’utilisateur de confirmer oralement cette action, puis attends sa réponse avant d’appeler confirmer_action ou annuler_action.' };
        }
        return { resultat: await execute(tool, args) };
      } catch (error) { if (pending && tool === 'confirmer_action') pending = null; return { erreur: error.message || String(error) }; }
    },
  };
}
