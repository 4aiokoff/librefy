const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('librefyAPI', {
  // Window controls
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  setMiniplayer: (enabled) => ipcRenderer.invoke('win:miniplayer', enabled),
  onWindowState: (cb) => ipcRenderer.on('win:state', (_, data) => cb(data)),

  // Library & State
  getInitialData: () => ipcRenderer.invoke('app:init'),
  rescanLibrary: (force = false) => ipcRenderer.invoke('library:rescan', force),
  onScanProgress: (cb) => ipcRenderer.on('library:scan-progress', (_, data) => cb(data)),
  saveState: (state) => ipcRenderer.invoke('state:save', state),

  // Dialogs & File operations
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  pickImage: () => ipcRenderer.invoke('dialog:pickImage'),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),
  exportPlaylistM3U: (playlistData) => ipcRenderer.invoke('playlist:exportM3U', playlistData),
  importPlaylistM3U: () => ipcRenderer.invoke('playlist:importM3U'),

  // Lyrics
  getLyrics: (track) => ipcRenderer.invoke('lyrics:get', track),
  saveLyrics: (trackId, text) => ipcRenderer.invoke('lyrics:save', trackId, text)
});
