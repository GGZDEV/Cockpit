'use strict';
// Service agents intégré à Cockpit (CO-120) : remplace la passerelle FeedMe du PC.
// Monté par server.js sous /api/feedme/agents/* et /api/feedme/ai-usage*, derrière la session web.
const path = require('node:path');
const { secretStorage } = require('./secret-storage.cjs');
const { createAgentRouter } = require('./service.cjs');
const { createUsageRouter } = require('./usage.cjs');

// `cockpit` (CO-134) : { projects, stateDir } pour activer l'agent local « Cockpit » (cockpit-agent.cjs).
function createAgentsService({ dataDir, WebSocketImpl, fetchImpl, cockpit } = {}) {
  if (!dataDir) throw new Error('Dossier de données des agents requis.');
  const dir = path.resolve(dataDir);
  const codec = secretStorage(dir);
  const local = cockpit ? require('../cockpit-agent.cjs').createCockpitAgent({ dataDir: dir, ...cockpit }) : null;
  const agents = createAgentRouter({ dataDir: dir, secretStorage: codec, cockpit: local, ...(WebSocketImpl ? { WebSocketImpl } : {}), ...(fetchImpl ? { fetchImpl } : {}) });
  const usage = createUsageRouter({ dataDir: dir, readUsage: id => agents.readUsage(id), connections: () => agents.usageConnections() });
  // `route` : chemin de l'API d'origine, par exemple /api/agents/conversations/<id>.
  const split = route => {
    if (route === '/api/agents' || route.startsWith('/api/agents/')) return [agents, route.slice('/api/agents'.length) || '/'];
    if (route === '/api/ai-usage' || route.startsWith('/api/ai-usage/')) return [usage, route.slice('/api/ai-usage'.length) || '/'];
    return [null, ''];
  };
  return {
    handles(method, route) { const [router, sub] = split(route); return !!router && router.handles(method, sub); },
    handle(req, res, route) { const [router, sub] = split(route); return router(req, res, sub); },
    close() { agents.close(); },
  };
}
module.exports = { createAgentsService };
