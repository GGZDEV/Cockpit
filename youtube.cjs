'use strict';
// CO-157 : module « YouTube ». Relaie les demandes du tableau de bord au service compagnon (deploy/youtube : yt-dlp et ffmpeg).
// Seules ces routes passent, avec un identifiant de vidéo ou de téléchargement : jamais une adresse fournie par le navigateur.
const http = require('node:http');

const PREFIX = '/api/youtube/';
const ROUTES = { GET: /^(info\/[\w-]{11}|jobs\/[a-f0-9-]{36}(\/file)?)$/, POST: /^jobs$/, DELETE: /^jobs\/[a-f0-9-]{36}$/ };
const handles = pathname => pathname.startsWith(PREFIX);

async function handle(req, res, url, json, { upstream = process.env.COCKPIT_YOUTUBE_UPSTREAM || 'http://127.0.0.1:3420' } = {}) {
  const route = url.pathname.slice(PREFIX.length);
  if (!ROUTES[req.method]?.test(route)) return json(res, 404, { error: 'Opération indisponible.' });
  let body = '';
  if (req.method === 'POST') for await (const chunk of req) { body += chunk; if (body.length > 4096) return json(res, 413, { error: 'Requête trop longue.' }); }
  const fail = () => { if (res.headersSent) res.destroy(); else json(res, 502, { error: 'Le service YouTube ne répond pas.' }); };
  const call = http.request(new URL('/' + route, upstream), { method: req.method, agent: false, timeout: 90000, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, answer => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    for (const name of ['content-type', 'content-length', 'content-disposition']) if (answer.headers[name]) headers[name] = answer.headers[name];
    res.writeHead(answer.statusCode, headers);
    call.setTimeout(0); // un téléphone lent ou en pause ne coupe pas le fichier
    answer.on('error', fail); answer.pipe(res);
  });
  call.on('timeout', () => call.destroy(new Error('timeout'))); call.on('error', fail);
  res.on('close', () => call.destroy());
  call.end(body);
}
module.exports = { handle, handles };
