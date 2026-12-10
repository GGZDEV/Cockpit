// CO-97 : œil de l’assistant vocal — composant web <voice-eye>.
// Œil procédural (iris fibreux, pupille, sclère veinée, paupières) calculé dans un fragment shader WebGL,
// rendu en ASCII coloré (atlas de glyphes, grille de cellules, rampe de luminosité) ou en image directe.
// Palette verte sur fond noir, pluie de chiffres autour de l’œil (mode ASCII). Réagit à l’agent : pupille selon le niveau audio (propriété `level`, 0..1),
// clignements aléatoires, regard qui suit le curseur, attitude selon l’état (attribut data-state).
// Attribut `ascii` (présent = rendu ASCII) ; propriété `ascii` équivalente.

export const RAMP = ' .:-=+*#%@&';
// Glyphes de la pluie de chiffres en arrière-plan.
export const DIGITS = '0123456789';

// Attitude par état de l’assistant : ouverture des paupières, pupille au repos, atténuation.
export const LOOKS = {
  connecting: { open: 0.4, pupil: 0.45, dim: 0.35 },
  listening: { open: 1, pupil: 0.38, dim: 0 },
  speaking: { open: 0.93, pupil: 0.32, dim: 0 },
  thinking: { open: 0.7, pupil: 0.2, dim: 0 },
  muted: { open: 0.8, pupil: 0.4, dim: 0.15 },
  text: { open: 0.85, pupil: 0.4, dim: 0.1 },
  ended: { open: 0.22, pupil: 0.55, dim: 0.6 },
  error: { open: 0.12, pupil: 0.6, dim: 0.75 },
};
export const lookFor = state => LOOKS[state] || LOOKS.listening;

// Délai avant le prochain clignement (ms) ; parfois un double clignement rapproché.
export const nextBlinkDelay = (random = Math.random) => random() < 0.15 ? 180 + random() * 120 : 1800 + random() * 4700;
// Fermeture des paupières pendant un clignement (0 ouvert, 1 fermé) : descente rapide, remontée plus lente.
export const BLINK_MS = 180;
export function blinkClosure(elapsed) {
  if (!(elapsed >= 0) || elapsed >= BLINK_MS) return 0;
  return elapsed < 70 ? Math.sin((elapsed / 70) * Math.PI / 2) : Math.cos(((elapsed - 70) / (BLINK_MS - 70)) * Math.PI / 2);
}
// Pupille visée : repos de l’état + dilatation selon l’amplitude audio.
export function pupilTarget(state, level, t = 0) {
  const l = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const pulse = state === 'thinking' ? 0.06 * Math.sin(t * 3.2) : 0;
  return Math.min(1, Math.max(0, lookFor(state).pupil + pulse + l * (state === 'listening' ? 0.45 : 0.6)));
}
// Direction du regard vers un point de l’écran (−1..1, y vers le haut), saturée en douceur.
export function gazeToward(rect, x, y) {
  const dx = (x - (rect.left + rect.width / 2)) / Math.max(1, rect.width * 0.9);
  const dy = ((rect.top + rect.height / 2) - y) / Math.max(1, rect.height * 1.4);
  const len = Math.hypot(dx, dy);
  if (!len) return [0, 0];
  const k = Math.min(1, len / (0.35 + len) * 1.35) / len;
  return [dx * k, dy * k];
}
// Rapprochement exponentiel indépendant de la cadence d’images.
export const approach = (current, target, rate, dt) => current + (target - current) * (1 - Math.exp(-rate * dt));

const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;uniform vec2 uCell;uniform float uTime;uniform vec2 uGaze;uniform float uPupil;uniform float uOpen;
uniform float uPass;uniform vec2 uGrid;uniform sampler2D uEye;uniform float uGlyphs;uniform float uAtlasN;uniform float uRain;uniform sampler2D uAtlas;uniform float uThink;uniform float uSpeak;uniform float uLevel;uniform float uDim;

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
// smoothstep inversé (bords décroissants) : 1 sous b, 0 au-delà de a — smoothstep(a,b) avec a>b est indéfini en GLSL.
float fall(float a,float b,float x){return 1.-smoothstep(b,a,x);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}

// Renvoie (luminosité, chaleur) d’un point de l’œil ; p : unités de l’œil (x de −1 à 1), y vers le haut.
vec2 eye(vec2 p){
  float ax=abs(p.x);
  float shape=pow(max(1.-pow(ax,2.3),0.),.85);
  float lowerY=(-.44+.06*(1.-uOpen))*shape-.02*(1.-ax);
  float upperFull=(.6+.05*p.x)*shape;
  float upperY=mix(lowerY+.015*shape,upperFull,uOpen);
  float inside=smoothstep(-.012,.012,upperY-p.y)*smoothstep(-.012,.012,p.y-lowerY)*step(ax,1.);

  // Iris : centre déplacé par le regard, raccourci dans la direction regardée (globe sphérique).
  vec2 c=uGaze*vec2(.42,.2);
  vec2 q=p-c;
  float g=length(uGaze);
  if(g>.001){vec2 d=uGaze/g;q+=d*dot(q,d)*(1./(1.-.28*g)-1.);}
  float irisR=.4;
  float r=length(q)/irisR;
  float ang=atan(q.y,q.x)+uTime*.4*uThink;
  vec2 dir=vec2(cos(ang),sin(ang));
  float pr=mix(.24,.68,uPupil);
  float rr=clamp((r-pr)/(1.-pr),0.,1.);
  float fib=fbm(dir*9.+vec2(rr*1.3,rr*.7));
  float fine=noise(dir*42.+vec2(rr*2.5));
  float fibers=.55*fib+.45*fine;
  float iris=.22+.8*fibers;
  iris+=.32*exp(-pow((rr-.3)/.06,2.))*(.5+fine);
  iris*=1.-.4*smoothstep(.6,.72,fbm(dir*4.+vec2(rr*3.+7.)))*smoothstep(.35,.5,rr)*(1.-smoothstep(.8,.95,rr));
  iris+=.25*exp(-pow(rr/.05,2.));
  iris*=mix(1.,.2,smoothstep(.76,1.,rr));
  iris*=1.+uSpeak*uLevel*.45+uThink*.15*sin(uTime*3.+ang*3.);
  float irisM=fall(1.02,.96,r);
  float pupilM=fall(pr+.03,pr-.01,r);

  // Sclère : globe ombré, veines plus nombreuses vers les coins.
  float lp=length(p*vec2(1.,1.25));
  float shade=.72-.5*smoothstep(.15,1.,lp);
  float edge=smoothstep(.35,.95,lp);
  float v1=1.-smoothstep(0.,.05,abs(fbm(p*3.2+3.1)*2.-1.));
  float v2=1.-smoothstep(0.,.035,abs(fbm(p*7.5+11.)*2.-1.));
  float vein=max(v1,v2*.75)*edge;
  float sclera=shade*(1.-.6*vein)*(.65+.35*smoothstep(1.,1.25,r));

  float lum=mix(sclera,iris,irisM);
  float heat=mix(.55*(1.-vein),.35*fibers,irisM);
  lum=mix(lum,.015,pupilM);heat*=1.-pupilM;
  lum*=mix(.22,1.,smoothstep(0.,.2,upperY-p.y))*mix(.55,1.,smoothstep(0.,.06,p.y-lowerY));
  vec2 s1=c+vec2(-.12,.13),s2=c+vec2(.1,-.09);
  float spec=exp(-dot(p-s1,p-s1)*900.)+.45*exp(-dot(p-s2,p-s2)*2500.);
  lum+=spec*1.1;heat=max(heat,spec);

  // Autour : pli de la paupière, bords des paupières, cils, peau.
  float creaseY=upperFull+.15*shape+.05;
  float skin=.07*fbm(p*6.)*fall(1.5,.3,length(p*vec2(.75,1.4)));
  skin+=.2*exp(-pow((p.y-creaseY)*20.,2.))*shape;
  skin+=.32*exp(-pow((p.y-upperY)*38.,2.))*shape+.16*exp(-pow((p.y-lowerY)*45.,2.))*shape;
  float above=p.y-upperY;
  float lash=fall(.3,0.,abs(fract(p.x*17.+above*7.*sign(p.x))-.5))*step(0.,above)*fall(.09,0.,above)*fall(.98,.6,ax);
  skin+=.3*lash*shape;
  lum=mix(skin,lum,inside);heat*=inside;
  lum*=(1.-.7*uDim)*fall(1.7,1.,length(p*vec2(.85,1.5)));
  return vec2(clamp(lum,0.,1.2),clamp(heat,0.,1.));
}
vec3 tint(vec2 e){
  vec3 col=mix(vec3(0.,.38,.1),vec3(.1,1.,.38),smoothstep(0.,.7,e.x));
  return mix(col,vec3(.72,1.,.8),e.y*smoothstep(.45,1.,e.x)*.6);
}
// Pluie de chiffres (façon terminal) : par colonne, deux traînées qui tombent à des vitesses différentes.
// Renvoie (intensité 0..1, chiffre 0..9) pour une cellule ; 1 = tête de la traînée.
float stream(vec2 c,float seed){
  float sp=mix(3.,11.,hash(vec2(c.x,1.7+seed)))*uRain;
  float len=mix(6.,24.,hash(vec2(c.x,5.3+seed)));
  float period=uGrid.y+len+mix(4.,40.,hash(vec2(c.x,9.1+seed)));
  float head=mod(uTime*sp+hash(vec2(c.x,3.3+seed))*period,period);
  float d=head-(uGrid.y-1.-c.y);
  return (d<0.||d>len)?0.:1.-d/len;
}
vec2 rain(vec2 c){
  float v=max(stream(c,0.),.75*stream(c,17.));
  float digit=floor(hash(c+floor(uTime*mix(1.5,7.,hash(c.yx))+.5)*vec2(.37,1.13))*10.);
  return vec2(v,digit);
}
// uPass 0 : image directe ; 1 : l’œil et la pluie, une valeur par cellule (petite texture) ; 2 : glyphes lus dans cette texture.
void main(){
  // Œil centré un peu au-dessus du milieu (la saisie occupe le bas), aussi grand que l’écran le permet.
  float scale=.5*min(uRes.x*1.15,uRes.y*1.2)*.95;
  vec2 center=uRes*vec2(.5,.54);
  vec2 frag=gl_FragCoord.xy;
  if(uPass>1.5){
    vec2 cell=floor(frag/uCell);
    vec4 v=texture2D(uEye,(cell+.5)/uGrid);
    vec2 e=v.rg*vec2(1.2,1.);
    float idx=floor(clamp(e.x,0.,.999)*uGlyphs);
    vec3 col=tint(e)*(.55+.7*e.x);
    float r=v.b;
    if(r>.02&&r*.9>e.x){
      idx=uGlyphs+floor(v.a*10.);
      col=mix(vec3(0.,.42,.12),vec3(.7,1.,.78),pow(r,8.))*(.2+.8*r);
    }
    vec2 local=fract(frag/uCell);
    float glyph=texture2D(uAtlas,vec2((idx+local.x)/uAtlasN,1.-local.y)).r;
    gl_FragColor=vec4(col*glyph,1.);
  }else if(uPass>.5){
    vec2 p=(frag*uCell-center)/scale;
    vec2 e=eye(p);
    vec2 r=rain(floor(frag));
    r.x*=smoothstep(1.,1.45,length(p*vec2(.85,1.5)))*(1.-.6*uDim);
    gl_FragColor=vec4(e.x/1.2,e.y,r.x,(r.y+.5)/10.);
  }else{
    vec2 e=eye((frag-center)/scale);
    gl_FragColor=vec4(tint(e)*e.x*1.1,1.);
  }
}`;

const Base = globalThis.HTMLElement || class {};

export class VoiceEye extends Base {
  static get observedAttributes() { return ['ascii']; }

  constructor() {
    super();
    this.level = 0;
    this._gaze = [0, 0]; this._gazeTarget = [0, 0]; this._wanderAt = 0; this._pointerAt = -1e9;
    this._pupil = 0.4; this._open = 0.2; this._think = 0; this._speak = 0; this._dim = 0.3;
    this._blinkAt = 0; this._blinkStart = -1e9; this._last = 0; this._frame = 0;
  }

  get ascii() { return this.hasAttribute('ascii'); }
  set ascii(on) { this.toggleAttribute('ascii', !!on); }

  connectedCallback() {
    if (!this.getAttribute('role')) this.setAttribute('role', 'img');
    if (!this.getAttribute('aria-label')) this.setAttribute('aria-label', 'Œil de l’assistant');
    this.canvas ||= Object.assign(document.createElement('canvas'), { className: 'voice-eye-canvas' });
    if (!this.canvas.isConnected) this.append(this.canvas);
    this._reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this._onPointer = event => { this._pointer = [event.clientX, event.clientY]; this._pointerAt = performance.now(); };
    this._onLost = event => { event.preventDefault(); this._gl = null; };
    this._onRestored = () => this._init();
    globalThis.addEventListener('pointermove', this._onPointer, { passive: true });
    globalThis.addEventListener('pointerdown', this._onPointer, { passive: true });
    this.canvas.addEventListener('webglcontextlost', this._onLost);
    this.canvas.addEventListener('webglcontextrestored', this._onRestored);
    this._resize = new ResizeObserver(() => this._size());
    this._resize.observe(this);
    this._init();
    this._blinkAt = performance.now() + nextBlinkDelay();
    const loop = now => { this._frame = requestAnimationFrame(loop); this._tick(now); };
    this._frame = requestAnimationFrame(loop);
  }

  disconnectedCallback() {
    cancelAnimationFrame(this._frame);
    globalThis.removeEventListener('pointermove', this._onPointer);
    globalThis.removeEventListener('pointerdown', this._onPointer);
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
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const a = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, glyphAtlas());
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      this._u = {};
      for (const name of ['uRes', 'uCell', 'uTime', 'uGaze', 'uPupil', 'uOpen', 'uPass', 'uGrid', 'uEye', 'uGlyphs', 'uAtlasN', 'uRain', 'uAtlas', 'uThink', 'uSpeak', 'uLevel', 'uDim']) this._u[name] = gl.getUniformLocation(prog, name);
      gl.uniform1i(this._u.uAtlas, 0); gl.uniform1i(this._u.uEye, 1);
      // Cible de la passe 1 (une texel par cellule), dimensionnée dans _draw.
      this._eyeTex = gl.createTexture(); this._fbo = gl.createFramebuffer(); this._grid = [0, 0];
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this._eyeTex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.activeTexture(gl.TEXTURE0); gl.uniform1f(this._u.uGlyphs, RAMP.length); gl.uniform1f(this._u.uAtlasN, RAMP.length + DIGITS.length);
      this._gl = gl; this._size();
    } catch (error) {
      console.warn('voice-eye: WebGL indisponible', error);
      this._gl = null; this.classList.add('no-gl');
    }
  }

  _size() {
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.clientWidth * dpr)), h = Math.max(1, Math.round(this.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this._dpr = dpr;
  }

  _tick(now) {
    const dt = Math.min(0.1, this._last ? (now - this._last) / 1000 : 0.016); this._last = now;
    const state = this.dataset.state || 'listening', look = lookFor(state), t = now / 1000;
    const level = Number.isFinite(this.level) ? Math.min(1, Math.max(0, this.level)) : 0;

    // Regard : curseur récent, sinon errance (vers le haut quand l’assistant réfléchit).
    if (this._pointer && now - this._pointerAt < 4000 && state !== 'thinking') {
      const r = this.getBoundingClientRect();
      this._gazeTarget = gazeToward(r, this._pointer[0], this._pointer[1]);
    } else if (now >= this._wanderAt) {
      const thinking = state === 'thinking', amp = this._reduced ? 0 : thinking ? 0.6 : 0.25;
      this._gazeTarget = thinking ? [(Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.4) * amp / 0.6, (0.35 + Math.random() * 0.35) * amp / 0.6] : [(Math.random() * 2 - 1) * amp, (Math.random() * 2 - 1) * amp * 0.6];
      this._wanderAt = now + (thinking ? 700 + Math.random() * 1400 : 1200 + Math.random() * 2500);
    }
    // Mouvement rapide (saccade) puis micro-tremblement.
    const jitter = this._reduced ? 0 : 0.012;
    this._gaze = this._gaze.map((g, i) => approach(g, this._gazeTarget[i], 16, dt) + (Math.random() - 0.5) * jitter * dt * 10);

    // Clignements aléatoires (pas quand l’œil est déjà presque clos).
    if (now >= this._blinkAt) { if (look.open > 0.3) this._blinkStart = now; this._blinkAt = now + nextBlinkDelay(); }
    const blink = blinkClosure(now - this._blinkStart);

    const pupil = pupilTarget(state, level, t);
    this._pupil = approach(this._pupil, pupil, pupil > this._pupil ? 18 : 4, dt);
    this._open = approach(this._open, look.open, 5, dt);
    this._think = approach(this._think, state === 'thinking' ? 1 : 0, 3, dt);
    this._speak = approach(this._speak, state === 'speaking' ? 1 : 0, 6, dt);
    this._dim = approach(this._dim, look.dim, 3, dt);

    const gl = this._gl; if (!gl) return;
    const u = this._u, d = this._dpr || 1, W = this.canvas.width, H = this.canvas.height;
    const cw = Math.round(6 * d), ch = Math.round(10 * d);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform2f(u.uCell, cw, ch);
    gl.uniform1f(u.uTime, t % 1000);
    gl.uniform2f(u.uGaze, this._gaze[0], this._gaze[1]);
    gl.uniform1f(u.uPupil, this._pupil);
    gl.uniform1f(u.uOpen, Math.max(0, this._open * (1 - blink)));
    gl.uniform1f(u.uThink, this._think);
    gl.uniform1f(u.uSpeak, this._speak);
    gl.uniform1f(u.uLevel, level);
    gl.uniform1f(u.uDim, this._dim);
    gl.uniform1f(u.uRain, this._reduced ? 0.25 : 1);
    if (!this.ascii) {
      gl.uniform1f(u.uPass, 0); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3); return;
    }
    // ASCII : l’œil n’est calculé qu’une fois par cellule, puis les glyphes sont posés en plein écran.
    const cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this._eyeTex);
    if (this._grid[0] !== cols || this._grid[1] !== rows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._eyeTex, 0);
      this._grid = [cols, rows];
    }
    // La texture cible ne doit être liée à aucune unité pendant qu’on y dessine (boucle refusée par WebGL).
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.uniform2f(u.uGrid, cols, rows);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
    gl.uniform1f(u.uPass, 1); gl.viewport(0, 0, cols, rows); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this._eyeTex); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.uPass, 2); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

// Atlas : les glyphes de la rampe puis les chiffres, côte à côte, blanc sur noir.
function glyphAtlas() {
  const w = 24, h = 40, canvas = document.createElement('canvas');
  canvas.width = w * (RAMP.length + DIGITS.length); canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff'; ctx.font = `bold ${h * 0.82}px ui-monospace, Menlo, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  [...RAMP, ...DIGITS].forEach((ch, i) => ctx.fillText(ch, i * w + w / 2, h / 2 + 1));
  return canvas;
}

if (globalThis.customElements && !customElements.get('voice-eye')) customElements.define('voice-eye', VoiceEye);
