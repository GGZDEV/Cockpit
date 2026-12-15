const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('metaDesktop',{
  state:()=>ipcRenderer.invoke('meta:desktop','state'),
  command:name=>ipcRenderer.invoke('meta:desktop',name),
  setServer:url=>ipcRenderer.invoke('meta:set-server',url),
  // CO-114 : version installée et mise à jour sans réinstallation manuelle.
  appInfo:()=>ipcRenderer.invoke('meta:app-info'),
  installUpdate:()=>ipcRenderer.invoke('meta:update'),
  onSurface:callback=>ipcRenderer.on('meta:surface',(_event,surface)=>callback(surface))
});
