'use strict';
// Petit routeur HTTP sans dépendance pour les services agents (CO-120).
// Il reprend le strict nécessaire de l'API d'Express utilisée par le backend agents
// d'origine (FeedMe) : routes à paramètres, req.params/body/query, res.status().json().

const BODY_LIMIT = 1024 * 1024;

class BodyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readJson(req, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new BodyError(413, 'Message trop long.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new BodyError(400, 'Requête JSON invalide.'); }
}

function compat(res) {
  if (res.json) return res;
  res.status = code => { res.statusCode = code; return res; };
  res.json = value => {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(value));
    return res;
  };
  return res;
}

// `limits` : taille maximale du corps par motif de route (défaut 1 Mo).
function createRouter({ limits = [] } = {}) {
  const routes = [];
  const add = method => (pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler });
  };
  const router = async (req, res, pathname) => {
    compat(res);
    res.setHeader('Cache-Control', 'no-store');
    const route = routes.find(r => r.method === req.method && r.re.test(pathname));
    if (!route) return res.status(404).json({ error: 'Route inconnue.' });
    const match = route.re.exec(pathname);
    try { req.params = Object.fromEntries(route.keys.map((key, i) => [key, decodeURIComponent(match[i + 1])])); }
    catch { return res.status(400).json({ error: 'Adresse invalide.' }); }
    req.query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    if (req.body === undefined && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const limit = limits.find(([pattern]) => pattern.test(pathname))?.[1] || BODY_LIMIT;
      try { req.body = await readJson(req, limit); }
      catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
    }
    return route.handler(req, res);
  };
  router.handles = (method, pathname) => routes.some(r => r.method === method && r.re.test(pathname));
  router.get = add('GET'); router.post = add('POST'); router.put = add('PUT'); router.delete = add('DELETE');
  return router;
}

module.exports = { createRouter, readJson, compat, BodyError };
