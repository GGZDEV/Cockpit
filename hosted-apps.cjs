'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

// Self-hosted full apps, each on its own hostname (see deploy/<app>/README.md).
const APPS = [
  { name: 'World Monitor', host: 'COCKPIT_WORLDMONITOR_HOST', upstream: 'COCKPIT_WORLDMONITOR_UPSTREAM' },
  { name: 'OpenRadio', host: 'COCKPIT_OPENRADIO_HOST', upstream: 'COCKPIT_OPENRADIO_UPSTREAM', page: '/openradio', fallback: 'https://openradio.space/' },
  { name: 'Excalidraw', host: 'COCKPIT_EXCALIDRAW_HOST', upstream: 'COCKPIT_EXCALIDRAW_UPSTREAM', page: '/excalidraw', fallback: '' },
];

// Cockpit page `<page>.html` frames `<page>-frame`, which hands the session to the app's host.
// Without a fallback (Excalidraw), an unconfigured host is reported, never replaced by the public site.
function framedPage(pathname) {
  const app = APPS.find(a => a.page && (pathname === a.page + '.html' || pathname === a.page + '-frame'));
  return app ? { host: app.host, fallback: app.fallback, page: pathname.endsWith('.html'), frame: pathname.endsWith('-frame') } : null;
}

function matches(req) {
  const hostname = new URL('http://' + req.headers.host).hostname;
  const app = APPS.find(a => process.env[a.host] && process.env[a.host] === hostname);
  return app ? { name: app.name, upstream: process.env[app.upstream] } : null;
}

// Framed apps cannot show Cockpit's login page (frame-ancestors 'none') and the
// session cookie is host-only. An authenticated Cockpit page therefore hands the
// frame a one-time, 60-second token bound to the app's exact hostname.
const HANDOFF_PATH = '/__cockpit/handoff', handoffs = new Map();
function issueHandoff(host) {
  const now = Date.now();
  for (const [token, h] of handoffs) if (h.expires < now) handoffs.delete(token);
  if (handoffs.size > 200) handoffs.clear();
  const token = crypto.randomBytes(24).toString('base64url');
  handoffs.set(token, { host, expires: now + 60000 });
  return `https://${host}${HANDOFF_PATH}?t=${token}`;
}
function redeemHandoff(token, host) {
  const h = typeof token === 'string' && handoffs.get(token);
  if (h) handoffs.delete(token);
  return !!h && h.host === host && h.expires >= Date.now();
}

// Called only after Cockpit authentication and Host/Origin admission.
// A separate hostname keeps the full app's root-relative assets/API isolated
// from Cockpit and God's Eye. The destination is operator-owned, never a URL
// supplied in an incoming request.
function proxy(req, res, url, { name, upstream }) {
  const destination = new URL(upstream);
  if (destination.protocol !== 'http:') throw new Error(name + ' upstream must be local HTTP.');
  const headers = { ...req.headers };
  // The World Monitor shell gets a small same-origin auth compatibility shim.
  // Ask for identity so the HTML can be amended without touching compressed bytes.
  if (name === 'World Monitor' && url.pathname === '/') headers['accept-encoding'] = 'identity';
  delete headers.authorization; delete headers.connection; delete headers['proxy-authorization'];
  delete headers['x-forwarded-for']; delete headers['x-real-ip'];
  headers['x-forwarded-for'] = req.socket.remoteAddress;
  if (headers.cookie) {
    headers.cookie = headers.cookie.split(';').filter(v => !/^\s*cockpit_session=/.test(v)).join(';');
    if (!headers.cookie) delete headers.cookie;
  }
  const request = http.request({ hostname: destination.hostname, port: destination.port || 80, path: url.pathname + url.search, method: req.method, headers }, response => {
    const output = { ...response.headers };
    delete output.connection; delete output['transfer-encoding']; delete output['x-frame-options'];
    const ancestors = "frame-ancestors 'self' https://cockpit.ggz.ovh";
    // Next.js bootstraps OpenRadio with inline scripts. Origins stay isolated;
    // do not relax Cockpit's own CSP or World Monitor's policy.
    // Excalidraw's built index.html also has inline scripts, and subsets fonts with WebAssembly.
    const scripts = name === 'OpenRadio' ? "'self' 'unsafe-inline'" : name === 'Excalidraw' ? "'self' 'unsafe-inline' 'wasm-unsafe-eval'" : "'self' 'wasm-unsafe-eval'";
    const csp = output['content-security-policy'] || `default-src 'self'; connect-src 'self' https: wss: blob:; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src ${scripts}; worker-src 'self' blob:; media-src 'self' https: blob:;`;
    output['content-security-policy'] = /frame-ancestors\s+[^;]+/i.test(csp) ? csp.replace(/frame-ancestors\s+[^;]+/i, ancestors) : csp + '; ' + ancestors;
    if (output['set-cookie']) output['set-cookie'] = output['set-cookie'].filter(v => !/^cockpit_session=/i.test(v));
    if (name === 'World Monitor' && url.pathname === '/' && /text\/html/i.test(output['content-type'] || '') && response.statusCode === 200) {
      const chunks = []; let bytes = 0;
      response.on('data', chunk => { bytes += chunk.length; if (bytes > 2 * 1024 * 1024) return request.destroy(new Error('HTML shell too large')); chunks.push(chunk); });
      response.on('error', () => res.destroy());
      response.on('end', () => {
        const nonce = /'nonce-([a-zA-Z0-9+/_=-]+)'/.exec(csp)?.[1];
        const script = `<script${nonce ? ` nonce="${nonce}"` : ''} src="/hosted-auth.js"></script>`;
        const html = Buffer.concat(chunks).toString('utf8').replace(/<head(?:\s[^>]*)?>/i, '$&' + script);
        delete output['content-length'];
        res.writeHead(response.statusCode, output); res.end(html);
      });
    } else {
      res.writeHead(response.statusCode, output);
      response.on('error', () => res.destroy()); response.pipe(res);
    }
  });
  request.setTimeout(120000, () => request.destroy());
  request.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: name + ' est momentanément indisponible.' }));
  });
  res.on('close', () => request.destroy()); req.pipe(request);
}
module.exports = { matches, proxy, framedPage, HANDOFF_PATH, issueHandoff, redeemHandoff };
