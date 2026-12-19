// Page « Streaming » de Cockpit : « Films & séries » (Jellyfin) / « Live TV » (lecteur IPTV de CO-72), choisis
// dans le menu qui s’ouvre au clic sur l’icône Streaming.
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
const KEYS = { films: 'F', live: 'T' };
const svg = d => `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  films: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>'),
  live: svg('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="m8 2 4 4 4-4"/>'),
  open: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
};

export function createStreamingUI({ tvUI }) {
  let root = null, mode = read(), target = ''; // target : titre à chercher dans Jellyfin à la prochaine ouverture (CO-126)

  // CO-88 : plus de bascule en haut de page. Un clic sur l’icône Streaming (rail, onglets) ouvre un petit menu
  // « Vidéo » ancré à côté du bouton : Films & séries (F) / Live TV (T).
  let menu = null, anchor = null, bypass = false;
  function closeMenu() {
    if (!menu) return;
    menu.remove(); menu = null;
    anchor?.setAttribute('aria-expanded', 'false'); anchor = null;
  }
  function openMenu(btn) {
    closeMenu();
    anchor = btn; btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'true');
    const item = id => `<button type="button" class="rail-menu-item stream-menu-item" role="menuitemradio" data-stream="${id}" aria-checked="${id === mode}"><span>${ICONS[id]}</span><span>${MODES[id]}</span><kbd>${KEYS[id]}</kbd></button>`;
    menu = document.createElement('div');
    menu.className = 'rail-menu stream-menu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Vidéo');
    menu.innerHTML = `<div class="stream-menu-title">Vidéo</div>${item('films')}${item('live')}`;
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    let left, top;
    if (r.right + 12 + m.width <= vw && r.left < vw / 2) { left = r.right + 12; top = Math.min(Math.max(8, r.top + r.height / 2 - m.height / 2), vh - m.height - 8); } // à droite du rail
    else { left = Math.min(Math.max(8, r.left + r.width / 2 - m.width / 2), vw - m.width - 8); top = r.top - m.height - 10 >= 8 ? r.top - m.height - 10 : r.bottom + 10; } // au-dessus (barre du bas) ou dessous
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
    menu.addEventListener('click', e => {
      const b = e.target.closest('[data-stream]'); if (b) pick(b.dataset.stream); else if (e.target.closest('a')) closeMenu();
    });
    menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  }
  function pick(next) {
    const btn = anchor; closeMenu();
    if (root) { if (next !== mode) show(next); return; }
    mode = next; write(mode); // pas encore sur la page : on y va, enter() affichera ce mode
    if (btn?.isConnected) { bypass = true; try { btn.click(); } finally { bypass = false; } }
  }
  if (typeof window !== 'undefined') {
  addEventListener('click', e => {
    if (bypass) return;
    const btn = e.target.closest?.('[data-action="page"][data-id="tv"]');
    if (btn && !btn.closest('.rail-menu')) { e.preventDefault(); e.stopImmediatePropagation(); if (anchor === btn) closeMenu(); else openMenu(btn); return; }
    if (menu && !menu.contains(e.target)) closeMenu();
  }, true);
  addEventListener('keydown', e => {
    if (!menu) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); const b = anchor; closeMenu(); b?.focus(); return; }
    const k = e.key.toLowerCase(), next = k === 'f' ? 'films' : k === 't' ? 'live' : null;
    if (next && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); pick(next); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); const items = [...menu.querySelectorAll('.stream-menu-item')], i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  }, true);
  addEventListener('resize', closeMenu);
  }

  function show(next) {
    mode = next; write(mode);
    const body = root.querySelector('.stream-body');
    tvUI.leave(); // arrête la TV (lecteur, minuteries, raccourcis) avant de retirer son contenu
    const frame = body.querySelector('iframe'); if (frame) frame.src = 'about:blank';
    if (mode === 'live') {
      body.innerHTML = '<div id="tv-root" class="tv-root"></div>';
      tvUI.enter();
    } else {
      const src = target ? JELLYFIN_URL + '#/search.html?query=' + encodeURIComponent(target) : JELLYFIN_URL; target = '';
      body.innerHTML = `<iframe class="stream-frame" src="${src}" title="Jellyfin — films et séries" allow="fullscreen; autoplay; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="no-referrer"></iframe>`;
    }
  }
  function enter() {
    const el = document.getElementById('stream-root');
    if (!el || el === root) return;
    root = el;
    document.documentElement.dataset.streaming = ''; // téléphone : la page ne défile plus, seul le contenu défile (tv.css)
    root.innerHTML = '<div class="stream-body"></div>';
    show(mode);
  }
  function leave() {
    closeMenu();
    if (!root) return;
    tvUI.leave();
    const frame = root.querySelector('iframe'); if (frame) frame.src = 'about:blank';
    root.innerHTML = ''; root = null;
    delete document.documentElement.dataset.streaming;
  }
  // CO-126 : ouvrir « Films & séries » directement sur la recherche d'un titre (module « À traiter »).
  function search(title) {
    target = String(title || '').slice(0, 120); mode = 'films'; write(mode);
    if (root) show('films');
  }
  return { enter, leave, search, mode: () => mode, html: () => '<div id="stream-root" class="stream-root" data-morph-keep></div>' };
}
