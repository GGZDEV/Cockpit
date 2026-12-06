// CO-65 : JarvisEye — l’œil-objectif de JARVIS, canvas 2D autonome (repris de la maquette « Mascotte — œil-objectif »).
// Couches (arrière → avant) : persistance phosphore, moitié arrière de l’anneau, graduation + particules, ondes / arcs de scan,
// membrane, iris (lueur, 170 filaments, collerette, pupille), diaphragme 9 lamelles, collier d’acier, moitié avant de l’anneau.
// Props : state ({ phase, s }), accent (#rrggbb), centerY (fraction de hauteur), radius (fraction de min(l, h)),
// level() → enveloppe audio réelle de la voix (0..1) pendant « talk ».
const TUNE = { boot: { p: .1, e: .3, sp: .05, dim: .4 }, sleep: { p: .12, e: .12, sp: .015, dim: .22 }, error: { p: .2, e: .7, sp: .35, dim: .95 }, idle: { p: .3, e: .5, sp: .06, dim: 1 }, listen: { p: .42, e: .85, sp: .12, dim: 1.05 }, think: { p: .17, e: 1, sp: 1.1, dim: 1.2 }, talk: { p: .27, e: .8, sp: .16, dim: 1.05 } };
const APERTURE = { boot: .3, sleep: .22, idle: 3.3, listen: 3.5, talk: 3.3, think: 1.55, error: 1.05 };
// Réflexion, phase « recherche » : haut, bas, gauche, droite puis diagonales (une cible toutes les 0,8 s).
const SEARCH = [[0, -1], [0, 1], [-1, 0], [1, 0], [-.7, -.6], [.7, .6], [.8, -.5], [-.6, .7], [0, 0]];
const TAU = 6.2832;

export class JarvisEye {
  constructor(canvas, { state = { phase: 'boot', s: 'idle' }, accent = '#3ddc97', centerY = .42, radius = .24, level = null } = {}) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.level = level;
    this.mx = 0; this.my = 0; this.shutT = -9; this.state = state; this.centerY = centerY; this.radius = radius;
    this.setAccent(accent);
    this.reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    const R = Math.random;
    this.fil = Array.from({ length: 170 }, (_, i) => ({ a: i / 170 * Math.PI * 2 + R() * .03, r: R(), l: R(), ph: R() * 6.28, sp: .8 + R() * 1.6 }));
    this.par = Array.from({ length: 150 }, () => ({ r: 1.22 + R() * .55, a: R() * 6.28, v: (R() * .2 + .04) * (R() < .5 ? -1 : 1), s: R() * 1.6 + .6, ph: R() * 6.28 }));
    this.rip = []; this.cur = { p: .1, e: .3, sp: .05, dim: .35 }; this.spin = 0; this.lx = 0; this.ly = 0; this.sx = 0; this.sy = 0;
    this.nextSacc = 0; this.nextBlink = 3; this.blinkAt = -9; this.lastRip = 0; this.last = 0; this.ap = .3; this.gx = 0; this.gy = 0; this.et = 0;
    this.col = al => this.rgb + Math.max(0, al).toFixed(3) + ')';
    this.loop = this.loop.bind(this);
    this.onResize = () => this.size();
    this.onVisible = () => { if (!document.hidden && !this.raf) { this.last = 0; this.raf = requestAnimationFrame(this.loop); } };
    window.addEventListener('resize', this.onResize); document.addEventListener('visibilitychange', this.onVisible);
    this.size(); this.raf = requestAnimationFrame(this.loop);
  }
  setState(state) { this.state = state; }
  setAccent(hex) { this.accent = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex : '#3ddc97'; this.paint(); }
  paint() {
    const h = (this.state?.s === 'error' || this.state?.phase === 'error' ? '#f87171' : this.accent).slice(1);
    this.rgb = 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16) + ',';
  }
  // Suivi de la souris : position relative au conteneur, -0,5..0,5.
  track(x, y) { this.mx = x; this.my = y; }
  shutter() { this.shutT = performance.now() / 1000; }
  size() {
    const r = this.cv.parentElement.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.max(1, Math.round(r.width * d)); this.cv.height = Math.max(1, Math.round(r.height * d));
    this.W = r.width; this.H = r.height; this.dpr = d;
  }
  destroy() { cancelAnimationFrame(this.raf); this.raf = 0; window.removeEventListener('resize', this.onResize); document.removeEventListener('visibilitychange', this.onVisible); }

  loop(ts) {
    if (document.hidden) { this.raf = 0; return; }
    this.raf = requestAnimationFrame(this.loop);
    if (!this.W || Math.abs(this.cv.parentElement.clientWidth - this.W) > 2 || Math.abs(this.cv.parentElement.clientHeight - this.H) > 2) this.size();
    const c = this.ctx, rt = ts / 1000, slow = this.reduced?.matches ? .4 : 1, dt = Math.min(.05, rt - (this.last || rt)) * slow; this.last = rt;
    const { phase, s } = this.state;
    const S = phase === 'boot' ? 'boot' : phase === 'error' ? 'error' : s;
    const FZ = S === 'sleep'; this.et += FZ ? 0 : dt; const t = this.et;
    this.paint();
    const col = this.col, W = this.W, H = this.H, R0 = Math.min(W, H) * this.radius, boot = S === 'boot' || S === 'sleep';
    const T = TUNE[S] || TUNE.idle;
    // Parle : la pupille suit l’enveloppe réelle de la synthèse vocale.
    const aud = S === 'talk' ? Math.min(1, Math.max(0, this.level ? this.level() : 0)) : 0;
    const tp = T.p + aud * .09;
    const shut = rt - this.shutT < .32; let AP = shut ? .2 : APERTURE[S];
    const TP = Math.floor(t / 3.2) % 2; // réflexion : 0 = recherche, 1 = mise au point (jamais les deux)
    if (S === 'think' && !shut) AP = TP ? 1.5 + .95 * Math.sin((t % 3.2) * 2.6 - 1.57) : 1.75;
    this.ap += (AP - this.ap) * (1 - Math.exp(-dt * (shut ? 22 / slow : S === 'think' ? 2.2 : 2.8)));
    if (S === 'error' && Math.random() < .06 * slow) { this.gx = (Math.random() - .5) * 10; this.gy = (Math.random() - .5) * 4; } else { this.gx *= .8; this.gy *= .8; }
    const k = 1 - Math.exp(-dt * 4); this.cur.p += (tp - this.cur.p) * (S === 'talk' ? Math.max(k, .35) : k); this.cur.e += (T.e + aud * .4 - this.cur.e) * k; this.cur.sp += (T.sp - this.cur.sp) * k; this.cur.dim += (T.dim - this.cur.dim) * k * .6;
    this.spin += this.cur.sp * (FZ ? 0 : dt);
    if (!FZ && S !== 'think' && t > this.nextSacc) { this.sx = (Math.random() - .5) * R0 * .08; this.sy = (Math.random() - .5) * R0 * .06; this.nextSacc = t + 1.5 + Math.random() * 3; }
    const si = SEARCH[Math.floor(t / .8) % SEARCH.length];
    const lk = FZ ? 0 : Math.min(1, Math.max(.15, (this.ap - .3) / 1.5));
    let tx = (this.mx * R0 * .55 + this.sx) * lk, ty = (this.my * R0 * .45 + this.sy) * lk;
    if (S === 'think') { tx = TP ? 0 : si[0] * R0 * .2; ty = TP ? 0 : si[1] * R0 * .16; }
    this.lx += (tx - this.lx) * Math.min(1, dt * 9); this.ly += (ty - this.ly) * Math.min(1, dt * 9);
    let bk = 1; if (!boot && !(rt - this.shutT < .5)) { if (t > this.nextBlink) { this.blinkAt = t; this.nextBlink = t + 3 + Math.random() * 5; } const u = (t - this.blinkAt) / .2; if (u < 1) bk = 1 - Math.sin(Math.PI * u) * .94; }
    const D = this.cur.dim, E = this.cur.e, P = this.cur.p, lx = this.lx, ly = this.ly, still = this.reduced?.matches;
    const cx = W / 2 + this.gx, cy = H * this.centerY + this.gy;
    // 1. Persistance phosphore.
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.globalCompositeOperation = 'source-over'; c.fillStyle = 'rgba(2,7,4,0.26)'; c.fillRect(0, 0, W, H);
    c.save(); c.translate(cx, cy);
    // 2. Moitié arrière de l’anneau.
    this.drawRing(c, R0, still ? 0 : t, D, false);
    c.globalCompositeOperation = 'lighter';
    // 3. Graduation extérieure et particules en orbite.
    c.lineWidth = 1; c.strokeStyle = col(.18 * D); c.beginPath();
    for (let i = 0; i < 120; i++) { const an = i / 120 * TAU + (still ? 0 : t * .03), r1 = R0 * 1.78, r2 = r1 - (i % 10 === 0 ? 10 : 4); c.moveTo(Math.cos(an) * r1, Math.sin(an) * r1); c.lineTo(Math.cos(an) * r2, Math.sin(an) * r2); }
    c.stroke();
    for (const q of this.par) { q.a += q.v * (FZ ? 0 : dt) * (1 + this.cur.sp * 2.5); const rad = R0 * q.r * (1 + .035 * Math.sin(t * .8 + q.ph)), al = (.15 + .55 * (.5 + .5 * Math.sin(t * 2 + q.ph))) * D;
      c.fillStyle = col(al); c.fillRect(Math.cos(q.a) * rad + lx * .15, Math.sin(q.a) * rad + ly * .15, q.s, q.s); }
    // 4. Ondes (écoute) et arcs de scan (réflexion).
    if (S === 'listen' && t - this.lastRip > .6) { this.rip.push(t); this.lastRip = t; }
    while (this.rip.length && t - this.rip[0] >= 1.6) this.rip.shift();
    for (const r0 of this.rip) { const u = (t - r0) / 1.6; c.strokeStyle = col((1 - u) * .5); c.lineWidth = 1.2; c.beginPath(); c.arc(lx * .2, ly * .2, R0 * (1.08 + u * .7), 0, TAU); c.stroke(); }
    if (S === 'think') { c.lineWidth = 2; c.strokeStyle = col(.55); for (let j = 0; j < 3; j++) { const an = t * 3.2 + j * 2.094; c.beginPath(); c.arc(0, 0, R0 * 1.22, an, an + .55); c.stroke(); } }
    c.scale(1, bk);
    // 5. Membrane organique, découpée au bord intérieur du collier.
    c.save(); c.beginPath(); c.arc(0, 0, R0 * 1.16 - 7, 0, TAU); c.clip();
    for (let j = 0; j < 3; j++) { const base = R0 * (.99 + j * .035), amp = .017 * (1 + E) * (1 + j * .3); c.beginPath();
      for (let i = 0; i <= 140; i++) { const th = i / 140 * TAU, nz = Math.sin(3 * th + t * .9 + j) * .5 + Math.sin(5 * th - t * 1.3 + j * 2) * .3 + Math.sin(9 * th + t * 2.2 + j) * .2, rd = base * (1 + amp * nz);
        const x = Math.cos(th) * rd + lx * (.35 - j * .08), y = Math.sin(th) * rd + ly * (.35 - j * .08); i ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.strokeStyle = col((.42 - j * .12) * D); c.lineWidth = j ? 1 : 1.4; c.stroke(); }
    c.restore();
    // 6. Iris : lueur, filaments, collerette, pupille et reflets.
    const g = c.createRadialGradient(lx, ly, R0 * P, lx, ly, R0 * .98); g.addColorStop(0, col(.34 * D)); g.addColorStop(.6, col(.08 * D)); g.addColorStop(1, col(0));
    c.fillStyle = g; c.beginPath(); c.arc(lx, ly, R0 * .98, 0, TAU); c.fill();
    c.lineWidth = .9;
    for (const f of this.fil) { const th = f.a + this.spin * (.3 + .7 * f.r), wob = .5 + .5 * Math.sin(t * f.sp + f.ph), r0 = R0 * P * 1.03, r1 = R0 * (.6 + .3 * f.l + .12 * wob * E), bend = .28 * Math.sin(t * .6 + f.ph) * E;
      c.strokeStyle = col((.1 + .42 * f.r) * D * (.65 + .35 * wob)); c.beginPath(); c.moveTo(lx + Math.cos(th) * r0, ly + Math.sin(th) * r0);
      const rm = (r0 + r1) / 2; c.quadraticCurveTo(lx + Math.cos(th + bend) * rm, ly + Math.sin(th + bend) * rm, lx + Math.cos(th + bend * .5) * r1, ly + Math.sin(th + bend * .5) * r1); c.stroke(); }
    c.beginPath(); for (let i = 0; i <= 100; i++) { const th = i / 100 * TAU, rd = R0 * (P + .15) * (1 + .07 * Math.sin(7 * th + t * 1.7) + .04 * Math.sin(11 * th - t * 2.3)); const x = lx + Math.cos(th) * rd, y = ly + Math.sin(th) * rd; i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.strokeStyle = col(.5 * D); c.lineWidth = 1.3; c.stroke();
    c.strokeStyle = col(.45 * D); c.lineWidth = 1.6; c.beginPath(); c.arc(lx * .7, ly * .7, R0 * .96, 0, TAU); c.stroke();
    c.globalCompositeOperation = 'source-over';
    const pg = c.createRadialGradient(lx, ly, 0, lx, ly, R0 * P * 1.08); pg.addColorStop(0, '#000'); pg.addColorStop(.82, '#000'); pg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = pg; c.beginPath(); c.arc(lx, ly, R0 * P * 1.08, 0, TAU); c.fill();
    c.globalCompositeOperation = 'lighter'; c.strokeStyle = col(.75 * D); c.lineWidth = 1; c.beginPath(); c.arc(lx, ly, R0 * P, 0, TAU); c.stroke();
    c.fillStyle = 'rgba(255,255,255,' + (.6 * Math.min(1, D)).toFixed(2) + ')'; c.beginPath(); c.arc(lx - R0 * P * .38, ly - R0 * P * .42, 2.4, 0, TAU); c.fill();
    c.beginPath(); c.arc(lx - R0 * P * .12, ly - R0 * P * .62, 1.2, 0, TAU); c.fill();
    // 7. Diaphragme à 9 lamelles, découpé à 1,07 R.
    this.drawIris(c, R0, D, lx, ly);
    // 8–9. Collier fixe puis moitié avant de l’anneau, sans l’aplatissement du clignement.
    c.setTransform(this.dpr, 0, 0, this.dpr, cx * this.dpr, cy * this.dpr);
    this.drawCollar(c, R0, t, D, S === 'think');
    this.drawRing(c, R0, still ? 0 : t, D, true);
    c.restore();
  }
  drawIris(c, R0, D, lx, ly) {
    const col = this.col, Rc = R0 * 1.07, hole = Math.min(Rc * 1.12, this.ap * .348 * Rc * .97);
    if (hole >= Rc * 1.1) return; // grand ouvert : invisible
    const ox = lx * .6, oy = ly * .6, rot = (this.ap - 3.3) * .3, N = 9, sw = .95, open = hole / Rc;
    const V = k => { const a = rot + k * TAU / N; return [ox + Math.cos(a) * hole, oy + Math.sin(a) * hole, a]; };
    const seam = (k, u) => { const v = V(k), r = hole + (Rc * 1.12 - hole) * u, a = v[2] + 1.5708 * .62 * Math.pow(u, .8) + sw * u * .25; return [ox + Math.cos(a) * r, oy + Math.sin(a) * r]; };
    c.save(); c.globalCompositeOperation = 'source-over';
    c.beginPath(); c.arc(ox, oy, Rc, 0, TAU); c.clip();
    for (let k = 0; k < N; k++) {
      const k2 = (k + 1) % N, A = V(k), B = V(k2);
      c.beginPath(); c.moveTo(A[0], A[1]);
      for (let i = 1; i <= 12; i++) { const q = seam(k, i / 12); c.lineTo(q[0], q[1]); }
      for (let i = 12; i >= 0; i--) { const q = seam(k2, i / 12); c.lineTo(q[0], q[1]); }
      c.lineTo(B[0], B[1]); c.closePath();
      const m1 = seam(k, .35), m2 = seam(k2, .55), lg = c.createLinearGradient(m1[0], m1[1], m2[0], m2[1]);
      lg.addColorStop(0, '#2a302c'); lg.addColorStop(.18, '#191d1a'); lg.addColorStop(.7, '#0d0f0e'); lg.addColorStop(1, '#060707');
      c.fillStyle = lg; c.fill();
      c.save(); c.clip();
      c.strokeStyle = 'rgba(255,255,255,.025)'; c.lineWidth = 1; c.beginPath();
      for (let r = hole + 3; r < Rc; r += 3.2) { c.moveTo(ox + Math.cos(A[2] - .2) * r, oy + Math.sin(A[2] - .2) * r); c.arc(ox, oy, r, A[2] - .2, A[2] + 1.6); }
      c.stroke();
      c.lineWidth = 9; c.strokeStyle = 'rgba(0,0,0,.45)'; c.beginPath();
      for (let i = 0; i <= 12; i++) { const q = seam(k2, i / 12); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); } c.stroke();
      c.restore();
      c.beginPath(); for (let i = 0; i <= 12; i++) { const q = seam(k, i / 12); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); }
      c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 1.6; c.stroke();
      c.strokeStyle = 'rgba(210,235,222,.16)'; c.lineWidth = .7; c.stroke();
    }
    const sh = c.createRadialGradient(ox - Rc * .35, oy - Rc * .4, 0, ox - Rc * .35, oy - Rc * .4, Rc * 1.1);
    sh.addColorStop(0, 'rgba(255,255,255,.09)'); sh.addColorStop(.5, 'rgba(255,255,255,.02)'); sh.addColorStop(1, 'rgba(0,0,0,.25)');
    c.fillStyle = sh; c.fillRect(ox - Rc, oy - Rc, Rc * 2, Rc * 2);
    c.beginPath(); for (let k = 0; k <= N; k++) { const v = V(k % N); k ? c.lineTo(v[0], v[1]) : c.moveTo(v[0], v[1]); }
    c.strokeStyle = 'rgba(230,245,236,.28)'; c.lineWidth = 1; c.stroke();
    c.globalCompositeOperation = 'lighter'; c.strokeStyle = col(.5 * D * (1 - open * .6)); c.lineWidth = 1.2; c.stroke();
    c.restore();
    c.save(); c.globalCompositeOperation = 'source-over';
    const bz = c.createLinearGradient(ox - Rc, oy - Rc, ox + Rc, oy + Rc); bz.addColorStop(0, '#3a423d'); bz.addColorStop(.45, '#121513'); bz.addColorStop(1, '#2a302c');
    c.globalAlpha = Math.min(1, (1.1 - open) * 4); c.strokeStyle = bz; c.lineWidth = 6; c.beginPath(); c.arc(ox, oy, Rc + 2, 0, TAU); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.14)'; c.lineWidth = .8; c.beginPath(); c.arc(ox, oy, Rc - 1, 0, TAU); c.stroke();
    c.strokeStyle = 'rgba(0,0,0,.6)'; c.beginPath(); c.arc(ox, oy, Rc + 5, 0, TAU); c.stroke();
    c.restore();
  }
  drawCollar(c, R0, t, D, think) {
    const col = this.col;
    const metal = (x0, y0, x1, y1) => { const g = c.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, '#46504a'); g.addColorStop(.35, '#1c221f'); g.addColorStop(.7, '#0e1110'); g.addColorStop(1, '#2c342f'); return g; };
    c.save(); c.globalCompositeOperation = 'source-over';
    const rc = R0 * 1.16;
    c.beginPath(); c.arc(0, 0, rc, 0, TAU); c.strokeStyle = '#040505'; c.lineWidth = 17; c.stroke();
    c.strokeStyle = metal(-rc, -rc, rc, rc); c.lineWidth = 13; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.16)'; c.lineWidth = 1; c.beginPath(); c.arc(0, 0, rc - 6, 0, TAU); c.stroke();
    c.strokeStyle = 'rgba(0,0,0,.7)'; c.beginPath(); c.arc(0, 0, rc + 6, 0, TAU); c.stroke();
    c.setLineDash([1.5, 6]); c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 6; c.beginPath(); c.arc(0, 0, rc, 0, TAU); c.stroke(); c.setLineDash([]);
    const grip = think ? .06 : 0; // réflexion : les griffes se resserrent
    for (let i = 0; i < 6; i++) { const an = i * 1.0472 + .5236, ca = Math.cos(an), sa = Math.sin(an), r1 = rc - 6, r2 = R0 * (1.03 - grip), wd = 9;
      c.beginPath(); c.moveTo(ca * r1 - sa * wd, sa * r1 + ca * wd); c.lineTo(ca * r2 - sa * wd * .6, sa * r2 + ca * wd * .6); c.lineTo(ca * r2 + sa * wd * .6, sa * r2 - ca * wd * .6); c.lineTo(ca * r1 + sa * wd, sa * r1 - ca * wd); c.closePath();
      c.fillStyle = metal(ca * r1, sa * r1, ca * r2, sa * r2); c.fill(); c.strokeStyle = 'rgba(255,255,255,.15)'; c.lineWidth = .8; c.stroke();
      c.globalCompositeOperation = 'lighter'; c.fillStyle = col((.5 + .5 * Math.sin(t * 2.5 + i)) * D); c.fillRect(ca * (rc + 1) - 1.5, sa * (rc + 1) - 1.5, 3, 3); c.globalCompositeOperation = 'source-over'; }
    const sh = c.createRadialGradient(0, 0, R0 * 1.05, 0, 0, R0 * 1.3); sh.addColorStop(0, col(0)); sh.addColorStop(.3, col(.1 * D)); sh.addColorStop(1, col(0));
    c.globalCompositeOperation = 'lighter'; c.fillStyle = sh; c.beginPath(); c.arc(0, 0, R0 * 1.3, 0, TAU); c.fill();
    c.restore();
  }
  drawRing(c, R0, t, D, front) {
    const col = this.col, an = t * .35, r = R0 * 1.42, w = 7, tilt = -.38, cs = Math.cos(an), sn = Math.sin(an), side = (sn * cs) >= 0 ? 1 : -1;
    const rx = Math.abs(r * cs) + .5, ry = r, s0 = side > 0 ? -Math.PI / 2 : Math.PI / 2, s = front ? s0 : s0 + Math.PI;
    c.save(); c.globalCompositeOperation = 'source-over'; c.rotate(tilt); c.globalAlpha = front ? 1 : .5;
    const g = c.createLinearGradient(-r, -r, r, r); g.addColorStop(0, '#46504a'); g.addColorStop(.35, '#1c221f'); g.addColorStop(.7, '#0e1110'); g.addColorStop(1, '#2c342f');
    c.beginPath(); c.ellipse(0, 0, rx, ry, 0, s, s + Math.PI); c.strokeStyle = '#040505'; c.lineWidth = w + 4; c.stroke();
    c.strokeStyle = g; c.lineWidth = w; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.15)'; c.lineWidth = 1; c.beginPath(); c.ellipse(0, 0, Math.max(.5, rx - w / 2 + 1), ry - w / 2 + 1, 0, s, s + Math.PI); c.stroke();
    c.setLineDash([2, 9]); c.strokeStyle = 'rgba(0,0,0,.7)'; c.lineWidth = w * .55; c.beginPath(); c.ellipse(0, 0, rx, ry, 0, s, s + Math.PI); c.stroke(); c.setLineDash([]);
    c.globalCompositeOperation = 'lighter';
    for (let j = 0; j < 3; j++) { const u = .2 + j * .3, th = s + Math.PI * u, x = Math.cos(th) * rx, y = Math.sin(th) * ry, al = (.45 + .45 * Math.sin(t * 3 + u * 9)) * D * (front ? 1 : .5);
      c.fillStyle = col(al); c.fillRect(x - 2, y - 2, 4, 4); c.fillStyle = col(al * .22); c.fillRect(x - 6, y - 6, 12, 12); }
    c.restore();
  }
}
