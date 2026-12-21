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
