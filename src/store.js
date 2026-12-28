const fs = require('fs');
const path = require('path');
const { getDataDir, getDefaultMusicDir } = require('./paths');

const DATA_DIR = getDataDir();
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function getDefaultState() {
  return {
    folders: [getDefaultMusicDir()],
    playlists: [],
    likedTrackIds: [],
    followedArtists: [],
    pinnedItems: [
      { type: 'liked', id: 'liked' }
    ],
    playCounts: {},
    playEvents: [],
    recentlyPlayed: [],
    trackOverrides: {},
    artistProfiles: {},
    playback: {
      currentTrackId: null,
      position: 0,
      queue: [],
      context: { type: 'home', id: 'home', name: 'Librefy' },
      shuffle: false,
      repeat: 'off', // 'off' | 'all' | 'one'
      volume: 0.8,
      muted: false,
      eqEnabled: false,
      eqPreset: 'Flat',
      eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      crossfadeSeconds: 0,
      playbackRate: 1.0,
      reverbEnabled: false,
      reverbAmount: 0.25
    },
    ui: {
      sidebarCollapsed: false,
      rightPanelOpen: true,
      rightPanelTab: 'now-playing', // 'now-playing' | 'queue' | 'lyrics' | 'eq'
      profileName: 'User',
      debugMode: false
    }
  };
}

function deepMerge(target, source) {
  const out = { ...target };
  for (const key of Object.keys(source || {})) {
    if (
      source[key] &&
      typeof source[key] === 'object' &&
      !Array.isArray(source[key]) &&
      target[key] &&
      typeof target[key] === 'object' &&
      !Array.isArray(target[key])
    ) {
      out[key] = deepMerge(target[key], source[key]);
    } else {
      out[key] = source[key];
    }
  }
  return out;
}

function loadState() {
  const defaults = getDefaultState();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STATE_FILE)) {
    saveState(defaults);
    return JSON.parse(JSON.stringify(defaults));
  }
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return deepMerge(defaults, raw);
  } catch (err) {
    console.error('Failed to parse state.json, using defaults:', err);
    return JSON.parse(JSON.stringify(defaults));
  }
}

let saveTimer = null;
let latestState = null;

function saveState(state, immediate = false) {
  latestState = state;
  if (immediate) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
    return;
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(STATE_FILE, JSON.stringify(latestState, null, 2), 'utf8');
    } catch (e) {
      console.error('Error saving state:', e);
    }
  }, 250);
}

module.exports = {
  DATA_DIR,
  STATE_FILE,
  getDefaultState,
  loadState,
  saveState
};
