'use strict';
// CO-124 : navigateur intégré de la Veille dans l'application PC. La page Cockpit annonce l'adresse qu'elle va afficher
// dans son cadre (public/web-viewer.js) ; pour ces seuls sites, et seulement dans un cadre, les interdictions
// d'affichage (X-Frame-Options, CSP frame-ancestors) sont retirées. Chromium charge alors la vraie page, cookies et
// vérifications anti-robots compris, là où la lecture côté serveur reçoit 402/403.
const MAX_ORIGINS = 200;

function httpOrigin(url) { try { const u = new URL(String(url)); return ['http:', 'https:'].includes(u.protocol) ? u.origin : ''; } catch { return ''; } }

// En-têtes sans interdiction d'affichage en cadre, ou null si rien n'est à changer.
function unframeHeaders(headers) {
  const out = {}; let changed = false;
  for (const [key, value] of Object.entries(headers || {})) {
    const name = key.toLowerCase();
    if (name === 'x-frame-options') { changed = true; continue; }
    if (name === 'content-security-policy' || name === 'content-security-policy-report-only') {
      const list = (Array.isArray(value) ? value : [value]).map(policy => String(policy).split(';').filter(d => !/^\s*frame-ancestors\b/i.test(d)).join(';'));
      if (list.some((policy, i) => policy !== String((Array.isArray(value) ? value : [value])[i]))) changed = true;
      out[key] = list; continue;
    }
    out[key] = value;
  }
  return changed ? out : null;
}

function attachWebFrames({ ipcMain, page, isAllowedSender }) {
  const origins = new Set();
  ipcMain.handle('meta:frame', (event, url) => {
    if (!isAllowedSender(event)) throw Error('Fenêtre non autorisée.');
    const origin = httpOrigin(url); if (!origin) throw Error('Adresse invalide.');
    origins.delete(origin); origins.add(origin);
    if (origins.size > MAX_ORIGINS) origins.delete(origins.values().next().value);
    return true;
  });
  page.session.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'subFrame' || !origins.has(httpOrigin(details.url))) return callback({});
    const headers = unframeHeaders(details.responseHeaders);
    callback(headers ? { responseHeaders: headers } : {});
  });
  return { origins };
}

module.exports = { attachWebFrames, unframeHeaders, httpOrigin };
