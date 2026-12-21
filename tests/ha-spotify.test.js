const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const clean=file=>fs.readFileSync('public/'+file,'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export \{[^\n]+\};?\r?\n/gm,'').replace(/\bexport /g,'');
function setup(){
 const HD={},c={HD,window:{HD},feedmeComponent:()=>{throw Error('FeedMe must not be used for HA Spotify');},read:()=>null,esc:String,num:String,icon:()=>'',safeUrl:s=>s,spark:()=>''};vm.createContext(c);
 for(const file of ['vendor/home-icons.js','vendor/home-model.js','vendor/home-modules.js','rooms.js','native-renderers.js'])vm.runInContext(clean(file),c);
 const spotify={entity_id:'media_player.music_account',state:'playing',attributes:{friendly_name:'Spotify Guillaume',media_title:'Titre depuis HA',media_artist:'Artiste HA',source:'PC',source_list:['PC','Echo Dot'],volume_level:.4,shuffle:false,repeat:'off'}};
 const tv={entity_id:'media_player.tv',state:'playing',attributes:{friendly_name:'TV'}};
 const sources={status:{ha:'connected',feedme:'connected'},ha:{baseUrl:'http://ha'},revision:1,data:{states:[tv,spotify]},registries:{areas:[],devices:[],entities:[{entity_id:spotify.entity_id,platform:'spotify'}]}};
 return {c,sources,spotify,tv,widget:{id:'music',type:'spotify',width:2,height:3}};
}
test('Spotify uses the HA integration and its source list even when FeedMe is connected and another player comes first',()=>{
 const {c,sources,spotify,widget}=setup();const picked=c.spotifyStatesForWidget(sources,widget,null);assert.equal(picked[0].entity_id,spotify.entity_id);
 const html=c.nativeContent({widget,sources,home:true},()=>{throw Error('fallback');});
 assert.match(html,/Titre depuis HA/);assert.match(html,/data-act="media-source"/);assert.match(html,/>Echo Dot<\/option>/);assert.match(html,/data-act="media-vol"/);assert.doesNotMatch(html,/data-native-feedme|Reconnecter/);
 widget.entities=['media_player.tv'];assert.equal(c.spotifyStatesForWidget(sources,widget,null)[0].entity_id,'media_player.tv');
 widget.entities=[];assert.equal(c.spotifyStatesForWidget(sources,widget,null).length,0);
});
test('Spotify playback, source, volume, shuffle and repeat commands target the same HA account that is rendered',async()=>{
 const {c,sources,spotify,widget}=setup(),calls=[],secret=[];sources.action=async(...args)=>calls.push(args);
 Object.assign(c,{editing:false,sources,currentRoom:()=>null,findWidget:()=>widget,advancedHA:async()=>false,toast:()=>{throw Error('unhandled control');},detailId:null,secretBlindTest:el=>secret.push(el.dataset.arg)});
 const app=fs.readFileSync('public/app.js','utf8'),start=app.indexOf('async function originalControl(element)');vm.runInContext(app.slice(start,app.indexOf('\ndocument.addEventListener',start)),c);
 for(const [act,arg,value] of [['media-source',null,'Echo Dot'],['media-vol',null,'65'],['media-cmd','play_pause'],['media-cmd','next'],['media-cmd','prev'],['media-cmd','shuffle'],['media-cmd','repeat']])await c.originalControl({dataset:{act,arg},value,closest:()=>({dataset:{widget:'music'}})});
 assert.equal(calls.length,7);assert.ok(calls.every(call=>call[0]==='media_player'&&call[2]===spotify.entity_id));
 assert.deepEqual(Array.from(calls,call=>call[1]),['select_source','volume_set','media_play_pause','media_next_track','media_previous_track','shuffle_set','repeat_set']);
 assert.deepEqual(secret,['shuffle'],'le bouton aléatoire alimente le blind test secret');assert.equal(calls[0][3].source,'Echo Dot');assert.equal(calls[1][3].volume_level,.65);assert.equal(calls[5][3].shuffle,true);assert.equal(calls[6][3].repeat,'all');
});
test('Spotify mini player keeps volume, like and seek at every size, like the Spotify mini player',()=>{
 const {c,sources,spotify,widget}=setup(),asked=[];
 Object.assign(spotify.attributes,{media_content_id:'spotify:track:6rqhFgbbKwnb9MLmUQDhG6',media_duration:197,media_position:160,supported_features:0});
 sources.api=async route=>{asked.push(route);return {saved:{'6rqhFgbbKwnb9MLmUQDhG6':true}};};sources.emit=()=>{};
 for(const [width,height] of [[1,2],[2,2],[3,2]]){
  Object.assign(widget,{width,height});const html=c.nativeContent({widget,sources,home:true},()=>{throw Error('fallback');});
  assert.match(html,/max="197"[^>]*data-act="media-seek"/,`seek ${width}×${height}`);assert.match(html,/data-act="media-vol"/,`volume ${width}×${height}`);
  assert.match(html,/data-act="media-mute"/);assert.match(html,/data-act="media-like" data-arg="6rqhFgbbKwnb9MLmUQDhG6"/,`like ${width}×${height}`);
 }
 assert.equal(asked.length,1);assert.match(asked[0],/^spotify\/saved\?ids=6rqhFgbbKwnb9MLmUQDhG6$/);
 sources.spotifySaved={'6rqhFgbbKwnb9MLmUQDhG6':true};
 assert.match(c.nativeContent({widget,sources,home:true}),/media-like is-on[^>]*aria-pressed="true"/);
 delete spotify.attributes.media_content_id;assert.doesNotMatch(c.nativeContent({widget,sources,home:true}),/media-like/);
});
test('Seek, mute and like reach HA and the Cockpit Spotify account',async()=>{
 const {c,sources,spotify,widget}=setup(),calls=[],posts=[];sources.action=async(...args)=>calls.push(args);sources.emit=()=>{};
 sources.api=async(route,opts)=>{posts.push([route,JSON.parse(opts.body)]);return {ok:true};};
 Object.assign(c,{editing:false,sources,currentRoom:()=>null,findWidget:()=>widget,advancedHA:async()=>false,toast:()=>{},detailId:null,secretBlindTest:()=>{},document:{addEventListener(){}},setInterval(){}});
 const app=fs.readFileSync('public/app.js','utf8'),start=app.indexOf('async function originalControl(element)');vm.runInContext(app.slice(start,app.indexOf("\ndocument.addEventListener('click'",start)),c);
 const el=(act,arg,value)=>({dataset:{act,arg},value,closest:()=>({dataset:{widget:'music'}})});
 await c.originalControl(el('media-seek',null,'42'));
 await c.originalControl(el('media-mute'));spotify.attributes.volume_level=0;await c.originalControl(el('media-mute'));
 await c.originalControl(el('media-like','6rqhFgbbKwnb9MLmUQDhG6'));
 assert.deepEqual(JSON.parse(JSON.stringify(calls.map(x=>[x[1],x[3]]))),[['media_seek',{seek_position:42}],['volume_set',{volume_level:0}],['volume_set',{volume_level:.4}]]);
 assert.deepEqual(posts,[['spotify/saved',{id:'6rqhFgbbKwnb9MLmUQDhG6',saved:true}]]);assert.equal(sources.spotifySaved['6rqhFgbbKwnb9MLmUQDhG6'],true);
});
test('CO-140 : un petit lecteur garde toutes ses commandes (aléatoire, précédent, lecture, suivant, répéter, volume, appareil, playlists)',()=>{
 const {c,sources,widget}=setup();
 sources.data.states[1].attributes.media_content_id='spotify:track:0123456789abcdefghijkl';
 for(const [width,height] of [[1,1],[2,1],[3,1],[4,1],[2,2],[3,2],[1,2]]){
  const html=c.nativeContent({widget:{...widget,width,height},sources,home:true},()=>{throw Error('fallback');});
  for(const arg of ['shuffle','prev','play_pause','next','repeat'])assert.match(html,new RegExp(`data-arg="${arg}"`),`${width}×${height} : ${arg}`);
  for(const act of ['media-vol','media-source','media-browse','media-like'])assert.match(html,new RegExp(`data-act="${act}"`),`${width}×${height} : ${act}`);
  if(height===1 || (width===2 && height===2))assert.match(html,/ml-deck/,`${width}×${height} : disposition compacte`);
 }
});
