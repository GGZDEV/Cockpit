// Page « Streaming » de Cockpit : un sélecteur « Films & séries » (Jellyfin) / « Live TV » (lecteur IPTV de CO-72).
// Un seul cadre vit à la fois : passer sur Jellyfin arrête et retire entièrement le lecteur TV ; revenir sur la TV
// retire le cadre Jellyfin (plus aucune vidéo ni requête en arrière-plan). Jellyfin reste un site autonome
// (https://jellyfin.ggz.ovh) affiché tel quel dans un cadre : rien ne transite par le serveur Cockpit.
// Sur téléphone, html[data-streaming] fige la page : le défilement se fait dans Jellyfin, la barre du bas ne bouge plus.
// #stream-root porte data-morph-keep : les rafraîchissements de Cockpit ne recréent ni le cadre ni la vidéo.
export const JELLYFIN_URL = 'https://jellyfin.ggz.ovh/web/';
const MODES = { films: 'Films & séries', live: 'Live TV' };
const KEY = 'cockpit.streaming.mode';
const read = () => { try { return MODES[JSON.parse(localStorage.getItem(KEY))] ? JSON.parse(localStorage.getItem(KEY)) : 'films'; } catch { return 'films'; } };
const write = mode => { try { localStorage.setItem(KEY, JSON.stringify(mode)); } catch {} };
const svg = d => `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  films: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>'),
  live: svg('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="m8 2 4 4 4-4"/>'),
  open: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
};

export function createStreamingUI({ tvUI }) {
  let root = null, mode = read();

  function bar() {
    const tab = id => `<button type="button" role="tab" class="stream-tab" data-stream="${id}" aria-selected="${id === mode}">${ICONS[id]}<span>${MODES[id]}</span></button>`;
    return `<div class="stream-bar"><div class="stream-switch" role="tablist" aria-label="Streaming">${tab('films')}${tab('live')}</div>
      <a class="stream-open" href="${JELLYFIN_URL}" target="_blank" rel="noopener" title="Ouvrir Jellyfin dans un nouvel onglet (utile sur iPhone/Safari ou en plein écran)"${mode === 'films' ? '' : ' hidden'}>${ICONS.open}<span>Ouvrir Jellyfin</span></a></div>`;
  }
  function show(next) {
    mode = next; write(mode);
    root.querySelectorAll('.stream-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.stream === mode)));
    root.querySelector('.stream-open').hidden = mode !== 'films';
    const body = root.querySelector('.stream-body');
    tvUI.leave(); // arrête la TV (lecteur, minuteries, raccourcis) avant de retirer son contenu
    const frame = body.querySelector('iframe'); if (frame) frame.src = 'about:blank';
    if (mode === 'live') {
      body.innerHTML = '<div id="tv-root" class="tv-root"></div>';
      tvUI.enter();
    } else {
      body.innerHTML = `<iframe class="stream-frame" src="${JELLYFIN_URL}" title="Jellyfin — films et séries" allow="fullscreen; autoplay; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="no-referrer"></iframe>`;
    }
  }
  function enter() {
    const el = document.getElementById('stream-root');
    if (!el || el === root) return;
    root = el;
    document.documentElement.dataset.streaming = ''; // téléphone : la page ne défile plus, seul le contenu défile (tv.css)
    root.innerHTML = bar() + '<div class="stream-body"></div>';
    root.querySelector('.stream-switch').addEventListener('click', e => {
      const b = e.target.closest('[data-stream]');
      if (b && b.dataset.stream !== mode) show(b.dataset.stream);
    });
    show(mode);
  }
  function leave() {
    if (!root) return;
    tvUI.leave();
    const frame = root.querySelector('iframe'); if (frame) frame.src = 'about:blank';
    root.innerHTML = ''; root = null;
    delete document.documentElement.dataset.streaming;
  }
  return { enter, leave, mode: () => mode, html: () => '<div id="stream-root" class="stream-root" data-morph-keep></div>' };
}
