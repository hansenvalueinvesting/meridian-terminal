const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('terminal', {
  call: async (name, ...args) => { const r = await ipcRenderer.invoke('api', name, args); if (r && r.__error) throw new Error(r.__error); return r.value; },
  open: url => ipcRenderer.invoke('open', url),
});
