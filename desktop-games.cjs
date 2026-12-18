'use strict';
// CO-115/116 : « Steam Cockpit » côté application Windows — détecter les jeux installés sur ce PC (lanceurs, Riot,
// dossiers de jeux, Game Bar, programmes installés), relever le compte et le temps de jeu Steam, lancer et mesurer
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
// --- CO-116 : détection élargie ------------------------------------------------------------------------------------
// Fichier VDF texte de Steam → objets imbriqués (clés en minuscules).
function parseVdf(src) {
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g, root = {}, stack = [root]; let key = null, m;
  while ((m = re.exec(String(src || '')))) {
    const top = stack[stack.length - 1];
    if (m[2] === '{') { const o = {}; if (key != null) top[key.toLowerCase()] = o; stack.push(o); key = null; }
    else if (m[2] === '}') { if (stack.length > 1) stack.pop(); key = null; }
    else if (key == null) key = m[1].replace(/\\\\/g, '\\');
    else { top[key.toLowerCase()] = m[1].replace(/\\\\/g, '\\'); key = null; }
  }
  return root;
}
// loginusers.vdf : SteamID64 du dernier compte connecté sur ce PC.
function steamAccount(vdf) {
  const users = parseVdf(vdf).users || {}, ids = Object.keys(users).filter(id => /^\d{17}$/.test(id));
  return ids.find(id => users[id]?.mostrecent === '1') || ids[0] || '';
}
// localconfig.vdf du compte : temps de jeu (minutes) et dernière partie de chaque jeu Steam lancé avec ce compte,
// y compris les jeux désinstallés depuis.
function steamPlaytimes(vdf) {
  const steam = parseVdf(vdf).userlocalconfigstore?.software?.valve?.steam || {}, apps = steam.apps || {};
  return Object.entries(apps).filter(([id, a]) => /^\d{1,10}$/.test(id) && a && typeof a === 'object' && !STEAM_SKIP.has(id))
    .map(([appid, a]) => ({ appid, minutes: Number(a.playtime) || 0, lastPlayed: Number(a.lastplayed) || 0 })).filter(a => a.minutes || a.lastPlayed);
}
// Nom d'un dossier de jeu → titre lisible : « STAR.WARS.Galactic.Racer-Groupe » → « STAR WARS Galactic Racer »,
// « Celeste 1.3.1.2 » → « Celeste », « Brotato (build 9832874) - P2P » → « Brotato ».
function cleanTitle(name) {
  let t = String(name || '').trim();
  const dotted = !/\s/.test(t) && /[._]/.test(t);
  if (dotted) t = t.replace(/-[A-Za-z0-9]+$/, '').replace(/[._]+/g, ' ');
  t = t.replace(/\s*[\[(][^\])]*[\])]\s*/g, ' ').replace(/\s+-\s+[A-Z0-9]{2,10}$/, '')
    .replace(/\s+(?:v|ver\.?|version\s*)?\d+(?:[._]\d+)+[a-z]?$/i, '').replace(/\s+v\d+[a-z]?$/i, '').replace(/\s+build\s*\d+$/i, '')
    .replace(/\s+(?:GOTY|Repack|Portable)$/i, '').replace(/\s{2,}/g, ' ').trim();
  return t || String(name || '').trim();
}
// Exécutable principal d'un dossier de jeu : on écarte installateurs, outils et rapports de plantage, puis on préfère
// un nom proche du dossier, peu profond et lourd (le jeu plutôt qu'un utilitaire).
const NOT_GAME_EXE = /^(unins\d*|setup|install(er)?|vc_?redist.*|dxsetup|dxwebsetup|directx.*|dotnet.*|ue[34]?prereq.*|prereq.*|crash.*|.*crash(handler|reporter|pad).*|.*report(er)?|.*updater?|.*uploader|.*helper|.*cefprocess|.*subprocess|easyanticheat.*|eac.*|battleye.*|be(service|launcher).*|7z.*|.*config(urator)?|.*settings|.*benchmark|.*server|notification.*|quicksfv|.*touchup|cleanup|redist.*|oalinst|physx.*|vcredist.*|dxsetup|.*_be|.*-?editor|unity(crashhandler).*|launcherpatcher|zfgamebrowser|.*dedicated.*)$/i;
const normWords = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
function pickExe(files, title) {
  const t = normWords(title); let best = null, score = -Infinity;
  for (const f of files) {
    const base = path.win32.basename(f.rel, path.win32.extname(f.rel)), n = normWords(base.replace(/-Win64-Shipping$/i, ''));
    if (!/\.exe$/i.test(f.rel) || NOT_GAME_EXE.test(base)) continue;
    const depth = f.rel.split(/[\\/]/).length - 1;
    let sc = -depth * 8 + Math.min(30, Math.max(0, Math.log2((f.size || 1) / 1048576) * 5));
    if (n && t && (t.includes(n) || n.includes(t))) sc += 50;
    else if (n && t && n.slice(0, 4) === t.slice(0, 4)) sc += 15;
    if (/-Win64-Shipping\.exe$/i.test(f.rel)) sc += 12 + depth * 8;
    if (/launcher/i.test(base)) sc -= 10;
    if (sc > score) { score = sc; best = f; }
  }
  return best ? best.rel : '';
}
// Dossier racine d'un jeu à partir de son exécutable : on remonte les dossiers techniques (bin, Binaries\Win64…).
const TECH_DIRS = new Set(['bin', 'bin64', 'bin32', 'binaries', 'win64', 'win32', 'x64', 'x86', 'release', 'retail', 'game', 'client', 'shipping', 'live', 'system', 'executable', 'exe']);
function gameRoot(exe) {
  let dir = path.win32.dirname(String(exe || ''));
  for (let i = 0; i < 4 && TECH_DIRS.has(path.win32.basename(dir).toLowerCase()) && path.win32.dirname(dir) !== dir; i++) dir = path.win32.dirname(dir);
  return dir;
}
// Riot Games : RiotClientInstalls.json (client) et un product_settings.yaml par jeu installé.
const RIOT = { league_of_legends: [['League of Legends', 'lol'], ['Teamfight Tactics', 'tft']], valorant: [['VALORANT', 'valorant']], bacon: [['Legends of Runeterra', 'lor']], lion: [['2XKO', '2xko']] };
function riotGames(installsJson, products) {
  let d = {}; try { d = JSON.parse(installsJson); } catch {}
  const client = [d.rc_default, d.rc_live, d.rc_beta].find(p => typeof p === 'string' && /RiotClientServices\.exe$/i.test(p));
  if (!client) return [];
  const exe = client.replace(/\//g, '\\'), out = [];
  for (const { product, patchline = 'live', dir } of products) for (const [title, id] of RIOT[product] || []) {
    out.push({ source: 'riot', externalId: id, title, launch: { type: 'exe', target: exe, args: `--launch-product=${product} --launch-patchline=${patchline}`, cwd: path.win32.dirname(exe) }, installDir: String(dir || '').replace(/\//g, '\\').replace(/\\+$/, ''), detectedBy: 'riot' });
  }
  return out;
}
const riotSetting = yaml => (/product_install_full_path:\s*"?([^"\r\n]+?)"?\s*$/m.exec(String(yaml || '')) || [])[1] || '';
// Liste de désinstallation de Windows : seuls les programmes ressemblant à des jeux sont gardés. Éditeur de jeux connu →
// jeu ; sinon candidat, ajouté seulement si Steam le connaît comme jeu (vérification par le serveur).
const NOT_GAME_NAME = /microsoft|windows|visual c\+\+|redistributable|runtime|\.net|driver|nvidia|geforce|radeon|amd |intel|realtek|chipset|update|sdk|python|java|node\.js|^git\b|chrome|edge|firefox|opera|brave|office|teams|onedrive|zoom|discord|spotify|^steam$|epic games launcher|ubisoft connect|^ea app|^ea$|battle\.net|gog galaxy|riot client|riot vanguard|vlc|7-zip|winrar|adobe|creative cloud|icloud|logitech|razer|corsair|steelseries|^msi |asus|armoury|obs studio|anti-?cheat|battleye|vulkan|directx|openal|physx|webview|powertoys|notepad|visual studio|docker|wsl|cockpit|tool|utility|uninstall|launcher$|overwolf|medal|wallpaper engine|afterburner|rivatuner|hwmonitor|cpu-z|gpu-z|ccleaner|antivirus|defender|kaspersky|avast|norton|malwarebytes|vpn|torrent|qbittorrent|whatsapp|telegram|signal|slack|parsec|moonlight|sunshine|playnite|ds4windows|vigem|hidhide/i;
const GAME_PUBLISHER = /electronic arts|blizzard|riot games|ubisoft|bethesda|bandai|capcom|square enix|sega|cd projekt|rockstar|2k games|activision|tempo|hoyoverse|mihoyo|cognosphere|kuro games|nexon|wargaming|gaijin|grinding gear|digital extremes|bungie|paradox|devolver|annapurna|team17|focus entertainment|deep silver|thq|warner bros|nintendo|krafton|smilegate|ncsoft|pearl abyss|netease|level-5|konami|koei|tecmo|atlus|spike chunsoft|nis america|xseed|innersloth|mojang|re-logic|klei|supergiant|motion twin|evil empire|playstation|sony interactive|valve|gearbox|larian|fromsoftware|remedy|io interactive|frontier|codemasters|epic games, inc/i;
function uninstallGames(out) {
  const games = [], candidates = [];
  for (const b of regBlocks(out)) {
    const v = b.values, name = String(v.displayname || '').trim(), dir = String(v.installlocation || '').replace(/^"|"$/g, '').replace(/[\\/]+$/, '');
    if (!name || !dir || v.systemcomponent === '0x1' || v.parentkeyname || v.releasetype || NOT_GAME_NAME.test(name) || /\b(KB\d+|Hotfix|Service Pack)\b/i.test(name)) continue;
    if (/^riot game /i.test(name) || /\\steamapps\\common\\/i.test(dir)) continue; // déjà couverts par Riot et Steam
    const publisher = String(v.publisher || '').trim();
    if (/microsoft corporation|google|apple|mozilla|oracle|nvidia|intel|advanced micro devices|realtek/i.test(publisher)) continue;
    const icon = String(v.displayicon || '').replace(/^"|"$/g, '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
    const g = { source: /blizzard/i.test(publisher) ? 'battlenet' : /electronic arts/i.test(publisher) ? 'ea' : 'local', externalId: dir.toLowerCase(), title: cleanTitle(name), icon: /\.exe$/i.test(icon) && !NOT_GAME_EXE.test(path.win32.basename(icon, '.exe')) && icon.toLowerCase().startsWith(dir.toLowerCase()) ? icon : '', installDir: dir, publisher, detectedBy: 'uninstall' };
    (GAME_PUBLISHER.test(publisher) ? games : candidates).push(g);
  }
  return { games, candidates };
}
// Jeux reconnus par la Game Bar de Windows (HKCU\System\GameConfigStore\Children) : exécutable de chaque jeu lancé.
const LAUNCHER_EXE = /\\(steam|steamwebhelper|epicgameslauncher|galaxyclient|upc|ubisoftconnect|eadesktop|origin|battle\.net|riotclientservices|riotclientux|leagueclient|playnite\.desktopapp|playnite\.fullscreenapp|itch|heroic|amazon games ui|explorer|chrome|msedge|firefox|discord|obs64)\.exe$/i;
function gameBarGames(out) {
  const seen = new Set(), list = [];
  for (const b of regBlocks(out)) {
    const exe = String(b.values.matchedexefullpath || '').trim();
    if (!/^[a-z]:\\.+\.exe$/i.test(exe) || LAUNCHER_EXE.test(exe) || /^[a-z]:\\windows\\|\\windowsapps\\|\\steamapps\\common\\/i.test(exe) || seen.has(exe.toLowerCase())) continue;
    seen.add(exe.toLowerCase());
    const dir = gameRoot(exe);
    list.push({ source: 'local', externalId: dir.toLowerCase(), title: cleanTitle(path.win32.basename(dir)), launch: { type: 'exe', target: exe, args: '', cwd: path.win32.dirname(exe) }, installDir: dir, detectedBy: 'gamebar', autoTitle: true });
  }
  return list;
}

// Processus en cours dont l'exécutable est dans le dossier du jeu (comparaison sans casse, séparateurs Windows).
const normDir = d => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\';
const runningIn = (paths, dir) => { const d = normDir(dir); return d.length > 4 && paths.some(p => p.toLowerCase().startsWith(d)); };
// CO-121 : suivi des jeux lancés hors de Cockpit (Epic, GOG, Riot, raccourci du bureau…). Un processus compte pour le
// jeu dont le dossier d'installation le contient au plus près (jeux imbriqués) ; un dossier générique (« C:\Games »,
// « steamapps\common »…) ou partagé par plusieurs jeux (LoL et TFT) n'est pas suivi, ni les outils (crash, updater…).
const GENERIC_DIR = /^(program files( \(x86\))?|programdata|windows|users|appdata|local|roaming|games?|jeux|steam|steamlibrary|steamapps|common|epic games|gog games|gog galaxy|riot games|xboxgames|ubisoft|ubisoft game launcher|ea games|origin games|battle\.net|itch|apps|desktop|bureau|downloads|téléchargements)$/i;
function watchableDir(dir) {
  if (!absolute(dir)) return '';
  const d = normDir(dir), parts = d.split('\\').filter(Boolean);
  return parts.length < 2 || GENERIC_DIR.test(parts[parts.length - 1]) ? '' : d;
}
function autoMatches(paths, watched) {
  const byDir = new Map();
  for (const w of watched || []) { const d = watchableDir(w?.dir); if (d) byDir.set(d, [...(byDir.get(d) || []), w.id]); }
  const dirs = [...byDir.entries()].sort((a, b) => b[0].length - a[0].length), found = new Set();
  for (const p of paths || []) {
    const lp = String(p).toLowerCase(), exe = path.win32.basename(lp, path.win32.extname(lp));
    if (NOT_GAME_EXE.test(exe)) continue;
    const hit = dirs.find(([d]) => lp.startsWith(d));
    if (hit && hit[1].length === 1) found.add(hit[1][0]);
  }
  return found;
}
const AUTO_MIN = 60000; // une session détectée de moins d'une minute (mise à jour, outil) n'est pas comptée
// Arguments d'une ligne de commande : mots séparés par des espaces, "entre guillemets" gardés ensemble.
const splitArgs = s => [...String(s || '').matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);

// --- Branchement Electron ----------------------------------------------------------------------------------------
function desktopGames({ app, win, page = win.webContents, isAllowedSender }) {
  const { ipcMain, dialog, shell } = require('electron');
  const approvedFile = path.join(app.getPath('userData'), 'approved-games.json');
  const sessionsFile = path.join(app.getPath('userData'), 'game-sessions.json');
  const watchFile = path.join(app.getPath('userData'), 'watched-games.json');
  const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const store = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
  let approved = new Set(load(approvedFile, [])), finished = load(sessionsFile, []);
  if (!Array.isArray(finished)) finished = [];
  // Jeux installés à surveiller (envoyés par la page, gardés pour le prochain démarrage) : { enabled, games: [{ id, dir, title }] }.
  let watch = load(watchFile, { enabled: true, games: [] });
  if (!watch || !Array.isArray(watch.games)) watch = { enabled: true, games: [] };
  const watching = () => process.platform === 'win32' && watch.enabled !== false && watch.games.length > 0;
  const running = new Map(); // id → { startedAt, dir, seen, title }
  let timer = null;
  const fingerprint = l => crypto.createHash('sha256').update(JSON.stringify([l.type, l.target, l.args || '', l.cwd || ''])).digest('hex');
  const approve = l => { approved.add(fingerprint(l)); store(approvedFile, [...approved]); };
  const notify = () => { if (!win.isDestroyed() && !page.isDestroyed()) page.send('meta:games', { running: [...running.keys()], pending: finished.length }); };

  // Exécutables d'un dossier (profondeur limitée, sans les dossiers d'installation de prérequis).
  const SKIP_DIRS = /^(_commonredist|commonredist|redist|redistributables?|directx|dotnet|vcredist|__installer|installers?|support|prerequisites|_prereq|engine|easyanticheat|battleye|crashreport.*|tools?|docs?|manuals?|soundtrack|ost|artbook|extras?|mods?|saves?|screenshots?)$/i;
  function walkExe(root, maxDepth = 3) {
    const files = [], queue = [[root, 0]]; let seen = 0;
    while (queue.length && seen < 4000) {
      const [dir, depth] = queue.shift(); let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (++seen > 4000) break;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < maxDepth && !SKIP_DIRS.test(e.name)) queue.push([full, depth + 1]); }
        else if (/\.exe$/i.test(e.name)) { let size = 0; try { size = fs.statSync(full).size; } catch {} files.push({ rel: path.relative(root, full), size }); }
      }
    }
    return files;
  }
  const DEFAULT_FOLDERS = () => ['C:', 'D:', 'E:', 'F:'].flatMap(d => [d + '\\Jeux', d + '\\Games']).concat(path.join(process.env.APPDATA || '', 'itch', 'apps'));

  // Détection : lanceurs (Steam, Epic, GOG, Ubisoft, Riot), dossiers de jeux, Game Bar de Windows et liste de
  // désinstallation. `scanned` = détecteurs qui ont fonctionné (le serveur ne marque « désinstallé » que pour eux).
  async function scan(opts = {}) {
    if (process.platform !== 'win32') return { games: [], candidates: [], scanned: [], note: 'La détection des jeux installés fonctionne sous Windows.' };
    const found = [], candidates = [], errors = [], scanned = [], roots = []; let steam = null;
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    // Steam : dossier dans le registre, bibliothèques dans libraryfolders.vdf, un appmanifest par jeu ; compte et temps
    // de jeu dans loginusers.vdf et userdata\<compte>\config\localconfig.vdf.
    try {
      const reg = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
      const steamDir = (/SteamPath\s+REG_SZ\s+(.+)/i.exec(reg)?.[1] || 'C:\\Program Files (x86)\\Steam').trim().replace(/\//g, '\\');
      if (exists(steamDir)) {
        const libs = [...new Set([steamDir, ...steamLibraries(readText(path.join(steamDir, 'steamapps', 'libraryfolders.vdf')))].map(p => p.replace(/\//g, '\\')))];
        for (const lib of libs) {
          const dir = path.join(lib, 'steamapps'); let files = [];
          try { files = fs.readdirSync(dir).filter(f => /^appmanifest_\d+\.acf$/i.test(f)); } catch { continue; }
          for (const f of files) { const g = steamManifest(readText(path.join(dir, f)), lib); if (g) found.push({ ...g, detectedBy: 'steam' }); }
        }
        scanned.push('steam');
        const account = steamAccount(readText(path.join(steamDir, 'config', 'loginusers.vdf')));
        if (account) {
          const local = (BigInt(account) - 76561197960265728n).toString();
          steam = { steamId: account, apps: steamPlaytimes(readText(path.join(steamDir, 'userdata', local, 'config', 'localconfig.vdf'))) };
        }
      }
    } catch (e) { errors.push('Steam : ' + e.message); }
    // Epic Games : un manifeste .item par jeu installé.
    try {
      const dir = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
      for (const f of (exists(dir) ? fs.readdirSync(dir) : []).filter(f => f.endsWith('.item'))) { const g = epicManifest(readText(path.join(dir, f))); if (g) found.push({ ...g, detectedBy: 'epic' }); }
      scanned.push('epic');
    } catch (e) { errors.push('Epic : ' + e.message); }
    // GOG (registre, jeux installés par GOG Galaxy ou les installateurs hors ligne) et Ubisoft Connect.
    for (const [label, id, key, parse] of [['GOG', 'gog', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', gogGames], ['Ubisoft', 'ubisoft', 'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs', ubisoftGames]]) {
      try { found.push(...parse(await run('reg', ['query', key, '/s'])).map(g => ({ ...g, detectedBy: id }))); scanned.push(id); } catch (e) { errors.push(label + ' : ' + e.message); }
    }
    // Riot Games (League of Legends, Teamfight Tactics, VALORANT…).
    try {
      const base = path.join(programData, 'Riot Games'), meta = path.join(base, 'Metadata'), products = [];
      for (const d of exists(meta) ? fs.readdirSync(meta) : []) {
        const m = /^([a-z0-9_]+)\.([a-z0-9_]+)$/i.exec(d); if (!m) continue;
        const dir = riotSetting(readText(path.join(meta, d, d + '.product_settings.yaml')));
        if (dir && exists(dir)) products.push({ product: m[1].toLowerCase(), patchline: m[2].toLowerCase(), dir });
      }
      found.push(...riotGames(readText(path.join(base, 'RiotClientInstalls.json')), products).filter(g => exists(g.launch.target)));
      scanned.push('riot');
    } catch (e) { errors.push('Riot : ' + e.message); }
    // Dossiers de jeux (C:\Jeux…) : chaque sous-dossier contenant un exécutable est un jeu.
    try {
      const folders = (Array.isArray(opts.folders) && opts.folders.length ? opts.folders : DEFAULT_FOLDERS()).filter(f => absolute(f) && exists(f));
      for (const root of folders) {
        roots.push(root);
        let subs = []; try { subs = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !/^[.$]/.test(e.name)); } catch { continue; }
        for (const e of subs.slice(0, 500)) {
          const dir = path.join(root, e.name), title = cleanTitle(e.name), rel = pickExe(walkExe(dir), title);
          if (!rel) continue;
          const exe = path.join(dir, rel);
          found.push({ source: 'local', externalId: dir.toLowerCase(), title, launch: { type: 'exe', target: exe, args: '', cwd: path.dirname(exe) }, installDir: dir, detectedBy: 'folder', autoTitle: true });
        }
      }
      if (folders.length) scanned.push('folder');
    } catch (e) { errors.push('Dossiers : ' + e.message); }
    // Jeux reconnus par la Game Bar de Windows (l'exécutable doit encore exister).
    try { found.push(...gameBarGames(await run('reg', ['query', 'HKCU\\System\\GameConfigStore\\Children', '/s'], 20000)).filter(g => exists(g.launch.target))); scanned.push('gamebar'); }
    catch (e) { errors.push('Game Bar : ' + e.message); }
    // Programmes installés (EA app, Battle.net, lanceurs propres comme The Bazaar…).
    try {
      let out = '';
      for (const key of ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall']) out += '\r\n' + await run('reg', ['query', key, '/s'], 30000);
      const u = uninstallGames(out), withExe = g => {
        if (!exists(g.installDir)) return null;
        const exe = g.icon && exists(g.icon) ? g.icon : (r => r ? path.join(g.installDir, r) : '')(pickExe(walkExe(g.installDir, 2), g.title));
        if (!exe) return null;
        const { icon, ...rest } = g; return { ...rest, launch: { type: 'exe', target: exe, args: '', cwd: path.dirname(exe) } };
      };
      found.push(...u.games.map(withExe).filter(Boolean));
      candidates.push(...u.candidates.map(withExe).filter(Boolean));
      scanned.push('uninstall');
    } catch (e) { errors.push('Programmes : ' + e.message); }
    // Un même jeu vu par plusieurs détecteurs : le premier (lanceur) gagne.
    const dirs = [], inside = (a, b) => { const x = normDir(a), y = normDir(b); return x === y || (x.split('\\').length > 3 && y.startsWith(x)) || (y.split('\\').length > 3 && x.startsWith(y)); };
    const keep = g => { if (g.installDir && g.source !== 'riot' && dirs.some(d => inside(d, g.installDir))) return false; if (g.installDir) dirs.push(g.installDir); return true; };
    const games = found.filter(g => g.launch.type !== 'exe' || exists(g.launch.target)).filter(keep);
    const extra = candidates.filter(keep);
    // Ce que le PC a trouvé lui-même peut être lancé sans nouvelle question.
    for (const g of [...games, ...extra]) if (g.launch.type === 'exe') approved.add(fingerprint(g.launch));
    store(approvedFile, [...approved]);
    return { games, candidates: extra, scanned, roots, steam, errors };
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
      // Installation demandée à Steam (jeu absent du PC) : ce n'est pas une partie.
      if (game.install === true && s === 'steam') return { install: true };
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
    if (dir && process.platform === 'win32') { running.set(id, { startedAt, dir, seen: false, launchedAt: Date.now(), title: game.title }); if (!polling) poll(); }
    else finish(id, startedAt, startedAt); // durée inconnue : on garde au moins « dernier lancement »
    notify();
    return { tracking: !!dir };
  }

  function finish(id, startedAt, endedAt) {
    finished.push({ id, startedAt, endedAt }); finished = finished.slice(-200); store(sessionsFile, finished); notify();
  }
  // Relevé des processus : toutes les 15 s pendant une partie, toutes les minutes sinon (suivi automatique).
  let polling = false;
  async function poll() {
    clearTimeout(timer); timer = null;
    if ((!running.size && !watching()) || polling) return schedule();
    polling = true;
    try {
      const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | ForEach-Object { $_.Path } | Where-Object { $_ }'], 20000);
      const paths = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean), now = Date.now();
      if (!paths.length) return; // PowerShell n'a rien rendu : on ne conclut pas que les jeux sont fermés
      const auto = watching() ? autoMatches(paths, watch.games) : new Set();
      let changed = false;
      for (const [id, r] of running) {
        if (r.auto ? auto.has(id) : runningIn(paths, r.dir)) { r.seen = true; r.lastSeen = now; continue; }
        // Le jeu peut mettre du temps à démarrer (mise à jour du lanceur…) : 5 minutes pour apparaître.
        if (!r.seen && now - r.launchedAt < 5 * 60000) continue;
        running.delete(id); changed = true;
        if (r.auto && r.lastSeen - Date.parse(r.startedAt) < AUTO_MIN) continue;
        finish(id, r.startedAt, r.seen ? new Date(r.lastSeen).toISOString() : r.startedAt);
      }
      // Jeu lancé hors de Cockpit : la partie commence au premier relevé où il tourne.
      for (const id of auto) if (!running.has(id)) {
        const w = watch.games.find(g => g.id === id);
        running.set(id, { startedAt: new Date(now).toISOString(), dir: w.dir, seen: true, lastSeen: now, launchedAt: now, title: w.title, auto: true }); changed = true;
      }
      if (changed) notify();
    } finally { polling = false; schedule(); }
  }
  function schedule() {
    clearTimeout(timer); timer = null;
    if (running.size || watching()) timer = setTimeout(poll, running.size ? 15000 : 60000);
  }
  function setWatch(input) {
    const games = (Array.isArray(input?.games) ? input.games : []).slice(0, 5000)
      .filter(g => g && /^[a-f0-9]{16}$/.test(String(g.id)) && typeof g.dir === 'string' && g.dir.length < 400 && watchableDir(g.dir))
      .map(g => ({ id: String(g.id), dir: g.dir, title: String(g.title || '').slice(0, 120) }));
    watch = { enabled: input?.enabled !== false, games };
    try { store(watchFile, watch); } catch {}
    // Suivi coupé : les parties détectées en cours s'arrêtent ici.
    if (!watching()) for (const [id, r] of running) if (r.auto) { running.delete(id); if (r.lastSeen - Date.parse(r.startedAt) >= AUTO_MIN) finish(id, r.startedAt, new Date(r.lastSeen).toISOString()); }
    if (!timer && !polling) schedule();
    notify();
    return { watching: watching() ? games.length : 0 };
  }
  if (watching()) setTimeout(poll, 20000);

  ipcMain.handle('meta:games', async (event, cmd, payload) => {
    if (!isAllowedSender(event)) throw Error('Fenêtre non autorisée.');
    if (cmd === 'state') return { running: [...running.entries()].map(([id, r]) => ({ id, startedAt: r.startedAt, seen: r.seen, auto: !!r.auto })), pending: finished.length, platform: process.platform, watching: watching() ? watch.games.length : 0 };
    if (cmd === 'scan') return scan(payload && typeof payload === 'object' ? payload : {});
    if (cmd === 'pick') return pick();
    if (cmd === 'launch') return launch(payload);
    // La page envoie les sessions terminées au serveur puis confirme : elles ne sont retirées qu'ensuite.
    if (cmd === 'sessions') return finished.slice();
    if (cmd === 'watch') return setWatch(payload);
    if (cmd === 'ack') { const done = new Set((Array.isArray(payload) ? payload : []).map(s => s && s.id + '|' + s.startedAt)); finished = finished.filter(s => !done.has(s.id + '|' + s.startedAt)); store(sessionsFile, finished); return finished.length; }
    throw Error('Commande inconnue.');
  });
  app.on('before-quit', () => {
    // Cockpit se ferme pendant une partie : la session s'arrête au dernier passage où le jeu tournait.
    for (const [id, r] of running) if (r.seen && !(r.auto && r.lastSeen - Date.parse(r.startedAt) < AUTO_MIN)) finished.push({ id, startedAt: r.startedAt, endedAt: new Date(r.lastSeen).toISOString() });
    running.clear(); clearTimeout(timer); try { store(sessionsFile, finished); } catch {}
  });
}
module.exports = desktopGames;
Object.assign(module.exports, { steamLibraries, steamManifest, epicManifest, regBlocks, gogGames, ubisoftGames, runningIn, watchableDir, autoMatches, splitArgs, KNOWN_SCHEMES, parseVdf, steamAccount, steamPlaytimes, cleanTitle, pickExe, gameRoot, riotGames, riotSetting, uninstallGames, gameBarGames });
