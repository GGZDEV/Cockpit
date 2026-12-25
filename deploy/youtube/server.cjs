'use strict';
// CO-157 : service compagnon du module « YouTube » de Cockpit. Il lance yt-dlp (et ffmpeg) et garde chaque fichier une heure.
// Il écoute seulement pour Cockpit (127.0.0.1 de CT113) et n'accepte qu'un identifiant de vidéo YouTube, jamais une adresse.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const VIDEO = /^[\w-]{11}$/, JOB = /^[a-f0-9-]{36}$/;
const HEIGHTS = [4320, 2880, 2160, 1440, 1080, 720, 480, 360, 240, 144], BITRATES = [320, 256, 192, 128];
const MAX_SECONDS = 6 * 3600;
const watchUrl = id => 'https://www.youtube.com/watch?v=' + id;
const COMMON = ['--ignore-config', '--no-playlist', '--js-runtimes', 'node', '--socket-timeout', '20', '--color', 'never'];

function request(body) {
  const quality = Number(body?.quality), format = body?.format;
  if (!VIDEO.test(String(body?.id || ''))) return null;
  if (!(format === 'mp4' ? HEIGHTS : format === 'mp3' ? BITRATES : []).includes(quality)) return null;
  return { id: body.id, format, quality };
}
// 1080p et moins : H.264 + AAC, lisibles partout. Au-delà, YouTube ne fournit que du VP9 ou de l'AV1.
function downloadArgs({ id, format, quality }, dir) {
  const kind = format === 'mp3'
    ? ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', quality + 'K', '--embed-thumbnail', '--convert-thumbnails', 'jpg']
    : ['-f', `bv[format_note^=${quality}p]+ba/bv*+ba/b`, '-S', `lang,res:${quality},vcodec:h264,hdr:SDR,fps,channels:2,acodec:aac,proto:https`, '--merge-output-format', 'mp4', '--remux-video', 'mp4'];
  return [...COMMON, ...kind, '--embed-metadata', '-N', '4', '--no-mtime', '--match-filters', `!is_live & duration<=?${MAX_SECONDS}`,
    '--quiet', '--progress', '--newline', '--progress-template', 'download:@@ %(info.vcodec)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    '--progress-template', 'postprocess:@@ post', '-P', dir, '-o', '%(title).120B.%(ext)s', '--', watchUrl(id)];
}
function progress(line) {
  const [mark, stream, done, total, estimate] = line.trim().split(/\s+/);
  if (mark !== '@@') return null;
  if (stream === 'post') return { step: 'convert', percent: null };
  const size = Number(total) || Number(estimate);
  return { step: stream === 'none' ? 'audio' : 'video', percent: size ? Math.min(100, Math.floor(Number(done) / size * 100)) : null };
}
function failure(stderr) {
  const line = String(stderr).split('\n').filter(l => l.startsWith('ERROR:')).pop() || '';
  if (/private video/i.test(line)) return 'Cette vidéo est privée.';
  if (/not a bot/i.test(line)) return 'YouTube bloque momentanément les téléchargements depuis ce serveur. Réessayez plus tard.';
  if (/confirm your age|age.restricted/i.test(line)) return 'Vidéo avec limite d’âge : YouTube exige un compte.';
  if (/members.only|join this channel/i.test(line)) return 'Vidéo réservée aux membres de la chaîne.';
  if (/premieres in|live event will begin/i.test(line)) return 'Cette vidéo n’est pas encore diffusée.';
  if (/not available in your country|blocked it in your country/i.test(line)) return 'Cette vidéo n’est pas disponible depuis la France.';
  if (/unavailable|removed|terminated|not available|does not exist/i.test(line)) return 'Cette vidéo n’est pas disponible.';
  if (/timed out|resolve|connection|network/i.test(line)) return 'YouTube ne répond pas. Réessayez.';
  return 'Échec du téléchargement' + (line ? ' : ' + line.replace(/^ERROR:\s*(\[[^\]]*\]\s*)?([\w-]{11}:\s*)?/, '').slice(0, 160) : '.');
}
function describe(info) {
  const label = f => Number(/^(\d+)p/.exec(f.format_note || '')?.[1]) || Math.min(f.width || 0, f.height || 0);
  const found = new Set((info.formats || []).filter(f => f.vcodec && f.vcodec !== 'none').map(label));
  return { id: info.id, title: String(info.title || ''), channel: String(info.channel || info.uploader || ''), duration: Number(info.duration) || 0,
    live: !!info.is_live, tooLong: Number(info.duration) > MAX_SECONDS, heights: HEIGHTS.filter(h => found.has(h)) };
}

function createService({ dir, command = 'yt-dlp', running = 2, waiting = 10, keep = 3600e3, minFree = 5 * 1024 ** 3 }) {
  const jobs = new Map(), infos = new Map(), children = new Set();
  let closed = false;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });

  function run(args, { onLine, timeout, onStart } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true }); // groupe : ffmpeg s'arrête avec yt-dlp
      let out = '', err = '', rest = '';
      const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* déjà terminé */ } };
      child.kill = kill; children.add(child); onStart?.(kill);
      const timer = setTimeout(kill, timeout);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (!onLine) { out += chunk; return; }
        const lines = (rest + chunk).split('\n'); rest = lines.pop(); lines.forEach(onLine);
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { err = (err + chunk).slice(-20000); });
      const end = () => { clearTimeout(timer); children.delete(child); };
      child.on('error', error => { end(); reject(error); });
      child.on('close', code => { end(); if (code === 0) resolve(out); else { if (err) console.error(err.trim().slice(-600)); reject(Object.assign(new Error(failure(err)), { shown: true })); } });
    });
  }
  function info(id) {
    const known = infos.get(id);
    if (known && Date.now() - known.at < 600e3) return known.value;
    if (children.size >= running + 4) return Promise.reject(Object.assign(new Error('Trop de demandes en cours. Réessayez.'), { shown: true }));
    const value = run([...COMMON, '-J', '--', watchUrl(id)], { timeout: 60000 }).then(out => describe(JSON.parse(out)));
    infos.set(id, { at: Date.now(), value }); value.catch(() => infos.delete(id));
    if (infos.size > 50) infos.delete(infos.keys().next().value);
    return value;
  }
  const active = () => [...jobs.values()].filter(j => j.state === 'running').length;
  const queued = () => [...jobs.values()].filter(j => j.state === 'queued');
  const view = j => ({ id: j.id, video: j.request.id, format: j.request.format, quality: j.request.quality, state: j.state, step: j.step, percent: j.percent, error: j.error, name: j.name, size: j.size });
  function remove(job) { jobs.delete(job.id); job.kill?.(); fs.rmSync(job.dir, { recursive: true, force: true }); }

  async function work(job) {
    job.state = 'running'; fs.mkdirSync(job.dir, { recursive: true });
    try {
      await run(downloadArgs(job.request, job.dir), { timeout: 2 * 3600e3, onStart: kill => { job.kill = kill; }, onLine: line => Object.assign(job, progress(line)) });
      const name = fs.readdirSync(job.dir).find(f => f.endsWith('.' + job.request.format));
      if (!name) throw Object.assign(new Error('Vidéo en direct ou de plus de 6 heures : téléchargement impossible.'), { shown: true });
      Object.assign(job, { state: 'done', name, size: fs.statSync(path.join(job.dir, name)).size });
    } catch (error) {
      if (!error.shown) console.error(error);
      Object.assign(job, { state: 'error', error: error.shown ? error.message : 'Le téléchargement a échoué.' });
      fs.rmSync(job.dir, { recursive: true, force: true });
    }
    if (!jobs.has(job.id)) fs.rmSync(job.dir, { recursive: true, force: true }); // annulé entre-temps
    job.kill = null; job.ended = Date.now(); next();
  }
  function next() { if (!closed) for (const job of queued()) { if (active() >= running) return; work(job); } }
  function add(body) {
    const wanted = request(body);
    if (!wanted) return [400, { error: 'Vidéo, format ou qualité invalide.' }];
    if (queued().length >= waiting) return [429, { error: 'Trop de téléchargements en attente.' }];
    const disk = fs.statfsSync(dir);
    if (disk.bavail * disk.bsize < minFree) return [507, { error: 'Espace disque insuffisant sur le serveur.' }];
    const id = crypto.randomUUID(), job = { id, request: wanted, dir: path.join(dir, id), state: 'queued', step: '', percent: null, error: '', name: '', size: 0 };
    jobs.set(id, job); next();
    return [201, view(job)];
  }
  function sendFile(res, job) {
    const stream = fs.createReadStream(path.join(job.dir, job.name));
    job.readers = (job.readers || 0) + 1;
    res.on('close', () => { job.readers--; job.ended = Date.now(); stream.destroy(); });
    stream.on('error', () => res.destroy());
    stream.once('open', () => {
      res.writeHead(200, { 'Content-Type': job.request.format === 'mp3' ? 'audio/mpeg' : 'video/mp4', 'Content-Length': job.size, 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="youtube.${job.request.format}"; filename*=UTF-8''${encodeURIComponent(job.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}` });
      stream.pipe(res);
    });
  }
  const server = http.createServer(async (req, res) => {
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      const [, root, id, file] = new URL(req.url, 'http://localhost').pathname.split('/');
      if (root === 'healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('OK'); }
      if (root === 'info' && req.method === 'GET' && VIDEO.test(id || '')) {
        try { return json(200, await info(id)); } catch (error) { return json(422, { error: error.shown ? error.message : 'Lecture de la vidéo impossible.' }); }
      }
      if (root === 'jobs' && !id && req.method === 'POST') {
        let text = ''; for await (const chunk of req) { text += chunk; if (text.length > 4096) return json(413, { error: 'Requête trop longue.' }); }
        let body; try { body = JSON.parse(text); } catch { return json(400, { error: 'Requête invalide.' }); }
        return json(...add(body));
      }
      const job = root === 'jobs' && JOB.test(id || '') && jobs.get(id);
      if (!job) return json(404, { error: 'Ce téléchargement n’existe plus.' });
      if (file === 'file' && req.method === 'GET') return job.state === 'done' ? sendFile(res, job) : json(409, { error: 'Le fichier n’est pas prêt.' });
      if (!file && req.method === 'DELETE') { remove(job); return json(200, { ok: true }); }
      if (!file && req.method === 'GET') return json(200, view(job));
      json(405, { error: 'Méthode indisponible.' });
    } catch (error) { console.error(error); if (!res.headersSent) json(500, { error: 'Une erreur est survenue.' }); else res.destroy(); }
  });
  const sweep = setInterval(() => { for (const job of [...jobs.values()]) if (job.ended && !job.readers && Date.now() - job.ended > keep) remove(job); }, 60000);
  sweep.unref();
  server.on('close', () => { closed = true; clearInterval(sweep); for (const child of children) child.kill(); });
  server.idle = () => !children.size;
  return server;
}

// YouTube change souvent : yt-dlp se met à jour au démarrage puis chaque jour, hors téléchargement. Un échec garde la version en place.
function update() {
  return new Promise(resolve => {
    const child = spawn('/opt/yt-dlp/bin/pip', ['install', '--quiet', '--no-cache-dir', '--disable-pip-version-check', '--upgrade', 'yt-dlp[default]'], { stdio: 'inherit' });
    child.on('error', resolve); child.on('close', resolve);
  });
}
if (require.main === module) {
  const server = createService({ dir: '/tmp/youtube' });
  server.listen(3000, '0.0.0.0', () => console.log('Service YouTube prêt'));
  update();
  let due = Date.now() + 86400e3;
  setInterval(() => { if (Date.now() > due && server.idle()) { due = Date.now() + 86400e3; update(); } }, 60000);
  process.once('SIGTERM', () => { server.close(); server.closeAllConnections(); process.exit(0); });
}
module.exports = { createService, request, downloadArgs, progress, failure, describe };
