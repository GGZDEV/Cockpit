// CO-100 : pool d’objets à taille fixe — aucune allocation pendant la boucle de jeu.
export function createPool(size, make) {
  const items = Array.from({ length: size }, () => ({ on: false, ...make() }));
  let cursor = 0;
  return {
    items,
    // Objet libre (le plus ancien est recyclé si le pool est plein) ; les champs sont réécrits par `init`.
    spawn(init) {
      let o = null;
      for (let i = 0; i < size; i++) { const c = items[(cursor + i) % size]; if (!c.on) { o = c; cursor = (cursor + i + 1) % size; break; } }
      if (!o) { o = items[cursor]; cursor = (cursor + 1) % size; }
      o.on = true; init(o); return o;
    },
    each(fn) { for (let i = 0; i < size; i++) if (items[i].on) fn(items[i]); },
    clear() { for (const o of items) o.on = false; },
    count() { let n = 0; for (const o of items) if (o.on) n++; return n; },
  };
}
