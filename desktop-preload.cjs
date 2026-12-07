const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('metaDesktop',{
  state:()=>ipcRenderer.invoke('meta:desktop','state'),
  command:name=>ipcRenderer.invoke('meta:desktop',name),
  setServer:url=>ipcRenderer.invoke('meta:set-server',url),
  onSurface:callback=>ipcRenderer.on('meta:surface',(_event,surface)=>callback(surface))
});
