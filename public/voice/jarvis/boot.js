// CO-65 : BootSequence — journal de démarrage du terminal, sans délai artificiel.
// Les vrais événements (fin de chaque fetch, connexion de l’agent) ont la priorité ; s’il ne se passe rien
// depuis 400 ms, une ligne de remplissage est ajoutée. À la connexion : « connecté en X s », phase 'done' ≤ 700 ms, puis 'ready'.
const FILLERS = ['synchronisation horloge · ntp', 'liaison websocket · cockpit', 'handshake agent · JARVIS', 'calibrage optique', 'attente du modèle', 'chargement des voix'];

export function createBoot({ store, log }) {
  const t0 = performance.now();
  let last = t0, fi = 0, timer = 0, doneTimer = 0, over = false;
  const line = (status, text) => { last = performance.now(); log({ kind: 'log', tag: status === '>' ? '>' : '[ ' + (status === 'OK' ? 'OK' : status === 'ERR' ? 'ERR' : '..') + ' ]', status, text }); };
  line('>', 'COCKPIT OS · démarrage de JARVIS');
  const fill = () => { if (over) return; if (performance.now() - last >= 400) line('..', FILLERS[fi++ % FILLERS.length] + (fi > FILLERS.length ? ' · réessai' : '')); timer = setTimeout(fill, 100); };
  timer = setTimeout(fill, 100);
  return {
    report(status, text) { line(status, text); },
    connected() {
      if (over) return; over = true; clearTimeout(timer);
      line('OK', 'JARVIS · connecté en ' + ((performance.now() - t0) / 1000).toFixed(1).replace('.', ',') + ' s');
      line('OK', 'initialisation terminée');
      store.set({ phase: 'done' });
      doneTimer = setTimeout(() => store.set({ phase: 'ready' }), 700);
    },
    failed(message) {
      over = true; clearTimeout(timer); clearTimeout(doneTimer);
      line('ERR', message || 'agent injoignable');
      log({ kind: 'log', tag: '>', status: '>', text: 'tapez « reboot » ou utilisez ⟳ pour vous reconnecter' });
      store.set({ phase: 'error', s: 'error' });
    },
    destroy() { over = true; clearTimeout(timer); clearTimeout(doneTimer); },
  };
}
