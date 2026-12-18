'use strict';
// Monte un routeur agents (agents/http.cjs) sur un serveur HTTP de test, sous un préfixe.
const http = require('node:http');
function mount(prefix, router) {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname !== prefix && !pathname.startsWith(prefix + '/')) { res.statusCode = 404; return res.end(); }
    Promise.resolve(router(req, res, pathname.slice(prefix.length) || '/')).catch(() => { if (!res.headersSent) res.statusCode = 500; res.end(); });
  });
}
const listen = (prefix, router) => new Promise(resolve => { const server = mount(prefix, router); server.listen(0, '127.0.0.1', () => resolve(server)); });
module.exports = { mount, listen };
