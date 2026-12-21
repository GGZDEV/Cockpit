const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(remote,{stored=new Map(),snapshot={notes:{one:'note'}}}={}) {
  const timers=new Map(),polls=[];let next=0,applied=null,resolveWrite;
  const sources=new EventTarget();Object.assign(sources,{ha:{baseUrl:'http://ha.test',setUserData:(key,value)=>{sources.sent.push({key,value});remote=JSON.parse(JSON.stringify(value));return new Promise(resolve=>{resolveWrite=resolve;});},getUserData:async()=>remote},status:{ha:'connected'},registries:{},remoteMeta:remote,sent:[]});sources.emit=()=>sources.dispatchEvent(new Event('change'));
  const c={read:(key,fallback)=>stored.has(key)?JSON.parse(stored.get(key)):fallback,write:(key,value)=>stored.set(key,JSON.stringify(value)),setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id),setInterval:fn=>polls.push(fn),window:{addEventListener(){}},document:{querySelector:()=>null,activeElement:null},Date:{now:()=>c.now},now:1000};
  vm.createContext(c);vm.runInContext(fs.readFileSync('public/account-sync.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,''),c);
  const save=c.accountSync(sources,()=>snapshot,value=>{applied=value;snapshot=JSON.parse(JSON.stringify(value));},message=>{throw Error(message);});
  return {c,sources,save,stored,timers,polls,applied:()=>applied,snapshot:()=>snapshot,remote:()=>remote,setRemote:v=>{remote=v;},setSnapshot:v=>snapshot=v,resolve:()=>resolveWrite(),
    run:()=>{const [id,fn]=timers.entries().next().value;timers.delete(id);return fn();},
    async flush(){while(this.timers.size){const p=this.run();await tick();this.resolve();await p;}}};
}
test('account sync reads MetaBoard data without overwriting the original HomeDashboard key',()=>{
  const remote={version:1,updated:123,layouts:{tablet:{}},notes:{one:'distante'}},x=setup(remote);x.sources.emit();
  assert.deepEqual(x.applied().layouts,remote.layouts);assert.equal(x.applied().notes.one,'distante');assert.equal(x.sources.sent.length,0);assert.equal(x.timers.size,0);
});
test('an edit made during an ongoing account write is queued again and is not lost',async()=>{
  const x=setup(null);x.sources.emit();const first=x.run();await tick();assert.equal(x.sources.sent[0].key,'metaboard_dashboard_v1');
  x.c.now=2000;x.setSnapshot({notes:{one:'edited'}});x.save();x.resolve();await first;
  assert.ok(x.timers.size);const second=x.run();await tick();assert.equal(x.sources.sent[1].value.notes.one,'edited');x.resolve();await second;
  assert.equal(x.sources.syncStatus,'synced');
});
test('every synchronised data set carries its own timestamp',async()=>{
  const x=setup(null,{snapshot:{notes:{a:'1'},todos:[],layouts:{},theme:'dark',themeVersion:2}});x.sources.emit();
  x.c.now=5000;x.setSnapshot({...x.snapshot(),todos:[{id:'t',title:'pain'}]});x.save();await x.flush();
  const sent=x.sources.sent.at(-1).value;
  assert.deepEqual(Object.keys(sent.stamps).sort(),['layouts','notes','theme','todos']);
  assert.equal(sent.stamps.todos,5000);assert.ok(sent.stamps.notes<5000);assert.equal(sent.updated,5000);
});
test('conflicts are resolved per data set in favour of the most recent version',()=>{
  const c={};vm.createContext(c);vm.runInContext(fs.readFileSync('public/account-sync.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,''),c);
  const local={notes:{a:'local'},todos:[{id:'1',title:'local'}],theme:'dark',themeVersion:2};
  const remote={version:1,updated:300,stamps:{notes:100,todos:300,theme:300},notes:{a:'remote'},todos:[{id:'1',title:'remote'}],theme:'light',themeVersion:2,dock:['home']};
  const r=c.mergeSync(local,{notes:200,todos:250,theme:300},remote);
  assert.equal(r.data.notes.a,'local');assert.equal(r.data.todos[0].title,'remote');assert.equal(r.data.theme,'dark');assert.deepEqual([...r.data.dock],['home']);
  assert.deepEqual([...r.taken].sort(),['dock','todos']);assert.equal(r.localAhead,true);assert.equal(r.stamps.todos,300);assert.equal(r.stamps.notes,200);
  const legacy=c.mergeSync(local,{notes:50,todos:500},{version:1,updated:100,notes:{a:'old'},todos:[]});
  assert.deepEqual([...legacy.taken],['notes']);assert.equal(legacy.data.todos[0].title,'local');
});
test('a push never overwrites a more recent data set written by another computer',async()=>{
  const x=setup(null,{snapshot:{notes:{a:'A'},todos:[]}});x.sources.emit();await x.flush();
  // Un autre ordinateur modifie la to-do plus tard ; celui-ci modifie ses notes.
  const other=x.remote();x.setRemote({...other,updated:9000,stamps:{...other.stamps,todos:9000},todos:[{id:'b',title:'autre PC'}]});
  x.c.now=8000;x.setSnapshot({...x.snapshot(),notes:{a:'A modifiée'}});x.save();await x.flush();
  const sent=x.sources.sent.at(-1).value;
  assert.equal(sent.notes.a,'A modifiée');assert.equal(sent.todos[0].title,'autre PC');assert.equal(sent.stamps.todos,9000);assert.equal(sent.stamps.notes,8000);
  assert.equal(x.snapshot().todos[0].title,'autre PC');assert.equal(x.snapshot().notes.a,'A modifiée');
});
test('switching computers: the newest data is pulled and older remote data does not erase local edits',async()=>{
  const stored=new Map(),x=setup(null,{stored,snapshot:{notes:{a:'v1'},todos:[]}});x.c.now=1000;x.sources.emit();await x.flush();
  // Plus tard, le second ordinateur a modifié les notes, puis on revient sur le premier qui a édité la to-do hors ligne avant.
  x.setRemote({...x.remote(),updated:7000,stamps:{...x.remote().stamps,notes:7000},notes:{a:'v2'}});
  x.c.now=6000;x.setSnapshot({...x.snapshot(),todos:[{id:'x',title:'hors ligne'}]});
  await x.polls[0]();await x.flush();
  assert.equal(x.snapshot().notes.a,'v2');assert.equal(x.snapshot().todos[0].title,'hors ligne');
  const sent=x.sources.sent.at(-1).value;assert.equal(sent.notes.a,'v2');assert.equal(sent.todos[0].title,'hors ligne');
});

// CO-139 : plusieurs ordinateurs réels (chacun son stockage local, son horloge, ses minuteurs) partagent le même compte HA.
// Aucun appel manuel : seuls la connexion, les éditions de l'utilisateur (save) et les minuteurs/sondages automatiques tournent.
const clone=v=>v == null ? v : JSON.parse(JSON.stringify(v));
const SOURCE=fs.readFileSync('public/account-sync.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
function account(initial=null) { return {value:clone(initial),writes:0,failures:0}; }
function computer(server,{now=1000,data={notes:{},todos:[],layouts:{},theme:'dark',themeVersion:2}}={}) {
  const stored=new Map(),timers=new Map(),polls=[];let next=0,state=clone(data),dialog=false;
  const sources=new EventTarget();
  Object.assign(sources,{status:{ha:'connected'},registries:{},remoteMeta:null,ha:{baseUrl:'http://ha.test',
    getUserData:async key=>{assert.equal(key,'metaboard_dashboard_v1');return clone(server.value);},
    setUserData:async(key,value)=>{assert.equal(key,'metaboard_dashboard_v1');if (server.failures>0) {server.failures--;throw Error('réseau coupé');}server.value=clone(value);server.writes++;}}});
  sources.emit=()=>sources.dispatchEvent(new Event('change'));
  const c={read:(key,fallback)=>stored.has(key)?JSON.parse(stored.get(key)):fallback,write:(key,value)=>stored.set(key,JSON.stringify(value)),
    setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id),setInterval:fn=>polls.push(fn),
    window:{addEventListener(){}},document:{querySelector:()=>dialog?{}:null,activeElement:null},Date:{now:()=>c.now},now};
  vm.createContext(c);vm.runInContext(SOURCE,c);
  const errors=[],save=c.accountSync(sources,()=>clone(state),value=>{state=clone(value);},message=>errors.push(message));
  return {c,sources,errors,
    get data(){return clone(state);},
    connect(){sources.remoteMeta=clone(server.value);sources.emit();},
    edit(at,fn){c.now=at;state=fn(clone(state));save();},
    dialog(open){dialog=open;},
    // Déclenche les minuteurs en attente sans les attendre : permet d'entrelacer deux ordinateurs.
    fire(){const runs=[];for (const [id,fn] of [...timers]) {timers.delete(id);runs.push(fn());}return Promise.all(runs);},
    async settle(){while (timers.size) await this.fire();},
    async poll(){await polls[0]();await this.settle();}};
}
// Laisse tourner les sondages automatiques jusqu'à ce que tous les ordinateurs et le compte soient identiques.
async function converge(...pcs) {
  for (let round=0;round<4;round++) for (const pc of pcs) await pc.poll();
}
const same=(server,...pcs)=>{const {version,updated,stamps,...shared}=server.value;for (const pc of pcs) assert.deepEqual(pc.data,shared);};

test('multi-computer: simultaneous edits of different data sets on two computers are all kept, without user action',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  a.edit(5000,d=>({...d,notes:{courses:'lait'}}));
  b.edit(5000,d=>({...d,todos:[{id:'t1',title:'pain'}]}));
  await Promise.all([a.fire(),b.fire()]); // les deux enregistrements partent en même temps
  await converge(a,b);
  assert.deepEqual(a.data.notes,{courses:'lait'});assert.deepEqual(a.data.todos,[{id:'t1',title:'pain'}]);
  same(server,a,b);
});

test('multi-computer: a lost write caused by a read/write race is restored automatically',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  a.edit(5000,d=>({...d,layouts:{tablet:{cols:4}}}));
  b.edit(5100,d=>({...d,theme:'light'}));
  // Les deux lisent le compte avant que l'un n'écrive : le second écrase alors l'écriture du premier.
  await Promise.all([a.fire(),b.fire()]);
  const lost=server.value.layouts?.tablet?.cols !== 4 || server.value.theme !== 'light';
  assert.ok(lost,'le scénario doit reproduire une écriture concurrente perdue');
  await converge(a,b);
  assert.deepEqual(server.value.layouts,{tablet:{cols:4}});assert.equal(server.value.theme,'light');
  same(server,a,b);
});

test('multi-computer: the same data set edited on two computers ends identical everywhere, newest wins, never mixed',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  a.edit(5000,d=>({...d,notes:{a:'A1',b:'A2'}}));
  b.edit(6000,d=>({...d,notes:{c:'B1'}}));
  await Promise.all([a.fire(),b.fire()]);
  await converge(a,b);
  assert.deepEqual(a.data.notes,{c:'B1'}); // la version la plus récente entière, pas un mélange des deux
  same(server,a,b);
  // Ordre inverse des écritures : même résultat.
  const s2=account(),c=computer(s2),d=computer(s2);c.connect();await c.settle();d.connect();await d.settle();
  c.edit(5000,x=>({...x,notes:{a:'A1',b:'A2'}}));d.edit(6000,x=>({...x,notes:{c:'B1'}}));
  await d.settle();await c.settle();await converge(d,c);
  assert.deepEqual(c.data.notes,{c:'B1'});same(s2,c,d);
});

test('multi-computer: staggered edits propagate to every computer through automatic polling',async()=>{
  const server=account(),a=computer(server),b=computer(server),c=computer(server);
  for (const pc of [a,b,c]) {pc.connect();await pc.settle();}
  a.edit(2000,d=>({...d,notes:{x:'1'}}));await a.settle();
  await b.poll();assert.deepEqual(b.data.notes,{x:'1'});
  b.edit(3000,d=>({...d,notes:{x:'2'},todos:[{id:'1',title:'B'}]}));await b.settle();
  c.edit(4000,d=>({...d,dock:['home']}));await c.settle();
  await converge(a,b,c);
  assert.deepEqual(a.data.notes,{x:'2'});assert.deepEqual(a.data.todos,[{id:'1',title:'B'}]);assert.deepEqual(a.data.dock,['home']);
  same(server,a,b,c);
});

test('multi-computer: a new computer adopts the account and its defaults never overwrite existing data',async()=>{
  const server=account(),a=computer(server);a.connect();await a.settle();
  a.edit(5000,d=>({...d,notes:{n:'précieuse'},todos:[{id:'1',title:'garder'}],theme:'light'}));await a.settle();
  const writes=server.writes,fresh=computer(server,{now:9000});
  fresh.connect();await fresh.settle();
  assert.deepEqual(fresh.data.notes,{n:'précieuse'});assert.equal(fresh.data.theme,'light');assert.deepEqual(fresh.data.todos,[{id:'1',title:'garder'}]);
  assert.equal(server.writes,writes,'aucune réécriture inutile du compte');
  same(server,a,fresh);
});

test('multi-computer: a computer whose clock is late still wins with an edit made after seeing the newer data',async()=>{
  const server=account(),a=computer(server,{now:50000}),b=computer(server,{now:1000});
  a.connect();await a.settle();b.connect();await b.settle();
  a.edit(50000,d=>({...d,notes:{v:'A'}}));await a.settle();
  await b.poll();assert.deepEqual(b.data.notes,{v:'A'});
  b.edit(1200,d=>({...d,notes:{v:'B après A'}}));await b.settle(); // horloge de B en retard sur A
  await converge(a,b);
  assert.deepEqual(a.data.notes,{v:'B après A'});same(server,a,b);
});

test('multi-computer: remote data is applied once the open dialog closes, without losing the local edit',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  b.edit(3000,d=>({...d,todos:[{id:'1',title:'de B'}]}));await b.settle();
  a.dialog(true);a.edit(4000,d=>({...d,notes:{m:'dans le dialogue'}}));await a.settle();await a.poll();
  assert.deepEqual(a.data.todos,[]); // rien n'est remplacé sous les yeux de l'utilisateur
  assert.deepEqual(server.value.todos,[{id:'1',title:'de B'}]);assert.deepEqual(server.value.notes,{m:'dans le dialogue'});
  a.dialog(false);await converge(a,b);
  assert.deepEqual(a.data.todos,[{id:'1',title:'de B'}]);assert.deepEqual(a.data.notes,{m:'dans le dialogue'});
  same(server,a,b);
});

test('multi-computer: an offline computer coming back keeps its own edits and older ones never beat newer ones',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  b.sources.status.ha='offline';
  b.edit(3000,d=>({...d,notes:{n:'B ancien'},layouts:{phone:{}}})); // hors ligne : rien n'est envoyé
  await b.settle();
  a.edit(4000,d=>({...d,notes:{n:'A récent'}}));await a.settle();
  b.sources.status.ha='connected';await converge(b,a);
  assert.deepEqual(b.data.notes,{n:'A récent'});assert.deepEqual(b.data.layouts,{phone:{}});
  same(server,a,b);
});

test('multi-computer: an edit whose upload failed is sent again automatically and still merges with the other computer',async()=>{
  const server=account(),a=computer(server),b=computer(server);
  a.connect();await a.settle();b.connect();await b.settle();
  server.failures=1;a.edit(5000,d=>({...d,todos:[{id:'1',title:'de A'}]}));await a.settle();
  assert.equal(a.sources.syncStatus,'error');assert.equal(a.errors.length,1);assert.deepEqual(server.value.todos,[]);
  b.edit(6000,d=>({...d,notes:{n:'de B'}}));await b.settle();
  await converge(a,b); // aucune action : le sondage suivant renvoie l'édition de A
  assert.equal(a.sources.syncStatus,'synced');
  assert.deepEqual(server.value.todos,[{id:'1',title:'de A'}]);assert.deepEqual(server.value.notes,{n:'de B'});
  same(server,a,b);
});
