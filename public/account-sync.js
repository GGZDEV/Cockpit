import { read, write } from './core.js';

// CO-138 : chaque jeu de données synchronisé (layouts, notes, todos, préférences…) porte son propre horodatage.
// En cas de conflit entre deux ordinateurs, la version la plus récente de chaque jeu l'emporte, sans écraser les autres.
const SECTION_OF={themeVersion:'theme'};
const META_KEYS=new Set(['version','updated','stamps']);
export const syncSection=key=>SECTION_OF[key] || key;
function sections(data) {
  const out={};
  for (const [key,value] of Object.entries(data || {})) if (!META_KEYS.has(key) && value !== undefined) (out[syncSection(key)] ||= {})[key]=value;
  return out;
}
export function syncHash(value) {
  const text=JSON.stringify(value) ?? '';
  let h=5381; for (let i=0;i<text.length;i++) h=(h*33 ^ text.charCodeAt(i))>>>0;
  return h.toString(36)+':'+text.length;
}
// Fusion section par section : la version distante n'est prise que si son horodatage est strictement plus récent.
// Un ancien enregistrement sans « stamps » date toutes ses sections de son « updated ».
export function mergeSync(local, localStamps, remote) {
  const mine=sections(local), theirs=remote?.version === 1 ? sections(remote) : {}, stamps={...localStamps}, data={}, taken=[];
  let localAhead=false;
  for (const name of new Set([...Object.keys(mine),...Object.keys(theirs)])) {
    const ours=Number(localStamps?.[name]) || 0, remoteStamp=name in theirs ? Number(remote.stamps?.[name] ?? remote.updated) || 0 : 0;
    if (name in theirs && (!(name in mine) || remoteStamp > ours)) { Object.assign(data,theirs[name]); stamps[name]=remoteStamp; taken.push(name); }
    else { Object.assign(data,mine[name]); if (ours > remoteStamp || !(name in theirs) && ours > 0) localAhead=true; }
  }
  return {data,stamps,taken,localAhead};
}
const newest=stamps=>Math.max(0,...Object.values(stamps).map(Number).filter(Number.isFinite));

// Separate HA user-data key: never writes maison_dashboard or its original notes.
export function accountSync(sources, snapshot, apply, report) {
  const key='metaboard_dashboard_v1';
  let connection, timer=null, queued=false, pulling=false, pushing=false;
  const scope=()=>encodeURIComponent(sources.ha?.baseUrl || read('mb.ha.url',''));
  const stampKey=()=> 'mb.sync.updated:'+scope(); // dernière modification locale
  const stateKey=()=> 'mb.sync.sections:'+scope(); // { stamps, hashes } par jeu de données
  function hashes(data) { const out={}; for (const [name,value] of Object.entries(sections(data))) out[name]=syncHash(value); return out; }
  // Date chaque jeu de données modifié localement depuis la dernière synchronisation.
  function mark() {
    const state=read(stateKey(),null), current=hashes(snapshot()), edited=read(stampKey(),0);
    if (!state?.hashes) { const stamps={}; for (const name of Object.keys(current)) stamps[name]=edited; write(stateKey(),{stamps,hashes:current}); return stamps; }
    const stamps={...state.stamps};
    for (const [name,hash] of Object.entries(current)) if (state.hashes[name] !== hash) stamps[name]=Math.max(edited,(Number(stamps[name]) || 0)+1);
    write(stateKey(),{stamps,hashes:current});
    return stamps;
  }
  function adopt(result) {
    pulling=true;
    try { apply(result.data); } finally { pulling=false; }
    const state=read(stateKey(),{stamps:{},hashes:{}}), current=hashes(snapshot());
    for (const name of result.taken) { state.stamps[name]=result.stamps[name]; state.hashes[name]=current[name]; }
    write(stateKey(),state);
    write(stampKey(),Math.max(read(stampKey(),0),...result.taken.map(name=>result.stamps[name])));
  }
  const busy=()=>!!document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  function schedule(delay) { queued=true; clearTimeout(timer); timer=setTimeout(()=>{ timer=null; return push(); },delay); }
  // CO-139 : une modification en attente (hors ligne, erreur réseau) est renvoyée d'elle-même dès que possible.
  const retry=()=>{ if (queued && timer === null && !pushing && !pulling) schedule(50); };
  async function push() {
    if (pulling || pushing || !sources.ha || sources.status.ha !== 'connected') return; // un envoi en cours se relance s'il y a du nouveau
    const conn=sources.ha, revision=read(stampKey(),0);
    pushing=true;
    try {
      sources.syncStatus='saving';
      const stamps=mark(), remote=await conn.getUserData(key);
      if (sources.ha !== conn) return;
      // Relire juste avant d'écrire : un autre ordinateur a pu enregistrer entre-temps, ses jeux plus récents sont conservés.
      const result=mergeSync(snapshot(),stamps,remote);
      await conn.setUserData(key,{version:1,updated:newest(result.stamps),stamps:result.stamps,...result.data});
      if (sources.ha !== conn) return;
      sources.syncStatus='synced';
      if (read(stampKey(),0) <= revision) {
        queued=false;
        if (result.taken.length && !busy()) { adopt(result); sources.emit?.(); }
      } else schedule(50);
    } catch(e) { sources.syncStatus='error'; if (!e.lost) report('La sauvegarde locale est conservée. Synchronisation HA : '+e.message); }
    finally { pushing=false; }
  }
  function save() {
    if (pulling) return;
    write(stampKey(),Math.max(Date.now(),read(stampKey(),0)+1)); schedule(650);
  }
  sources.addEventListener('change',()=>{
    const conn=sources.ha;
    if (!conn || sources.status.ha !== 'connected' || !sources.registries) return;
    if (connection === conn) return retry(); // reconnexion de la même connexion : renvoyer ce qui attend
    connection=conn;
    const remote=sources.remoteMeta, result=mergeSync(snapshot(),mark(),remote);
    if (result.taken.length) adopt(result);
    if (!remote || result.localAhead || queued) schedule(50);
    else sources.syncStatus='synced';
  });
  setInterval(async()=>{
    const conn=sources.ha; if (!conn || sources.status.ha !== 'connected' || pulling) return;
    if (queued) return retry();
    if (busy()) return;
    try {
      const remote=await conn.getUserData(key); if (sources.ha !== conn || queued || pulling || busy()) return;
      const result=mergeSync(snapshot(),mark(),remote);
      if (result.taken.length) { adopt(result); sources.emit(); }
      if (result.localAhead) schedule(50);
    } catch {}
  },20000);
  window.addEventListener('pagehide',()=>{ if (queued) push(); });
  return save;
}
