// CO-112 : hub caché de l’arcade (« ./arcade » dans le terminal de la vue vocale) — borne en ASCII : liste des jeux et
// records, jeux pas encore révélés en « ?????? » (avec un indice), indice d’omniscience (score global, l’œil change de
// couleur avec le rang), défi du jour, mode attente (la borne fait défiler le tableau des records et l’œil suit).
// Clavier : ↑ ↓ choisir, Entrée jouer, E apparence du jeu, D défi du jour, Échap fermer. Tactile : toucher une ligne.
import { PALETTES } from '../boss-eye/bossConfig.js';
import { GAMES, best, revealed, omniscience, dailyBest, dayKey } from './registry.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pts = n => n ? String(n).padStart(6, '0').replace(/(\d{3})$/, ' $1') : '--- ---';
const ATTRACT_MS = 9000, STEP_MS = 1600;

export function launchArcadeHub({ root, eye, onPick = () => {}, onExit = () => {}, store = globalThis.localStorage, reducedMotion = false, selected = null }) {
  const o = omniscience(store), rank = o.rank, pal = PALETTES[rank.color] || PALETTES.green;
  const games = GAMES.map(g => ({ ...g, open: revealed(g.id, store), best: best(g.id, store), daily: dailyBest(g.id, store), pts: o.per[g.id] }));
  let sel = Math.max(0, games.findIndex(g => g.id === selected && g.open));
  if (!games[sel].open) sel = games.findIndex(g => g.open);
  let daily = false, idleAt = performance.now(), attract = false, exited = false, frame = 0, attractI = 0;

  const el = document.createElement('section');
  el.className = 'ar-hub'; el.setAttribute('aria-label', 'Arcade cachée');
  el.style.setProperty('--ar-c', pal.c); el.style.setProperty('--ar-hi', pal.hi); el.style.setProperty('--ar-dim', pal.dim);
  const bar = Math.round(20 * o.index / o.max);
  el.innerHTML = `
    <header><b>┌─ ARCADE :: agent.eye ─┐</b><button type="button" data-a="close" aria-label="Fermer l’arcade (Échap)">×</button></header>
    <div class="ah-omni"><span>OMNISCIENCE</span><b>${o.index}</b><i aria-hidden="true">${'█'.repeat(bar)}${'░'.repeat(20 - bar)}</i><em>${esc(rank.name)}</em>
      <small>${o.next ? `prochain rang : ${esc(o.next.name)} à ${o.next.at}` : 'rang maximal — il n’y a plus rien à voir.'}</small></div>
    <ol class="ah-list" role="listbox" aria-label="Jeux">${games.map((g, i) => `<li role="option" data-i="${i}" class="${g.open ? '' : 'is-locked'}" aria-disabled="${!g.open}">
      <span class="ah-name">${g.open ? esc(g.title) : '??????'}</span>
      <span class="ah-best">${g.open ? pts(g.best.score) : '--- ---'}</span>
      <span class="ah-cmd">${g.open ? esc(g.cmds[0]) : ''}</span>
      <span class="ah-blurb">${g.open ? esc(g.blurb) : '🔒 ' + esc(g.hint || '???')}</span>
      <span class="ah-pts" title="points d’omniscience">${g.open ? g.pts + '◉' : ''}</span></li>`).join('')}</ol>
    <div class="ah-daily"><label><input type="checkbox" data-a="daily"> défi du jour <small>${dayKey()} · même partie pour tout le monde</small></label><span class="ah-dbest"></span></div>
    <footer><button type="button" data-a="play">[Entrée] jouer</button><button type="button" data-a="edit">[E] apparence</button><button type="button" data-a="close">[Échap] fermer</button></footer>
    <div class="ah-attract" aria-hidden="true"></div>`;
  root.append(el);
  root.classList.add('ar-hub-on');
  const rows = [...el.querySelectorAll('.ah-list li')], dbest = el.querySelector('.ah-dbest'), attractEl = el.querySelector('.ah-attract');

  // L’œil : remonte au-dessus de la borne, prend la couleur du rang, regarde la ligne choisie.
  const home = eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  const ctl = eye.control({ cx: home.cx, cy: home.cy, scale: home.scale, rain: 0.6, rainA: 1, tint: rank.color === 'green' ? 0 : 1, tintColor: pal.rgb || undefined, irr: Math.min(1, o.index / o.max * 1.5) });
  const view = { x: home.cx, y: home.cy, s: home.scale };

  function sync() {
    rows.forEach((r, i) => { r.classList.toggle('is-sel', i === sel); r.setAttribute('aria-selected', String(i === sel)); });
    const g = games[sel];
    dbest.textContent = g && daily ? `record du jour : ${pts(g.daily)}` : '';
    rows[sel]?.scrollIntoView?.({ block: 'nearest' });
  }
  function move(d) {
    let i = sel;
    for (let n = 0; n < games.length; n++) { i = (i + d + games.length) % games.length; if (games[i].open) break; }
    sel = i; sync(); wake();
  }
  function hint(i) {
    const g = games[i]; rows[i].classList.remove('is-shake'); void rows[i].offsetWidth; rows[i].classList.add('is-shake');
    attractEl.textContent = `verrouillé : ${g.hint || '???'}`; attractEl.classList.add('is-on');
    setTimeout(() => attractEl.classList.remove('is-on'), 1800);
  }
  function play(edit = false) {
    const g = games[sel]; if (!g?.open) return;
    close(() => onPick(g.id, { edit, daily }));
  }
  function wake() { idleAt = performance.now(); if (attract) { attract = false; el.classList.remove('is-attract'); attractEl.classList.remove('is-on'); } }

  el.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a, li = e.target.closest('.ah-list li');
    wake();
    if (li) { const i = +li.dataset.i; if (!games[i].open) { hint(i); return; } if (i === sel) play(); else { sel = i; sync(); } return; }
    if (a === 'close') close(); else if (a === 'play') play(); else if (a === 'edit') play(true);
  });
  el.addEventListener('change', e => { if (e.target.dataset.a === 'daily') { daily = e.target.checked; sync(); } });
  function onKey(e) {
    if (exited) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey || e.altKey || k === 'tab') return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type !== 'keydown') return;
    wake();
    if (k === 'escape') close();
    else if (k === 'arrowdown' || k === 's') move(1);
    else if (k === 'arrowup' || k === 'z' || k === 'w') move(-1);
    else if (k === 'enter' || k === ' ') play();
    else if (k === 'e') play(true);
    else if (k === 'd') { daily = !daily; el.querySelector('[data-a=daily]').checked = daily; sync(); }
  }
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  el.addEventListener('pointermove', () => wake());

  // Mode attente : la borne fait défiler les records, l’œil passe d’une ligne à l’autre.
  function tick(t) {
    if (exited) return;
    frame = requestAnimationFrame(tick);
    if (!attract && t - idleAt > ATTRACT_MS) { attract = true; el.classList.add('is-attract'); attractI = sel; }
    const open = games.filter(g => g.open);
    if (attract && open.length) {
      const i = Math.floor((t - idleAt - ATTRACT_MS) / STEP_MS), g = open[i % open.length];
      if (i !== attractI) { attractI = i; sel = games.indexOf(g); sync(); attractEl.textContent = `HIGH SCORE · ${g.title} · ${pts(g.best.score)}${g.best.level ? ` · niv. ${g.best.level}` : ''}`; attractEl.classList.add('is-on'); }
    }
    // Pose de l’œil : au-dessus du panneau, regard vers la ligne choisie.
    const r = el.getBoundingClientRect(), rr = root.getBoundingClientRect();
    const roomTop = 70, roomBottom = r.top - rr.top - 10;
    const s = Math.max(34, Math.min(home.scale * 0.5, (roomBottom - roomTop) * 0.62, rr.width * 0.3));
    const ty = roomBottom > roomTop + 40 ? (roomTop + roomBottom) / 2 : home.cy;
    const k = reducedMotion ? 1 : 0.08;
    view.x += (home.cx - view.x) * k; view.y += (ty - view.y) * k; view.s += (s - view.s) * k;
    const row = rows[sel]?.getBoundingClientRect();
    if (row) {
      const gx = Math.max(-1, Math.min(1, (row.left + row.width / 2 - rr.left - view.x) / (rr.width / 2)));
      ctl.gaze = [gx * 0.5, -Math.max(0.3, Math.min(1, (row.top - rr.top - view.y) / 200))];
    }
    Object.assign(ctl, { cx: view.x, cy: view.y, scale: view.s, spin: attract ? 0.6 : undefined });
  }
  frame = requestAnimationFrame(tick);
  sync();
  el.querySelector('.ah-list').focus?.();

  function close(then) {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame);
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    el.remove(); root.classList.remove('ar-hub-on');
    if (then) { then(); return; }   // le jeu reprend la main sur l’œil depuis sa pose actuelle
    eye.gaze.track(null); eye.control(null);
    try { onExit(); } catch {}
  }
  return { stop: () => close(), get state() { return exited ? 'closed' : 'hub'; } };
}
