'use strict';
// CO-115 : « Steam Cockpit » — bibliothèque de jeux (serveur), détection des lanceurs (application Windows), page Jeux.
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
  const server = createServer({ serverMode: false, stateDir });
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
