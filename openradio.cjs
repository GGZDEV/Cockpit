'use strict';
// CO-50 : lecteur OpenRadio du tableau de bord.
// Les stations viennent uniquement de l'OpenRadio auto-hébergé (COCKPIT_OPENRADIO_UPSTREAM, CT113) ;
// jamais du site public. Le navigateur lit les flux HTTPS directement ; un flux HTTP (bloqué
// dans une page HTTPS) passe par /api/openradio/stream/<id>, dont l'adresse est reprise de
// l'annuaire par identifiant (jamais fournie par le client) et refusée si elle vise le réseau local.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');

const PREFIX = '/api/openradio/';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORDERS = new Set(['popular', 'votes', 'name', 'random']);

function handles(pathname) { return pathname.startsWith(PREFIX); }

function slim(s) {
  if (!s || typeof s !== 'object' || !ID.test(String(s.id)) || typeof s.streamUrl !== 'string') return null;
  let protocol; try { protocol = new URL(s.streamUrl).protocol; } catch { return null; }
  if (!['http:', 'https:'].includes(protocol)) return null;
  const text = (v, max = 120) => typeof v === 'string' ? v.slice(0, max) : '';
  return {
    id: s.id, name: text(s.name) || 'Station', country: text(s.country, 60), countryCode: text(s.countryCode, 2),
    tags: Array.isArray(s.tags) ? s.tags.filter(t => typeof t === 'string').slice(0, 4).map(t => t.slice(0, 30)) : [],
    favicon: /^https:\/\//.test(s.faviconUrl || '') ? text(s.faviconUrl, 500) : '',
    codec: text(s.codec, 12), bitrate: Number(s.bitrate) || 0, hls: !!s.isHls,
    // Flux HTTPS lus tels quels ; flux HTTP relayés par Cockpit.
    stream: protocol === 'https:' ? s.streamUrl : PREFIX + 'stream/' + s.id,
  };
}

function stationQuery(params) {
  const out = new URLSearchParams();
  const text = String(params.get('text') || '').trim().slice(0, 100); if (text) out.set('text', text);
  const country = String(params.get('country') || '').trim(); if (/^[A-Za-z]{2}$/.test(country)) out.set('country', country.toUpperCase());
  const tag = String(params.get('tag') || '').trim().slice(0, 50); if (tag) out.set('tag', tag);
  const order = params.get('order'); out.set('order', ORDERS.has(order) ? order : 'popular');
  const limit = Math.max(1, Math.min(50, Number.parseInt(params.get('limit'), 10) || 24)); out.set('limit', String(limit));
  return out;
}

async function upstreamJson(base, path, timeout = 8000) {
  const r = await fetch(base.replace(/\/+$/, '') + path, { signal: AbortSignal.timeout(timeout), redirect: 'error', headers: { accept: 'application/json' } });
  if (!r.ok) { const e = new Error('upstream ' + r.status); e.status = r.status; throw e; }
  return r.json();
}

// Adresses publiques uniquement (pas de loopback, réseau privé, lien local, CGNAT, multicast…).
function publicAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)));
  }
  if (net.isIPv6(address)) {
    const v = address.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (mapped) return publicAddress(mapped[1]);
    return !(v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8'));
  }
  return false;
}
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true }, (err, list) => {
    if (err) return callback(err);
    const ok = list.find(a => publicAddress(a.address));
    if (!ok || list.some(a => !publicAddress(a.address))) return callback(Object.assign(new Error('Adresse de flux refusée.'), { code: 'EBLOCKED' }));
    if (options && options.all) return callback(null, [ok]);
    callback(null, ok.address, ok.family);
  });
}

function relay(streamUrl, req, res, { lookup = safeLookup, hops = 3 } = {}) {
  let target; try { target = new URL(streamUrl); } catch { return fail(res, 502); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return fail(res, 502);
  if (net.isIP(target.hostname.replace(/^\[|\]$/g, '')) && !publicAddress(target.hostname.replace(/^\[|\]$/g, ''))) return fail(res, 403);
  const lib = target.protocol === 'https:' ? https : http;
  const upstream = lib.request(target, { method: 'GET', lookup, agent: false, timeout: 10000, headers: { 'user-agent': 'Cockpit-OpenRadio/1.0', accept: 'audio/*,application/ogg;q=0.9,*/*;q=0.5', 'icy-metadata': '0' } }, response => {
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.resume();
      if (hops <= 0) return fail(res, 502);
      return relay(new URL(response.headers.location, target).href, req, res, { lookup, hops: hops - 1 });
    }
    const type = String(response.headers['content-type'] || 'audio/mpeg').toLowerCase();
    if (response.statusCode !== 200 || !/^(audio\/|application\/ogg|application\/octet-stream|video\/mp2t)/.test(type) || /mpegurl|x-scpls/.test(type)) { response.resume(); return fail(res, 502); }
    upstream.setTimeout(0);
    res.writeHead(200, { 'Content-Type': type.split(';')[0], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.pipe(res);
    response.on('error', () => res.destroy());
  });
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', e => { if (!res.headersSent) fail(res, e.code === 'EBLOCKED' ? 403 : 502); else res.destroy(); });
  res.on('close', () => upstream.destroy());
  upstream.end();
}
function fail(res, status) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(status === 403 ? 'Flux refusé.' : 'Flux indisponible.');
}

async function handle(req, res, url, json, { upstream = process.env.COCKPIT_OPENRADIO_UPSTREAM, lookup } = {}) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Opération indisponible.' });
  if (!upstream) return json(res, 503, { error: 'OpenRadio auto-hébergé n’est pas configuré sur ce Cockpit.' });
  const rest = url.pathname.slice(PREFIX.length);
  try {
    if (rest === 'stations') {
      const data = await upstreamJson(upstream, '/api/stations?' + stationQuery(url.searchParams));
      return json(res, 200, { stations: (data.stations || []).map(slim).filter(Boolean) });
    }
    let m = rest.match(/^now-playing\/([^/]+)$/);
    if (m && ID.test(m[1])) {
      const data = await upstreamJson(upstream, '/api/now-playing/' + m[1]).catch(() => ({ title: null }));
      return json(res, 200, { title: typeof data.title === 'string' ? data.title.slice(0, 200) : null });
    }
    m = rest.match(/^stream\/([^/]+)$/);
    if (m && ID.test(m[1])) {
      const data = await upstreamJson(upstream, '/api/stations/' + m[1]);
      if (!data.station?.streamUrl) return json(res, 404, { error: 'Station introuvable.' });
      return relay(data.station.streamUrl, req, res, lookup ? { lookup } : undefined);
    }
    return json(res, 404, { error: 'Route OpenRadio inconnue.' });
  } catch (e) {
    return json(res, e.status === 404 ? 404 : 502, { error: e.status === 404 ? 'Station introuvable.' : 'OpenRadio ne répond pas.' });
  }
}

module.exports = { handles, handle, slim, stationQuery, publicAddress, relay, PREFIX };
