'use strict';
// CO-72 : TV en direct (IPTV) intégrée à Cockpit.
// Les sources (liste M3U ou compte Xtream Codes) sont enregistrées côté serveur, dans le dossier d'état (0600) :
// les identifiants ne sont jamais renvoyés au navigateur. Tous les flux, segments HLS, logos et guides passent par
// /api/iptv/s/<jeton> : le jeton est signé par ce serveur (HMAC), le client ne peut donc pas faire relayer une
// adresse arbitraire. Les adresses du réseau local ne sont relayées que pour l'hôte que l'utilisateur a configuré.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const { publicAddress } = require('./openradio.cjs');
const { createFootao, createScores, enrich, parisDay } = require('./footao.cjs');

const PREFIX = '/api/iptv/';
const UA = 'VLC/3.0.20 LibVLC/3.0.20'; // nombre de fournisseurs refusent les clients inconnus
const MAX_PLAYLIST = 64 * 1024 * 1024, MAX_EPG = 400 * 1024 * 1024, MAX_M3U8 = 4 * 1024 * 1024;
const LIST_TTL = 30 * 60 * 1000, EPG_TTL = 6 * 3600 * 1000, TOKEN_TTL = 12 * 3600 * 1000;
const SOURCE_ID = /^[a-f0-9]{12}$/, CHANNEL_ID = /^[a-f0-9]{16}$/;
const SAFE_TYPES = /^(video\/|audio\/|image\/(?!svg)|application\/(octet-stream|mp4|ogg|x-mpegurl|vnd\.apple\.mpegurl|dash\+xml))/;

function handles(pathname) { return pathname.startsWith(PREFIX); }
const hash = (value, len) => crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, len);
const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
function httpUrl(value) {
  try { const u = new URL(String(value || '').trim()); return ['http:', 'https:'].includes(u.protocol) && u.href.length <= 2000 ? u : null; } catch { return null; }
}

// ---- Analyse M3U -------------------------------------------------------------------------------------------
function parseM3u(body) {
  const lines = String(body).split(/\r?\n/), channels = [];
  let epg = '', info = null, group = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) { const m = line.match(/(?:url-tvg|x-tvg-url)="([^"]+)"/i); if (m) epg = m[1].split(',')[0].trim(); continue; }
    if (/^#EXTINF:/i.test(line)) {
      const attrs = {};
      const rest = line.slice(8).replace(/([\w-]+)="([^"]*)"/g, (_, k, v) => { attrs[k.toLowerCase()] = v; return ''; });
      const comma = rest.indexOf(',');
      info = { attrs, name: comma >= 0 ? rest.slice(comma + 1).trim() : '' };
      continue;
    }
    if (/^#EXTGRP:/i.test(line)) { group = line.slice(8).trim(); continue; }
    if (line.startsWith('#')) continue;
    if (!httpUrl(line)) { info = null; continue; }
    const a = info?.attrs || {};
    channels.push({
      name: text(info?.name || a['tvg-name'], 120) || 'Chaîne', group: text(a['group-title'] || group, 80) || 'Sans groupe',
      logo: text(a['tvg-logo'], 1000), tvgId: text(a['tvg-id'], 200), tvgName: text(a['tvg-name'], 200), num: text(a['tvg-chno'], 8), url: line,
    });
    info = null; group = '';
  }
  return { channels, epg };
}

// ---- Correspondance chaîne → guide ------------------------------------------------------------------------
// Les fournisseurs relient parfois une variante d'une chaîne au guide d'une autre (ex. « FR:Canal+Foot.SD » → Studio_Comedy.fr)
// ou ne relient pas les variantes 4K. Les variantes d'une même chaîne (SD, HD, FHD, QHD, 4K…) prennent alors l'identifiant de
// guide qui ressemble le plus à leur nom, s'il est nettement meilleur que le leur.
const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\+/g, 'plus').replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
function baseName(name) {
  const n = String(name || '').replace(/^\s*[A-Z]{2,3}\s*[:|]\s*/, '')
    .replace(/[\s._-]*\b(?:fhd|qhd|qsd|uhd|hd|sd|lq|hq|4k|8k|hevc|h26[45]|\d{3,4}p|backup|multi|vip|raw|50fps|60fps)\b/gi, ' ');
  return norm(n);
}
const guideName = id => norm(String(id || '').replace(/\.[a-z]{2,3}$/i, ''));
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++; if (k > best) best = k; }
  return best / Math.max(a.length, b.length);
}
const digits = v => (String(v).match(/\d+/g) || []).join(',');
const country = name => (String(name || '').match(/^\s*([A-Z]{2,3})\s*[:|]/) || [])[1]?.toLowerCase() || '';
const guideCountry = id => (String(id || '').match(/\.([a-z]{2,3})$/i) || [])[1]?.toLowerCase() || '';
// Note de ressemblance entre une chaîne et un identifiant de guide : 0 si les numéros ou le pays diffèrent.
function guideScore(c, base, id) {
  const g = guideName(id);
  if (!g || digits(base) !== digits(g)) return 0;
  const cc = country(c.name), gc = guideCountry(id);
  if (cc && gc && cc !== gc && !(cc === 'uk' && gc === 'gb')) return 0;
  return similarity(base, g);
}
function repairGuideIds(channels) {
  const groups = new Map();
  for (const c of channels) { const b = baseName(c.name); if (b) (groups.get(b) || groups.set(b, []).get(b)).push(c); }
  for (const [base, list] of groups) {
    const ids = [...new Set(list.map(c => c.tvgId).filter(Boolean))];
    for (const c of list) {
      if (guideScore(c, base, c.tvgId) >= 0.5) continue;
      let best = '', bestScore = 0.6;
      for (const id of ids) { const sc = guideScore(c, base, id); if (sc > bestScore) { best = id; bestScore = sc; } }
      // Identifiant d'une tout autre chaîne (ex. Studio_Comedy.fr sur Canal+ Foot) : mieux vaut aucun programme qu'un faux.
      if (best) c.tvgId = best; else if (c.tvgId && similarity(base, guideName(c.tvgId)) < 0.3) { c.tvgName = c.tvgName || c.name; c.tvgId = ''; }
    }
  }
  return channels;
}

// ---- Analyse XMLTV (en flux, fenêtre de temps limitée) --------------------------------------------------------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = s => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e] ?? m);
function xmltvTime(value) {
  const m = String(value || '').match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*([+-])?(\d\d)?(\d\d)?/);
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  return m[7] ? t - (m[7] === '-' ? -1 : 1) * ((+m[8]) * 60 + (+m[9] || 0)) * 60000 : t;
}
function createXmltvParser({ from, to }) {
  const programmes = new Map(), names = new Map();
  let buffer = '';
  const attr = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '="([^"]*)"')); return m ? decode(m[1]) : ''; };
  const inner = (block, name) => { const m = block.match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>')); return m ? decode(m[1]).trim() : ''; };
  function consume(final) {
    for (;;) {
      const p = buffer.indexOf('<programme'), c = buffer.indexOf('<channel');
      const start = p < 0 ? c : c < 0 ? p : Math.min(p, c);
      if (start < 0) { buffer = buffer.slice(-12); return; }
      const isProg = start === p, close = isProg ? '</programme>' : '</channel>';
      const end = buffer.indexOf(close, start);
      if (end < 0) {
        buffer = buffer.slice(start);
        if (final) { buffer = ''; return; }
        if (buffer.length > 1e6) { buffer = buffer.slice(10); continue; } // bloc corrompu : on l'ignore
        return;
      }
      const block = buffer.slice(start, end + close.length);
      buffer = buffer.slice(end + close.length);
      const head = block.slice(0, block.indexOf('>') + 1);
      if (isProg) {
        const startAt = xmltvTime(attr(head, 'start')), stopAt = xmltvTime(attr(head, 'stop')), id = attr(head, 'channel');
        if (!id || !(stopAt > from) || !(startAt < to)) continue;
        const list = programmes.get(id) || []; if (!list.length) programmes.set(id, list);
        list.push({ start: startAt, stop: stopAt, title: inner(block, 'title').slice(0, 200), desc: inner(block, 'desc').slice(0, 600) });
      } else {
        const id = attr(head, 'id');
        for (const m of block.matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g)) names.set(decode(m[1]).trim().toLowerCase(), id);
      }
    }
  }
  return {
    write(chunk) { buffer += chunk; consume(false); },
    end() { consume(true); for (const list of programmes.values()) list.sort((a, b) => a.start - b.start); return { programmes, names }; },
  };
}

// ---- Réseau ------------------------------------------------------------------------------------------------
async function download(url, { limit, userAgent = UA, timeout = 60000, onChunk } = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'user-agent': userAgent, accept: '*/*' } });
  if (!r.ok || !r.body) { const e = new Error('upstream ' + r.status); e.status = r.status; throw e; }
  let size = 0; const parts = [], decoder = new TextDecoder();
  const push = buf => {
    size += buf.length; if (size > limit) throw Object.assign(new Error('trop volumineux'), { status: 413 });
    const s = decoder.decode(buf, { stream: true }); if (onChunk) onChunk(s); else parts.push(s);
  };
  let gunzip = null, first = true;
  for await (const raw of r.body) {
    const chunk = Buffer.from(raw);
    if (first) { first = false; if (chunk[0] === 0x1f && chunk[1] === 0x8b) gunzip = zlib.createGunzip(); }
    if (!gunzip) { push(chunk); continue; }
    // Guide compressé (.xml.gz) : décompression au fil de l'eau, taille comptée après décompression.
    await new Promise((resolve, reject) => gunzip.write(chunk, e => e ? reject(e) : resolve()));
    for (let b; (b = gunzip.read()) !== null;) push(b);
  }
  if (gunzip) {
    const done = new Promise((resolve, reject) => { gunzip.on('end', resolve); gunzip.on('error', reject); });
    gunzip.on('data', b => { try { push(b); } catch (e) { gunzip.destroy(e); } });
    gunzip.end(); await done;
  }
  const tail = decoder.decode(); if (onChunk) onChunk(tail); else parts.push(tail);
  return parts.join('');
}

function createIptv({ stateDir, now = Date.now, lookupImpl = dns.lookup, footao = createFootao({ now }), scores = createScores({ now }) } = {}) {
  const file = path.join(stateDir, 'iptv.json');
  const secret = crypto.randomBytes(32);
  const lists = new Map(), guides = new Map();

  // -- stockage
  function load() { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v.sources) ? v.sources : []; } catch { return []; } }
  async function save(sources) {
    await fs.promises.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(file + '.tmp', JSON.stringify({ sources }), { mode: 0o600 });
    await fs.promises.chmod(file + '.tmp', 0o600); await fs.promises.rename(file + '.tmp', file);
  }
  const find = id => load().find(s => s.id === id);
  // Une liste « get.php?username=…&password=… » vient d'un serveur Xtream Codes : son API donne les groupes, logos et guide
  // que l'export M3U simple (type=m3u) ne contient pas.
  const asXtream = s => {
    if (s.type === 'xtream') return s;
    const u = httpUrl(s.url), user = u?.searchParams.get('username'), pass = u?.searchParams.get('password');
    if (!u || !/\/get\.php$/i.test(u.pathname) || !user || !pass) return s;
    return { ...s, type: 'xtream', server: u.origin + u.pathname.replace(/\/get\.php$/i, ''), username: user, password: pass, fromM3u: true };
  };
  const view = s => ({ id: s.id, name: s.name, type: asXtream(s).type, host: new URL(s.type === 'xtream' ? s.server : s.url).host, epg: !!(s.epg || asXtream(s).type === 'xtream') });
  const hostsOf = s => new Set([s.url, s.server, s.epg].map(httpUrl).filter(Boolean).map(u => u.hostname.replace(/^\[|\]$/g, '').toLowerCase()));

  // -- jetons signés
  function sign(sourceId, url) {
    const payload = Buffer.from(JSON.stringify({ s: sourceId, u: url, e: now() + TOKEN_TTL })).toString('base64url');
    return PREFIX + 's/' + payload + '.' + crypto.createHmac('sha256', secret).update(payload).digest('base64url').slice(0, 32);
  }
  function verify(token) {
    const [payload, sig] = String(token).split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url').slice(0, 32);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try { const v = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); return v.e > now() ? v : null; } catch { return null; }
  }
  const logo = (sourceId, value) => { const u = httpUrl(value); return !u ? '' : u.protocol === 'https:' ? u.href : sign(sourceId, u.href); };

  // -- listes de chaînes
  function xtreamBase(s) {
    const base = s.server.replace(/\/+$/, ''), q = 'username=' + encodeURIComponent(s.username) + '&password=' + encodeURIComponent(s.password);
    return { base, q, api: base + '/player_api.php?' + q };
  }
  async function channelsOf(s, force = false) {
    const cached = lists.get(s.id);
    if (cached && !force && now() - cached.at < LIST_TTL) return cached;
    let channels = null, epg = s.epg || '', groups = null;
    const xs = asXtream(s);
    if (xs.type === 'xtream') {
      try {
        const x = xtreamBase(xs), ua = xs.userAgent || UA;
        const [cats, streams] = await Promise.all(['get_live_categories', 'get_live_streams'].map(async a => JSON.parse(await download(x.api + '&action=' + a, { limit: MAX_PLAYLIST, userAgent: ua }))));
        if (!Array.isArray(streams)) throw Object.assign(new Error('Réponse Xtream invalide.'), { status: 502 });
        const names = new Map((Array.isArray(cats) ? cats : []).map(c => [String(c.category_id), text(c.category_name, 80) || 'Sans groupe']));
        const live = (id, ext) => x.base + '/live/' + encodeURIComponent(xs.username) + '/' + encodeURIComponent(xs.password) + '/' + encodeURIComponent(id) + ext;
        channels = streams.filter(c => c && c.stream_id != null).map(c => ({
          name: text(c.name, 120) || 'Chaîne', group: names.get(String(c.category_id)) || 'Sans groupe', logo: text(c.stream_icon, 1000),
          tvgId: text(c.epg_channel_id, 200), tvgName: '', num: c.num != null ? String(c.num).slice(0, 8) : '',
          url: live(c.stream_id, '.ts'), alt: live(c.stream_id, '.m3u8'),
        }));
        // Groupes dans l'ordre du fournisseur ; ceux sans chaîne sont omis.
        const used = new Set(channels.map(c => c.group));
        groups = [...new Set([...names.values(), 'Sans groupe'])].filter(g => used.has(g));
        epg ||= x.base + '/xmltv.php?' + x.q;
      } catch (e) { if (!xs.fromM3u) throw e; channels = null; } // API absente : on lit la liste M3U telle quelle
    }
    if (!channels) {
      const parsed = parseM3u(await download(s.url, { limit: MAX_PLAYLIST, userAgent: s.userAgent || UA }));
      channels = parsed.channels; epg ||= httpUrl(parsed.epg)?.href || '';
    }
    groups ||= [...new Set(channels.map(c => c.group))];
    repairGuideIds(channels);
    const seen = new Set();
    for (const c of channels) { let id = hash(c.url + '\n' + c.name, 16); while (seen.has(id)) id = hash(id, 16); seen.add(id); c.id = id; }
    const entry = { at: now(), channels, groups, byId: new Map(channels.map(c => [c.id, c])), epg };
    lists.set(s.id, entry);
    return entry;
  }
  async function guideOf(s, list) {
    const cached = guides.get(s.id);
    if (cached && now() - cached.at < EPG_TTL) return cached.data;
    if (cached?.pending) return cached.pending;
    const from = now() - 26 * 3600 * 1000, to = now() + 50 * 3600 * 1000; // hier, aujourd'hui, demain
    const pending = (async () => {
      const parser = createXmltvParser({ from, to });
      await download(list.epg, { limit: MAX_EPG, userAgent: s.userAgent || UA, timeout: 180000, onChunk: c => parser.write(c) });
      const data = parser.end(); guides.set(s.id, { at: now(), data }); return data;
    })();
    guides.set(s.id, { at: 0, pending });
    try { return await pending; } catch (e) { guides.delete(s.id); throw e; }
  }
  // Identifiant de guide d'une chaîne : le sien (casse ignorée), sinon un nom affiché ou un identifiant du guide qui lui
  // ressemble vraiment (mêmes numéro et pays) ; jamais celui d'une autre chaîne.
  const resolved = new WeakMap();
  function guideIdFor(data, c) {
    let cache = resolved.get(data);
    if (!cache) {
      cache = new Map(); resolved.set(data, cache);
      data.index = new Map([...data.programmes.keys()].map(id => [norm(id), id]));
    }
    if (cache.has(c.id)) return cache.get(c.id);
    const base = baseName(c.name);
    let id = data.programmes.has(c.tvgId) ? c.tvgId : data.index.get(norm(c.tvgId)) || '';
    if (!id) {
      const named = data.names.get((c.tvgName || c.name).toLowerCase());
      if (named && guideScore(c, base, named) >= 0.5) id = data.programmes.has(named) ? named : data.index.get(norm(named)) || '';
    }
    if (!id) {
      let best = 0;
      const head = base.slice(0, 3);
      for (const key of data.programmes.keys()) { if (!head || guideName(key).slice(0, 3) !== head) continue; const sc = guideScore(c, base, key); if (sc >= 0.8 && sc > best) { best = sc; id = key; } }
    }
    cache.set(c.id, id);
    return id;
  }
  function guideFor(data, c, full = false) {
    const id = guideIdFor(data, c);
    const list = data.programmes.get(id) || [], t = now();
    // Doublons qui se chevauchent (même titre, débuts proches) : le premier suffit.
    const clean = list.filter((p, i) => !(i && p.title === list[i - 1].title && p.start < list[i - 1].stop));
    return full ? clean : clean.filter(p => p.stop > t).slice(0, 8);
  }

  // -- relais des flux
  function relay(target, sourceId, allowLocal, req, res, hops = 5, retries = 4) {
    let url; try { url = new URL(target); } catch { return fail(res, 502); }
    if (!['http:', 'https:'].includes(url.protocol)) return fail(res, 502);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase(), local = allowLocal.has(host);
    if (net.isIP(host) && !local && !publicAddress(host)) return fail(res, 403);
    const lookup = (hostname, options, callback) => lookupImpl(hostname, { all: true }, (err, list) => {
      if (err) return callback(err);
      if (!local && list.some(a => !publicAddress(a.address))) return callback(Object.assign(new Error('Adresse refusée.'), { code: 'EBLOCKED' }));
      if (options && options.all) return callback(null, list);
      callback(null, list[0].address, list[0].family);
    });
    const s = find(sourceId);
    const headers = { 'user-agent': s?.userAgent || UA, accept: '*/*' };
    if (req.headers.range && /^bytes=\d*-\d*$/.test(req.headers.range)) headers.range = req.headers.range;
    const upstream = (url.protocol === 'https:' ? https : http).request(url, { method: 'GET', lookup, agent: false, timeout: 15000, headers }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        return hops > 0 ? relay(new URL(response.headers.location, url).href, sourceId, allowLocal, req, res, hops - 1, retries) : fail(res, 502);
      }
      // Fournisseur limité à une connexion : la chaîne précédente peut encore être comptée quelques instants après un zapping.
      if ([429, 456, 458, 503, 509].includes(response.statusCode) && retries > 0) {
        response.resume();
        const timer = setTimeout(() => { if (!res.destroyed && !res.writableEnded) relay(target, sourceId, allowLocal, req, res, hops, retries - 1); }, 1000);
        res.once('close', () => clearTimeout(timer));
        return;
      }
      if (![200, 206].includes(response.statusCode)) { response.resume(); return fail(res, 502); }
      const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (/mpegurl/.test(type) || /\.m3u8$/i.test(url.pathname)) return playlist(url, sourceId, response, res);
      upstream.setTimeout(0);
      const out = { 'Content-Type': SAFE_TYPES.test(type) ? type : 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" };
      for (const h of ['content-length', 'content-range', 'accept-ranges']) if (response.headers[h]) out[h.replace(/(^|-)\w/g, m => m.toUpperCase())] = response.headers[h];
      res.writeHead(response.statusCode, out);
      response.pipe(res);
      response.on('error', () => res.destroy());
    });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', e => { if (!res.headersSent) fail(res, e.code === 'EBLOCKED' ? 403 : 502); else res.destroy(); });
    res.on('close', () => upstream.destroy());
    upstream.end();
  }
  function playlist(base, sourceId, response, res) {
    const chunks = []; let size = 0;
    response.on('data', c => { size += c.length; if (size > MAX_M3U8) { response.destroy(); fail(res, 502); } else chunks.push(c); });
    response.on('error', () => fail(res, 502));
    response.on('end', () => {
      if (res.headersSent) return;
      const body = Buffer.concat(chunks).toString('utf8');
      if (!/^﻿?#EXTM3U/.test(body)) return fail(res, 502);
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(rewrite(body, base, sourceId));
    });
  }
  function rewrite(body, base, sourceId) {
    const link = u => { try { return sign(sourceId, new URL(u, base).href); } catch { return u; } };
    return body.split(/\r?\n/).map(line => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + link(u) + '"');
      return link(t);
    }).join('\n');
  }

  // -- API
  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw Object.assign(new Error('Requête trop longue.'), { status: 413 }); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('Requête invalide.'), { status: 400 }); }
  }
  function validate(body) {
    const name = text(body?.name, 60), type = body?.type === 'xtream' ? 'xtream' : 'm3u', userAgent = text(body?.userAgent, 200);
    const epg = body?.epg ? httpUrl(body.epg) : null;
    if (body?.epg && !epg) return { error: 'Adresse du guide des programmes invalide.' };
    const out = { id: crypto.randomBytes(6).toString('hex'), name, type, epg: epg?.href || '', ...(userAgent ? { userAgent } : {}) };
    if (type === 'xtream') {
      const server = httpUrl(body?.server), username = text(body?.username, 200), password = text(body?.password, 200);
      if (!server || !username || !password) return { error: 'Serveur, identifiant et mot de passe Xtream sont requis.' };
      Object.assign(out, { server: server.origin + server.pathname.replace(/\/+$/, ''), username, password });
      out.name ||= server.hostname;
    } else {
      const url = httpUrl(body?.url);
      if (!url) return { error: 'Adresse de la liste M3U invalide.' };
      out.url = url.href; out.name ||= url.hostname;
    }
    return { source: out };
  }

  async function handle(req, res, url, json) {
    const rest = url.pathname.slice(PREFIX.length);
    try {
      let m = rest.match(/^s\/([\w-]+\.[\w-]+)$/);
      if (m) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Opération indisponible.' });
        const token = verify(m[1]), s = token && find(token.s);
        if (!s) return fail(res, 403);
        return relay(token.u, s.id, hostsOf(s), req, res);
      }
      if (rest === 'foot') { // CO-93 : programme foot (footao.tv)
        if (req.method !== 'GET') return json(res, 405, { error: 'Opération indisponible.' });
        // ?day=AAAA-MM-JJ : matchs de ce jour (par défaut aujourd'hui, heure de Paris), avec logos et scores.
        let p; try { p = await footao.programme(); } catch { return json(res, 502, { error: 'Programme foot indisponible pour le moment.' }); }
        const today = parisDay(now()), days = [...new Set(p.matches.map(m => m.day))].filter(d => d >= today).sort();
        const wanted = url.searchParams.get('day'), day = days.includes(wanted) ? wanted : days[0] || today;
        const list = p.matches.filter(m => m.day === day);
        // ESPN range les matchs par jour de New York : la nuit française (avant 5 h) tombe dans le même jour.
        const events = list.some(m => m.title.includes(' · ')) ? await scores.events(day, day === today) : [];
        return json(res, 200, { at: p.at, stale: !!p.failed, today, day, days, matches: list.map(m => enrich(m, events)) });
      }
      if (rest === 'sources') {
        if (req.method === 'GET') return json(res, 200, { sources: load().map(view) });
        if (req.method !== 'POST') return json(res, 405, { error: 'Opération indisponible.' });
        const checked = validate(await readBody(req));
        if (checked.error) return json(res, 400, { error: checked.error });
        const sources = load();
        if (sources.length >= 20) return json(res, 400, { error: 'Vingt sources au maximum.' });
        try { await channelsOf(checked.source, true); } catch (e) { lists.delete(checked.source.id); return json(res, 400, { error: 'La source ne répond pas ou n’est pas une liste valide (' + (e.status || e.message) + ').' }); }
        await save([...sources, checked.source]);
        return json(res, 200, { source: view(checked.source) });
      }
      m = rest.match(/^sources\/([a-f0-9]+)(?:\/(channels|epg|refresh|play\/([a-f0-9]+)))?$/);
      if (!m || !SOURCE_ID.test(m[1])) return json(res, 404, { error: 'Route TV inconnue.' });
      const s = find(m[1]);
      if (!s) return json(res, 404, { error: 'Source introuvable.' });
      if (!m[2]) {
        if (req.method !== 'DELETE') return json(res, 405, { error: 'Opération indisponible.' });
        await save(load().filter(x => x.id !== s.id)); lists.delete(s.id); guides.delete(s.id);
        return json(res, 200, { ok: true });
      }
      if (m[2] === 'refresh') {
        if (req.method !== 'POST') return json(res, 405, { error: 'Opération indisponible.' });
        guides.delete(s.id); await channelsOf(s, true); return json(res, 200, { ok: true });
      }
      if (req.method !== 'GET') return json(res, 405, { error: 'Opération indisponible.' });
      const list = await channelsOf(s);
      if (m[2] === 'channels') {
        return json(res, 200, { epg: !!list.epg, groups: list.groups, channels: list.channels.map(c => ({ id: c.id, name: c.name, group: c.group, num: c.num, logo: logo(s.id, c.logo) })) });
      }
      if (m[2] === 'epg') {
        if (!list.epg) return json(res, 200, { programmes: {} });
        // full=1 : toute la fenêtre (3 chaînes) ; from/to : plage horaire de la grille du guide (40 chaînes) ; sinon en cours et à venir.
        const full = url.searchParams.get('full') === '1', from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'));
        const range = Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 2 * 86400000;
        const ids = String(url.searchParams.get('ids') || '').split(',').filter(id => CHANNEL_ID.test(id)).slice(0, full ? 3 : range ? 40 : 300);
        const data = await guideOf(s, list), programmes = {};
        for (const id of ids) {
          const c = list.byId.get(id); if (!c) continue;
          const p = range ? guideFor(data, c, true).filter(x => x.stop > from && x.start < to) : guideFor(data, c, full);
          if (p.length) programmes[id] = p;
        }
        return json(res, 200, { programmes });
      }
      const c = CHANNEL_ID.test(m[3]) && list.byId.get(m[3]);
      if (!c) return json(res, 404, { error: 'Chaîne introuvable.' });
      const ext = (new URL(c.url).pathname.match(/\.(\w+)$/) || [])[1]?.toLowerCase();
      const kind = ext === 'm3u8' || ext === 'm3u' ? 'hls' : ['mp4', 'mkv', 'webm', 'avi', 'mov', 'mp3', 'aac'].includes(ext) ? 'file' : 'ts';
      return json(res, 200, { url: sign(s.id, c.url), kind, ...(c.alt ? { alt: sign(s.id, c.alt), altKind: 'hls' } : {}) });
    } catch (e) {
      if (res.headersSent) return res.end();
      return json(res, e.status === 413 || e.status === 400 ? e.status : 502, { error: e.status === 400 || e.status === 413 ? e.message : 'La source TV ne répond pas.' });
    }
  }
  return { handle, sign, verify, rewrite };
}
function fail(res, status) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(status === 403 ? 'Flux refusé.' : 'Flux indisponible.');
}

module.exports = { handles, createIptv, repairGuideIds, baseName, parseM3u, createXmltvParser, xmltvTime, PREFIX };
