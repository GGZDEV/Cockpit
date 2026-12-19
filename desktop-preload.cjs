const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('metaDesktop',{
  state:()=>ipcRenderer.invoke('meta:desktop','state'),
  command:name=>ipcRenderer.invoke('meta:desktop',name),
  setServer:url=>ipcRenderer.invoke('meta:set-server',url),
  // CO-114 : version installée et mise à jour sans réinstallation manuelle.
  appInfo:()=>ipcRenderer.invoke('meta:app-info'),
  installUpdate:()=>ipcRenderer.invoke('meta:update'),
  // CO-115/116 : page Jeux — scan du PC (lanceurs, dossiers, Game Bar, programmes, compte Steam), choix d'un exécutable, lancement et sessions de jeu mesurées.
  games:{
    state:()=>ipcRenderer.invoke('meta:games','state'),
    scan:options=>ipcRenderer.invoke('meta:games','scan',options),
    pick:()=>ipcRenderer.invoke('meta:games','pick'),
    launch:game=>ipcRenderer.invoke('meta:games','launch',game),
    sessions:()=>ipcRenderer.invoke('meta:games','sessions'),
    ack:list=>ipcRenderer.invoke('meta:games','ack',list),
    watch:list=>ipcRenderer.invoke('meta:games','watch',list),
    onChange:callback=>ipcRenderer.on('meta:games',(_event,state)=>callback(state))
  },
  // CO-124 : navigateur intégré de la Veille — autorise l'affichage de cette page dans le cadre de Cockpit.
  allowFrame:url=>ipcRenderer.invoke('meta:frame',url),
  onSurface:callback=>ipcRenderer.on('meta:surface',(_event,surface)=>callback(surface))
});
