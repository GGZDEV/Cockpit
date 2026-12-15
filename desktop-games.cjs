'use strict';
// CO-115 : « Steam Cockpit » côté application Windows — détecter les jeux installés sur ce PC, les lancer et mesurer
// le temps de jeu. La bibliothèque vit sur le serveur Cockpit ; ici, rien ne s'exécute sans l'accord du PC :
// - lanceurs connus (steam://, com.epicgames.launcher://, uplay://…) et pages web : lancés directement ;
// - exécutable ou autre URI : seulement s'il vient de ce PC (scan, « Parcourir… ») ou après confirmation dans une
//   boîte de dialogue native (montrant le chemin exact), mémorisée dans approved-games.json du profil.
// Un serveur compromis ne peut donc pas faire exécuter en silence un programme arbitraire.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');

const KNOWN_SCHEMES = ['steam', 'com.epicgames.launcher', 'goggalaxy', 'uplay', 'origin', 'origin2', 'battlenet', 'itch', 'heroic', 'xbox', 'msxbox', 'minecraft'];
const BLOCKED_SCHEMES = ['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ms-msdt', 'search-ms', 'search', 'ms-officecmd', 'ms-cxh', 'ms-cxh-full'];
const EXE_TYPES = ['.exe', '.lnk', '.url', '.bat', '.cmd'];
// Programmes que Steam installe sans être des jeux.
const STEAM_SKIP = new Set(['228980', '1070560', '1391110', '1628350', '1493710', '2180100', '1826330', '961940', '1580130', '1887720', '250820', '1007']);
const run = (file, args, timeout = 15000) => new Promise(resolve => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, out) => resolve(err && !out ? '' : String(out || ''))));
const exists = p => { try { fs.accessSync(p); return true; } catch { return false; } };
const readText = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const scheme = uri => (/^([a-z][a-z0-9+.-]{1,40}):/i.exec(String(uri || '')) || [])[1]?.toLowerCase() || '';
const absolute = p => /^(?:[a-z]:[\\/]|\\\\[^\\])/i.test(String(p || ''));

// --- Analyse des fichiers des lanceurs (fonctions pures, testées sous Linux) -------------------------------------
// Fichiers VDF/ACF de Steam : paires "clé" "valeur" ; on ne lit que les valeurs utiles.
const vdfValue = (src, key) => { const m = new RegExp('"' + key + '"\\s+"((?:[^"\\\\]|\\\\.)*)"', 'i').exec(src); return m ? m[1].replace(/\\\\/g, '\\') : ''; };
const steamLibraries = (vdf) => [...String(vdf).matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/gi)].map(m => m[1].replace(/\\\\/g, '\\'));
function steamManifest(acf, library) {
  const appid = vdfValue(acf, 'appid'), name = vdfValue(acf, 'name'), dir = vdfValue(acf, 'installdir');
  if (!/^\d+$/.test(appid) || !name || STEAM_SKIP.has(appid) || /^(Proton|Steam Linux Runtime|Steamworks)/i.test(name)) return null;
  return { source: 'steam', externalId: appid, title: name, launch: { type: 'uri', target: 'steam://rungameid/' + appid }, installDir: dir ? path.win32.join(library, 'steamapps', 'common', dir) : '' };
}
function epicManifest(item) {
  let d; try { d = JSON.parse(item); } catch { return null; }
  if (!d?.DisplayName || !d.AppName || d.bIsIncompleteInstall) return null;
  if (Array.isArray(d.AppCategories) && d.AppCategories.length && !d.AppCategories.includes('games')) return null;
  const id = [d.CatalogNamespace, d.CatalogItemId, d.AppName].map(encodeURIComponent).join('%3A');
  return { source: 'epic', externalId: d.AppName, title: d.DisplayName, launch: { type: 'uri', target: `com.epicgames.launcher://apps/${id}?action=launch&silent=true` }, installDir: d.InstallLocation || '' };
}
// Sortie de « reg query … /s » : blocs par clé, lignes « nom  REG_SZ  valeur ».
function regBlocks(out) {
  const blocks = []; let cur = null;
  for (const line of String(out).split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { cur = { key: line.trim(), values: {} }; blocks.push(cur); continue; }
    const m = /^\s+(.+?)\s{2,}REG_\w+\s{2,}(.*)$/.exec(line) || /^\s+(.+?)\s{2,}REG_\w+\s*$/.exec(line);
    if (cur && m) cur.values[m[1].toLowerCase()] = (m[2] || '').trim();
  }
  return blocks;
}
function gogGames(out) {
  return regBlocks(out).map(b => b.values).filter(v => v.gameid && v.gamename && v.exe).map(v => ({
    source: 'gog', externalId: v.gameid, title: v.gamename,
    launch: { type: 'exe', target: v.exe, args: v.launchparam || '', cwd: v.workingdir || v.path || path.win32.dirname(v.exe) }, installDir: v.path || path.win32.dirname(v.exe),
  }));
}
function ubisoftGames(out) {
  return regBlocks(out).filter(b => /\\Installs\\(\d+)$/i.test(b.key) && b.values.installdir).map(b => {
    const id = /\\Installs\\(\d+)$/i.exec(b.key)[1], dir = b.values.installdir.replace(/[\\/]+$/, '');
    return { source: 'ubisoft', externalId: id, title: path.win32.basename(dir.replace(/\//g, '\\')), launch: { type: 'uri', target: `uplay://launch/${id}/0` }, installDir: dir.replace(/\//g, '\\') };
  });
}
// Processus en cours dont l'exécutable est dans le dossier du jeu (comparaison sans casse, séparateurs Windows).
const normDir = d => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\';
const runningIn = (paths, dir) => { const d = normDir(dir); return d.length > 4 && paths.some(p => p.toLowerCase().startsWith(d)); };
// Arguments d'une ligne de commande : mots séparés par des espaces, "entre guillemets" gardés ensemble.
const splitArgs = s => [...String(s || '').matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);

// --- Branchement Electron ----------------------------------------------------------------------------------------
function desktopGames({ app, win, page = win.webContents, isAllowedSender }) {
  const { ipcMain, dialog, shell } = require('electron');
  const approvedFile = path.join(app.getPath('userData'), 'approved-games.json');
  const sessionsFile = path.join(app.getPath('userData'), 'game-sessions.json');
  const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const store = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
  let approved = new Set(load(approvedFile, [])), finished = load(sessionsFile, []);
  if (!Array.isArray(finished)) finished = [];
  const running = new Map(); // id → { startedAt, dir, seen, title }
  let timer = null;
  const fingerprint = l => crypto.createHash('sha256').update(JSON.stringify([l.type, l.target, l.args || '', l.cwd || ''])).digest('hex');
  const approve = l => { approved.add(fingerprint(l)); store(approvedFile, [...approved]); };
  const notify = () => { if (!win.isDestroyed() && !page.isDestroyed()) page.send('meta:games', { running: [...running.keys()], pending: finished.length }); };

  async function scan() {
    if (process.platform !== 'win32') return { games: [], note: 'La détection des jeux installés fonctionne sous Windows.' };
    const found = [], errors = [];
    // Steam : dossier dans le registre, bibliothèques dans libraryfolders.vdf, un appmanifest par jeu.
    try {
      const reg = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
      const steam = (/SteamPath\s+REG_SZ\s+(.+)/i.exec(reg)?.[1] || 'C:\\Program Files (x86)\\Steam').trim().replace(/\//g, '\\');
      const libs = [...new Set([steam, ...steamLibraries(readText(path.join(steam, 'steamapps', 'libraryfolders.vdf')))].map(p => p.replace(/\//g, '\\')))];
      for (const lib of libs) {
        const dir = path.join(lib, 'steamapps'); let files = [];
        try { files = fs.readdirSync(dir).filter(f => /^appmanifest_\d+\.acf$/i.test(f)); } catch { continue; }
        for (const f of files) { const g = steamManifest(readText(path.join(dir, f)), lib); if (g) found.push(g); }
      }
    } catch (e) { errors.push('Steam : ' + e.message); }
    // Epic Games : un manifeste .item par jeu installé.
    try {
      const dir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
      for (const f of (exists(dir) ? fs.readdirSync(dir) : []).filter(f => f.endsWith('.item'))) { const g = epicManifest(readText(path.join(dir, f))); if (g) found.push(g); }
    } catch (e) { errors.push('Epic : ' + e.message); }
    // GOG (registre, jeux installés par GOG Galaxy ou les installateurs hors ligne) et Ubisoft Connect.
    for (const [label, key, parse] of [['GOG', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', gogGames], ['Ubisoft', 'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs', ubisoftGames]]) {
      try { found.push(...parse(await run('reg', ['query', key, '/s']))); } catch (e) { errors.push(label + ' : ' + e.message); }
    }
    // Ce que le PC a trouvé lui-même peut être lancé sans nouvelle question.
    for (const g of found) if (g.launch.type === 'exe') approved.add(fingerprint(g.launch));
    store(approvedFile, [...approved]);
    return { games: found.filter(g => g.launch.type !== 'exe' || exists(g.launch.target)), errors };
  }

  async function pick() {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le jeu à lancer', properties: ['openFile'], filters: [{ name: 'Jeux et raccourcis', extensions: EXE_TYPES.map(e => e.slice(1)) }, { name: 'Tous les fichiers', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0], launch = { type: 'exe', target: file, args: '', cwd: path.dirname(file) };
    approve(launch);
    return { launch, installDir: path.dirname(file), title: path.basename(file, path.extname(file)).replace(/[-_.]+/g, ' ').trim() };
  }

  // Confirmation native : le texte montre exactement ce qui sera exécuté (pas le titre choisi par la page).
  async function confirm(game, l) {
    const what = l.type === 'exe' ? l.target + (l.args ? ' ' + l.args : '') : l.target;
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Lancer', 'Annuler'], defaultId: 1, cancelId: 1, noLink: true, title: 'Lancer un jeu',
      message: 'Autoriser Cockpit à lancer « ' + String(game.title || 'ce jeu').slice(0, 80) + ' » ?', detail: what + '\n\nCette commande vient de la bibliothèque de votre Cockpit. Elle ne sera plus demandée pour ce jeu.' });
    if (r.response !== 0) return false;
    approve(l); return true;
  }

  async function launch(game) {
    const id = String(game?.id || ''), l = game?.launch || {};
    if (!/^[a-f0-9]{16}$/.test(id)) throw Error('Jeu inconnu.');
    if (running.has(id)) return { already: true };
    if (l.type === 'web') {
      const u = new URL(String(l.target || '')); if (!['http:', 'https:'].includes(u.protocol)) throw Error('Adresse invalide.');
      await shell.openExternal(u.href);
    } else if (l.type === 'uri') {
      const s = scheme(l.target);
      if (!s || BLOCKED_SCHEMES.includes(s) || s === 'http' || s === 'https') throw Error('Lien de lancement refusé.');
      if (!KNOWN_SCHEMES.includes(s) && !approved.has(fingerprint(l)) && !await confirm(game, l)) return { cancelled: true };
      await shell.openExternal(String(l.target));
    } else if (l.type === 'exe') {
      const file = String(l.target || ''), ext = path.extname(file).toLowerCase();
      if (!absolute(file) || !EXE_TYPES.includes(ext)) throw Error('Chemin du jeu invalide.');
      if (!exists(file)) throw Error('Fichier introuvable sur ce PC : ' + file);
      if (!approved.has(fingerprint(l)) && !await confirm(game, l)) return { cancelled: true };
      const cwd = absolute(l.cwd) && exists(l.cwd) ? l.cwd : path.dirname(file);
      if (ext === '.exe') {
        const child = spawn(file, splitArgs(l.args), { cwd, detached: true, stdio: 'ignore', windowsHide: false });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
      } else { const err = await shell.openPath(file); if (err) throw Error(err); }
    } else throw Error('Lancement non configuré.');
    // Suivi : processus présents dans le dossier du jeu (ou celui de l'exécutable).
    const dir = absolute(game.installDir) ? game.installDir : l.type === 'exe' ? path.dirname(String(l.target)) : '';
    const startedAt = new Date().toISOString();
    if (dir && process.platform === 'win32') { running.set(id, { startedAt, dir, seen: false, launchedAt: Date.now(), title: game.title }); poll(); }
    else finish(id, startedAt, startedAt); // durée inconnue : on garde au moins « dernier lancement »
    notify();
    return { tracking: !!dir };
  }

  function finish(id, startedAt, endedAt) {
    finished.push({ id, startedAt, endedAt }); finished = finished.slice(-200); store(sessionsFile, finished); notify();
  }
  async function poll() {
    clearTimeout(timer); timer = null;
    if (!running.size) return;
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | ForEach-Object { $_.Path } | Where-Object { $_ }'], 20000);
    const paths = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean), now = Date.now();
    for (const [id, r] of running) {
      if (runningIn(paths, r.dir)) { r.seen = true; r.lastSeen = now; continue; }
      // Le jeu peut mettre du temps à démarrer (mise à jour du lanceur…) : 5 minutes pour apparaître.
      if (!r.seen && now - r.launchedAt < 5 * 60000) continue;
      running.delete(id);
      finish(id, r.startedAt, r.seen ? new Date(r.lastSeen).toISOString() : r.startedAt);
    }
    if (running.size) timer = setTimeout(poll, 15000);
    notify();
  }

  ipcMain.handle('meta:games', async (event, cmd, payload) => {
    if (!isAllowedSender(event)) throw Error('Fenêtre non autorisée.');
    if (cmd === 'state') return { running: [...running.entries()].map(([id, r]) => ({ id, startedAt: r.startedAt, seen: r.seen })), pending: finished.length, platform: process.platform };
    if (cmd === 'scan') return scan();
    if (cmd === 'pick') return pick();
    if (cmd === 'launch') return launch(payload);
    // La page envoie les sessions terminées au serveur puis confirme : elles ne sont retirées qu'ensuite.
    if (cmd === 'sessions') return finished.slice();
    if (cmd === 'ack') { const done = new Set((Array.isArray(payload) ? payload : []).map(s => s && s.id + '|' + s.startedAt)); finished = finished.filter(s => !done.has(s.id + '|' + s.startedAt)); store(sessionsFile, finished); return finished.length; }
    throw Error('Commande inconnue.');
  });
  app.on('before-quit', () => {
    // Cockpit se ferme pendant une partie : la session s'arrête au dernier passage où le jeu tournait.
    for (const [id, r] of running) if (r.seen) finished.push({ id, startedAt: r.startedAt, endedAt: new Date(r.lastSeen).toISOString() });
    running.clear(); clearTimeout(timer); try { store(sessionsFile, finished); } catch {}
  });
}
module.exports = desktopGames;
Object.assign(module.exports, { steamLibraries, steamManifest, epicManifest, regBlocks, gogGames, ubisoftGames, runningIn, splitArgs, KNOWN_SCHEMES });
