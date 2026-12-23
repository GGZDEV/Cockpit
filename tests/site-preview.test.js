const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createSitePreview, framable } = require('../site-preview.cjs');

const SELF = new URL('https://cockpit.test'), SITE = new URL('https://site.fr/');
const can = (headers, self = SELF) => framable(new Headers(headers), self, SITE);

test('CO-156 : autorisation d’affichage en cadre, comme dans un navigateur', () => {
  assert.equal(can({}), true);
  assert.equal(can({ 'x-frame-options': 'DENY' }), false); assert.equal(can({ 'x-frame-options': 'SAMEORIGIN' }), false);
  const csp = (sources, more = {}) => can({ 'content-security-policy': `default-src 'self'; frame-ancestors ${sources}`, ...more });
  for (const ok of ['*', 'https:', 'https://cockpit.test', 'cockpit.test', "'self' https://cockpit.test", '*.test', 'https://cockpit.test:443']) assert.equal(csp(ok), true, ok);
  for (const no of ["'none'", "'self'", '', 'https://autre.test', '*.cockpit.test', 'https://cockpit.test:8443']) assert.equal(csp(no), false, no);
  assert.equal(csp('https://cockpit.test', { 'x-frame-options': 'DENY' }), true, 'frame-ancestors prime');
  assert.equal(can({ 'content-security-policy': "frame-ancestors *, frame-ancestors 'none'" }), false, 'toutes les règles comptent');
});

test('CO-156 : site affichable, refusé, en erreur ou injoignable', async t => {
  const site = http.createServer((req, res) => {
    if (req.url === '/redirige') { res.writeHead(302, { Location: '/libre' }); return res.end(); }
    if (req.url === '/prive') { res.writeHead(401, { 'WWW-Authenticate': 'Basic' }); return res.end(); }
    if (req.url === '/panne') { res.writeHead(502); return res.end(); }
    if (req.url === '/zip') { res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end('x'); }
    res.writeHead(200, { 'Content-Type': 'text/html', ...(req.url === '/refus' ? { 'X-Frame-Options': 'DENY' } : {}) });
    res.end('<html><head><meta property="og:image" content="/carte.png"></head><body>x</body></html>');
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r)); t.after(() => site.close());
  const base = 'http://127.0.0.1:' + site.address().port; let calls = 0, clock = 0;
  const service = createSitePreview({ now: () => clock, fetchImpl: (...args) => { calls++; return fetch(...args); } });
  const look = path => service.preview(new URL(path, base), SELF);
  const redirected = await look('/redirige');
  assert.equal(redirected.frame, true); assert.equal(redirected.url, base + '/libre', 'adresse finale');
  const refused = await look('/refus');
  assert.deepEqual([refused.ok, refused.frame, refused.image], [true, false, base + '/carte.png']); assert.match(refused.reason, /autorise pas/);
  for (const [path, reason] of [['/prive', /identification/], ['/panne', /502/], ['/zip', /pas une page/]]) { const r = await look(path); assert.equal(r.ok, false); assert.match(r.reason, reason); }
  const before = calls; await look('/refus'); assert.equal(calls, before, 'réponse gardée en mémoire');
  clock = 31000; await look('/panne'); assert.equal(calls, before + 1, 'une panne est vite retentée');
  assert.match((await service.preview(new URL('http://127.0.0.1:1/'), SELF)).reason, /injoignable/);
  const answers = [], json = (res, status, body) => answers.push([status, body]);
  for (const bad of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'http://a:b@site.fr']) { await service.handle({ method: 'GET', headers: { host: 'cockpit.test' } }, {}, new URL('http://x/?url=' + encodeURIComponent(bad)), json); assert.equal(answers.pop()[0], 400, bad); }
});
