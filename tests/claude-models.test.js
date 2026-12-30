const {test}=require('node:test'),assert=require('node:assert/strict');
const {normalize,createCatalog}=require('../claude-models.cjs');
const {setup}=require('./helpers/direct-setup.js');
test('model metadata keeps only Opus 5.6, Fable 5.2 and Sonnet 5.6, deduplicates aliases and rejects invalid values',()=>{
 assert.deepEqual(normalize([{value:'default',resolvedModel:'claude-opus-5-6'},{value:'opus',resolvedModel:'claude-opus-5-6',displayName:'Opus'},{value:'fable',resolvedModel:'claude-fable-5-2'},{value:'haiku',resolvedModel:'claude-haiku-5-5'},{value:'claude-opus-5-5'},{value:'sonnet',resolvedModel:'claude-sonnet-5-6'},{value:'--bad'}]),[{id:'claude-opus-5-6',name:'Opus 5.6',description:''},{id:'claude-fable-5-2',name:'Fable 5.2',description:''},{id:'claude-sonnet-5-6',name:'Sonnet 5.6',description:''}]);
});
test('native catalogue discovery costs no model turn and leaves the selected model intact',async t=>{
 const s=await setup(t),p=await s.project('alpha',{direct:{model:'claude-opus-5-6'}});
 const results=await Promise.all([s.engine.refreshModels(),s.engine.refreshModels()]);
 assert.equal(results[0].source,'claude-code');assert.deepEqual(results[0].models.map(m=>m.id),['claude-opus-5-6','claude-sonnet-5-6','claude-fable-5-2']);
 assert.equal(s.calls().length,0);
 const state=(await s.ui('state')).body;
 assert.equal(state.projects.find(x=>x.id===p.id).direct.model,'claude-opus-5-6');
 assert.ok(!state.capabilities.claudeModels.models.some(m=>m.id==='claude-haiku-5-5'));
});
test('unavailable CLI keeps safe cached choices without unhandled rejection',async()=>{
 const c=createCatalog({command:'/does-not-exist'});assert.equal((await c.refresh()).source,'fallback');c.close();
});
