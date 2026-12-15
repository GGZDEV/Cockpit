// CO-114 : pont de la barre de titre (desktop-titlebar.html) — commandes de fenêtre et couleurs reçues de la page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cockpitTitlebar', {
  command: (name, at) => ipcRenderer.send('titlebar:command', name, at),
  onState: callback => ipcRenderer.on('titlebar:state', (_event, state) => callback(state)),
});
