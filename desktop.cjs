const { app, BrowserWindow, Menu, shell, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
// Deux modes :
// - local (npm run desktop, inchangé) : sert Cockpit depuis ce PC sur 127.0.0.1 ;
// - client (CO-72, application Windows installée) : ouvre le Cockpit hébergé dont l'adresse est enregistrée
//   dans le profil (cockpit-server.json), fournie par COCKPIT_URL, ou demandée au premier lancement.
let ownedServer, win, origin;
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
  return win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}
async function openServer(url) {
  origin = url;
  try { await win.loadURL(origin); } catch (e) { if (!/ERR_ABORTED/.test(e.message)) await setupPage(origin, 'Cockpit est injoignable à cette adresse (' + e.message.replace(/^.*?(ERR_\w+).*$/s, '$1') + ').'); }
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
    win = new BrowserWindow({ width: 1510, height: 1000, minWidth: 390, minHeight: 640, title: 'Cockpit', icon: path.join(__dirname, 'public', 'brand', 'icon.png'), backgroundColor: '#0c0c0d', autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload:path.join(__dirname,'desktop-preload.cjs') } });
    // CO-74 : le plein écran quitte le rail de la page pour la barre de la fenêtre (F11 ; Échap pour sortir).
    const toggleFullScreen = () => win.setFullScreen(!win.isFullScreen());
    win.setMenu(Menu.buildFromTemplate([
      { label: '⛶ Plein écran', accelerator: 'F11', click: toggleFullScreen },
      { label: 'Affichage', submenu: [{ label: 'Plein écran', accelerator: 'F11', click: toggleFullScreen }, { type: 'separator' }, { role: 'reload', label: 'Recharger' }, { role: 'resetZoom', label: 'Taille réelle' }, { role: 'zoomIn', label: 'Zoom avant' }, { role: 'zoomOut', label: 'Zoom arrière' }, { type: 'separator' }, { role: 'toggleDevTools', label: 'Outils de développement' }] },
    ]));
    win.setAutoHideMenuBar(false); win.setMenuBarVisibility(true);
    win.webContents.on('before-input-event', (event, input) => { if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen() && !input.isAutoRepeat) { win.webContents.executeJavaScript('!!document.fullscreenElement').then(page => { if (!page) win.setFullScreen(false); }).catch(() => {}); } });
    win.webContents.setWindowOpenHandler(({ url }) => { try { if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch {} return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (!origin || new URL(url).origin !== origin) e.preventDefault(); });
    // Plein écran autorisé (lecteur TV) ; tout le reste (micro, caméra, notifications web…) reste refusé.
    win.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === 'fullscreen'));
    // Adresse du serveur : modifiable seulement depuis la page de connexion intégrée (jamais depuis le site chargé).
    ipcMain.handle('meta:set-server', async (event, value) => {
      if (event.sender !== win.webContents || !event.senderFrame?.url.startsWith('data:')) throw Error('Fenêtre non autorisée.');
      const url = cleanUrl(value); if (!url) throw Error('Adresse invalide.');
      fs.mkdirSync(path.dirname(serverFile()), { recursive: true }); fs.writeFileSync(serverFile(), JSON.stringify({ url }));
      await openServer(url);
    });
    // CO-114 : mise à jour de l'application depuis le Cockpit connecté (installateur construit par windows-app.cjs).
    // La page hébergée la demande (bandeau « mise à jour disponible ») ; l'installateur est vérifié (sha512) puis lancé
    // en silencieux : il remplace l'application en place et la relance, réglages et adresse du serveur conservés.
    const fromPage = event => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && !!origin && (() => { try { return new URL(event.senderFrame.url).origin === origin; } catch { return false; } })();
    ipcMain.handle('meta:app-info', () => ({ version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, canUpdate: app.isPackaged && process.platform === 'win32' }));
    let updating = false;
    ipcMain.handle('meta:update', async event => {
      if (!fromPage(event)) throw Error('Fenêtre non autorisée.');
      if (!app.isPackaged || process.platform !== 'win32') throw Error('Mise à jour possible seulement pour l’application Windows installée.');
      if (updating) throw Error('Mise à jour déjà en cours.');
      updating = true;
      try {
        const ses = win.webContents.session;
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
    require('./desktop-features.cjs')({app,win,origin:remote||''});
    // CO-115 : bibliothèque de jeux — détection, lancement et temps de jeu sur ce PC (page Jeux du Cockpit connecté).
    require('./desktop-games.cjs')({ app, win, isAllowedSender: fromPage });
    if (remote) await openServer(remote); else await setupPage();
  }).catch(err => { console.error(err.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => ownedServer?.close());
}
