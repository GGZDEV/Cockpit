const { app, BrowserWindow, WebContentsView, Menu, shell, ipcMain, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
// Deux modes :
// - local (npm run desktop, inchangé) : sert Cockpit depuis ce PC sur 127.0.0.1 ;
// - client (CO-72, application Windows installée) : ouvre le Cockpit hébergé dont l'adresse est enregistrée
//   dans le profil (cockpit-server.json), fournie par COCKPIT_URL, ou demandée au premier lancement.
let ownedServer, win, page, origin;
const localOrigin = 'http://127.0.0.1:' + Number(process.env.PORT || 3888);
const serverFile = () => path.join(app.getPath('userData'), 'cockpit-server.json');
const cleanUrl = value => { try { const u = new URL(String(value || '').trim()); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.origin : ''; } catch { return ''; } };
function savedServer() {
  if (process.argv.includes('--reset-server')) { try { fs.rmSync(serverFile(), { force: true }); } catch {} return ''; }
  const env = cleanUrl(process.env.COCKPIT_URL); if (env) return env;
  try { return cleanUrl(JSON.parse(fs.readFileSync(serverFile(), 'utf8')).url); } catch { return ''; }
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function setupPage(current = '', error = '') {
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Cockpit</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0c0c0d;color:#eee;font:15px system-ui,"Segoe UI",sans-serif}form{width:min(440px,90vw);display:grid;gap:12px}h1{font-size:20px;margin:0}p{color:#9a9aa3;margin:0}input{font:inherit;color:inherit;background:#151518;border:1px solid #2a2a30;border-radius:8px;padding:10px}button{font:inherit;font-weight:600;color:#fff;background:#ef4444;border:0;border-radius:8px;padding:10px;cursor:pointer}.e{color:#ff8a80;min-height:1em}</style>
<form id="f"><h1>Connecter Cockpit</h1><p>Adresse de votre Cockpit (celle que vous ouvrez dans le navigateur).</p>
<input id="u" type="url" required placeholder="https://cockpit.exemple.fr" value="${esc(current)}" autofocus><p class="e" id="e">${esc(error)}</p><button>Ouvrir</button></form>
<script>f.onsubmit=async e=>{e.preventDefault();try{await metaDesktop.setServer(u.value)}catch(x){document.getElementById('e').textContent='Adresse invalide.'}}</script></html>`;
  return page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}
async function openServer(url) {
  origin = url;
  try { await page.loadURL(origin); } catch (e) { if (!/ERR_ABORTED/.test(e.message)) await setupPage(origin, 'Cockpit est injoignable à cette adresse (' + e.message.replace(/^.*?(ERR_\w+).*$/s, '$1') + ').'); }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(async () => {
    let remote = savedServer();
    if (!remote && !app.isPackaged) {
      let existing = false;
      try { const r = await fetch(localOrigin + '/api/status', { signal: AbortSignal.timeout(2500), redirect: 'error' }); existing = r.ok && (await r.json()).app === 'metaboard'; } catch { /* Start our own local service. */ }
      if (!existing) {
        ownedServer = require('./server').createServer();
        await new Promise((resolve, reject) => { ownedServer.once('error', reject); ownedServer.listen(Number(process.env.PORT || 3888), '127.0.0.1', resolve); });
      }
      remote = localOrigin;
    }
    // CO-114 : plus de barre système ni de barre de menus. Une fine barre de titre aux couleurs de la page
    // (desktop-titlebar.html, dans la fenêtre) avec les boutons Windows superposés à droite ; la page Cockpit vit dans
    // une vue posée dessous. En plein écran la barre disparaît.
    const BAR = 34, mac = process.platform === 'darwin';
    const prefs = { contextIsolation: true, nodeIntegration: false, sandbox: true };
    win = new BrowserWindow({ width: 1510, height: 1000, minWidth: 390, minHeight: 640, title: 'Cockpit', icon: path.join(__dirname, 'public', 'brand', 'icon.png'), backgroundColor: '#0a0a0b', show: false,
      titleBarStyle: 'hidden', ...(mac ? { trafficLightPosition: { x: 12, y: 10 } } : { titleBarOverlay: { color: '#0a0a0b', symbolColor: '#a1a1aa', height: BAR } }),
      webPreferences: { ...prefs, preload: path.join(__dirname, 'desktop-titlebar-preload.cjs') } });
    win.setMenu(null); nativeTheme.themeSource = 'dark'; // menu « ⋯ » et boîtes système en sombre
    const view = new WebContentsView({ webPreferences: { ...prefs, preload: path.join(__dirname, 'desktop-preload.cjs') } });
    page = view.webContents; view.setBackgroundColor('#0a0a0b');
    win.contentView.addChildView(view);
    const layout = () => { const [width, height] = win.getContentSize(), top = win.isFullScreen() ? 0 : BAR; view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) }); };
    for (const e of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore']) win.on(e, layout);
    layout();
    win.loadFile(path.join(__dirname, 'desktop-titlebar.html')).catch(() => {});
    win.once('ready-to-show', () => win.show()); setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show(); }, 3000);
    const barState = state => { if (!win.isDestroyed()) win.webContents.send('titlebar:state', state); };
    win.webContents.on('did-finish-load', () => barState({ mac, focused: win.isFocused() }));
    win.on('focus', () => { barState({ focused: true }); page.focus(); }); win.on('blur', () => barState({ focused: false }));
    // Couleurs de la barre = fond et texte atténué de la page (suit le thème choisi dans Cockpit).
    const hex = c => { const m = String(c).match(/\d+(\.\d+)?/g); return m && m.length >= 3 ? '#' + m.slice(0, 3).map(n => Math.round(+n).toString(16).padStart(2, '0')).join('') : ''; };
    let lastBg = '';
    async function syncColors() {
      try {
        const c = await page.executeJavaScript(`(() => { const t = e => { const v = e && getComputedStyle(e).backgroundColor; return v && !/rgba\\(.*, ?0\\)$|transparent/.test(v) ? v : ''; };
          const bg = t(document.querySelector('.native-home-panel')) || t(document.body) || t(document.documentElement) || document.querySelector('meta[name=theme-color]')?.content || '';
          return { bg }; })()`);
        const bg = hex(c.bg) || (c.bg.startsWith('#') ? c.bg : ''); if (!bg || bg === lastBg) return; lastBg = bg;
        const light = parseInt(bg.slice(1, 3), 16) * .299 + parseInt(bg.slice(3, 5), 16) * .587 + parseInt(bg.slice(5, 7), 16) * .114 > 150;
        const fg = light ? '#52525b' : '#a1a1aa';
        barState({ bg, fg, line: light ? 'rgba(0,0,0,.08)' : 'rgba(255,255,255,.06)', hover: light ? 'rgba(0,0,0,.07)' : 'rgba(255,255,255,.08)' });
        if (!mac) win.setTitleBarOverlay({ color: bg, symbolColor: fg, height: BAR });
        win.setBackgroundColor(bg); view.setBackgroundColor(bg);
      } catch { /* page en cours de chargement */ }
    }
    page.on('did-finish-load', () => { lastBg = ''; syncColors(); setTimeout(syncColors, 1500); });
    const colorTimer = setInterval(() => { if (win.isVisible() && !win.isDestroyed()) syncColors(); }, 4000);
    app.on('before-quit', () => clearInterval(colorTimer));
    // CO-74 : plein écran par la barre (F11 ; Échap pour sortir). Plein écran demandé par la page (lecteur TV) : idem.
    const toggleFullScreen = () => win.setFullScreen(!win.isFullScreen());
    let htmlFull = false;
    page.on('enter-html-full-screen', () => { if (!win.isFullScreen()) { htmlFull = true; win.setFullScreen(true); } layout(); });
    page.on('leave-html-full-screen', () => { if (htmlFull) { htmlFull = false; win.setFullScreen(false); } layout(); });
    const zoom = step => page.setZoomLevel(step === 0 ? 0 : page.getZoomLevel() + step);
    const viewMenu = () => Menu.buildFromTemplate([
      { label: 'Plein écran', accelerator: 'F11', click: toggleFullScreen }, { type: 'separator' },
      { label: 'Recharger', accelerator: 'CmdOrCtrl+R', click: () => page.reload() },
      { label: 'Taille réelle', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) }, { label: 'Zoom avant', accelerator: 'CmdOrCtrl+Plus', click: () => zoom(.5) }, { label: 'Zoom arrière', accelerator: 'CmdOrCtrl+-', click: () => zoom(-.5) },
      { type: 'separator' }, { label: 'Outils de développement', accelerator: 'CmdOrCtrl+Shift+I', click: () => page.toggleDevTools() }]);
    ipcMain.on('titlebar:command', (event, name, at) => {
      if (event.sender !== win.webContents) return;
      if (name !== 'menu') page.focus();
      if (name === 'fullscreen') toggleFullScreen();
      else if (name === 'maximize' && !mac) win.isMaximized() ? win.unmaximize() : win.maximize();
      else if (name === 'menu') viewMenu().popup({ window: win, x: Number(at?.x) || 0, y: Number(at?.y) || BAR, callback: () => page.focus() });
    });
    // Raccourcis de l'ancienne barre de menus.
    const keys = (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta, key = input.key;
      if (key === 'Escape' && win.isFullScreen() && !input.isAutoRepeat) { page.executeJavaScript('!!document.fullscreenElement').then(full => { if (!full) win.setFullScreen(false); }).catch(() => {}); return; }
      const run = key === 'F11' ? toggleFullScreen : key === 'F5' || (ctrl && key.toLowerCase() === 'r') ? () => page.reload()
        : ctrl && input.shift && key.toLowerCase() === 'i' ? () => page.toggleDevTools() : ctrl && key === '0' ? () => zoom(0)
        : ctrl && (key === '+' || key === '=') ? () => zoom(.5) : ctrl && key === '-' ? () => zoom(-.5) : null;
      if (run) { event.preventDefault(); run(); }
    };
    page.on('before-input-event', keys); win.webContents.on('before-input-event', keys); // aussi quand la barre a le focus
    page.setWindowOpenHandler(({ url }) => { try { if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch {} return { action: 'deny' }; });
    page.on('will-navigate', (e, url) => { if (!origin || new URL(url).origin !== origin) e.preventDefault(); });
    // Plein écran autorisé (lecteur TV) ; tout le reste (micro, caméra, notifications web…) reste refusé.
    page.session.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === 'fullscreen'));
    // Adresse du serveur : modifiable seulement depuis la page de connexion intégrée (jamais depuis le site chargé).
    ipcMain.handle('meta:set-server', async (event, value) => {
      if (event.sender !== page || !event.senderFrame?.url.startsWith('data:')) throw Error('Fenêtre non autorisée.');
      const url = cleanUrl(value); if (!url) throw Error('Adresse invalide.');
      fs.mkdirSync(path.dirname(serverFile()), { recursive: true }); fs.writeFileSync(serverFile(), JSON.stringify({ url }));
      await openServer(url);
    });
    // CO-114 : mise à jour de l'application depuis le Cockpit connecté (installateur construit par windows-app.cjs).
    // La page hébergée la demande (bandeau « mise à jour disponible ») ; l'installateur est vérifié (sha512) puis lancé
    // en silencieux : il remplace l'application en place et la relance, réglages et adresse du serveur conservés.
    const fromPage = event => event.sender === page && event.senderFrame === page.mainFrame && !!origin && (() => { try { return new URL(event.senderFrame.url).origin === origin; } catch { return false; } })();
    ipcMain.handle('meta:app-info', () => ({ version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, canUpdate: app.isPackaged && process.platform === 'win32' }));
    let updating = false;
    ipcMain.handle('meta:update', async event => {
      if (!fromPage(event)) throw Error('Fenêtre non autorisée.');
      if (!app.isPackaged || process.platform !== 'win32') throw Error('Mise à jour possible seulement pour l’application Windows installée.');
      if (updating) throw Error('Mise à jour déjà en cours.');
      updating = true;
      try {
        const ses = page.session;
        const info = await (await ses.fetch(origin + '/api/windows-app', { cache: 'no-store' })).json();
        const latest = info.latest; if (!latest?.setup?.sha512) throw Error('Aucune version disponible sur le serveur.');
        const response = await ses.fetch(origin + '/api/windows-app/download', { cache: 'no-store' });
        if (!response.ok) throw Error('Téléchargement refusé (' + response.status + ').');
        const data = Buffer.from(await response.arrayBuffer());
        if (crypto.createHash('sha512').update(data).digest('base64') !== latest.setup.sha512) throw Error('Fichier téléchargé incomplet ou modifié.');
        const dir = path.join(app.getPath('temp'), 'cockpit-update'); fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'Cockpit-Setup-' + String(latest.version).replace(/[^\d.]/g, '') + '.exe'); fs.writeFileSync(file, data);
        spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
        setTimeout(() => app.quit(), 300);
        return { version: latest.version };
      } catch (e) { updating = false; throw e; }
    });
    require('./desktop-features.cjs')({app,win,page,origin:remote||'',getOrigin:()=>origin||''});
    // CO-115 : bibliothèque de jeux — détection, lancement et temps de jeu sur ce PC (page Jeux du Cockpit connecté).
    require('./desktop-games.cjs')({ app, win, page, isAllowedSender: fromPage });
    // CO-124 : navigateur intégré de la Veille (pages d'articles affichées dans Cockpit).
    require('./desktop-web.cjs').attachWebFrames({ ipcMain, page, isAllowedSender: fromPage });
    if (remote) await openServer(remote); else await setupPage();
  }).catch(err => { console.error(err.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => ownedServer?.close());
}
