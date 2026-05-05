const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // window controls
  winMin: () => ipcRenderer.send('window:min'),
  winMax: () => ipcRenderer.send('window:max'),
  winClose: () => ipcRenderer.send('window:close'),

  // dialogs
  openFile: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  openDirectory: (defaultPath) => ipcRenderer.invoke('dialog:openDirectory', defaultPath),

  // system
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),

  // media
  prepareVideoForPlayback: (p) => ipcRenderer.invoke('video:preparePlayback', p),

  // backend
  getBackendUrl: () => ipcRenderer.invoke('backend:getUrl'),

  // camera popup (main window → open popup)
  openCameraPopup: () => ipcRenderer.invoke('cam:openPopup'),

  // camera popup IPC — popup sends toggle command to main window
  sendCamToggle: (idx) => ipcRenderer.send('cam:toggle', idx),
  // main window listens for toggle commands forwarded from popup
  onCamToggle: (cb) => ipcRenderer.on('cam:toggle', (_evt, idx) => cb(idx)),

  // main window pushes state to popup
  sendCamStateUpdate: (states) => ipcRenderer.send('cam:stateUpdate', states),
  // popup listens for state updates
  onCamStateUpdate: (cb) => ipcRenderer.on('cam:stateUpdate', (_evt, states) => cb(states)),

  // popup requests initial states from main window
  requestCamStates: () => ipcRenderer.send('cam:requestStates'),
  // main window listens for state requests
  onCamRequestStates: (cb) => ipcRenderer.on('cam:requestStates', () => cb()),
});
