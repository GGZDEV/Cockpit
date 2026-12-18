'use strict';
// CO-115/116 : « Steam Cockpit » — bibliothèque de jeux (serveur), détection du PC (application Windows), page Jeux.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const { cleanGame, launchUri } = require('../games.cjs');
const dg = require('../desktop-games.cjs');

async function withServer(fn) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co115-'));
  // Pas de réseau dans les tests : le recoupement en ligne (Steam, Backloggd) est coupé.
  const server = createServer({ serverMode: false, stateDir, gamesOptions: { auto: false, fetch: async () => { throw Error('hors ligne'); } } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (p, opts = {}) => { const r = await fetch(base + '/api/games' + p, { ...opts, headers: { ...(typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...opts.headers } }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers }; };
  try { await fn(call, stateDir); } finally { server.close(); fs.rmSync(stateDir, { recursive: true, force: true }); }
}

test('library: add, list with Steam visuals, edit, favorite, delete', () => withServer(async (call, stateDir) => {
  assert.deepEqual((await call('')).body.games, []);
  const created = await call('', { method: 'POST', body: JSON.stringify({ title: 'Elden Ring', source: 'steam', externalId: '1245620', launch: { type: 'uri', target: 'steam://rungameid/1245620' } }) });
  assert.equal(created.status, 201);
  const g = created.body.game;
  assert.match(g.id, /^[a-f0-9]{16}$/);
  assert.equal(g.playtime, 0);
  assert.match(g.images.cover, /steam\/apps\/1245620\/library_600x900/);
  assert.match(g.images.hero, /library_hero/);
  assert.equal((await call('', { method: 'POST', body: JSON.stringify({ title: 'Doublon', source: 'steam', externalId: '1245620' }) })).status, 409);
  assert.equal((await call('', { method: 'POST', body: JSON.stringify({ title: '  ' }) })).status, 400);
  const edited = await call('/' + g.id, { method: 'PATCH', body: JSON.stringify({ favorite: true, tags: 'RPG, Souls, RPG', notes: 'Ligne 1\nLigne 2', cover: 'https://exemple.fr/c.jpg' }) });
  assert.equal(edited.body.game.favorite, true);
  assert.deepEqual(edited.body.game.tags, ['RPG', 'Souls']);
  assert.equal(edited.body.game.notes, 'Ligne 1\nLigne 2');
  assert.equal(edited.body.game.images.cover, 'https://exemple.fr/c.jpg');
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'games.json'), 'utf8'));
  assert.equal(saved.games.length, 1);
  assert.equal((await call('/' + g.id, { method: 'DELETE' })).status, 200);
  assert.equal((await call('/' + g.id)).status, 404);
}));

test('library: launch targets are cleaned (no javascript:, file:, relative exe)', () => {
  assert.equal(launchUri('javascript:alert(1)'), '');
  assert.equal(launchUri('file:///C:/Windows/System32/calc.exe'), '');
  assert.equal(launchUri('ms-msdt:/id'), '');
  assert.equal(launchUri('https://exemple.fr'), '', 'une page web passe par le type « web »');
  assert.equal(launchUri('com.epicgames.launcher://apps/a%3Ab%3Ac?action=launch'), 'com.epicgames.launcher://apps/a%3Ab%3Ac?action=launch');
  assert.equal(cleanGame({ title: 'x', launch: { type: 'web', target: 'javascript:alert(1)' } }).launch.target, '');
  assert.equal(cleanGame({ title: 'x', launch: { type: 'exe', target: 'jeu.exe' } }).launch.target, '');
  assert.equal(cleanGame({ title: 'x', launch: { type: 'exe', target: 'D:\\Jeux\\Hades\\Hades.exe', args: '-windowed', cwd: 'relatif' } }).launch.cwd, '');
  assert.equal(cleanGame({ title: 'x', launch: { type: 'exe', target: 'D:\\Jeux\\Hades\\Hades.exe' } }).launch.target, 'D:\\Jeux\\Hades\\Hades.exe');
  assert.equal(cleanGame({ title: 'x', source: 'inconnu' }).source, 'other');
  assert.equal(cleanGame({ title: 'x', cover: 'upload:../../etc/passwd' }).cover, undefined, 'un visuel « envoyé » ne se pose que par la route images');
});

test('library: importing a PC scan merges with existing games and refreshes their path', () => withServer(async call => {
  await call('', { method: 'POST', body: JSON.stringify({ title: 'Hades perso', source: 'epic', externalId: 'Min', favorite: true }) });
  const r = await call('/import', { method: 'POST', body: JSON.stringify({ games: [
    { source: 'epic', externalId: 'min', title: 'Hades', launch: { type: 'uri', target: 'com.epicgames.launcher://apps/x?action=launch' }, installDir: 'E:\\Epic\\Hades' },
    { source: 'gog', externalId: '1207658924', title: 'The Witcher', launch: { type: 'exe', target: 'C:\\GOG\\Witcher\\witcher.exe', cwd: 'C:\\GOG\\Witcher' } },
    { source: 'steam', title: '' },
  ] }) });
  assert.deepEqual([r.body.added, r.body.updated], [1, 1]);
  const hades = r.body.games.find(g => g.source === 'epic');
  assert.equal(hades.title, 'Hades perso', 'le titre choisi est gardé');
  assert.equal(hades.favorite, true);
  assert.equal(hades.installDir, 'E:\\Epic\\Hades');
  assert.match(hades.launch.target, /^com\.epicgames/);
}));

test('library: play sessions add up, invalid ones are refused', () => withServer(async call => {
  const { game } = (await call('', { method: 'POST', body: JSON.stringify({ title: 'Celeste' }) })).body;
  const start = Date.now() - 3600000;
  const s = await call('/' + game.id + '/session', { method: 'POST', body: JSON.stringify({ startedAt: new Date(start).toISOString(), endedAt: new Date(start + 5400 * 1000 / 3).toISOString() }) });
  assert.equal(s.body.game.playtime, 1800);
  assert.equal(s.body.game.sessions, 1);
  assert.ok(s.body.game.lastPlayed);
  assert.equal((await call('/' + game.id + '/session', { method: 'POST', body: JSON.stringify({ startedAt: new Date().toISOString(), endedAt: new Date(Date.now() - 1000).toISOString() }) })).status, 400);
  assert.equal((await call('/' + game.id + '/session', { method: 'POST', body: JSON.stringify({ startedAt: new Date(Date.now() - 30 * 86400000).toISOString(), endedAt: new Date().toISOString() }) })).status, 400);
  assert.equal((await call('/' + game.id + '/session', { method: 'POST', body: '{}' })).status, 400);
}));

test('library: uploaded artwork is checked, served and replaced', () => withServer(async (call, stateDir) => {
  const { game } = (await call('', { method: 'POST', body: JSON.stringify({ title: 'Mon jeu' }) })).body;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 1)]);
  assert.equal((await call('/' + game.id + '/image/cover', { method: 'PUT', body: Buffer.from('<svg onload=alert(1)>xxxxxxxx'), headers: { 'Content-Type': 'image/png' } })).status, 415);
  assert.equal((await call('/' + game.id + '/image/cover', { method: 'PUT', body: png, headers: { 'Content-Type': 'image/svg+xml' } })).status, 415);
  const up = await call('/' + game.id + '/image/cover', { method: 'PUT', body: png, headers: { 'Content-Type': 'image/png' } });
  assert.equal(up.status, 200);
  assert.match(up.body.game.images.cover, new RegExp('^/api/games/' + game.id + '/image/cover\\?v='));
  const img = await call('/' + game.id + '/image/cover');
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(img.body, png);
  // Le visuel envoyé survit à une modification qui renvoie la même valeur, et un autre envoi remplace l'ancien fichier.
  const kept = await call('/' + game.id, { method: 'PATCH', body: JSON.stringify({ cover: up.body.game.cover, title: 'Renommé' }) });
  assert.equal(kept.body.game.cover, up.body.game.cover);
  await call('/' + game.id + '/image/cover', { method: 'PUT', body: png, headers: { 'Content-Type': 'image/png' } });
  assert.equal(fs.readdirSync(path.join(stateDir, 'games')).length, 1);
  await call('/' + game.id, { method: 'DELETE' });
  assert.equal(fs.readdirSync(path.join(stateDir, 'games')).length, 0);
}));

test('desktop: Steam libraries and manifests are read, tools skipped', () => {
  const vdf = '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n}';
  assert.deepEqual(dg.steamLibraries(vdf), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
  const acf = '"AppState"\n{\n\t"appid"\t\t"1145360"\n\t"name"\t\t"Hades"\n\t"installdir"\t\t"Hades"\n}';
  assert.deepEqual(dg.steamManifest(acf, 'D:\\SteamLibrary'), { source: 'steam', externalId: '1145360', title: 'Hades', launch: { type: 'uri', target: 'steam://rungameid/1145360' }, installDir: 'D:\\SteamLibrary\\steamapps\\common\\Hades' });
  assert.equal(dg.steamManifest('"appid" "228980" "name" "Steamworks Common Redistributables"', 'C:\\S'), null);
  assert.equal(dg.steamManifest('"appid" "1493710" "name" "Proton Experimental"', 'C:\\S'), null);
});

test('desktop: Epic manifests, GOG and Ubisoft registry entries become launchable games', () => {
  const epic = dg.epicManifest(JSON.stringify({ DisplayName: 'Hades', AppName: 'Min', CatalogNamespace: 'ns', CatalogItemId: 'item', InstallLocation: 'E:\\Epic\\Hades', AppCategories: ['public', 'games', 'applications'] }));
  assert.equal(epic.launch.target, 'com.epicgames.launcher://apps/ns%3Aitem%3AMin?action=launch&silent=true');
  assert.equal(dg.epicManifest(JSON.stringify({ DisplayName: 'Unreal Engine', AppName: 'UE', AppCategories: ['engines'] })), null);
  assert.equal(dg.epicManifest('pas du json'), null);
  const gog = dg.gogGames([
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1207658924',
    '    gameID    REG_SZ    1207658924',
    '    gameName    REG_SZ    The Witcher: Enhanced Edition',
    '    exe    REG_SZ    C:\\GOG Games\\The Witcher\\System\\witcher.exe',
    '    path    REG_SZ    C:\\GOG Games\\The Witcher',
    '    workingDir    REG_SZ    C:\\GOG Games\\The Witcher\\System',
    '    launchParam    REG_SZ    ',
    '', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\Vide'].join('\r\n'));
  assert.equal(gog.length, 1);
  assert.equal(gog[0].title, 'The Witcher: Enhanced Edition');
  assert.equal(gog[0].launch.type, 'exe');
  assert.equal(gog[0].launch.cwd, 'C:\\GOG Games\\The Witcher\\System');
  const ubi = dg.ubisoftGames('HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\5595\r\n    InstallDir    REG_SZ    C:/Ubisoft Games/Assassin\'s Creed Origins/\r\n');
  assert.deepEqual(ubi[0], { source: 'ubisoft', externalId: '5595', title: 'Assassin\'s Creed Origins', launch: { type: 'uri', target: 'uplay://launch/5595/0' }, installDir: 'C:\\Ubisoft Games\\Assassin\'s Creed Origins' });
});

test('desktop: play-time tracking matches processes inside the game folder; args keep quotes', () => {
  const paths = ['C:\\Windows\\explorer.exe', 'D:\\SteamLibrary\\steamapps\\common\\Hades\\x64\\Hades.exe'];
  assert.equal(dg.runningIn(paths, 'd:/steamlibrary/steamapps/common/hades'), true);
  assert.equal(dg.runningIn(paths, 'D:\\SteamLibrary\\steamapps\\common\\Had'), false, 'un dossier voisin au nom proche ne compte pas');
  assert.equal(dg.runningIn(paths, 'C:\\'), false);
  // CO-121 : suivi des jeux lancés hors de Cockpit.
  assert.equal(dg.watchableDir('C:\\Games'), '', 'dossier racine de jeux : trop large');
  assert.equal(dg.watchableDir('D:\\SteamLibrary\\steamapps\\common'), '');
  assert.equal(dg.watchableDir('relatif\\jeu'), '');
  assert.equal(dg.watchableDir('C:\\Jeux\\Celeste\\'), 'c:\\jeux\\celeste\\');
  const watched = [
    { id: 'hades', dir: 'D:\\SteamLibrary\\steamapps\\common\\Hades' },
    { id: 'lol', dir: 'C:\\Riot Games\\League of Legends' }, { id: 'tft', dir: 'C:\\Riot Games\\League of Legends' },
    { id: 'mod', dir: 'C:\\Jeux\\Skyrim' }, { id: 'modorg', dir: 'C:\\Jeux\\Skyrim\\MO2' },
    { id: 'big', dir: 'C:\\Games' }, { id: 'tool', dir: 'C:\\Jeux\\Tool' },
  ];
  assert.deepEqual([...dg.autoMatches([
    'D:\\SteamLibrary\\steamapps\\common\\Hades\\x64\\Hades.exe',
    'C:\\Riot Games\\League of Legends\\LeagueClient.exe',
    'C:\\Jeux\\Skyrim\\MO2\\ModOrganizer.exe',
    'C:\\Games\\Other\\Other.exe',
    'C:\\Jeux\\Tool\\CrashHandler.exe',
  ], watched)].sort(), ['hades', 'modorg'], 'dossier le plus proche, dossiers partagés ou génériques et outils ignorés');
  assert.deepEqual(dg.splitArgs('-L "C:\\Roms\\Super Game.sfc" --fullscreen'), ['-L', 'C:\\Roms\\Super Game.sfc', '--fullscreen']);
});

test('desktop: the game bridge ships in the Windows app and is wired in the window', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(require('../windows-app.cjs').SHELL_FILES.includes('desktop-games.cjs'), 'un changement du pont réclame un nouvel exe');
  assert.match(read('scripts/build-windows.js'), /'desktop-games\.cjs'/);
  // CO-114 : la page vit dans une vue sous la barre de titre ; le pont lui écrit directement (page), pas à la fenêtre.
  assert.match(read('desktop.cjs'), /require\('\.\/desktop-games\.cjs'\)\(\{ app, win, page, isAllowedSender: fromPage \}\)/);
  assert.match(read('desktop-games.cjs'), /page\.send\('meta:games'/);
  assert.match(read('desktop-preload.cjs'), /games:\{/);
});

test('page: helpers for play time, dates, search, sort and Steam ids', async () => {
  const { formatPlaytime, formatLastPlayed, filterGames, steamAppId, playability } = await import('../public/games.js');
  assert.equal(formatPlaytime(0), 'Jamais joué');
  assert.equal(formatPlaytime(25 * 60), '25 min');
  assert.equal(formatPlaytime(5400), '1,5 h');
  assert.equal(formatPlaytime(3600 * 123), '123 h');
  const now = new Date(2026, 11, 15, 20).getTime();
  assert.equal(formatLastPlayed(new Date(2026, 11, 15, 9).toISOString(), now), 'Aujourd’hui');
  assert.equal(formatLastPlayed(new Date(2026, 11, 14, 23).toISOString(), now), 'Hier');
  assert.equal(formatLastPlayed(new Date(2026, 11, 11).toISOString(), now), 'Il y a 4 jours');
  assert.equal(formatLastPlayed('', now), 'Jamais');
  const games = [
    { id: 'a', title: 'Zelda', source: 'emulator', playtime: 10, lastPlayed: '2026-12-01T00:00:00Z', tags: ['Nintendo'], launch: { type: 'exe', target: 'C:\\x.exe' } },
    { id: 'b', title: 'Éclipse', source: 'steam', playtime: 500, favorite: true, launch: { type: 'uri', target: 'steam://rungameid/1' } },
    { id: 'c', title: 'Celeste', source: 'steam', playtime: 0, lastPlayed: '2026-12-10T00:00:00Z', launch: { type: 'uri', target: 'steam://rungameid/2' } },
    { id: 'd', title: 'Caché', source: 'other', hidden: true, launch: {} },
  ];
  assert.deepEqual(filterGames(games, { sort: 'name' }).map(g => g.id), ['c', 'b', 'a']);
  assert.deepEqual(filterGames(games, { sort: 'recent' }).map(g => g.id), ['c', 'a', 'b']);
  assert.deepEqual(filterGames(games, { sort: 'playtime' }).map(g => g.id), ['b', 'a', 'c']);
  assert.deepEqual(filterGames(games, { query: 'eclipse' }).map(g => g.id), ['b'], 'recherche sans accents');
  assert.deepEqual(filterGames(games, { query: 'ninten' }).map(g => g.id), ['a'], 'recherche dans les étiquettes');
  assert.deepEqual(filterGames(games, { filter: 'favorites' }).map(g => g.id), ['b']);
  assert.deepEqual(filterGames(games, { source: 'steam', sort: 'name' }).map(g => g.id), ['c', 'b']);
  assert.equal(steamAppId('https://store.steampowered.com/app/1145360/Hades/'), '1145360');
  assert.equal(steamAppId('steam://rungameid/570'), '570');
  assert.equal(steamAppId('Hades'), '');
  assert.equal(playability(games[0], false).ok, false, 'un exécutable demande l’application Windows');
  assert.equal(playability(games[0], true).ok, true);
  assert.equal(playability(games[1], false).ok, true, 'un lien steam:// marche aussi dans le navigateur');
  assert.equal(playability(games[3], true).ok, false);
});

test('page: Jeux is a full page of the dock, with its styles', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/app.js'), /games: \['Jeux', [^\]]+'x:gamepad'\]/);
  assert.match(read('public/app.js'), /if \(page === 'games'\) gamesUI\.enter\(\); else gamesUI\.leave\(\);/);
  assert.match(read('public/shell.js'), /page === 'games' && home/);
  assert.match(read('public/index.html'), /href="games\.css"/);
  assert.match(read('public/preferences.js'), /'tv','games','system'/);
});

// --- CO-116 : collection automatique ------------------------------------------------------------------------------
const meta = require('../games-meta.cjs');
const { createGames, sameDir } = require('../games.cjs');

test('collection: a scan marks missing games as uninstalled, only for detectors that ran, and keeps their history', () => withServer(async call => {
  const scan = (games, extra = {}) => call('/import', { method: 'POST', body: JSON.stringify({ games, ...extra }) });
  const hades = { source: 'steam', externalId: '1145360', title: 'Hades', launch: { type: 'uri', target: 'steam://rungameid/1145360' }, installDir: 'D:\\SteamLibrary\\steamapps\\common\\Hades', detectedBy: 'steam' };
  const celeste = { source: 'local', externalId: 'c:\\jeux\\celeste 1.3.1.2', title: 'Celeste', launch: { type: 'exe', target: 'C:\\Jeux\\Celeste 1.3.1.2\\Celeste.exe' }, installDir: 'C:\\Jeux\\Celeste 1.3.1.2', detectedBy: 'folder', autoTitle: true };
  const usb = { ...celeste, externalId: 'e:\\jeux\\ufo 50', title: 'UFO 50', launch: { type: 'exe', target: 'E:\\Jeux\\UFO 50\\ufo50.exe' }, installDir: 'E:\\Jeux\\UFO 50' };
  let r = await scan([hades, celeste, usb], { scanned: ['steam', 'folder'], roots: ['C:\\Jeux', 'E:\\Jeux'] });
  assert.deepEqual([r.body.added, r.body.uninstalled], [3, 0]);
  const id = r.body.games.find(g => g.title === 'Hades').id;
  await call('/' + id, { method: 'PATCH', body: JSON.stringify({ rating: 9, status: 'finished', notes: 'Fini 2 fois' }) });
  // Steam n'a pas pu être lu (pas dans « scanned ») : Hades reste installé ; le disque E: est débranché : UFO 50 aussi.
  r = await scan([], { scanned: ['folder'], roots: ['C:\\Jeux'] });
  assert.equal(r.body.uninstalled, 1);
  const byTitle = t => r.body.games.find(g => g.title === t);
  assert.equal(byTitle('Celeste').installed, false);
  assert.ok(byTitle('Celeste').uninstalledAt);
  assert.equal(byTitle('Hades').installed, true);
  assert.equal(byTitle('UFO 50').installed, true);
  // Hades désinstallé : il garde note, statut et notes ; le bouton devient « Installer ».
  r = await scan([], { scanned: ['steam'] });
  const h = r.body.games.find(g => g.title === 'Hades');
  assert.deepEqual([h.installed, h.rating, h.status, h.notes], [false, 9, 'finished', 'Fini 2 fois']);
  // Réinstallé (même dans un autre dossier) : de nouveau installé, sans doublon.
  r = await scan([{ ...celeste, installDir: 'C:\\Jeux\\Celeste 1.3.1.2', launch: { type: 'exe', target: 'C:\\Jeux\\Celeste 1.3.1.2\\Celeste.exe' } }], { scanned: ['folder'], roots: ['C:\\Jeux'] });
  assert.deepEqual([r.body.added, r.body.updated], [0, 1]);
  const c = r.body.games.find(g => g.title === 'Celeste');
  assert.equal(c.installed, true); assert.equal(c.uninstalledAt, undefined);
  assert.equal(r.body.games.length, 3);
}));

test('collection: a removed game is not re-added by the next scan, unless chosen by hand or restored', () => withServer(async call => {
  const scan = body => call('/import', { method: 'POST', body: JSON.stringify(body) });
  const tool = { source: 'local', externalId: 'c:\\jeux\\outil', title: 'Outil', launch: { type: 'exe', target: 'C:\\Jeux\\Outil\\outil.exe' }, installDir: 'C:\\Jeux\\Outil', detectedBy: 'folder' };
  const { games } = (await scan({ games: [tool], scanned: ['folder'], roots: ['C:\\Jeux'] })).body;
  assert.equal((await call('/' + games[0].id, { method: 'DELETE' })).status, 200);
  assert.equal((await scan({ games: [tool], scanned: ['folder'], roots: ['C:\\Jeux'] })).body.added, 0);
  assert.equal((await call('/settings')).body.settings.ignored, 2);
  assert.equal((await scan({ games: [tool], manual: true })).body.added, 1, 'coché dans la fenêtre de détection');
  await call('/' + (await call('')).body.games[0].id, { method: 'DELETE' });
  await call('/settings', { method: 'PUT', body: JSON.stringify({ clearIgnored: true }) });
  assert.equal((await scan({ games: [tool], scanned: ['folder'], roots: ['C:\\Jeux'] })).body.added, 1);
}));

test('collection: same folder seen by two detectors is one game; Steam play time is read from the PC', () => withServer(async call => {
  const scan = body => call('/import', { method: 'POST', body: JSON.stringify(body) });
  await call('', { method: 'POST', body: JSON.stringify({ title: 'Brotato', source: 'other', launch: { type: 'exe', target: 'C:\\Jeux\\Brotato\\Brotato.exe' }, installDir: 'C:\\Jeux\\Brotato' }) });
  let r = await scan({ games: [{ source: 'local', externalId: 'c:\\jeux\\brotato\\bin', title: 'Brotato', installDir: 'C:\\Jeux\\Brotato\\bin', launch: { type: 'exe', target: 'C:\\Jeux\\Brotato\\bin\\b.exe' }, detectedBy: 'gamebar' }], scanned: ['gamebar'] });
  assert.deepEqual([r.body.added, r.body.updated], [0, 1]);
  r = await scan({ games: [{ source: 'riot', externalId: 'lol', title: 'League of Legends', installDir: 'C:\\Riot Games\\League of Legends', launch: { type: 'exe', target: 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe' }, detectedBy: 'riot' },
    { source: 'riot', externalId: 'tft', title: 'Teamfight Tactics', installDir: 'C:\\Riot Games\\League of Legends', launch: { type: 'exe', target: 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe' }, detectedBy: 'riot' }], scanned: ['riot'] });
  assert.equal(r.body.added, 2, 'LoL et TFT partagent un dossier mais restent deux jeux');
  assert.ok(sameDir('C:\\Jeux\\Brotato', 'c:/jeux/brotato/bin'));
  assert.ok(!sameDir('C:\\Jeux', 'C:\\Jeux\\Brotato'), 'un dossier de jeux n’est pas un jeu');
  assert.ok(!sameDir('D:\\SteamLibrary\\steamapps\\common', 'D:\\SteamLibrary\\steamapps\\common\\Hades'));
  await scan({ games: [{ source: 'steam', externalId: '570', title: 'Dota 2', launch: { type: 'uri', target: 'steam://rungameid/570' }, detectedBy: 'steam' }], scanned: ['steam'], steam: { steamId: '76561197960287930', apps: [{ appid: '570', minutes: 600, lastPlayed: 1765000000 }] } });
  r = await call('');
  const dota = r.body.games.find(g => g.externalId === '570');
  assert.equal(dota.playtime, 36000, 'temps de jeu Steam (10 h)');
  assert.equal(dota.lastPlayed, new Date(1765000000 * 1000).toISOString());
  assert.equal(r.body.settings.steamId, '76561197960287930');
}));

test('collection: rating, status, installed state and settings are validated; the Steam key never goes back to the page', () => withServer(async (call, stateDir) => {
  const { game } = (await call('', { method: 'POST', body: JSON.stringify({ title: 'Outer Wilds', source: 'other', steamAppId: '753640', installed: false }) })).body;
  assert.deepEqual([game.installed, game.steamAppId, game.metaMatch], [false, '753640', 'manual']);
  assert.equal(game.uninstalledAt, undefined, 'jamais installé : pas « désinstallé »');
  assert.match(game.images.cover, /753640/, 'visuels de la fiche Steam associée');
  assert.equal((await call('', { method: 'POST', body: JSON.stringify({ title: 'Doublon', steamAppId: '753640' }) })).status, 409);
  let g = (await call('/' + game.id, { method: 'PATCH', body: JSON.stringify({ rating: 42, status: 'nimporte' }) })).body.game;
  assert.deepEqual([g.rating, g.status], [10, '']);
  g = (await call('/' + game.id, { method: 'PATCH', body: JSON.stringify({ installed: true }) })).body.game;
  assert.equal(g.installed, true);
  g = (await call('/' + game.id, { method: 'PATCH', body: JSON.stringify({ installed: false }) })).body.game;
  assert.ok(g.uninstalledAt);
  assert.equal((await call('/settings', { method: 'PUT', body: JSON.stringify({ steamApiKey: 'pas-une-cle' }) })).status, 400);
  assert.equal((await call('/settings', { method: 'PUT', body: JSON.stringify({ steamId: '123' }) })).status, 400);
  const s = (await call('/settings', { method: 'PUT', body: JSON.stringify({ steamApiKey: 'ABCDEF0123456789ABCDEF0123456789', folders: ['C:\\Jeux\\', 'relatif', 'D:\\Games'], autoScan: false }) })).body.settings;
  assert.deepEqual(s.folders, ['C:\\Jeux', 'D:\\Games']);
  assert.equal(s.steamKey, true); assert.equal(s.autoScan, false);
  assert.equal(s.autoTrack, true, 'suivi hors Cockpit actif par défaut');
  assert.equal((await call('/settings', { method: 'PUT', body: JSON.stringify({ autoTrack: false }) })).body.settings.autoTrack, false);
  assert.doesNotMatch(JSON.stringify((await call('')).body), /ABCDEF0123/);
  assert.equal(fs.statSync(path.join(stateDir, 'games.json')).mode & 0o777, 0o600);
  assert.equal((await call('/steam/sync', { method: 'POST' })).status, 400, 'SteamID inconnu');
}));

test('collection: old library files keep working', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co116-'));
  fs.writeFileSync(path.join(dir, 'games.json'), JSON.stringify({ games: [{ id: 'aaaaaaaaaaaaaaaa', title: 'Vieux', source: 'steam', externalId: '620', launch: { type: 'uri', target: 'steam://rungameid/620' }, tags: [], playtime: 60 }] }));
  const lib = createGames({ stateDir: dir, auto: false, fetch: async () => { throw Error('hors ligne'); } });
  const [g] = lib.list();
  assert.equal(g.title, 'Vieux'); assert.equal(g.playtime, 60); assert.equal(g.installedNow, false);
  assert.match(g.images.cover, /\/620\//);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Faux Steam et Backloggd : réponses enregistrées (formes réelles, contenu réduit).
function fakeWeb(calls = []) {
  const items = {
    504230: { type: 0, name: 'Celeste' }, 1092840: { type: 11, name: 'Celeste Soundtrack', related_items: { parent_appid: 504230 } },
    588650: { type: 0, name: 'Dead Cells' }, 2219830: { type: 4, name: 'Dead Cells: Return to Castlevania', related_items: { parent_appid: 588650 } },
    365670: { type: 6, name: 'Blender' }, 1617400: { type: 0, name: 'The Bazaar' },
  };
  const search = { celeste: [504230, 1092840], 'dead cells return to castlevania': [2219830], blender: [365670], 'the bazaar': [1617400] };
  return async (url, opts = {}) => {
    calls.push(String(url)); const u = new URL(url), ok = body => ({ ok: true, status: 200, json: async () => body, text: async () => body });
    if (opts.method === 'HEAD') return { ok: /logo\.png$/.test(u.pathname) && u.pathname.includes('504230') };
    if (u.pathname === '/api/storesearch/') return ok({ items: (search[u.searchParams.get('term').toLowerCase()] || []).map(id => ({ type: 'app', id, name: items[id].name, tiny_image: 'https://x/' + id + '.jpg' })) });
    if (u.pathname === '/IStoreService/GetTagList/v1/') return ok({ response: { tags: [{ tagid: 1, name: 'Plateforme' }] } });
    if (u.pathname === '/IStoreBrowseService/GetItems/v1/') {
      const ids = JSON.parse(u.searchParams.get('input_json')).ids.map(i => i.appid);
      return ok({ response: { store_items: ids.filter(id => items[id]).map(id => ({ success: 1, appid: id, item_type: 0, id, ...items[id], tagids: [1],
        basic_info: { short_description: 'Aidez <b>Madeline</b>.', developers: [{ name: 'Maddy Makes Games' }] }, release: { steam_release_date: 1516838400 },
        reviews: { summary_filtered: { review_count: 100, percent_positive: 97, review_score_label: 'extrêmement positives' } },
        assets: { asset_url_format: `steam/apps/${id}/abc/\${FILENAME}?t=1`, library_capsule_2x: 'library_600x900_2x.jpg', library_hero: 'library_hero.jpg', header: 'header.jpg' },
        screenshots: { all_ages_screenshots: [{ filename: `steam/apps/${id}/ss_1.jpg?t=1` }] },
        trailers: { highlights: [{ trailer_name: 'Launch', trailer_url_format: 'steam/apps/${FILENAME}?t=1', screenshot_full: '256706951/movie_full.jpg', microtrailer: [{ filename: `${id}/1/a/1/microtrailer.mp4`, type: 'video/mp4' }], adaptive_trailers: [{ cdn_path: `${id}/1/a/1/hls_264_master.m3u8`, encoding: 'hls_h264' }] }] } })) } });
    }
    if (u.pathname === '/api/appdetails') { const id = u.searchParams.get('appids'); return ok({ [id]: { success: true, data: { about_the_game: '<p>Long</p>', genres: [{ description: 'Indépendant' }], metacritic: { score: 88, url: 'https://www.metacritic.com/game/celeste' } } } }); }
    if (u.pathname === '/autocomplete.json') { const q = u.searchParams.get('query').toLowerCase(); return ok({ suggestions: q.includes('teamfight') ? [{ value: 'Teamfight Tactics', data: { slug: 'teamfight-tactics', title: 'Teamfight Tactics', year: '2019' } }] : q === 'celeste' ? [{ value: 'Celeste', data: { slug: 'celeste', title: 'Celeste' } }] : [] }); }
    if (u.pathname.startsWith('/games/')) return ok(`<script type="application/ld+json">{"@type":"AggregateRating","itemReviewed":{"@type":"Game","name":"X","image":"https://images.igdb.com/igdb/image/upload/t_cover_big/abc.jpg"},"ratingValue":"4.2678","ratingCount":"84875"}</script>`);
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}

test('collection: games from folders and launchers are matched with Steam (games only) and Backloggd in the background', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co116-'));
  const lib = createGames({ stateDir: dir, auto: false, fetch: fakeWeb(), spacing: {} });
  const folder = (t, d) => ({ source: 'local', externalId: 'c:\\jeux\\' + d, title: t, launch: { type: 'exe', target: 'C:\\Jeux\\' + d + '\\a.exe' }, installDir: 'C:\\Jeux\\' + d, detectedBy: 'folder', autoTitle: true });
  const r = lib.importMany({ games: [folder('Celeste', 'celeste'), folder('Dead Cells Return to Castlevania', 'dc'), { source: 'riot', externalId: 'tft', title: 'Teamfight Tactics', launch: { type: 'exe', target: 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe' }, installDir: 'C:\\Riot Games\\League of Legends', detectedBy: 'riot' }],
    candidates: [{ source: 'local', externalId: 'c:\\program files\\blender', title: 'Blender', installDir: 'C:\\Program Files\\Blender', launch: { type: 'exe', target: 'C:\\Program Files\\Blender\\blender.exe' } }, { source: 'local', externalId: 'c:\\tempo\\the bazaar', title: 'The Bazaar', installDir: 'C:\\Tempo\\The Bazaar', launch: { type: 'exe', target: 'C:\\Tempo\\The Bazaar\\TheBazaar.exe' } }],
    scanned: ['folder', 'riot'], roots: ['C:\\Jeux'] });
  assert.equal(r.suggestions.length, 2);
  await lib.kick(true); await lib.idle();
  const games = lib.list(), t = x => games.find(g => g.title === x);
  assert.equal(t('Celeste').steamAppId, '504230', 'le jeu, pas sa bande-son');
  assert.equal(t('Celeste').meta.reviews.percent, 97);
  assert.deepEqual(t('Celeste').meta.tags, ['Plateforme']);
  assert.match(t('Celeste').images.cover, /store_item_assets\/steam\/apps\/504230\/abc\/library_600x900_2x\.jpg/, 'adresse à jour (avec empreinte)');
  assert.equal(t('Dead Cells').steamAppId, '588650', 'extension → jeu parent, titre du dossier remplacé');
  assert.equal(t('Teamfight Tactics').steamAppId, undefined);
  assert.match(t('Teamfight Tactics').images.cover, /igdb.*t_cover_big_2x/, 'jaquette IGDB par Backloggd');
  assert.equal(t('Teamfight Tactics').meta.backloggd.rating, 4.27);
  assert.ok(t('The Bazaar'), 'programme installé reconnu comme jeu par Steam');
  assert.equal(t('Blender'), undefined, 'un logiciel n’est pas ajouté');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('collection: game details add Metacritic, verified logo and trailers; owned Steam games come with the Web API', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co116-')), calls = [];
  const web = fakeWeb(calls);
  const fetch = async (url, o) => /GetOwnedGames/.test(url) && calls.push(String(url)) ? { ok: true, status: 200, json: async () => ({ response: { games: [{ appid: 504230, name: 'Celeste', playtime_forever: 120, rtime_last_played: 1765000000 }, { appid: 1617400, name: 'The Bazaar', playtime_forever: 0 }] } }) } : web(url, o);
  const lib = createGames({ stateDir: dir, auto: false, fetch, spacing: {}, env: {} });
  lib.updateSettings({ steamApiKey: 'ABCDEF0123456789ABCDEF0123456789', steamId: '76561197960287930' });
  lib.create({ title: 'Celeste', source: 'steam', externalId: '504230' });
  const r = await lib.steamSync();
  assert.deepEqual([r.added, r.updated, r.owned], [1, 1, 2]);
  assert.ok(calls.some(u => /key=ABCDEF/.test(u) && /steamid=76561197960287930/.test(u)));
  const bazaar = lib.list().find(g => g.title === 'The Bazaar');
  assert.deepEqual([bazaar.installed, bazaar.uninstalledAt], [false, undefined], 'possédé, jamais installé');
  const m = createGames({ stateDir: dir, auto: false, fetch, spacing: {} });
  const res = { writeHead() {}, end() {} }; let out;
  await m.handle({ method: 'GET', headers: {} }, res, new URL('http://x/api/games/' + lib.list().find(g => g.title === 'Celeste').id + '/details'), (_r, status, body) => { out = { status, body }; });
  const g = out.body.game;
  assert.equal(g.meta.metacritic.score, 88);
  assert.deepEqual(g.meta.genres, ['Indépendant']);
  assert.match(g.images.logo, /504230\/logo\.png/);
  assert.match(g.meta.trailers[0].micro, /^https:\/\/video\.akamai\.steamstatic\.com\/store_trailers\/504230\/.*microtrailer\.mp4$/);
  assert.equal(g.playtime, 7200, 'temps de jeu Steam (2 h)');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('meta: names compare without accents, marks or punctuation; DLC and soundtracks are not games', () => {
  assert.equal(meta.normName('STAR WARS: Galactic Racer™'), 'star wars galactic racer');
  assert.equal(meta.bestMatch('Star Wars Galactic Racer', [{ name: 'STAR WARS: Galactic Racer™' }])?.name, 'STAR WARS: Galactic Racer™');
  assert.equal(meta.bestMatch('Hades', [{ name: 'Hades II' }], { strict: true }), null);
  assert.equal(meta.bestMatch('Rogue Legacy', [{ name: 'Rogue Legacy 2' }]), null, 'pas la suite à la place du jeu');
  assert.equal(meta.bestMatch('Dead Cells Return to Castlevania', [{ name: 'Dead Cells' }])?.name, 'Dead Cells');
  assert.equal(meta.stripHtml('<p>Un &amp; deux<br>trois</p>'), 'Un & deux\ntrois');
  assert.equal(meta.backloggdPage('<html>rien</html>'), null);
  assert.equal(meta.storeItem({ success: 2 }), null);
});

test('desktop: Steam account and play time, folder names, main executable, Riot, Game Bar and installed programs', () => {
  const login = '"users"\n{\n\t"76561197960287930"\n\t{\n\t\t"AccountName"\t\t"moi"\n\t\t"MostRecent"\t\t"1"\n\t}\n\t"76561197960287931"\n\t{\n\t\t"MostRecent"\t\t"0"\n\t}\n}';
  assert.equal(dg.steamAccount(login), '76561197960287930');
  const local = '"UserLocalConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"apps"\n\t\t\t\t{\n\t\t\t\t\t"570"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t\t"1765000000"\n\t\t\t\t\t\t"Playtime"\t\t"600"\n\t\t\t\t\t}\n\t\t\t\t\t"228980"\n\t\t\t\t\t{\n\t\t\t\t\t\t"Playtime"\t\t"5"\n\t\t\t\t\t}\n\t\t\t\t\t"440"\n\t\t\t\t\t{\n\t\t\t\t\t\t"cloud"\t\t"1"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}';
  assert.deepEqual(dg.steamPlaytimes(local), [{ appid: '570', minutes: 600, lastPlayed: 1765000000 }]);
  for (const [a, b] of [['Brotato (build 9832874) - P2P', 'Brotato'], ['Celeste 1.3.1.2', 'Celeste'], ['STAR.WARS.Galactic.Racer-InsaneRamZes', 'STAR WARS Galactic Racer'], ['UFO.50-GoldBerg', 'UFO 50'], ['Rogue Legacy 2', 'Rogue Legacy 2'], ['Hollow Knight v1.5.78', 'Hollow Knight'], ['Half-Life 2', 'Half-Life 2'], ['Celeste - Farewell', 'Celeste - Farewell']]) assert.equal(dg.cleanTitle(a), b);
  assert.equal(dg.pickExe([{ rel: 'unins000.exe', size: 3e6 }, { rel: 'UnityCrashHandler64.exe', size: 2e6 }, { rel: 'Celeste.exe', size: 5e6 }, { rel: '_Redist\\dxsetup.exe', size: 1e6 }], 'Celeste'), 'Celeste.exe');
  assert.equal(dg.pickExe([{ rel: 'PhantomBlade.exe', size: 3e5 }, { rel: 'PhantomBlade\\Binaries\\Win64\\PhantomBlade-Win64-Shipping.exe', size: 9e7 }, { rel: 'Engine\\x\\CrashReportClient.exe', size: 2e7 }], 'Phantom Blade Zero'), 'PhantomBlade\\Binaries\\Win64\\PhantomBlade-Win64-Shipping.exe');
  assert.equal(dg.pickExe([{ rel: 'setup.exe', size: 1e6 }], 'X'), '');
  assert.equal(dg.gameRoot('C:\\Jeux\\Phantom\\PhantomBlade\\Binaries\\Win64\\a.exe'), 'C:\\Jeux\\Phantom\\PhantomBlade');
  assert.equal(dg.riotSetting('product_install_full_path: "C:/Riot Games/League of Legends"\nproduct_install_root: "C:/Riot Games"'), 'C:/Riot Games/League of Legends');
  const riot = dg.riotGames(JSON.stringify({ rc_default: 'C:/Riot Games/Riot Client/RiotClientServices.exe' }), [{ product: 'league_of_legends', patchline: 'live', dir: 'C:/Riot Games/League of Legends' }]);
  assert.deepEqual(riot.map(g => g.title), ['League of Legends', 'Teamfight Tactics']);
  assert.equal(riot[1].launch.args, '--launch-product=league_of_legends --launch-patchline=live');
  assert.equal(riot[1].installDir, 'C:\\Riot Games\\League of Legends');
  assert.deepEqual(dg.riotGames('{}', [{ product: 'valorant', dir: 'C:/x' }]), [], 'sans Riot Client, rien à lancer');
  const bar = dg.gameBarGames(['HKEY_CURRENT_USER\\System\\GameConfigStore\\Children\\0b1', '    MatchedExeFullPath    REG_SZ    C:\\Jeux\\Broforce\\Broforce_beta.exe',
    'HKEY_CURRENT_USER\\System\\GameConfigStore\\Children\\0b2', '    MatchedExeFullPath    REG_SZ    C:\\Program Files (x86)\\Steam\\steamapps\\common\\Hades\\Hades.exe',
    'HKEY_CURRENT_USER\\System\\GameConfigStore\\Children\\0b3', '    MatchedExeFullPath    REG_SZ    C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'HKEY_CURRENT_USER\\System\\GameConfigStore\\Children\\0b4', '    MatchedExeFullPath    REG_SZ    D:\\Games\\Phantom\\Binaries\\Win64\\Phantom-Win64-Shipping.exe'].join('\r\n'));
  assert.deepEqual(bar.map(g => [g.title, g.installDir]), [['Broforce', 'C:\\Jeux\\Broforce'], ['Phantom', 'D:\\Games\\Phantom']]);
  const unin = dg.uninstallGames(['HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TheBazaar', '    DisplayName    REG_SZ    The Bazaar', '    InstallLocation    REG_SZ    C:\\Program Files\\Tempo\\The Bazaar\\', '    Publisher    REG_SZ    Tempo Storm', '    DisplayIcon    REG_SZ    "C:\\Program Files\\Tempo\\The Bazaar\\TheBazaar.exe",0',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Chrome', '    DisplayName    REG_SZ    Google Chrome', '    InstallLocation    REG_SZ    C:\\Program Files\\Google\\Chrome',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Indie', '    DisplayName    REG_SZ    Mon Jeu Indé 1.2', '    InstallLocation    REG_SZ    D:\\Indie\\MonJeu', '    Publisher    REG_SZ    Studio Inconnu',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KB', '    DisplayName    REG_SZ    Microsoft Visual C++ 2015 Redistributable', '    InstallLocation    REG_SZ    C:\\x'].join('\r\n'));
  assert.deepEqual(unin.games.map(g => [g.title, g.icon]), [['The Bazaar', 'C:\\Program Files\\Tempo\\The Bazaar\\TheBazaar.exe']], 'éditeur de jeux connu');
  assert.deepEqual(unin.candidates.map(g => g.title), ['Mon Jeu Indé'], 'à confirmer par Steam ou à la main');
});

test('page: install state, filters, ratings and Steam install button', async () => {
  const { filterGames, playability, stars, communityScore, installed } = await import('../public/games.js');
  const games = [
    { id: 'a', title: 'Hades', source: 'steam', externalId: '1145360', installed: false, uninstalledAt: '2026-12-01T00:00:00Z', rating: 9, status: 'finished', launch: { type: 'uri', target: 'steam://rungameid/1145360' }, meta: { reviews: { percent: 98 } } },
    { id: 'b', title: 'Celeste', source: 'local', installed: true, rating: 6, launch: { type: 'exe', target: 'C:\\Jeux\\Celeste\\Celeste.exe' }, meta: { backloggd: { rating: 4.27 } } },
    { id: 'c', title: 'LoL', source: 'riot', installed: false, launch: { type: 'exe', target: 'C:\\Riot\\RiotClientServices.exe' } },
  ];
  assert.deepEqual(filterGames(games, { filter: 'installed' }).map(g => g.id), ['b']);
  assert.deepEqual(filterGames(games, { filter: 'missing', sort: 'name' }).map(g => g.id), ['a', 'c']);
  assert.deepEqual(filterGames(games, { filter: 'finished' }).map(g => g.id), ['a']);
  assert.deepEqual(filterGames(games, { sort: 'rating' }).map(g => g.id), ['a', 'b', 'c']);
  assert.equal(communityScore(games[1]), 85);
  assert.deepEqual(filterGames(games, { sort: 'community' }).map(g => g.id), ['a', 'b', 'c']);
  assert.deepEqual(playability(games[0], false), { ok: true, install: 'steam://install/1145360' });
  assert.deepEqual(playability(games[2], true), { ok: false, reason: 'Non installé' });
  assert.equal(installed(games[1]), true);
  assert.equal(stars(9), '★★★★½'); assert.equal(stars(0), '');
});

test('games page: CO-121 filters by status and rating, sort direction keeps missing values last', async () => {
  const { filterGames } = await import('../public/games.js');
  const games = [
    { id: 'a', title: 'Hades', status: 'finished', rating: 9, playtime: 3600, lastPlayed: '2026-12-01T00:00:00Z' },
    { id: 'b', title: 'Celeste', status: 'abandoned', rating: 5, playtime: 600 },
    { id: 'c', title: 'Outer Wilds', status: 'backlog' },
    { id: 'd', title: 'Balatro', status: 'playing', rating: 8, playtime: 90000, lastPlayed: '2026-12-10T00:00:00Z' },
    { id: 'e', title: 'Tunic' },
  ];
  const ids = o => filterGames(games, o).map(g => g.id);
  assert.deepEqual(ids({ status: 'backlog' }), ['c']);
  assert.deepEqual(ids({ status: 'abandoned' }), ['b']);
  assert.deepEqual(ids({ status: 'none' }), ['e']);
  assert.deepEqual(ids({ status: 'never', sort: 'name' }), ['c', 'e'], 'jamais lancé');
  assert.deepEqual(ids({ rating: 'min:8', sort: 'name' }), ['d', 'a']);
  assert.deepEqual(ids({ rating: 'none', sort: 'name' }), ['c', 'e']);
  assert.deepEqual(ids({ status: 'playing', rating: 'min:9' }), [], 'filtres combinés');
  assert.deepEqual(ids({ sort: 'playtime' }), ['d', 'a', 'b', 'c', 'e']);
  assert.deepEqual(ids({ sort: 'playtime', reverse: true }), ['b', 'a', 'd', 'c', 'e'], 'jamais joués en fin de liste');
  assert.deepEqual(ids({ sort: 'rating', reverse: true }), ['b', 'd', 'a', 'c', 'e']);
  assert.deepEqual(ids({ sort: 'name', reverse: true }), ['e', 'c', 'a', 'b', 'd']);
  assert.deepEqual(ids({ sort: 'status' }), ['d', 'c', 'a', 'b', 'e']);
  assert.deepEqual(ids({ sort: 'recent', reverse: true }), ['a', 'd', 'b', 'c', 'e']);
});
