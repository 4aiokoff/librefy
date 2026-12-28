const path = require('path');
const fs = require('fs');
const os = require('os');

function getDefaultMusicDir() {
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      const music = app.getPath('music');
      if (music) return music;
    }
  } catch {}
  return path.join(os.homedir(), 'Music');
}

function getDataDir() {
  if (process.env.LIBREFY_DATA_DIR) {
    return path.resolve(process.env.LIBREFY_DATA_DIR);
  }
  // In packaged builds (Windows/macOS/Linux installers), store data in userData unless portable data dir exists next to exe
  try {
    const { app } = require('electron');
    if (app && app.isPackaged) {
      const exeDir = path.dirname(app.getPath('exe'));
      const portableData = path.join(exeDir, 'data');
      if (fs.existsSync(portableData)) return portableData;
      return path.join(app.getPath('userData'), 'librefy-data');
    }
  } catch {}
  // In development / source checkout, keep data inside ./data
  return path.resolve(__dirname, '..', 'data');
}

module.exports = {
  getDefaultMusicDir,
  getDataDir
};
