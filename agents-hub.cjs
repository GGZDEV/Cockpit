'use strict';
// Standalone agent service. No Electron, Windows session or desktop daemon.
// CO-120 : utilise le service agents intégré (agents/), sans backend FeedMe ni Express.
const http=require('node:http'),path=require('node:path');
const {createRelay}=require('./relay.cjs');
const {allowed}=require('./server.js');
const {secretStorage}=require('./agents/secret-storage.cjs');
const {createAgentsService}=require('./agents/index.cjs');
function agentAllowed(method,route) { return /^\/api\/(agents(?:\/|$)|ai-usage(?:\/|$))/.test(route) && allowed(method,route); }
async function start({dataDir,haOrigin,host='127.0.0.1',port=3889,authorize}={}) {
  if(!dataDir || !haOrigin)throw Error('AGENTS_DATA_DIR et HA_ORIGIN sont requis.');
  const origin=new URL(haOrigin);if(!['http:','https:'].includes(origin.protocol) || origin.origin!==haOrigin)throw Error('HA_ORIGIN doit être une origine HTTP(S).');
  const service=createAgentsService({dataDir:path.resolve(dataDir)});
  const app=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname==='/api/status'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({app:'cockpit-agents',agents:true,feedme:false}));}
    const route=pathname.startsWith('/api/feedme/')?'/api/'+pathname.slice('/api/feedme/'.length):'';
    if(!route || !service.handles(req.method,route)){res.statusCode=404;res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({error:'Route inconnue.'}));}
    Promise.resolve(service.handle(req,res,route)).catch(()=>{if(!res.headersSent)res.statusCode=500;res.end();});
  });
  const local=await new Promise((resolve,reject)=>{app.listen(0,'127.0.0.1',()=>resolve(app));app.once('error',reject);});
  const relay=createRelay({haOrigin,localOrigin:'http://127.0.0.1:'+local.address().port,allowed:agentAllowed,authorize});
  try {await new Promise((resolve,reject)=>{relay.once('error',reject);relay.listen(port,host,resolve);});}
  catch(e){service.close();local.close();throw e;}
  return {relay,async close(){service.close();await Promise.all([relay,local].map(server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})));}};
}
if(require.main===module)start({dataDir:process.env.AGENTS_DATA_DIR,haOrigin:process.env.HA_ORIGIN,host:process.env.AGENTS_HOST || '127.0.0.1',port:Number(process.env.AGENTS_PORT || 3889)}).then(service=>{
  console.log('Service agents autonome actif.');for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>service.close().then(()=>process.exit(0)));
}).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={start,secretStorage,agentAllowed};
