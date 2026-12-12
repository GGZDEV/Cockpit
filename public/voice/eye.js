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

// Teinte de colère par défaut (#ff3b3b) ; le jeu peut la changer (ctl.tintColor, CO-106).
const RED = [1, 0.231, 0.231];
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
uniform float uReveal;uniform float uTear;uniform float uGlitch;uniform float uIrr;uniform float uSlit;uniform vec3 uRipple;
uniform float uRainT;uniform float uRainA;uniform float uDrop;uniform float uRedSpots;uniform float uFade;uniform float uSmile;uniform float uRed;uniform vec3 uRedC;uniform float uFlash;uniform vec3 uShock;uniform float uFire;uniform float uRainbow;
uniform float uAura;uniform vec3 uAuraC;uniform float uAuraT;uniform vec3 uRedC2;uniform float uDuo;
uniform vec3 uLook;

const vec3 G_DIM=vec3(.122,.478,.271);   // #1f7a45
const vec3 G_MID=vec3(.31,.682,.471);    // #4fae78
const vec3 G=vec3(.239,1.,.561);         // #3dff8f
const vec3 G_HI=vec3(.616,1.,.769);      // #9dffc4

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
// smoothstep à bords décroissants : 1 sous b, 0 au-delà de a (smoothstep(a,b) avec a>b est indéfini en GLSL).
float fall(float a,float b,float x){return 1.-smoothstep(b,a,x);}
// Teinte pure (0..1 → arc-en-ciel), pour la forme ultime (CO-105).
vec3 hue(float h){return clamp(abs(mod(h*6.+vec3(0.,4.,2.),6.)-3.)-1.,0.,1.);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}

// Distance elliptique à l’amande : < 1 à l’intérieur.
float almond(vec2 p){return length(vec2(p.x/1.02,(p.y-.08)/.56));}

// (luminosité, éclat) d’un point de l’œil ; p : unités de l’œil (x de −1 à 1), y vers le haut.
vec2 eye(vec2 p){
  float ax=abs(p.x);
  float shape=pow(max(1.-pow(ax,2.3),0.),.85);
  float lowerY=(-.42+.06*(1.-min(uOpen,1.))+.24*uSmile*(1.-ax*ax))*shape-.02*(1.-ax);   // sourire : la paupière basse remonte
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
  // Pupille : ronde, ou fente verticale (bizarrerie, façon prédateur).
  float rp=length(vec2(q.x*mix(1.,3.4,uSlit),q.y*mix(1.,.82,uSlit)))/.4;
  float prs=mix(pr,max(pr,.62),uSlit);
  float pupilM=fall(prs+.03,prs-.01,rp);

  // Sclère : globe ombré, quelques veines vers les coins.
  float lp=length(p*vec2(1.,1.25));
  float shade=.7-.5*smoothstep(.15,1.,lp);
  float vein=(1.-smoothstep(0.,.045*(1.+1.6*uIrr),abs(fbm(p*3.2+3.1)*2.-1.)))*smoothstep(mix(.45,.2,uIrr),.95,lp);
  float sclera=shade*(1.-.6*vein*(1.-uIrr))*(.65+.35*smoothstep(1.,1.25,r));
  sclera+=vein*uIrr*(.55+.45*sin(uTime*9.));   // agacé : les veines gonflent et battent

  float lum=mix(sclera,iris,irisM);
  float heat=mix(mix(.4*(1.-vein),vein,uIrr),.35*fibers,irisM);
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
  lum*=(1.-.7*uDim)*uFade*fall(1.45,1.,length(p*vec2(.9,1.45)));
  return vec2(clamp(lum,0.,1.2),clamp(heat,0.,1.));
}

// Pluie : par colonne, deux traînées de longueurs et vitesses aléatoires ; 1 = tête de la traînée.
float stream(vec2 c,float seed){
  float sp=mix(3.,11.,hash(vec2(c.x,1.7+seed)))*uRain;
  float len=mix(6.,26.,hash(vec2(c.x,5.3+seed)));
  float period=uGrid.y+len+mix(4.,44.,hash(vec2(c.x,9.1+seed)));
  float head=mod(uRainT*sp+hash(vec2(c.x,3.3+seed))*period,period);
  // Chute du mur (CO-100) : chaque colonne glisse vers le bas à sa vitesse.
  float d=head-(uGrid.y-1.-c.y)+uDrop*uGrid.y*mix(.6,1.6,hash(vec2(c.x,7.7)));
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
    // Déchirure du mur de chiffres : une fissure horizontale court, puis s’ouvre en amande aux bords déchiquetés.
    float crack=smoothstep(0.,.4,uReveal)*1.45, gape=smoothstep(.28,1.,uReveal);
    float jag=(noise(vec2(p.x*7.,floor(uTime*12.)*.37))-.5)*.16+(hash(vec2(cell.x,floor(uTime*8.)))-.5)*.05;
    float td=length(vec2(p.x/max(crack,.001),(p.y-.06+jag*(1.-gape*.6))/max(gape*.78,.035)));
    float vis=uReveal>.999?1.:fall(1.,.86,td);
    float rim=exp(-pow((td-1.)/.16,2.))*uTear;
    e*=vis;
    float halo=step(.62,hash(cell+floor(uTime*.6)))*smoothstep(.97,1.03,d)*fall(1.24,1.14,d)*(1.-.6*uDim)*step(.95,uReveal)*uFade;
    if(e.x<.1&&halo>0.)e=vec2(.14,0.);
    float rain=max(stream(cell,0.),.75*stream(cell,17.))*max(smoothstep(.95,1.3,d),1.-vis)*(1.-.6*uDim)*uRainA;
    float digit=floor(hash(cell+floor(uTime*mix(1.5,7.,hash(cell.yx))+.5)*vec2(.37,1.13))*10.);
    // Bord de la déchirure : chiffres arrachés qui scintillent.
    if(rim>.05){e=vec2(max(e.x,rim*(.5+.7*hash(cell+floor(uTime*15.)))),max(e.y,rim));rain*=1.-rim;}
    // Onde au clic sur le mur : un anneau de chiffres vifs qui s’élargit.
    float age=uRipple.z;
    if(age<1.4){float rd=length(frag*uCell-uRipple.xy)/uPx;float ring=exp(-pow((rd-age*560.)/30.,2.))*(1.-age/1.4);rain=max(rain*(1.-ring),ring*max(smoothstep(.95,1.3,d),1.-vis));}
    // Flammes (CO-100, forme finale) calculées une fois par cellule et rangées avec le chiffre : a = (chiffre + 10 × niveau) / 80.
    // CO-108 : trois designs d’élite (uAura) — 0 flammes, 1 orage (éclairs qui crépitent autour de l’amande),
    // 2 couronne (pointes qui tournent et respirent) ; même rangement, colorés en passe 2.
    float flv=0.;
    if(uFire>0.&&d<1.95){
      float lv=0.;
      vec2 ap=vec2(p.x/1.02,(p.y-.08)/.56);
      if(uAura<.5){
        vec2 q=vec2(p.x*2.6+sin(uTime*1.7+p.y*4.)*.18,p.y*1.8-uTime*1.9);
        float n=fbm(q*1.6)+.35*noise(q*5.+vec2(uTime));
        float shape=(1.-smoothstep(1.,1.9,d))*smoothstep(.9,1.05,d)*mix(.5,1.3,smoothstep(-.3,.5,p.y-.08));
        lv=(n-.42)*2.6*shape;
      }else if(uAura<1.5){
        float tick=floor(uTime*9.),a=atan(ap.y,ap.x)/6.2832*9.,idx=floor(a+.5);
        float jag=(noise(vec2(d*7.,idx*3.1+tick))-.5)*.9;
        float len=1.3+.55*hash(vec2(idx+7.,tick));
        float bolt=fall(.16,.04,abs(a-idx-jag*.5))*step(.4,hash(vec2(idx,tick)))*smoothstep(1.,1.06,d)*fall(len,len-.15,d);
        float arcR=exp(-pow((d-1.07)/.035,2.))*step(.55,noise(vec2(atan(ap.y,ap.x)*4.,uTime*14.)));
        lv=max(bolt*(.7+.3*fall(len,1.,d)),arcR*.8);
      }else{
        float a=atan(ap.y,ap.x)/6.2832*14.+uTime*.25,idx=floor(a),tri=1.-abs(fract(a)-.5)*2.;
        float len=.3+.35*(.5+.5*sin(uTime*2.3+idx*1.9))+.18*step(.5,mod(idx,2.));
        float edge=1.+len*pow(tri,2.2);
        lv=smoothstep(.98,1.04,d)*fall(edge,edge-.1,d)*(.5+.5*tri);
      }
      flv=floor(clamp(lv*uFire,0.,1.)*7.+.5);
    }
    gl_FragColor=vec4(e.x/1.2,e.y,rain,(digit+10.*flv+.5)/80.);
    return;
  }
  // Passe 2 : glyphes de la rampe (œil) ou chiffres (pluie), halo vert autour de l’œil.
  vec2 gpos=frag/uCell;
  // Onde de choc (CO-100) : un anneau qui s’élargit décale les caractères de 1–2 px, puis ils reviennent.
  if(uShock.z<1.2){vec2 dv=frag-uShock.xy;float dd=length(dv);float w=exp(-pow((dd-uShock.z*900.*uPx)/(28.*uPx),2.))*(1.-uShock.z/1.2);gpos+=dv/max(dd,1.)*w*2.*uPx/uCell;}
  // Glitch : des bandes de lignes se décalent horizontalement.
  if(uGlitch>0.){float band=step(.72,hash(vec2(floor(gpos.y/3.),floor(uTime*24.))));gpos.x+=band*(hash(vec2(floor(gpos.y),floor(uTime*31.)))-.5)*14.*uGlitch;}
  vec2 cell=floor(gpos);
  vec4 v=texture2D(uEye,(cell+.5)/uGrid);
  float lum=v.r*1.2;
  float idx=floor(clamp(lum,0.,.999)*uGlyphs);
  vec3 col=mix(G_DIM,G_MID,smoothstep(0.,.3,lum));
  col=mix(col,G,smoothstep(.3,.75,lum));
  col=mix(col,G_HI,v.g*smoothstep(.55,1.,lum)*.85);
  col*=.75+.35*lum;
  // Avertissement (CO-100) : quelques caractères de l’œil virent au rouge un instant.
  col=mix(col,vec3(1.),uFlash*smoothstep(.25,.7,lum));   // impact (CO-100) : l’œil flashe en blanc une image
  if(uRedSpots>0.&&lum>.12&&hash(cell+floor(uTime*18.))<.22*uRedSpots)col=vec3(1.,.231,.231)*(.6+.5*lum);
  bool isRain=v.b>.02&&v.b*.9>lum;
  if(isRain){
    idx=uGlyphs+mod(floor(v.a*80.),10.);
    col=mix(mix(G_DIM,G,v.b),G_HI,pow(v.b,8.))*.55*mix(1.,.6,uRed)*uLook.y;
  }else col*=uLook.z;   // CO-109 : luminosité de la pluie (y) et de l’œil (z), réglées dans le mode édition
  vec2 local=fract(gpos);
  float glyph=texture2D(uAtlas,vec2((idx+local.x)/uAtlasN,1.-local.y)).r;
  // Halo (équivalent d’un text-shadow 0 0 6px rgba(61,255,143,.45)) : moyenne de l’œil autour du point.
  vec2 o=6.*uPx/(uCell*uGrid),uv=gpos/uGrid;
  float h=texture2D(uEye,uv+vec2(o.x,0.)).r+texture2D(uEye,uv-vec2(o.x,0.)).r+texture2D(uEye,uv+vec2(0.,o.y)).r+texture2D(uEye,uv-vec2(0.,o.y)).r
    +texture2D(uEye,uv+o*.7).r+texture2D(uEye,uv-o*.7).r+texture2D(uEye,uv+vec2(o.x,-o.y)*.7).r+texture2D(uEye,uv-vec2(o.x,-o.y)*.7).r;
  vec3 outc=col*glyph+G*.45*uGlow*h*.15*uLook.x;   // x : halo de l’œil (mode édition)
  // Colère (CO-100) : toute la palette de l’œil et de la pluie passe à la teinte uRedC (rouge par défaut :
  // #7a1f1f → #ff3b3b → #ff8080) ; CO-106 : chaque œil généré a sa couleur.
  // CO-108 : œil bicolore — l’iris prend une seconde teinte (uRedC2), le reste garde la première.
  if(uRed>0.){
    vec2 pe=((cell+.5)*uCell-uCenter)/uScale;
    vec3 rc=mix(uRedC,uRedC2,uDuo*fall(1.05,.9,length(pe-uGaze*vec2(.42,.2))/.4));
    float l=dot(outc,vec3(.3,.59,.11))*1.25;vec3 r=mix(rc*.478,rc,smoothstep(0.,.5,l));r=mix(r,mix(rc,vec3(1.),.35),smoothstep(.6,1.,l));outc=mix(outc,r*min(1.,l*1.6),uRed);
  }
  // Œil enflammé (CO-100, forme finale) : l’iris vire aux braises (rouge → orange → jaune), et les langues de feu
  // calculées en passe 1 montent autour de l’amande en oscillant, avec les mêmes glyphes que l’œil.
  if(uFire>0.){
    float fl=floor(floor(v.a*80.)/10.)/7.;
    float l=dot(outc,vec3(.3,.59,.11));
    if(v.b<.02&&l>.02&&(uAura<.5||uRainbow>0.)){
      vec3 ember=mix(vec3(.55,.06,.02),vec3(1.,.36,.05),smoothstep(.05,.35,l));
      ember=mix(ember,vec3(1.,.84,.3),smoothstep(.4,.85,l));
      if(uAuraT>.5){ember=mix(uAuraC*.3,uAuraC,smoothstep(.05,.4,l));ember=mix(ember,mix(uAuraC,vec3(1.),.6),smoothstep(.45,.9,l));}
      // Forme ultime (CO-105) : l’iris passe par toutes les couleurs, en anneaux qui tournent.
      if(uRainbow>0.)ember=mix(ember,mix(hue(fract(l*1.4+cell.y*.035-uTime*.35)),vec3(1.),smoothstep(.7,1.,l)*.35)*1.1,uRainbow);
      outc=mix(outc,ember*min(1.,l*2.3),uFire*.8);
    }
    // Orage : l’iris crépite (cases qui flashent en blanc).
    if(uAura>.5&&uAura<1.5&&v.b<.02&&l>.05&&hash(cell+floor(uTime*20.))<.05*uFire)outc=mix(outc,vec3(1.),.7);
    if(fl>.08){
      vec3 fc=mix(vec3(.6,.08,.02),vec3(1.,.42,.05),smoothstep(.1,.5,fl));
      fc=mix(fc,vec3(1.,.88,.38),smoothstep(.6,1.,fl));
      // Design décliné dans la couleur de l’œil : sombre à la base, presque blanc aux pointes.
      if(uAuraT>.5){fc=mix(uAuraC*.3,uAuraC,smoothstep(.1,.5,fl));fc=mix(fc,mix(uAuraC,vec3(1.),.55),smoothstep(.6,1.,fl));}
      if(uAura>.5&&uAura<1.5)fc=mix(fc,vec3(1.),.45*step(.7,fl));   // éclairs : cœur blanc
      // Flammes multicolores : la teinte monte avec la flamme et défile, pointes presque blanches.
      if(uRainbow>0.)fc=mix(fc,mix(hue(fract(cell.x*.021-cell.y*.045+fl*.35+uTime*.6)),vec3(1.),smoothstep(.75,1.,fl)*.4),uRainbow);
      float gl=texture2D(uAtlas,vec2((floor(clamp(fl,0.,.999)*uGlyphs)+local.x)/uAtlasN,1.-local.y)).r;
      outc=max(outc,fc*gl*(.65+.6*fl));
    }
  }
  // Pluie de la forme ultime : chaque colonne a sa teinte, qui glisse lentement.
  if(uRainbow>0.&&isRain){float l=dot(outc,vec3(.3,.59,.11));outc=mix(outc,hue(fract(cell.x*.037+uTime*.08))*min(1.,l*2.6),uRainbow*.85);}
  gl_FragColor=vec4(outc,1.);
}`;

const Base = globalThis.HTMLElement || class {};

export class VoiceEye extends Base {
  constructor() {
    super();
    const now = globalThis.performance?.now() ?? 0;
    this.gaze = createGaze({ now });
    this._snap = this.gaze.update(now);
    this._target = null; this._view = null; this._think = 0; this._dim = 0; this._last = 0; this._frame = 0;
    this._ctl = null; this.look = null; this._tease = { level: 0, at: -1e9 }; this._rainT = 0;
    this._reveal = 0; this._woke = false; this._vanish = false; this._ripple = [0, 0, 99]; this._rippleAt = -1e9; this._pokes = []; this.pokes = 0;
  }

  // ——— API de l’agent vocal ———
  setState(state) {
    // Pendant le jeu caché (CO-100), l’œil reste éveillé : l’état de l’agent est gardé pour la fin de la partie.
    if (this._ctl) { this._agentState = state; return; }
    this.gaze.setState(state);
    if (this.isConnected) this.dataset.state = state;
  }
  setAmplitude(value) { this.gaze.setAmplitude(value); }
  wake() { this.gaze.wake(); }
  glance(x, y) { this.gaze.glance(x, y); }
  setFrame(rect) {
    this._framed = true; this._target = fitEye(rect);
    // Tant que l’œil est caché dans le mur, le recadrage est immédiat (pas de zoom parasite à l’ouverture).
    if (!this._view || this._reveal === 0) this._view = { ...this._target };
    return { ...this._target };
  }
  // Fermeture de la vue : l’œil se referme dans le mur, puis la promesse se résout.
  vanish(ms = 480) { this._vanish = true; return new Promise(resolve => setTimeout(resolve, this._gl ? ms : 0)); }
  // L’œil est-il caché dans le mur (connexion, veille, fin de session) ?
  get buried() { return this._vanish || ['connecting', 'idle', 'ended'].includes(this._snap.mode); }

  // ——— Easter egg (CO-100) ———
  // Pilotage par le jeu : { cx, cy, scale, pupil?, open?, openMul?, slit?, glitch?, rain?, rainA?, drop?, red?, fade?, smile?, gaze?,
  // tint? (0..1 palette rouge), irr? (veines), spin?, flash? (0..1 blanc), fire? (0..1+ flammes), shockX/shockY/shockAt (onde de choc, performance.now),
  // rainbow? (0..1 flammes, iris et pluie multicolores), reveal? (0..1 déchirure du mur rejouée par le jeu),
  // CO-108 : aura? (0 flammes, 1 orage, 2 couronne), auraColor? ([r,g,b] du design, sinon braises),
  // tintColor2? + duo? (0..1 : l’iris prend une seconde teinte) }
  // (px CSS ; les champs absents gardent le comportement normal). control(null) rend l’œil à l’agent.
  // Place normale de l’œil (px CSS), pour que le jeu l’en fasse partir et l’y ramène.
  // Dernière image dessinée : { cx, cy, scale, gaze, pupil, open, closure } (px CSS).
  get drawn() { return this._drawn || null; }
  get home() { return this._target ? { ...this._target } : null; }
  control(ctl) {
    if (ctl && !this._ctl) { this._agentState = this.gaze.state; this.gaze.setState('listening'); this.gaze.activity(); }
    const restore = !ctl && this._ctl;
    this._ctl = ctl || null;
    if (!ctl) this.look = null;
    if (restore) { this.gaze.track(null); this.setState(this._agentState || 'listening'); }
    return this._ctl;
  }
  // Position de la pupille à l’écran (px CSS) telle qu’elle est dessinée.
  pupilDisc() {
    const v = this._drawn; if (!v) return null;
    return { x: v.cx + v.gaze[0] * 0.42 * v.scale, y: v.cy - v.gaze[1] * 0.2 * v.scale, r: (0.24 + 0.44 * v.pupil) * 0.4 * v.scale, open: v.open };
  }
  // Le point (px CSS) est-il sur la pupille visible ? (marge de 25 % pour le doigt)
  pupilHit(x, y, slack = 1.25) {
    const d = this.pupilDisc();
    // La paupière n’entre pas en compte : le clignement réflexe ou le tressaut ne doivent pas faire rater le clic suivant.
    return !!d && this._reveal > 0.9 && Math.hypot(x - d.x, y - d.y) <= Math.max(10, d.r * slack);
  }
  // Agacement progressif (clics sur la pupille) : 4–6 plissement et tremblement, 7–9 tressaut et éclats rouges.
  tease(level) { this._tease = { level, at: globalThis.performance?.now() ?? 0 }; if (level >= 7) this.gaze.glitch(); }

  // Clic : sur l’œil → sursaut (3 clics rapprochés → il s’agace) ; sur le mur → onde, et l’œil regarde là.
  _poke(event) {
    const v = this._view; if (!v) return;
    const now = performance.now(), p = [(event.clientX - v.cx) / v.scale, (v.cy - event.clientY) / v.scale];
    const toward = [Math.max(-1, Math.min(1, p[0] / 1.1)), Math.max(-1, Math.min(1, (p[1] - 0.05) / 0.7))];
    const onEye = this._reveal > 0.9 && Math.hypot(p[0] / 1.02, (p[1] - 0.08) / 0.56) < 1;
    const ask = new CustomEvent('eye-pointer', { bubbles: true, cancelable: true, detail: { pupil: this.pupilHit(event.clientX, event.clientY), eye: onEye } });
    if (this._ctl || !this.dispatchEvent(ask)) return;
    if (onEye) {
      this.pokes++;
      this._pokes = this._pokes.filter(t => now - t < 2500).concat(now);
      if (this._pokes.length >= 3) { this._pokes = []; this.gaze.irritate(); this.dispatchEvent(new CustomEvent('eye-irritated', { bubbles: true })); }
      else this.gaze.startle(toward[0] * 0.4, toward[1] * 0.4);
      return;
    }
    const d = this._dpr || 1;
    this._ripple = [event.clientX * d, this.canvas.height - event.clientY * d]; this._rippleAt = now;
    if (this._reveal > 0.5) this.gaze.look(toward[0] * 0.75, toward[1] * 0.75, 1400);
    else this.gaze.activity();   // frapper au mur réveille l’œil endormi
  }

  metrics() {
    const s = this._snap, v = this._view || { scale: 0 };
    return { ...s, gazePx: [s.x * 0.42 * v.scale, s.y * 0.2 * v.scale], pupilPx: (0.24 + 0.44 * s.pupil) * 0.4 * v.scale, lidPct: Math.min(1, s.open), reveal: this._reveal, pokes: this.pokes };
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
    this._onPoke = event => { if (event.button === 0 || event.pointerType !== 'mouse') this._poke(event); };
    this.addEventListener('pointerdown', this._onPoke);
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
    this.removeEventListener('pointerdown', this._onPoke);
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
      for (const name of ['uRes', 'uCell', 'uGrid', 'uTime', 'uPass', 'uCenter', 'uScale', 'uPx', 'uGaze', 'uPupil', 'uOpen', 'uThink', 'uGlow', 'uDim', 'uRain', 'uGlyphs', 'uAtlasN', 'uAtlas', 'uEye', 'uReveal', 'uTear', 'uGlitch', 'uIrr', 'uSlit', 'uRipple', 'uRainT', 'uRainA', 'uDrop', 'uRedSpots', 'uFade', 'uSmile', 'uRed', 'uRedC', 'uFlash', 'uShock', 'uFire', 'uRainbow', 'uAura', 'uAuraC', 'uAuraT', 'uRedC2', 'uDuo', 'uLook']) this._u[name] = gl.getUniformLocation(prog, name);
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
    // Sans cadre fourni par la vue, l’œil occupe tout l’élément.
    if (!this._framed) { this.setFrame({ x: 0, y: 0, w: this.clientWidth, h: this.clientHeight }); this._framed = false; }
  }

  _tick(now) {
    if (now - this._last < 1000 / (this._ctl ? 60 : FPS) - 2) return;   // 30 images/s au plus (60 pendant le jeu caché)
    this.frames = (this.frames || 0) + 1;
    const dt = Math.min(0.1, this._last ? (now - this._last) / 1000 : 0.033); this._last = now;
    if (this._ctl) this.gaze.activity();   // jamais de veille pendant le jeu
    const s = this._snap = this.gaze.update(now);
    const k = 1 - Math.exp(-6 * dt);
    if (this._target) for (const key of ['cx', 'cy', 'scale']) this._view[key] += (this._target[key] - this._view[key]) * k;
    this._think += ((s.mode === 'thinking' ? 1 : 0) - this._think) * (1 - Math.exp(-3 * dt));
    // Sortie du mur (≈1,6 s) ou retour dedans (≈1,1 s ; 0,45 s à la fermeture). Réveil quand l’amande s’ouvre.
    const ctl = this._ctl, hide = !ctl && this.buried, before = this._reveal;
    this._reveal = Math.max(0, Math.min(1, this._reveal + (hide ? -dt / (this._vanish ? 0.45 : 1.1) : dt / 1.6)));
    if (!hide && before < 0.72 && this._reveal >= 0.72) this.gaze.wake();
    // Le jeu peut redéchirer le mur (CO-105 : ctl.reveal de 0 à 1), sans toucher à l’état de l’œil hors jeu.
    const reveal = ctl?.reveal != null ? Math.max(0, Math.min(1, ctl.reveal)) : this._reveal;
    const tearing = reveal > 0 && reveal < 1 ? Math.sin(Math.PI * reveal) : 0;
    this._dim += ((s.mode === 'ended' ? 0.6 : s.mode === 'connecting' ? 0.3 : 0) - this._dim) * (1 - Math.exp(-3 * dt));

    // Valeurs dessinées : regard, agacement progressif, puis pilotage par le jeu.
    let gx = s.x, gy = s.y, pupil = s.pupil, open = s.open, slit = s.slit, glitch = Math.max(s.glitch, tearing * 0.55, s.irritation * 0.35), red = 0;
    const tease = this._tease, tAge = now - tease.at;
    if (tease.level >= 4 && tAge < 1600) {
      const k = 1 - tAge / 1600, jit = (tease.level >= 7 ? 0.05 : 0.025) * k;
      open *= 1 - (tease.level >= 7 ? 0.25 : 0.14) * k; gx += (Math.random() - 0.5) * jit; gy += (Math.random() - 0.5) * jit;
      if (tease.level >= 7) { if (tAge < 260) open *= 0.55 + 0.45 * Math.abs(Math.sin(tAge / 30)); if (tAge < 220) red = 1; }
    }
    const L = ctl && this.look;   // CO-109 : réglages du mode édition (jeu seulement)
    this._rainT += dt * (ctl?.rain ?? 1) * (L ? L.rainSpeed : 1);
    if (ctl) {
      if (ctl.gaze) [gx, gy] = ctl.gaze;
      if (ctl.pupil != null) pupil = ctl.pupil;
      open = ctl.open != null ? ctl.open : open * (ctl.openMul ?? 1);
      if (ctl.slit != null) slit = ctl.slit;
      if (ctl.glitch != null) glitch = Math.max(glitch, ctl.glitch);
      red = Math.max(red, ctl.red || 0);
      if (L) glitch = Math.max(glitch, L.glitch + (L.burst || 0));
    }
    const v = ctl ? { cx: ctl.cx, cy: ctl.cy, scale: ctl.scale } : this._view;
    if (v) this._drawn = { ...v, gaze: [gx, gy], pupil, open, closure: s.closure || 0 };
    const gl = this._gl; if (!gl || !v) return;
    const u = this._u, d = this._dpr || 1, W = this.canvas.width, H = this.canvas.height;
    const cw = Math.round(CELL.w * d), ch = Math.round(CELL.h * d), cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform2f(u.uCell, cw, ch);
    gl.uniform2f(u.uGrid, cols, rows);
    gl.uniform1f(u.uTime, (now / 1000) % 600);
    const jolt = tearing * 3 * d;   // le mur tremble pendant la déchirure
    gl.uniform2f(u.uCenter, v.cx * d + (Math.random() - 0.5) * jolt, H - v.cy * d + (Math.random() - 0.5) * jolt);
    gl.uniform1f(u.uScale, v.scale * d);
    gl.uniform1f(u.uPx, d);
    gl.uniform2f(u.uGaze, gx, gy);
    gl.uniform1f(u.uPupil, pupil);
    gl.uniform1f(u.uOpen, open);
    gl.uniform1f(u.uThink, ctl?.spin ?? this._think);   // spin : l’iris tourne (attaque en spirale)
    gl.uniform1f(u.uGlow, s.glow);
    gl.uniform1f(u.uDim, this._dim);
    gl.uniform1f(u.uRain, this._reduced ? 0.25 : 1);
    gl.uniform1f(u.uReveal, reveal);
    gl.uniform1f(u.uTear, tearing);
    gl.uniform1f(u.uGlitch, this._reduced ? 0 : glitch);
    gl.uniform1f(u.uIrr, Math.max(s.irritation, ctl?.irr || 0));
    gl.uniform1f(u.uSlit, slit);
    gl.uniform1f(u.uRainT, this._rainT % 600);
    gl.uniform1f(u.uRainA, ctl?.rainA ?? 1);
    gl.uniform1f(u.uDrop, ctl?.drop ?? 0);
    gl.uniform1f(u.uRedSpots, red);
    gl.uniform1f(u.uFade, ctl?.fade ?? 1);
    gl.uniform1f(u.uSmile, ctl?.smile ?? 0);
    gl.uniform1f(u.uRed, ctl?.tint || 0);
    const rc = ctl?.tintColor || RED; gl.uniform3f(u.uRedC, rc[0], rc[1], rc[2]);
    gl.uniform1f(u.uFlash, ctl?.flash || 0);
    gl.uniform1f(u.uFire, ctl?.fire || 0);
    gl.uniform1f(u.uRainbow, ctl?.rainbow || 0);
    // CO-108 : design d’élite (0 flammes, 1 orage, 2 couronne), sa couleur (sinon braises), iris d’une seconde teinte.
    const ac = ctl?.auraColor; gl.uniform1f(u.uAura, ctl?.aura || 0); gl.uniform1f(u.uAuraT, ac ? 1 : 0); gl.uniform3f(u.uAuraC, ac ? ac[0] : 1, ac ? ac[1] : 0.4, ac ? ac[2] : 0.1);
    const rc2 = ctl?.tintColor2 || rc; gl.uniform3f(u.uRedC2, rc2[0], rc2[1], rc2[2]); gl.uniform1f(u.uDuo, ctl?.duo || 0);
    gl.uniform3f(u.uLook, L ? L.halo : 1, L ? L.rainLum : 1, L ? L.eyeLum : 1);
    gl.uniform3f(u.uShock, (ctl?.shockX || 0) * d, H - (ctl?.shockY || 0) * d, ctl?.shockAt != null ? (now - ctl.shockAt) / 1000 : 99);
    gl.uniform3f(u.uRipple, this._ripple[0], this._ripple[1], (now - this._rippleAt) / 1000);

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
