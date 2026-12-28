const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { getDataDir, getDefaultMusicDir } = require('./paths');

// Keep Electron cache/profile data inside DATA_DIR (portable or OS userData)
const DATA_DIR = getDataDir();
const ELECTRON_USER_DATA = path.join(DATA_DIR, 'electron-user-data');
const ELECTRON_SESSION_DATA = path.join(DATA_DIR, 'electron-session');
fs.mkdirSync(ELECTRON_USER_DATA, { recursive: true });
fs.mkdirSync(ELECTRON_SESSION_DATA, { recursive: true });
app.setPath('userData', ELECTRON_USER_DATA);
app.setPath('sessionData', ELECTRON_SESSION_DATA);

if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-features', 'Vulkan');
}

const { loadState, saveState } = require('./store');
const { scanLibrary, getLyricsForTrack, saveLyricsForTrack } = require('./scanner');

let mainWindow = null;
let normalBounds = { width: 1440, height: 900 };
let isMiniplayer = false;
let currentTracks = [];

function syncFolderPlaylists(state, tracks) {
  const folderMap = new Map();
  for (const t of tracks) {
    if (t.playlistFolder && t.playlistName) {
      if (!folderMap.has(t.playlistFolder)) {
        folderMap.set(t.playlistFolder, { name: t.playlistName, trackIds: [] });
      }
      folderMap.get(t.playlistFolder).trackIds.push(t.id);
    }
  }

  let changed = false;
  for (const [folderPath, info] of folderMap.entries()) {
    const existing = state.playlists.find(p => p.folderPath === folderPath);
    if (!existing) {
      const id = 'folder_' + Buffer.from(folderPath).toString('hex').slice(0, 12);
      state.playlists.push({
        id,
        name: info.name,
        description: `Local folder: ${folderPath}`,
        folderPath,
        isFolderPlaylist: true,
        customCover: null,
        trackIds: info.trackIds,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      if (!state.pinnedItems.some(p => p.id === id)) {
        state.pinnedItems.push({ type: 'playlist', id });
      }
      changed = true;
    } else {
      const validSet = new Set(info.trackIds);
      const kept = existing.trackIds.filter(tid => validSet.has(tid));
      const keptSet = new Set(kept);
      const added = info.trackIds.filter(tid => !keptSet.has(tid));
      if (added.length > 0 || kept.length !== existing.trackIds.length) {
        existing.trackIds = [...kept, ...added];
        existing.updatedAt = Date.now();
        changed = true;
      }
    }
  }
  return changed;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    backgroundColor: '#000000',
    title: 'Librefy',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('win:state', { maximized: true, miniplayer: isMiniplayer });
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('win:state', { maximized: false, miniplayer: isMiniplayer });
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Window IPC
ipcMain.on('win:minimize', () => mainWindow?.minimize());
ipcMain.on('win:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('win:close', () => mainWindow?.close());
ipcMain.handle('win:isMaximized', () => mainWindow ? mainWindow.isMaximized() : false);

ipcMain.handle('win:miniplayer', (_, enable) => {
  if (!mainWindow) return false;
  isMiniplayer = Boolean(enable);
  if (isMiniplayer) {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    normalBounds = mainWindow.getBounds();
    mainWindow.setMinimumSize(360, 140);
    mainWindow.setSize(420, 170);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(960, 640);
    mainWindow.setBounds(normalBounds);
  }
  mainWindow.webContents.send('win:state', { maximized: mainWindow.isMaximized(), miniplayer: isMiniplayer });
  return isMiniplayer;
});

// App Init & Library
ipcMain.handle('app:init', async () => {
  const state = loadState();
  currentTracks = await scanLibrary(state.folders, {
    force: false,
    onProgress: (p) => mainWindow?.webContents.send('library:scan-progress', p)
  });
  const changed = syncFolderPlaylists(state, currentTracks);
  if (changed) saveState(state, true);
  return {
    state,
    tracks: currentTracks
  };
});

ipcMain.handle('library:rescan', async (_, force = false) => {
  const state = loadState();
  currentTracks = await scanLibrary(state.folders, {
    force,
    onProgress: (p) => mainWindow?.webContents.send('library:scan-progress', p)
  });
  const changed = syncFolderPlaylists(state, currentTracks);
  if (changed) saveState(state, true);
  return { tracks: currentTracks, state };
});

ipcMain.handle('state:save', async (_, newState) => {
  saveState(newState, false);
  return true;
});

// Dialogs
ipcMain.handle('dialog:pickFolder', async () => {
  const state = loadState();
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    defaultPath: state.folders[0] || getDefaultMusicDir()
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('dialog:pickImage', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    defaultPath: app.getPath('pictures') || os.homedir(),
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('shell:showInFolder', async (_, filePath) => {
  if (filePath && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return true;
  }
  return false;
});

// M3U8 Export / Import
ipcMain.handle('playlist:exportM3U', async (_, { name, filePaths }) => {
  const state = loadState();
  const baseDir = state.folders[0] || getDefaultMusicDir();
  const safeName = name.replace(/[^\w\s-]/g, '_');
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: path.join(baseDir, `${safeName}.m3u8`),
    filters: [{ name: 'M3U8 Playlist', extensions: ['m3u8', 'm3u'] }]
  });
  if (res.canceled || !res.filePath) return null;
  const content = ['#EXTM3U', `#PLAYLIST:${name}`, ...filePaths].join('\n');
  fs.writeFileSync(res.filePath, content, 'utf8');
  return res.filePath;
});

ipcMain.handle('playlist:importM3U', async () => {
  const state = loadState();
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    defaultPath: state.folders[0] || getDefaultMusicDir(),
    filters: [{ name: 'Playlists', extensions: ['m3u8', 'm3u'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  const lines = fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
  const resolved = lines.map(l => path.isAbsolute(l) ? l : path.resolve(path.dirname(filePath), l));
  return {
    name: path.basename(filePath, path.extname(filePath)),
    filePaths: resolved
  };
});

// Lyrics
ipcMain.handle('lyrics:get', async (_, track) => {
  if (!track) return null;
  const local = getLyricsForTrack(track);
  if (local) return local;
  try {
    const { parseFile } = await import('music-metadata');
    const meta = await parseFile(track.filePath, { duration: false });
    if (meta?.common?.lyrics?.length) {
      const first = meta.common.lyrics[0];
      const text = typeof first === 'string' ? first : (first?.text || '');
      if (text.trim()) {
        return {
          type: /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(text) ? 'lrc' : 'plain',
          text,
          source: 'embedded'
        };
      }
    }
  } catch {}
  return null;
});

ipcMain.handle('lyrics:save', async (_, trackId, text) => {
  return saveLyricsForTrack(trackId, text);
});
