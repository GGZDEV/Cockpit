// CO-56 : exécution des appels de fonctions de l’assistant.
// Outils « serveur » → /api/voice/tool (fonctions de Projets) ; outils « client » → connexion Home Assistant
// et lecteur radio déjà présents dans la page. Les actions sensibles passent par une confirmation explicite.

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

// system() : modèle Proxmox de la page (nœuds, invités) — fourni par l’appelant pour ne pas lier ce module au DOM.
export function createToolRunner({ sources, radio, tools, system = null, fetchImpl = fetch }) {
  const meta = new Map(tools.map(t => [t.name, t]));
  let pending = null; // { name, args, label, armed, heard }

  const ha = () => { if (!sources?.ha || sources.status?.ha !== 'connected') throw new Error('Home Assistant n’est pas connecté sur cet appareil : connectez-le dans les réglages de Cockpit.'); return sources; };
  const name = st => st.attributes?.friendly_name || st.entity_id;
  const stateOf = id => (sources?.data?.states || []).find(s => s.entity_id === id);
  const roomOf = id => (sources?.data?.rooms || []).find(r => r.ids?.includes(id))?.name || '';
  const lists = () => ha().states('todo');
  const spotifyData = () => { const d = sources?.data?.spotify; if (!d || d.connected === false || !sources.api) throw new Error('Spotify n’est pas connecté dans Cockpit.'); return d; };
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
      const all = liste ? [pickList(liste)] : lists();
      if (!all.length) throw new Error('Aucune liste de courses dans Home Assistant.');
      const out = [];
      for (const st of all.slice(0, 4)) { const items = await ha().ha.listTodo(st.entity_id); out.push({ liste: name(st), a_acheter: items.filter(i => i.status !== 'completed').map(i => i.summary) }); }
      return { listes: out };
    },
    async courses_ajouter({ article, liste }) { const st = pickList(liste); await ha().action('todo', 'add_item', st.entity_id, { item: String(article).slice(0, 200) }); return { ajoute: article, liste: name(st) }; },
    async courses_retirer({ article, liste }) {
      const st = pickList(liste), items = await ha().ha.listTodo(st.entity_id);
      const hit = items.find(i => fold(i.summary) === fold(article)) || items.find(i => fold(i.summary).includes(fold(article)));
      if (!hit) throw new Error('« ' + article + ' » n’est pas dans la liste ' + name(st) + '.');
      await ha().action('todo', 'remove_item', st.entity_id, { item: hit.uid || hit.summary }); return { retire: hit.summary, liste: name(st) };
    },
    radio_jouer: ({ recherche = '' }) => radio.play(recherche),
    radio_arreter: () => radio.stop(),
    // CO-65 : Spotify via la connexion Spotify de Cockpit (mêmes commandes que le module du tableau de bord).
    spotify_lecture() {
      const d = spotifyData(), t = d.track || {};
      if (!t.title) return { lecture: false, appareil: d.device?.name || '' };
      return { lecture: !!d.playing, titre: t.title, artiste: t.artist || '', album: t.album || '', appareil: d.device?.name || '', position_s: Math.round((d.progressMs || 0) / 1000), duree_s: Math.round((t.durationMs || 0) / 1000) };
    },
    async spotify_commande({ action }) {
      const command = { lecture: 'play', pause: 'pause', suivant: 'next', precedent: 'previous' }[action];
      if (!command) throw new Error('Action Spotify inconnue : ' + action);
      spotifyData();
      await sources.api('spotify/command/' + command, { method: 'POST', body: '{}' });
      await sources.refresh?.();
      return { fait: true, ...client.spotify_lecture() };
    },
    // CO-65 : serveur Proxmox, tel que remonté par l’intégration Proxmox de Home Assistant.
    serveur_etat() {
      ha(); const m = system?.(); const node = m?.nodes?.[0];
      if (!node) throw new Error('Aucun serveur Proxmox trouvé dans Home Assistant.');
      const r = v => v == null ? null : Math.round(v);
      return { serveur: node.name, cpu_pct: r(node.cpu), memoire_pct: r(node.mem), disque_pct: r(node.disk), uptime_s: node.uptime ?? null,
        invites: (m.guests || []).map(g => ({ nom: g.name, type: g.kind, id: g.vmid, actif: !!g.running, cpu_pct: r(g.cpu), memoire_pct: r(g.mem) })) };
    },
  };

  function label(tool, args) {
    if (tool === 'maison_commande') return (VERB[args.action] || args.action) + ' ' + [].concat(args.entites || []).map(id => stateOf(String(id)) ? name(stateOf(String(id))) : id).join(', ') + (args.action === 'regler' && args.valeur != null ? ' à ' + args.valeur : '');
    if (tool === 'courses_retirer') return 'retirer « ' + args.article + ' » de la liste de courses';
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
