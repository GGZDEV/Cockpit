// CO-141 · Audit d'alignement : repère ce qui « dépasse » à l'œil (bords presque alignés, centres décalés,
// espacements irréguliers, débordements, chevauchements). Deux moitiés :
//   - analyze(items, options) : géométrie pure, sans DOM (testée par tests/align-audit.test.js) ;
//   - collect(root) / audit(root) : relevé des boîtes visibles dans la page (navigateur).
// Utilisé par la Règle (public/align-tool.js) et par scripts/ui-audit.cjs (garde-fou de check.sh).
// Une zone marquée data-align-ignore (et tout ce qu'elle contient) n'est jamais auditée.
(function (root) {
  'use strict';
  // Écart toléré (arrondi des sous-pixels) et écart au-delà duquel le décalage est un choix de mise en page.
  const DEFAULTS = { eps: 0.5, near: 4, reach: 48, maxItems: 4000 };
  const RULES = {
    edge: 'Bords presque alignés',
    center: 'Centres décalés',
    gap: 'Espacements irréguliers',
    overflow: 'Dépasse de son cadre',
    clip: 'Coupé par son cadre',
    overlap: 'Chevauchement',
    truncate: 'Texte coupé sans « … »'
  };
  const EDGE_NAMES = { left: 'gauche', right: 'droit', top: 'haut', bottom: 'bas', cx: 'centre horizontal', cy: 'centre vertical' };
  const round = v => Math.round(v * 10) / 10;
  const box = r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.right - r.left, height: r.bottom - r.top });
  const cx = r => (r.left + r.right) / 2, cy = r => (r.top + r.bottom) / 2;

  // ----- Géométrie pure ------------------------------------------------------------------------------
  // Un item : { id, sel, kind: 'box'|'text'|'atom', rect, parent (id de l'item conteneur ou null), ancestors (Set d'ids),
  //   layer (id du calque flottant), frame (id de la boîte visible englobante), clipFrame (true si ce cadre coupe),
  //   container (id DOM du parent direct), flow ('row'|'column'|null), lines (texte : nombre de lignes), font (taille),
  //   ink (gros texte : bord gauche du dessin de la première lettre), sign (signe isolé) }.
  function analyze(items, options = {}) {
    const o = { ...DEFAULTS, ...options };
    const out = [], byId = new Map(items.map(i => [i.id, i]));
    const related = (a, b) => a.ancestors?.has(b.id) || b.ancestors?.has(a.id);
    const add = (rule, a, b, data) => out.push({ rule, label: RULES[rule], a: a.id, b: b ? b.id : null, selA: a.sel, selB: b ? b.sel : null, ...data });
    const near = d => d > o.eps && d <= o.near;
    // Même cadre visible (carte, barre, panneau), ou cadres imbriqués d'un niveau ; un texte ne se compare qu'à l'intérieur
    // de son propre cadre (sinon : rapprochements fortuits entre composants voisins).
    const up = scope => (scope != null ? byId.get(scope)?.scope : undefined);
    const control = i => i.kind === 'atom' || (i.kind === 'box' && i.rect.width <= 64 && i.rect.height <= 64); // icône, bouton
    const neighbours = (a, b) => a.scope === b.scope || (control(a) && control(b) && (up(a.scope) === b.scope || up(b.scope) === a.scope));
    const list = items.slice(0, o.maxItems);
    // Premier et dernier élément de chaque rangée d'un même cadre (les bords du contenu).
    for (const it of list) { it.start = true; it.end = true; }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.scope !== b.scope || a.layer !== b.layer || related(a, b)) continue;
      if (Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) <= 0) continue;
      if (b.rect.left < a.rect.left - o.eps) a.start = false; else if (a.rect.left < b.rect.left - o.eps) b.start = false;
      if (b.rect.right > a.rect.right + o.eps) a.end = false; else if (a.rect.right > b.rect.right + o.eps) b.end = false;
    }

    // 1. Paires voisines : empilées (même colonne) ou côte à côte (même rangée).
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (a.layer !== b.layer || related(a, b) || !neighbours(a, b)) continue;
        if ((a.kind === 'text' && (a.sign || a.rect.width < 12)) || (b.kind === 'text' && (b.sign || b.rect.width < 12))) continue; // un signe isolé (« : », « · »)
        const A = a.rect, B = b.rect;
        const hOver = Math.min(A.right, B.right) - Math.max(A.left, B.left);
        const vOver = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
        // Une zone qui défile déplace son contenu : on ne compare pas, sur l'axe du défilement, le dedans et le dehors.
        if (hOver > 0 && vOver <= 0 && -vOver <= o.reach && a.scrollX === b.scrollX) {
          // Empilés (même colonne) : bords gauches, droits, ou axes centraux.
          const text = a.kind === 'text' || b.kind === 'text', same = a.kind === b.kind;
          if (text && (a.kind === 'atom' || b.kind === 'atom')) continue; // un texte calé à droite ne suit pas l'axe d'une icône
          // Natures différentes (icône contre boîte), ou petite pièce sous un bloc bien plus large (vignette, carte) : seuls
          // comptent les bords de contenu — premier élément de chaque rangée à gauche, dernier à droite (poignée d'en-tête
          // et début du contenu, bouton de repli et fin du contenu).
          const tiny = Math.min(A.width, B.width) < 24 && Math.max(A.width, B.width) > 3 * Math.min(A.width, B.width);
          const loose = (!same && !text) || tiny;
          const canL = !loose || (a.start && b.start), canR = !text && (!loose || (a.end && b.end)), canC = !loose && (!text || same);
          const dl = Math.abs(A.left - B.left), dr = Math.abs(A.right - B.right), dc = Math.abs(cx(A) - cx(B));
          const textEps = a.kind === 'text' && b.kind === 'text' ? 1 : o.eps; // approche des glyphes : 1 px de jeu entre deux textes
          // Centrés l'un sur l'autre : voulu pour de petites pièces, des largeurs franchement différentes, ou un texte dans une
          // mise en page centrée. Deux cadres de largeurs voisines (4 px d'écart) restent un défaut : on voit leurs bords.
          const centred = dc <= 1 && (Math.min(A.width, B.width) < 40 || Math.abs(A.width - B.width) > 2 * o.near || (text && (same || (a.centred && b.centred))));
          // CO-163 : gros caractères, l'œil voit le dessin de la lettre, en retrait de sa boîte (3 à 5 px sur l'heure) : l'un ou l'autre calé suffit.
          const inked = canL && (a.ink != null || b.ink != null) && Math.abs((a.ink ?? A.left) - (b.ink ?? B.left)) <= 1;
          let hit = null;
          if (centred || inked || (canL && dl <= textEps) || (canR && dr <= o.eps)) hit = null; // un bord commun (ou un axe commun) suffit
          else if (canL && dl <= o.near) hit = ['left', dl];
          else if (canR && dr <= o.near) hit = ['right', dr];
          // Axes centraux : entre deux blocs (64 px et plus), chacun centré dans son conteneur (sinon la proximité est fortuite).
          else if (canC && dl > o.near && dr > o.near && dc > 1 && dc <= o.near && Math.min(A.width, B.width) >= 64 && a.centred !== false && b.centred !== false) hit = ['cx', dc];
          if (hit) add('edge', a, b, { edge: hit[0], delta: round(hit[1]), axis: 'x' });
        } else if (vOver > 0 && hOver <= 0 && -hOver <= o.reach && a.scrollY === b.scrollY) {
          // Côte à côte : hauts, bas ou centres ; un texte se compare au centre (et seulement sur une ligne).
          const texts = [a, b].filter(t => t.kind === 'text');
          if (texts.some(t => (t.lines || 1) > 1)) continue;
          if (texts.length === 2 && Math.abs((a.font || 0) - (b.font || 0)) > 0.5) continue; // tailles différentes : ligne de base, pas le centre
          const mixed = a.kind !== b.kind;
          if (Math.min(A.height, B.height) > 300) continue; // deux grands panneaux côte à côte : leurs bords comptent, pas leurs centres
          const d = { cy: Math.abs(cy(A) - cy(B)) };
          if (!mixed) { d.top = Math.abs(A.top - B.top); d.bottom = Math.abs(A.bottom - B.bottom); }
          // Une petite pièce contre une grande (icône dans un bandeau) n'a de sens qu'au centre.
          const best = Object.entries(d).sort((x, y) => x[1] - y[1])[0];
          if (best[1] > (best[0] === 'cy' ? 1 : o.eps) && best[1] <= o.near) add(best[0] === 'cy' ? 'center' : 'edge', a, b, { edge: best[0], delta: round(best[1]), axis: 'y' });
        } else if (hOver > o.eps && vOver > o.eps && a.container === b.container && a.container != null && !a.floating && !b.floating
          // Texte en ligne (gras, lien) à cheval sur deux lignes : son rectangle englobe aussi ses voisins de paragraphe.
          && !a.wraps && !b.wraps
          // Deux lignes de texte serrées (gros chiffres, interligne < 1) se recouvrent par leurs jambages, pas par leurs glyphes.
          && !(a.kind === 'text' && b.kind === 'text' && vOver < 0.5 * Math.min(A.height, B.height))) {
          // Frères dans le flux qui se recouvrent.
          add('overlap', a, b, { delta: round(Math.min(hOver, vOver)) });
        }
      }
    }

    // 2. Espacements irréguliers entre enfants alignés d'un même conteneur.
    const groups = new Map();
    // Seulement entre frères de même nature (une série de puces) : un séparateur ou un titre a souvent sa propre marge.
    for (const it of list) if (it.container != null && !it.floating && it.direct) { const k = it.container + '|' + it.sel; (groups.get(k) || groups.set(k, []).get(k)).push(it); }
    for (const kids of groups.values()) {
      if (kids.length < 3) continue;
      for (const axis of ['x', 'y']) {
        const s = kids.slice().sort((p, q) => axis === 'x' ? p.rect.left - q.rect.left : p.rect.top - q.rect.top);
        const lined = s.every((k, n) => n === 0 || (axis === 'x' ? k.rect.left >= s[n - 1].rect.right - o.eps && Math.min(k.rect.bottom, s[n - 1].rect.bottom) > Math.max(k.rect.top, s[n - 1].rect.top)
          : k.rect.top >= s[n - 1].rect.bottom - o.eps && Math.min(k.rect.right, s[n - 1].rect.right) > Math.max(k.rect.left, s[n - 1].rect.left)));
        if (!lined) continue;
        const gaps = s.slice(1).map((k, n) => axis === 'x' ? k.rect.left - s[n].rect.right : k.rect.top - s[n].rect.bottom);
        const min = Math.min(...gaps), max = Math.max(...gaps);
        if (near(max - min)) {
          const n = gaps.indexOf(max);
          add('gap', s[n], s[n + 1], { delta: round(max - min), gaps: gaps.map(round), axis });
        }
      }
    }

    // 3. Débordements : un élément sort de la boîte visible qui l'encadre.
    for (const it of list) {
      const f = it.frame != null ? byId.get(it.frame) : null;
      if (!f || it.floating) continue;
      const A = it.rect, F = f.rect;
      const d = Math.max(F.left - A.left, A.right - F.right, F.top - A.top, A.bottom - F.bottom);
      if (d > o.eps) add(it.clipFrame ? 'clip' : 'overflow', it, f, { delta: round(d) });
    }
    for (const it of list) if (it.truncated) add('truncate', it, null, { delta: round(it.truncated) });

    // Regroupement : même règle, mêmes sélecteurs, même bord = un seul constat (avec le nombre d'occurrences).
    const seen = new Map();
    for (const issue of out) {
      const pair = [issue.selA, issue.selB].sort().join(' ↔ ');
      const key = [issue.rule, issue.edge || '', pair].join(' · ');
      const prev = seen.get(key);
      if (prev) { prev.count++; prev.delta = Math.max(prev.delta, issue.delta); } else seen.set(key, { ...issue, key, count: 1 });
    }
    return [...seen.values()].sort((p, q) => q.delta - p.delta);
  }

  function describe(issue) {
    const edge = issue.edge ? ' (' + (EDGE_NAMES[issue.edge] || issue.edge) + ')' : '';
    const pair = issue.selB ? issue.selA + ' ↔ ' + issue.selB : issue.selA;
    return `${issue.label}${edge} : ${issue.delta} px · ${pair}${issue.count > 1 ? ' · ×' + issue.count : ''}`;
  }

  // ----- Relevé dans la page -------------------------------------------------------------------------
  const ATOMS = new Set(['svg', 'img', 'canvas', 'video', 'iframe', 'input', 'select', 'textarea', 'progress', 'meter']);
  const FIELDS = new Set(['input', 'select', 'textarea']);
  const SKIP = new Set(['script', 'style', 'link', 'meta', 'template', 'noscript', 'br', 'wbr', 'option', 'datalist']);
  const transparent = c => !c || c === 'transparent' || /rgba?\([^)]*,\s*0(\.0+)?\s*\)$/.test(c);
  // Classes d'état ou générées : inutiles pour reconnaître un élément d'une fois sur l'autre.
  const STATE = /^(is-|has-)|^(active|selected|open|on|off|hidden|visible|loading|ready|current|disabled|focus|hover)$/;
  const stableClasses = el => [...(el.classList || [])].filter(c => !STATE.test(c) && !/\d{3,}|[A-Z0-9]{6,}|^[a-f0-9-]{8,}$/.test(c)).slice(0, 2);
  function signature(el) {
    const tag = el.tagName.toLowerCase(), cls = stableClasses(el);
    if (el.id && !/\d{3,}|[-_][a-f0-9]{6,}/i.test(el.id)) return tag + '#' + el.id;
    return tag + cls.map(c => '.' + c).join('');
  }
  // Sélecteur lisible et stable : l'élément et jusqu'à deux ancêtres reconnaissables.
  function selectorOf(el, stop) {
    const parts = [signature(el)];
    let p = el.parentElement, n = 0;
    while (p && p !== stop && n < 2) { const s = signature(p); if (s.includes('.') || s.includes('#')) { parts.unshift(s); n++; if (s.includes('#')) break; } p = p.parentElement; }
    return parts.join(' ');
  }
  function collect(rootEl, options = {}) {
    const doc = rootEl.ownerDocument, win = doc.defaultView;
    const sx = win.scrollX, sy = win.scrollY, items = [], ids = new WeakMap();
    const vw = doc.documentElement.clientWidth;
    let next = 0;
    const idOf = el => { if (!ids.has(el)) ids.set(el, ++next); return ids.get(el); };
    const toRect = r => box({ left: r.left + sx, top: r.top + sy, right: r.right + sx, bottom: r.bottom + sy });
    // Retrait du dessin de la première lettre dans sa boîte, mesuré à 1000 px pour garder les décimales.
    let pen = null;
    function bearing(cs, letter) {
      const size = parseFloat(cs.fontSize) || 0; if (size < 32 || !(pen ||= doc.createElement('canvas').getContext('2d'))) return null;
      pen.font = `${cs.fontWeight} 1000px ${cs.fontFamily}`;
      return -pen.measureText(cs.textTransform === 'uppercase' ? letter.toUpperCase() : letter).actualBoundingBoxLeft * size / 1000;
    }
    function walk(el, ctx) {
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag) || el.hasAttribute('data-align-ignore') || el.hidden) return;
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) < 0.05) return;
      // Texte réservé aux lecteurs d'écran (.sr-only : rogné à rien) : invisible, donc hors audit.
      if ((cs.clip && cs.clip !== 'auto') || /inset\(50%|circle\(0/.test(cs.clipPath)) return;
      // Contenu d'un bloc replié (<details> fermé) : le navigateur garde sa mise en page sans le montrer.
      if (el.checkVisibility?.() === false && cs.display !== 'contents') return;
      if (tag === 'dialog' && !el.open) return;
      const r = el.getBoundingClientRect();
      const floating = cs.position === 'fixed' || cs.position === 'absolute';
      const layer = floating ? idOf(el) : ctx.layer;
      const visibleBox = !transparent(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none'
        || ['Top', 'Right', 'Bottom', 'Left'].some(s => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none' && !transparent(cs['border' + s + 'Color']));
      const leaf = ATOMS.has(tag) || el.getAttribute('role') === 'img'; // un logo composé (role="img") est une image
      const atom = leaf && !FIELDS.has(tag); // un champ de saisie est une boîte (bords visibles), pas une icône
      const sized = r.width > 2 && r.height > 2 && cs.display !== 'contents';
      // Hors de la fenêtre, ou masqué par un conteneur qui défile ou rogne : rien à voir, rien à comparer.
      const clip = ctx.clip, seen = Math.min(r.right, clip.right) - Math.max(r.left, clip.left) > 0.5 && Math.min(r.bottom, clip.bottom) - Math.max(r.top, clip.top) > 0.5;
      const offscreen = r.right < -1 || r.left > vw + 1 || !seen;
      const ancestors = new Set(ctx.ancestors);
      const pr = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      const base = { scrollX: ctx.scrollX, scrollY: ctx.scrollY, centred: pr ? Math.abs((r.left + r.right) / 2 - (pr.left + pr.right) / 2) <= 1 : true, container: ctx.parentEl ? idOf(ctx.parentEl) : null, layer, floating, ancestors, frame: ctx.frame, clipFrame: ctx.clipFrame, scope: ctx.scope };
      let selfItem = null;
      if (sized && !offscreen && (visibleBox || leaf)) {
        selfItem = { id: idOf(el), el, sel: selectorOf(el, rootEl.parentElement), kind: atom ? 'atom' : 'box', rect: toRect(r), direct: ctx.direct, ...base };
        items.push(selfItem);
      }
      // Texte propre à l'élément (nœuds texte directs).
      const ownClip = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
      if (!leaf && sized && !offscreen) {
        const texts = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim());
        if (texts.length) {
          const range = doc.createRange();
          let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity, lines = 0;
          for (const t of texts) {
            range.selectNodeContents(t);
            const rects = [...range.getClientRects()].filter(q => q.width > 0.5);
            lines = Math.max(lines, new Set(rects.map(q => Math.round(q.top))).size);
            for (const q of rects) { L = Math.min(L, q.left); T = Math.min(T, q.top); R = Math.max(R, q.right); B = Math.max(B, q.bottom); }
          }
          // Texte rogné par son propre élément (points de suspension, -webkit-line-clamp) : seule la partie visible compte.
          if (ownClip) { L = Math.max(L, r.left); T = Math.max(T, r.top); R = Math.min(R, r.right); B = Math.min(B, r.bottom); }
          if (R - L > 0.5 && B - T > 0.5) {
            const textId = 'text:' + idOf(el), words = texts.map(t => t.textContent).join('').trim(), inset = lines === 1 ? bearing(cs, words[0]) : null;
            items.push({ id: textId, el, sel: selectorOf(el, rootEl.parentElement) + '::texte', kind: 'text', rect: toRect({ left: L, top: T, right: R, bottom: B }), lines, wraps: lines > 1 && cs.display === 'inline', font: parseFloat(cs.fontSize) || 0, sign: /^[:·•]$/.test(words), ...(inset == null ? {} : { ink: L + sx + inset }),
              direct: false, ...base, ancestors: new Set([...ancestors, idOf(el)]), ...(selfItem && selfItem.kind === 'box' ? { frame: selfItem.id, scope: selfItem.id, clipFrame: /hidden|clip/.test(cs.overflowX + ' ' + cs.overflowY) } : {}) });
          }
          // Texte coupé net : débordement caché sans points de suspension.
          const clips = /hidden|clip/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis';
          if (clips && el.scrollWidth - el.clientWidth > 1 && selfItem == null) items.push({ id: 'trunc:' + idOf(el), el, sel: selectorOf(el, rootEl.parentElement), kind: 'text', rect: toRect(r), truncated: el.scrollWidth - el.clientWidth, direct: false, ...base, frame: null, ancestors: new Set([...ancestors, idOf(el)]), layer: -1 });
          else if (clips && el.scrollWidth - el.clientWidth > 1 && selfItem) selfItem.truncated = el.scrollWidth - el.clientWidth;
        }
      }
      if (leaf) return;
      const scrolls = /auto|scroll/.test(cs.overflowX + ' ' + cs.overflowY);
      const clipping = /hidden|clip/.test(cs.overflowX + ' ' + cs.overflowY);
      const childCtx = {
        layer, parentEl: el, direct: true, scope: selfItem && selfItem.kind === 'box' ? selfItem.id : ctx.scope,
        scrollX: /auto|scroll/.test(cs.overflowX) ? idOf(el) : ctx.scrollX, scrollY: /auto|scroll/.test(cs.overflowY) ? idOf(el) : ctx.scrollY,
        ancestors: new Set([...ancestors, idOf(el)]),
        clip: ownClip ? { left: Math.max(clip.left, r.left), top: Math.max(clip.top, r.top), right: Math.min(clip.right, r.right), bottom: Math.min(clip.bottom, r.bottom) } : clip,
        // Un cadre qui défile ne « coupe » pas : on ne vérifie pas ce qu'il contient.
        frame: scrolls ? null : selfItem && selfItem.kind === 'box' ? selfItem.id : ctx.frame,
        clipFrame: scrolls ? false : selfItem && selfItem.kind === 'box' ? clipping : ctx.clipFrame
      };
      for (const child of el.children) walk(child, childCtx);
      if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, childCtx);
    }
    walk(rootEl, { layer: 0, parentEl: null, ancestors: new Set(), frame: null, clipFrame: false, direct: false, scope: null, scrollX: null, scrollY: null, clip: { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity } });
    // Un frère « direct » seulement si son parent DOM est celui du groupe (évite de mêler les textes).
    return items.slice(0, options.maxItems || DEFAULTS.maxItems);
  }
  function audit(rootEl, options = {}) {
    const doc = rootEl?.ownerDocument || root.document;
    const target = rootEl || doc.body;
    const items = collect(target, options);
    const issues = analyze(items, options);
    const byId = new Map(items.map(i => [i.id, i]));
    return issues.map(issue => ({ ...issue, text: describe(issue), elA: byId.get(issue.a)?.el || null, elB: issue.b != null ? byId.get(issue.b)?.el || null : null, rectA: byId.get(issue.a)?.rect, rectB: issue.b != null ? byId.get(issue.b)?.rect : null }));
  }
  // Version sérialisable (scripts/ui-audit.cjs).
  const report = (rootEl, options) => audit(rootEl, options).map(({ elA, elB, ...rest }) => rest);

  const api = { DEFAULTS, RULES, analyze, describe, collect, audit, report, selectorOf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CockpitAlign = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
