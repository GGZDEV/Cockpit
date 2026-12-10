// CO-97 : œil de l’assistant vocal — composant web <voice-eye>, un seul <canvas> WebGL plein écran.
// Œil procédural (amande, iris à fibres radiales, limbe, pupille, reflet, ombre de paupière, veines) et pluie de
// chiffres façon Matrix, rendus dans la même grille de caractères (atlas de glyphes JetBrains Mono, fragment shader).
// Le regard vient du moteur pur ./gaze.js (saccades, clignements, états) ; aucun suivi du curseur.
//
// API appelée par l’agent vocal :
//   eye.setState('listening' | 'thinking' | 'speaking' | 'idle' | 'error' | 'connecting' | 'ended')
//   eye.setAmplitude(0..1)        amplitude de la voix (TTS) — pupille et halo
//   eye.wake()                    mot d’activation : ouverture large + sursaut de pupille
//   eye.glance(x, y)              coup d’œil rapide (vers le terminal)
//   eye.setFrame({ x, y, w, h })  zone de l’écran (px CSS) où loger l’œil ; renvoie { cx, cy, scale }
//   eye.metrics()                 état courant (bandeau de télémétrie)
import { createGaze } from './gaze.js';

export const RAMP = ' .:-=+*#%@';
export const DIGITS = '0123456789';
export const CELL = { w: 7, h: 12 };   // cellule de la grille, px CSS
export const FPS = 30;

// Place de l’œil dans une zone : l’amande et son halo tiennent dans la largeur et la hauteur.
export function fitEye({ x = 0, y = 0, w = 0, h = 0 }) {
  const scale = Math.max(40, Math.min(w / 2.25, h / 1.75));
  return { cx: x + w / 2, cy: y + h / 2 + 0.12 * scale, scale };
}

const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;uniform vec2 uCell;uniform vec2 uGrid;uniform float uTime;uniform float uPass;
uniform vec2 uCenter;uniform float uScale;uniform float uPx;
uniform vec2 uGaze;uniform float uPupil;uniform float uOpen;uniform float uThink;uniform float uGlow;uniform float uDim;uniform float uRain;
uniform float uGlyphs;uniform float uAtlasN;uniform sampler2D uAtlas;uniform sampler2D uEye;

const vec3 G_DIM=vec3(.122,.478,.271);   // #1f7a45
const vec3 G_MID=vec3(.31,.682,.471);    // #4fae78
const vec3 G=vec3(.239,1.,.561);         // #3dff8f
const vec3 G_HI=vec3(.616,1.,.769);      // #9dffc4

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
// smoothstep à bords décroissants : 1 sous b, 0 au-delà de a (smoothstep(a,b) avec a>b est indéfini en GLSL).
float fall(float a,float b,float x){return 1.-smoothstep(b,a,x);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}

// Distance elliptique à l’amande : < 1 à l’intérieur.
float almond(vec2 p){return length(vec2(p.x/1.02,(p.y-.08)/.56));}

// (luminosité, éclat) d’un point de l’œil ; p : unités de l’œil (x de −1 à 1), y vers le haut.
vec2 eye(vec2 p){
  float ax=abs(p.x);
  float shape=pow(max(1.-pow(ax,2.3),0.),.85);
  float lowerY=(-.42+.06*(1.-min(uOpen,1.)))*shape-.02*(1.-ax);
  float upperFull=(.6+.05*p.x)*shape;                       // paupière haute plus grande que la basse
  float upperY=mix(lowerY+.015*shape,upperFull,uOpen);
  float inside=smoothstep(-.012,.012,upperY-p.y)*smoothstep(-.012,.012,p.y-lowerY)*step(ax,1.);

  // Iris : centre déplacé par le regard, raccourci dans la direction regardée (globe sphérique).
  vec2 c=uGaze*vec2(.42,.2);
  vec2 q=p-c;
  float g=length(uGaze);
  if(g>.001){vec2 d=uGaze/g;q+=d*dot(q,d)*(1./(1.-.28*min(g,1.))-1.);}
  float r=length(q)/.4;
  float ang=atan(q.y,q.x)+uTime*.35*uThink;
  vec2 dir=vec2(cos(ang),sin(ang));
  float pr=mix(.24,.68,uPupil);
  float rr=clamp((r-pr)/(1.-pr),0.,1.);
  float n=noise(dir*3.+vec2(rr*2.));
  float fibers=.5*(.5+.5*sin(ang*38.+n*6.))+.3*fbm(dir*8.+vec2(rr*1.3,rr*.7))+.2*noise(dir*42.+vec2(rr*2.5));
  float iris=.2+.8*fibers;
  iris+=.3*exp(-pow((rr-.3)/.06,2.))*(.5+n);                // collerette
  iris+=.22*exp(-pow(rr/.05,2.));                            // liseré de la pupille
  iris*=mix(1.,.15,smoothstep(.74,1.,rr));                   // limbe sombre
  iris*=1.+.35*(uGlow-.45);
  float irisM=fall(1.02,.96,r);
  float pupilM=fall(pr+.03,pr-.01,r);

  // Sclère : globe ombré, quelques veines vers les coins.
  float lp=length(p*vec2(1.,1.25));
  float shade=.7-.5*smoothstep(.15,1.,lp);
  float vein=(1.-smoothstep(0.,.045,abs(fbm(p*3.2+3.1)*2.-1.)))*smoothstep(.45,.95,lp);
  float sclera=shade*(1.-.6*vein)*(.65+.35*smoothstep(1.,1.25,r));

  float lum=mix(sclera,iris,irisM);
  float heat=mix(.4*(1.-vein),.35*fibers,irisM);
  lum=mix(lum,0.,pupilM);heat*=1.-pupilM;
  lum*=mix(.2,1.,smoothstep(0.,.22,upperY-p.y))*mix(.55,1.,smoothstep(0.,.06,p.y-lowerY));   // ombre sous la paupière
  vec2 s1=c+vec2(-.12,.13),s2=c+vec2(.1,-.09);
  float spec=exp(-dot(p-s1,p-s1)*900.)+.45*exp(-dot(p-s2,p-s2)*2500.);
  lum+=spec*1.1;heat=max(heat,spec);

  // Autour : pli, bords des paupières, cils.
  float creaseY=upperFull+.15*shape+.05;
  float skin=.18*exp(-pow((p.y-creaseY)*20.,2.))*shape;
  skin+=.3*exp(-pow((p.y-upperY)*38.,2.))*shape+.15*exp(-pow((p.y-lowerY)*45.,2.))*shape;
  float above=p.y-upperY;
  skin+=.28*shape*fall(.3,0.,abs(fract(p.x*17.+above*7.*sign(p.x))-.5))*step(0.,above)*fall(.09,0.,above)*fall(.98,.6,ax);
  lum=mix(skin,lum,inside);heat*=inside;
  lum*=(1.-.7*uDim)*fall(1.45,1.,length(p*vec2(.9,1.45)));
  return vec2(clamp(lum,0.,1.2),clamp(heat,0.,1.));
}

// Pluie : par colonne, deux traînées de longueurs et vitesses aléatoires ; 1 = tête de la traînée.
float stream(vec2 c,float seed){
  float sp=mix(3.,11.,hash(vec2(c.x,1.7+seed)))*uRain;
  float len=mix(6.,26.,hash(vec2(c.x,5.3+seed)));
  float period=uGrid.y+len+mix(4.,44.,hash(vec2(c.x,9.1+seed)));
  float head=mod(uTime*sp+hash(vec2(c.x,3.3+seed))*period,period);
  float d=head-(uGrid.y-1.-c.y);
  return (d<0.||d>len)?0.:1.-d/len;
}

void main(){
  vec2 frag=gl_FragCoord.xy;
  if(uPass<.5){
    // Passe 1 : une valeur par cellule — œil, halo de points, pluie masquée autour de l’amande.
    vec2 cell=floor(frag);
    vec2 p=(frag*uCell-uCenter)/uScale;
    vec2 e=eye(p);
    float d=almond(p);
    float halo=step(.62,hash(cell+floor(uTime*.6)))*smoothstep(.97,1.03,d)*fall(1.24,1.14,d)*(1.-.6*uDim);
    if(e.x<.1&&halo>0.)e=vec2(.14,0.);
    float rain=max(stream(cell,0.),.75*stream(cell,17.))*smoothstep(.95,1.3,d)*(1.-.6*uDim);
    float digit=floor(hash(cell+floor(uTime*mix(1.5,7.,hash(cell.yx))+.5)*vec2(.37,1.13))*10.);
    gl_FragColor=vec4(e.x/1.2,e.y,rain,(digit+.5)/10.);
    return;
  }
  // Passe 2 : glyphes de la rampe (œil) ou chiffres (pluie), halo vert autour de l’œil.
  vec2 gpos=frag/uCell;
  vec2 cell=floor(gpos);
  vec4 v=texture2D(uEye,(cell+.5)/uGrid);
  float lum=v.r*1.2;
  float idx=floor(clamp(lum,0.,.999)*uGlyphs);
  vec3 col=mix(G_DIM,G_MID,smoothstep(0.,.3,lum));
  col=mix(col,G,smoothstep(.3,.75,lum));
  col=mix(col,G_HI,v.g*smoothstep(.55,1.,lum)*.85);
  col*=.75+.35*lum;
  if(v.b>.02&&v.b*.9>lum){
    idx=uGlyphs+floor(v.a*10.);
    col=mix(mix(G_DIM,G,v.b),G_HI,pow(v.b,8.))*.55;
  }
  vec2 local=fract(gpos);
  float glyph=texture2D(uAtlas,vec2((idx+local.x)/uAtlasN,1.-local.y)).r;
  // Halo (équivalent d’un text-shadow 0 0 6px rgba(61,255,143,.45)) : moyenne de l’œil autour du point.
  vec2 o=6.*uPx/(uCell*uGrid),uv=gpos/uGrid;
  float h=texture2D(uEye,uv+vec2(o.x,0.)).r+texture2D(uEye,uv-vec2(o.x,0.)).r+texture2D(uEye,uv+vec2(0.,o.y)).r+texture2D(uEye,uv-vec2(0.,o.y)).r
    +texture2D(uEye,uv+o*.7).r+texture2D(uEye,uv-o*.7).r+texture2D(uEye,uv+vec2(o.x,-o.y)*.7).r+texture2D(uEye,uv-vec2(o.x,-o.y)*.7).r;
  gl_FragColor=vec4(col*glyph+G*.45*uGlow*h*.15,1.);
}`;

const Base = globalThis.HTMLElement || class {};

export class VoiceEye extends Base {
  constructor() {
    super();
    const now = globalThis.performance?.now() ?? 0;
    this.gaze = createGaze({ now });
    this._snap = this.gaze.update(now);
    this._target = null; this._view = null; this._think = 0; this._dim = 0; this._last = 0; this._frame = 0;
  }

  // ——— API de l’agent vocal ———
  setState(state) {
    this.gaze.setState(state);
    if (this.isConnected) this.dataset.state = state;
  }
  setAmplitude(value) { this.gaze.setAmplitude(value); }
  wake() { this.gaze.wake(); }
  glance(x, y) { this.gaze.glance(x, y); }
  setFrame(rect) { this._target = fitEye(rect); if (!this._view) this._view = { ...this._target }; return { ...this._target }; }
  metrics() {
    const s = this._snap, v = this._view || { scale: 0 };
    return { ...s, gazePx: [s.x * 0.42 * v.scale, s.y * 0.2 * v.scale], pupilPx: (0.24 + 0.44 * s.pupil) * 0.4 * v.scale, lidPct: Math.min(1, s.open) };
  }

  connectedCallback() {
    if (!this.getAttribute('role')) this.setAttribute('role', 'img');
    if (!this.getAttribute('aria-label')) this.setAttribute('aria-label', 'Œil de l’assistant');
    this.canvas ||= Object.assign(document.createElement('canvas'), { className: 'voice-eye-canvas' });
    if (!this.canvas.isConnected) this.append(this.canvas);
    this._reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this._onLost = event => { event.preventDefault(); this._gl = null; };
    this._onRestored = () => this._init();
    this.canvas.addEventListener('webglcontextlost', this._onLost);
    this.canvas.addEventListener('webglcontextrestored', this._onRestored);
    this._resize = new ResizeObserver(() => this._size());
    this._resize.observe(this);
    this._init();
    // L’atlas est refait quand JetBrains Mono est chargée.
    document.fonts?.load(`bold 32px "JetBrains Mono"`).then(() => this._gl && this._atlas()).catch(() => {});
    const loop = now => { this._frame = requestAnimationFrame(loop); this._tick(now); };
    this._frame = requestAnimationFrame(loop);
  }

  disconnectedCallback() {
    cancelAnimationFrame(this._frame);
    this.canvas?.removeEventListener('webglcontextlost', this._onLost);
    this.canvas?.removeEventListener('webglcontextrestored', this._onRestored);
    this._resize?.disconnect();
    this._gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this._gl = null;
  }

  _init() {
    const gl = this.canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: 'low-power' });
    this.classList.toggle('no-gl', !gl);
    if (!gl) return;
    const shader = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const params = (filter) => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const a = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      this._u = {};
      for (const name of ['uRes', 'uCell', 'uGrid', 'uTime', 'uPass', 'uCenter', 'uScale', 'uPx', 'uGaze', 'uPupil', 'uOpen', 'uThink', 'uGlow', 'uDim', 'uRain', 'uGlyphs', 'uAtlasN', 'uAtlas', 'uEye']) this._u[name] = gl.getUniformLocation(prog, name);
      gl.uniform1i(this._u.uAtlas, 0); gl.uniform1i(this._u.uEye, 1);
      gl.uniform1f(this._u.uGlyphs, RAMP.length); gl.uniform1f(this._u.uAtlasN, RAMP.length + DIGITS.length);
      this._gl = gl;
      gl.activeTexture(gl.TEXTURE0); this._atlasTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this._atlasTex); params(gl.LINEAR); this._atlas();
      // Passe 1 : une texel par cellule (filtrage linéaire pour le halo ; les centres de cellule restent exacts).
      gl.activeTexture(gl.TEXTURE1); this._eyeTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this._eyeTex); params(gl.LINEAR);
      gl.activeTexture(gl.TEXTURE0);
      this._fbo = gl.createFramebuffer(); this._grid = [0, 0];
      this._size();
    } catch (error) {
      console.warn('voice-eye: WebGL indisponible', error);
      this._gl = null; this.classList.add('no-gl');
    }
  }

  _atlas() {
    const gl = this._gl; if (!gl) return;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this._atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, glyphAtlas());
  }

  _size() {
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.clientWidth * dpr)), h = Math.max(1, Math.round(this.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this._dpr = dpr;
    if (!this._target) this.setFrame({ x: 0, y: 0, w: this.clientWidth, h: this.clientHeight });
  }

  _tick(now) {
    if (now - this._last < 1000 / FPS - 2) return;   // 30 images/s au plus
    const dt = Math.min(0.1, this._last ? (now - this._last) / 1000 : 0.033); this._last = now;
    const s = this._snap = this.gaze.update(now);
    const k = 1 - Math.exp(-6 * dt);
    if (this._target) for (const key of ['cx', 'cy', 'scale']) this._view[key] += (this._target[key] - this._view[key]) * k;
    this._think += ((s.mode === 'thinking' ? 1 : 0) - this._think) * (1 - Math.exp(-3 * dt));
    this._dim += ((s.mode === 'ended' ? 0.6 : s.mode === 'connecting' ? 0.3 : 0) - this._dim) * (1 - Math.exp(-3 * dt));

    const gl = this._gl; if (!gl || !this._view) return;
    const u = this._u, d = this._dpr || 1, W = this.canvas.width, H = this.canvas.height, v = this._view;
    const cw = Math.round(CELL.w * d), ch = Math.round(CELL.h * d), cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform2f(u.uCell, cw, ch);
    gl.uniform2f(u.uGrid, cols, rows);
    gl.uniform1f(u.uTime, (now / 1000) % 600);
    gl.uniform2f(u.uCenter, v.cx * d, H - v.cy * d);
    gl.uniform1f(u.uScale, v.scale * d);
    gl.uniform1f(u.uPx, d);
    gl.uniform2f(u.uGaze, s.x, s.y);
    gl.uniform1f(u.uPupil, s.pupil);
    gl.uniform1f(u.uOpen, s.open);
    gl.uniform1f(u.uThink, this._think);
    gl.uniform1f(u.uGlow, s.glow);
    gl.uniform1f(u.uDim, this._dim);
    gl.uniform1f(u.uRain, this._reduced ? 0.25 : 1);

    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this._eyeTex);
    if (this._grid[0] !== cols || this._grid[1] !== rows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._eyeTex, 0);
      this._grid = [cols, rows];
    }
    // La texture cible ne doit être liée à aucune unité pendant qu’on y dessine (boucle refusée par WebGL).
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
    gl.uniform1f(u.uPass, 0); gl.viewport(0, 0, cols, rows); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this._eyeTex); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.uPass, 1); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

// Atlas : les glyphes de la rampe puis les chiffres, côte à côte, blanc sur noir.
function glyphAtlas() {
  const w = 28, h = 48, canvas = document.createElement('canvas');
  canvas.width = w * (RAMP.length + DIGITS.length); canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(h * 0.72)}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  [...RAMP, ...DIGITS].forEach((ch, i) => ctx.fillText(ch, i * w + w / 2, h / 2 + 1));
  return canvas;
}

if (globalThis.customElements && !customElements.get('voice-eye')) customElements.define('voice-eye', VoiceEye);
