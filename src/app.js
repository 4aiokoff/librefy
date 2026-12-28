import { LibrefyAudioEngine, EQ_BANDS, EQ_PRESETS } from './audio.js';

const audio = new LibrefyAudioEngine();

const appState = {
  state: null,
  rawTracks: [],
  tracks: [],
  trackMap: new Map(),
  artistsMap: new Map(),
  albumsMap: new Map(),

  // Navigation history
  history: [],
  historyIdx: -1,
  route: { name: 'home' }, // home | playlist | liked | artist | album | search | browse | stats | settings

  // View UI state
  homeFilter: 'all',
  libFilter: null, // null | playlists | artists | albums
  libSearch: '',
  libSort: 'recents', // recents | alpha | count
  playlistSearch: '',
  playlistSort: 'custom', // custom | title | artist | album | added | duration | plays
  searchQuery: '',
  statsWeekKey: null, // null = current week, 'all' = all time, or 'YYYY-MM-DD' Monday key

  // Playback runtime
  currentTrackId: null,
  isPlaying: false,
  activePlayEventIdx: -1,
  queue: [],       // explicitly queued trackIds (played next)
  contextList: [], // current context trackIds
  contextPos: -1,
  contextMeta: { type: 'home', id: 'home', name: 'Librefy' },
  playedHistory: [],
  visualizerEnabled: false
};

// ==================== HELPERS ====================
function fileUrl(p) {
  if (!p) return '';
  if (p.startsWith('file://') || p.startsWith('data:')) return p;
  const norm = p.replace(/\\/g, '/');
  const winMatch = norm.match(/^([A-Za-z]:)\/(.*)$/);
  if (winMatch) {
    const encodedRest = winMatch[2].split('/').map(s => encodeURIComponent(s)).join('/');
    return `file:///${winMatch[1]}/${encodedRest}`;
  }
  return 'file://' + norm.split('/').map(s => encodeURIComponent(s)).join('/').replace(/^%2F/, '/');
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function fmtTotalDuration(tracks) {
  const totalSec = tracks.reduce((acc, t) => acc + (t.duration || 0), 0);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hrs > 0) return `${hrs} hr ${mins} min`;
  return `${mins} min`;
}

function fmtRelativeDate(ms) {
  if (!ms) return 'Recently';
  const diff = Date.now() - ms;
  const days = Math.floor(diff / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  const d = new Date(ms);
  return d.toLocaleDateString();
}

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  document.querySelectorAll('.toast').forEach(el => el.remove());
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function persistState() {
  window.librefyAPI.saveState(appState.state);
}

// Extract dominant color from image URL for dynamic header gradient
const colorCache = new Map();
function getDominantColor(imgSrc) {
  if (!imgSrc) return Promise.resolve('rgb(29, 117, 255)');
  if (colorCache.has(imgSrc)) return Promise.resolve(colorCache.get(imgSrc));
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 24;
        c.height = 24;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) {
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (lum > 22 && lum < 235) {
            r += data[i];
            g += data[i + 1];
            b += data[i + 2];
            n++;
          }
        }
        if (n === 0) {
          resolve('rgb(38, 72, 140)');
          return;
        }
        r = Math.min(200, Math.round(r / n));
        g = Math.min(200, Math.round(g / n));
        b = Math.min(210, Math.round(b / n));
        const col = `rgb(${r}, ${g}, ${b})`;
        colorCache.set(imgSrc, col);
        resolve(col);
      } catch {
        resolve('rgb(29, 117, 255)');
      }
    };
    img.onerror = () => resolve('rgb(29, 117, 255)');
    img.src = imgSrc;
  });
}

function setHeaderGradient(color) {
  const el = document.getElementById('main-gradient-bg');
  el.style.background = `linear-gradient(180deg, ${color} 0%, rgba(18,18,18,0.6) 62%, rgba(18,18,18,0) 100%)`;
}

// ==================== INDEX BUILDER ====================
function rebuildIndexes() {
  const overrides = appState.state.trackOverrides || {};
  const profiles = appState.state.artistProfiles || {};

  // Apply non-destructive track overrides
  appState.tracks = (appState.rawTracks || []).map(raw => {
    const ov = overrides[raw.id];
    if (!ov) return raw;
    const artists = Array.isArray(ov.artists) && ov.artists.length ? ov.artists : raw.artists;
    return {
      ...raw,
      title: ov.title || raw.title,
      artists,
      artist: artists[0],
      album: ov.album || raw.album,
      year: ov.year !== undefined ? ov.year : raw.year,
      coverPath: ov.coverPath !== undefined ? ov.coverPath : raw.coverPath,
      explicit: ov.explicit !== undefined ? Boolean(ov.explicit) : raw.explicit
    };
  });

  appState.trackMap = new Map();
  appState.artistsMap = new Map();
  appState.albumsMap = new Map();

  for (const t of appState.tracks) {
    appState.trackMap.set(t.id, t);

    // Artists
    const artistList = Array.isArray(t.artists) && t.artists.length ? t.artists : [t.artist];
    for (const aName of artistList) {
      if (!appState.artistsMap.has(aName)) {
        appState.artistsMap.set(aName, {
          name: aName,
          tracks: [],
          albums: new Set(),
          coverPath: null,
          bannerPath: null,
          bio: '',
          verified: true,
          customListeners: '',
          totalPlays: 0,
          isCustomProfile: false
        });
      }
      const aObj = appState.artistsMap.get(aName);
      aObj.tracks.push(t);
      if (t.album) aObj.albums.add(t.album);
      if (!aObj.coverPath && t.coverPath) aObj.coverPath = t.coverPath;
      aObj.totalPlays += (appState.state.playCounts[t.id] || 0);
    }

    // Albums
    const albumKey = `${t.album}___${t.albumArtist || t.artist}`;
    if (!appState.albumsMap.has(albumKey)) {
      appState.albumsMap.set(albumKey, {
        key: albumKey,
        name: t.album || 'Local Singles',
        artist: t.albumArtist || t.artist,
        year: t.year || null,
        tracks: [],
        coverPath: t.coverPath || null
      });
    }
    const alb = appState.albumsMap.get(albumKey);
    alb.tracks.push(t);
    if (!alb.coverPath && t.coverPath) alb.coverPath = t.coverPath;
  }

  // Merge custom / edited artist profiles (including brand-new artists created in Debug Mode)
  for (const [aName, prof] of Object.entries(profiles)) {
    if (!appState.artistsMap.has(aName)) {
      appState.artistsMap.set(aName, {
        name: aName,
        tracks: [],
        albums: new Set(),
        coverPath: null,
        bannerPath: null,
        bio: '',
        verified: true,
        customListeners: '',
        totalPlays: 0,
        isCustomProfile: true
      });
    }
    const aObj = appState.artistsMap.get(aName);
    if (prof.avatarImage) aObj.coverPath = prof.avatarImage;
    if (prof.bannerImage) aObj.bannerPath = prof.bannerImage;
    if (prof.bio !== undefined) aObj.bio = prof.bio;
    if (prof.verified !== undefined) aObj.verified = prof.verified;
    if (prof.customListeners !== undefined) aObj.customListeners = prof.customListeners;
    aObj.isCustomProfile = true;
  }
}

function getPlaylistTracks(pl) {
  return (pl.trackIds || []).map(id => appState.trackMap.get(id)).filter(Boolean);
}

function getPlaylistCovers(pl) {
  if (pl.customCover) return [fileUrl(pl.customCover)];
  const covers = [];
  const seen = new Set();
  for (const t of getPlaylistTracks(pl)) {
    if (t.coverPath && !seen.has(t.coverPath)) {
      seen.add(t.coverPath);
      covers.push(fileUrl(t.coverPath));
      if (covers.length === 4) break;
    }
  }
  return covers;
}

function renderCoverHtml(covers, cls = '') {
  if (!covers || covers.length === 0) {
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="#666"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
  }
  if (covers.length >= 4) {
    return `<div class="lib-collage">${covers.slice(0, 4).map(c => `<img src="${c}" loading="lazy"/>`).join('')}</div>`;
  }
  return `<img src="${covers[0]}" class="${cls}" loading="lazy"/>`;
}

function generateSmartMixes() {
  const tracks = appState.tracks;
  if (!tracks.length) return [];

  const mixes = [];

  // Mix 1: Most Played / Heavy Rotation
  const byPlays = [...tracks].sort((a, b) => (appState.state.playCounts[b.id] || 0) - (appState.state.playCounts[a.id] || 0));
  if (byPlays.length) {
    mixes.push({
      id: 'mix_heavy',
      name: 'On Repeat Mix',
      description: 'Your most played local tracks & heavy rotation',
      trackIds: byPlays.slice(0, 30).map(t => t.id)
    });
  }

  // Mix 2: Chill / Slowed / Late Night
  const chill = tracks.filter(t => /slowed|reverb|chill|night|dream|love|smooth|lofi|ambient/i.test(`${t.title} ${t.artist}`));
  if (chill.length >= 3) {
    mixes.push({
      id: 'mix_chill',
      name: 'Late Night & Slowed Mix',
      description: 'Smooth vibes, slowed edits & late night cuts',
      trackIds: chill.slice(0, 35).map(t => t.id)
    });
  }

  // Mix 3: Top Artists Mix
  const topArtists = [...appState.artistsMap.values()].sort((a, b) => b.tracks.length - a.tracks.length).slice(0, 3);
  if (topArtists.length) {
    const names = topArtists.map(a => a.name).join(', ');
    const artistTracks = tracks.filter(t => topArtists.some(a => t.artists.includes(a.name)));
    mixes.push({
      id: 'mix_artists',
      name: 'Daily Mix 1',
      description: names + ' and more',
      trackIds: artistTracks.slice(0, 40).map(t => t.id)
    });
  }

  // Mix 4: Discovery / Fresh Additions
  const newest = [...tracks].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  mixes.push({
    id: 'mix_fresh',
    name: 'Recently Added Mix',
    description: 'Latest files scanned into your local library',
    trackIds: newest.slice(0, 30).map(t => t.id)
  });

  return mixes;
}

// ==================== NAVIGATION ====================
function navigate(route, pushHistory = true) {
  if (pushHistory) {
    appState.history = appState.history.slice(0, appState.historyIdx + 1);
    appState.history.push(route);
    appState.historyIdx = appState.history.length - 1;
  }
  appState.route = route;
  updateNavButtons();
  renderMainView();
  renderLeftSidebar();
}

function updateNavButtons() {
  document.getElementById('btn-back').disabled = appState.historyIdx <= 0;
  document.getElementById('btn-forward').disabled = appState.historyIdx >= appState.history.length - 1;
  document.getElementById('btn-home').classList.toggle('active', appState.route.name === 'home');
  document.getElementById('btn-browse').classList.toggle('active', appState.route.name === 'browse');
}

// ==================== PLAYBACK LOGIC ====================
function isLiked(trackId) {
  return appState.state.likedTrackIds.includes(trackId);
}

function toggleLike(trackId) {
  if (!trackId) return;
  const idx = appState.state.likedTrackIds.indexOf(trackId);
  if (idx >= 0) {
    appState.state.likedTrackIds.splice(idx, 1);
    showToast('Removed from Liked Songs');
  } else {
    appState.state.likedTrackIds.unshift(trackId);
    showToast('Added to Liked Songs');
  }
  persistState();
  renderPlayerBar();
  renderLeftSidebar();
  renderRightSidebar();
  if (appState.route.name === 'liked' || appState.route.name === 'playlist' || appState.route.name === 'artist' || appState.route.name === 'album' || appState.route.name === 'search') {
    renderMainView();
  }
}

async function playTrackFromContext(trackId, contextTrackIds, contextMeta, { crossfade = false } = {}) {
  const track = appState.trackMap.get(trackId);
  if (!track) return;

  if (appState.currentTrackId && appState.currentTrackId !== trackId) {
    appState.playedHistory.push(appState.currentTrackId);
  }

  appState.currentTrackId = trackId;
  appState.contextList = [...contextTrackIds];
  appState.contextPos = appState.contextList.indexOf(trackId);
  appState.contextMeta = contextMeta || { type: 'library', id: 'all', name: 'Library' };
  appState.isPlaying = true;

  // Record play count, weekly playEvents & recent
  appState.state.playCounts[trackId] = (appState.state.playCounts[trackId] || 0) + 1;
  if (!Array.isArray(appState.state.playEvents)) appState.state.playEvents = [];
  appState.state.playEvents.push({ trackId, ts: Date.now(), seconds: 0 });
  appState.activePlayEventIdx = appState.state.playEvents.length - 1;

  appState.state.recentlyPlayed = [
    { trackId, playedAt: Date.now() },
    ...appState.state.recentlyPlayed.filter(r => r.trackId !== trackId)
  ].slice(0, 80);
  appState.state.playback.currentTrackId = trackId;
  appState.state.playback.position = 0;
  appState.state.playback.context = appState.contextMeta;
  persistState();

  const artistObj = appState.artistsMap.get(track.artist);
  if (artistObj) {
    artistObj.totalPlays = artistObj.tracks.reduce((acc, t) => acc + (appState.state.playCounts[t.id] || 0), 0);
  }

  await audio.loadAndPlay(track.filePath, { autoplay: true, crossfade });
  updateMediaSession(track);
  updateUIForTrack();
}

function togglePlayPause() {
  if (!appState.currentTrackId) {
    if (appState.tracks.length > 0) {
      playTrackFromContext(appState.tracks[0].id, appState.tracks.map(t => t.id), { type: 'library', id: 'all', name: 'Library' });
    }
    return;
  }
  if (audio.paused) {
    audio.play();
    appState.isPlaying = true;
  } else {
    audio.pause();
    appState.isPlaying = false;
  }
  updatePlayStateUI();
}

function playNext(fromAutoEnd = false, crossfade = false) {
  if (fromAutoEnd && appState.state.playback.repeat === 'one') {
    audio.seek(0);
    audio.play();
    return;
  }
  if (appState.queue.length > 0) {
    const nextId = appState.queue.shift();
    appState.state.playback.queue = [...appState.queue];
    playTrackFromContext(nextId, appState.contextList, appState.contextMeta, { crossfade });
    return;
  }
  if (!appState.contextList.length) return;

  let nextIdx;
  if (appState.state.playback.shuffle) {
    if (appState.contextList.length === 1) nextIdx = 0;
    else {
      do {
        nextIdx = Math.floor(Math.random() * appState.contextList.length);
      } while (nextIdx === appState.contextPos);
    }
  } else {
    nextIdx = appState.contextPos + 1;
    if (nextIdx >= appState.contextList.length) {
      if (appState.state.playback.repeat === 'all' || !fromAutoEnd) {
        nextIdx = 0;
      } else {
        appState.isPlaying = false;
        updatePlayStateUI();
        return;
      }
    }
  }
  const nextId = appState.contextList[nextIdx];
  playTrackFromContext(nextId, appState.contextList, appState.contextMeta, { crossfade });
}

function playPrev() {
  if (audio.currentTime > 3) {
    audio.seek(0);
    return;
  }
  if (appState.playedHistory.length > 0) {
    const prevId = appState.playedHistory.pop();
    playTrackFromContext(prevId, appState.contextList, appState.contextMeta);
    return;
  }
  if (!appState.contextList.length) return;
  const prevIdx = (appState.contextPos - 1 + appState.contextList.length) % appState.contextList.length;
  playTrackFromContext(appState.contextList[prevIdx], appState.contextList, appState.contextMeta);
}

function toggleShuffle() {
  appState.state.playback.shuffle = !appState.state.playback.shuffle;
  persistState();
  updateControlToggles();
  if (appState.route.name === 'playlist' || appState.route.name === 'artist' || appState.route.name === 'liked') {
    renderMainView();
  }
}

function cycleRepeat() {
  const order = ['off', 'all', 'one'];
  const idx = order.indexOf(appState.state.playback.repeat);
  appState.state.playback.repeat = order[(idx + 1) % order.length];
  persistState();
  updateControlToggles();
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artists.join(', '),
    album: track.album,
    artwork: track.coverPath ? [{ src: fileUrl(track.coverPath) }] : []
  });
  navigator.mediaSession.setActionHandler('play', () => togglePlayPause());
  navigator.mediaSession.setActionHandler('pause', () => togglePlayPause());
  navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
  navigator.mediaSession.setActionHandler('nexttrack', () => playNext(false));
}

function updateUIForTrack() {
  renderPlayerBar();
  renderLeftSidebar();
  renderRightSidebar();
  renderFullscreenOverlay();
  // Update playing row highlight without full page scroll reset
  document.querySelectorAll('.track-row').forEach(row => {
    const tid = row.dataset.trackId;
    const isThis = tid === appState.currentTrackId;
    row.classList.toggle('playing', isThis);
    const idxCell = row.querySelector('.track-idx');
    if (idxCell) {
      const idxNum = row.dataset.index;
      if (isThis) {
        idxCell.innerHTML = `
          <div class="eq-bars ${appState.isPlaying ? '' : 'paused'}"><span></span><span></span><span></span></div>
          <button class="row-play-btn">${appState.isPlaying ? pauseSvg(14) : playSvg(14)}</button>
        `;
      } else {
        idxCell.innerHTML = `
          <span class="track-idx-num">${idxNum}</span>
          <button class="row-play-btn">${playSvg(14)}</button>
        `;
      }
    }
  });
  const t = appState.trackMap.get(appState.currentTrackId);
  document.getElementById('window-title-label').textContent = t ? `${t.title} — ${t.artist} • Librefy` : 'Librefy Local';
}

function updatePlayStateUI() {
  const btn = document.getElementById('btn-play-pause');
  btn.innerHTML = appState.isPlaying ? pauseSvg(16) : playSvg(16);
  document.querySelectorAll('.eq-bars').forEach(el => el.classList.toggle('paused', !appState.isPlaying));
  const heroPlay = document.getElementById('hero-play-btn');
  if (heroPlay && isContextPlaying(appState.route)) {
    heroPlay.innerHTML = appState.isPlaying ? pauseSvg(24) : playSvg(24);
  }
}

function isContextPlaying(route) {
  if (!appState.currentTrackId) return false;
  if (route.name === 'playlist') return appState.contextMeta.id === route.id;
  if (route.name === 'liked') return appState.contextMeta.id === 'liked';
  if (route.name === 'artist') return appState.contextMeta.id === route.artistName;
  if (route.name === 'album') return appState.contextMeta.id === route.albumKey;
  return false;
}

// ==================== SVGs ====================
function playSvg(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M7.05 3.606l13.49 7.788a.7.7 0 0 1 0 1.212L7.05 20.394A.7.7 0 0 1 6 19.788V4.212a.7.7 0 0 1 1.05-.606z"/></svg>`;
}
function pauseSvg(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M5.7 3a.7.7 0 0 0-.7.7v16.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V3.7a.7.7 0 0 0-.7-.7H5.7zm10 0a.7.7 0 0 0-.7.7v16.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V3.7a.7.7 0 0 0-.7-.7h-2.6z"/></svg>`;
}
function likeSvg(liked, size = 18) {
  if (liked) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="#1d75ff"><circle cx="12" cy="12" r="10"/><path d="M8.5 12.2l2.3 2.3 4.8-4.8" fill="none" stroke="#000" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8.5v7M8.5 12h7"/></svg>`;
}
function pinSvg(size = 12) {
  return `<svg class="pin-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3l5 5-2 2-2-1-4 4 1 5-2 2-4-4-5 5-1-1 5-5-4-4 2-2 5 1 4-4-1-2z"/></svg>`;
}

// ==================== LEFT SIDEBAR ====================
function isPinned(type, id) {
  return appState.state.pinnedItems.some(p => p.type === type && p.id === id);
}

function togglePin(type, id) {
  const idx = appState.state.pinnedItems.findIndex(p => p.type === type && p.id === id);
  if (idx >= 0) appState.state.pinnedItems.splice(idx, 1);
  else appState.state.pinnedItems.push({ type, id });
  persistState();
  renderLeftSidebar();
}

function renderLeftSidebar() {
  const sidebar = document.getElementById('left-sidebar');
  sidebar.classList.toggle('collapsed', Boolean(appState.state.ui.sidebarCollapsed));

  // Filter pills
  document.querySelectorAll('#library-pills .pill').forEach(p => {
    p.classList.toggle('active', p.dataset.libFilter === appState.libFilter);
  });

  const sortLabels = { recents: 'Recents', alpha: 'Alphabetical', count: 'Track count' };
  document.getElementById('lib-sort-label').textContent = sortLabels[appState.libSort];

  const items = [];

  // 1. Liked Songs
  items.push({
    type: 'liked',
    id: 'liked',
    title: 'Liked Songs',
    sub: `Playlist • ${appState.state.likedTrackIds.length} songs`,
    pinned: isPinned('liked', 'liked'),
    updatedAt: Date.now(),
    count: appState.state.likedTrackIds.length,
    active: appState.route.name === 'liked',
    playing: appState.contextMeta.id === 'liked'
  });

  // 2. Playlists
  if (!appState.libFilter || appState.libFilter === 'playlists') {
    for (const pl of appState.state.playlists) {
      const cnt = getPlaylistTracks(pl).length;
      items.push({
        type: 'playlist',
        id: pl.id,
        title: pl.name,
        sub: `Playlist • ${cnt} songs`,
        covers: getPlaylistCovers(pl),
        pinned: isPinned('playlist', pl.id),
        updatedAt: pl.updatedAt || pl.createdAt || 0,
        count: cnt,
        active: appState.route.name === 'playlist' && appState.route.id === pl.id,
        playing: appState.contextMeta.id === pl.id
      });
    }
  }

  // 3. Followed Artists
  if (!appState.libFilter || appState.libFilter === 'artists') {
    for (const artistName of appState.state.followedArtists) {
      const a = appState.artistsMap.get(artistName);
      if (!a) continue;
      items.push({
        type: 'artist',
        id: artistName,
        title: artistName,
        sub: `Artist • ${a.tracks.length} songs`,
        covers: a.coverPath ? [fileUrl(a.coverPath)] : [],
        pinned: isPinned('artist', artistName),
        updatedAt: 0,
        count: a.tracks.length,
        active: appState.route.name === 'artist' && appState.route.artistName === artistName,
        playing: appState.contextMeta.id === artistName
      });
    }
  }

  // 4. Albums (if Albums filter is active)
  if (appState.libFilter === 'albums') {
    for (const alb of appState.albumsMap.values()) {
      items.push({
        type: 'album',
        id: alb.key,
        title: alb.name,
        sub: `Album • ${alb.artist}`,
        covers: alb.coverPath ? [fileUrl(alb.coverPath)] : [],
        pinned: false,
        updatedAt: 0,
        count: alb.tracks.length,
        active: appState.route.name === 'album' && appState.route.albumKey === alb.key,
        playing: appState.contextMeta.id === alb.key
      });
    }
  }

  // Search filter
  const q = appState.libSearch.trim().toLowerCase();
  const filtered = q ? items.filter(it => it.title.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q)) : items;

  // Sort: pinned first, then selected sort
  filtered.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (appState.libSort === 'alpha') return a.title.localeCompare(b.title);
    if (appState.libSort === 'count') return b.count - a.count;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  const listEl = document.getElementById('library-list');
  listEl.innerHTML = filtered.map(it => {
    let artHtml;
    if (it.type === 'liked') {
      artHtml = `<div class="lib-cover liked-gradient"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
    } else {
      artHtml = `<div class="lib-cover ${it.type === 'artist' ? 'artist' : ''}">${renderCoverHtml(it.covers)}</div>`;
    }
    return `
      <div class="lib-item ${it.active ? 'active' : ''} ${it.playing ? 'playing' : ''}" data-type="${it.type}" data-id="${escHtml(it.id)}" title="${escHtml(it.title)}">
        ${artHtml}
        <div class="lib-item-meta">
          <div class="lib-item-title">${escHtml(it.title)}</div>
          <div class="lib-item-sub">
            ${it.pinned ? pinSvg(11) : ''}
            <span>${escHtml(it.sub)}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.lib-item').forEach(el => {
    el.addEventListener('click', () => {
      const type = el.dataset.type;
      const id = el.dataset.id;
      if (type === 'liked') navigate({ name: 'liked' });
      else if (type === 'playlist') navigate({ name: 'playlist', id });
      else if (type === 'artist') navigate({ name: 'artist', artistName: id });
      else if (type === 'album') navigate({ name: 'album', albumKey: id });
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openLibraryContextMenu(e.clientX, e.clientY, el.dataset.type, el.dataset.id);
    });
  });
}

// ==================== MAIN VIEW RENDERERS ====================
function renderMainView() {
  const r = appState.route;
  document.getElementById('btn-stats')?.classList.toggle('active', r.name === 'stats');
  if (r.name === 'home') renderHomeView();
  else if (r.name === 'playlist') renderPlaylistView(r.id);
  else if (r.name === 'liked') renderLikedView();
  else if (r.name === 'artist') renderArtistView(r.artistName);
  else if (r.name === 'album') renderAlbumView(r.albumKey);
  else if (r.name === 'search') renderSearchView();
  else if (r.name === 'browse') renderBrowseView();
  else if (r.name === 'mix') renderMixView(r.id);
  else if (r.name === 'stats') renderStatsView();
  else if (r.name === 'settings') renderSettingsView();
}

function renderHomeView() {
  setHeaderGradient('rgb(22, 56, 128)');
  const container = document.getElementById('main-content');

  const mixes = generateSmartMixes();
  const topArtists = [...appState.artistsMap.values()].sort((a, b) => b.tracks.length - a.tracks.length);

  // Quick 8-card grid (Liked Songs + playlists + top artists)
  const quickItems = [
    {
      type: 'liked',
      id: 'liked',
      title: 'Liked Songs',
      isLiked: true,
      trackIds: appState.state.likedTrackIds
    },
    ...appState.state.playlists.slice(0, 4).map(pl => ({
      type: 'playlist',
      id: pl.id,
      title: pl.name,
      covers: getPlaylistCovers(pl),
      trackIds: getPlaylistTracks(pl).map(t => t.id)
    })),
    ...topArtists.slice(0, 4).map(a => ({
      type: 'artist',
      id: a.name,
      title: a.name,
      covers: a.coverPath ? [fileUrl(a.coverPath)] : [],
      trackIds: a.tracks.map(t => t.id)
    }))
  ].slice(0, 8);

  const recentTracks = appState.state.recentlyPlayed
    .map(r => appState.trackMap.get(r.trackId))
    .filter(Boolean)
    .slice(0, 12);

  const showPlaylists = appState.homeFilter === 'all' || appState.homeFilter === 'playlists';
  const showArtists = appState.homeFilter === 'all' || appState.homeFilter === 'artists';
  const showMixes = appState.homeFilter === 'all' || appState.homeFilter === 'mixes';
  const showAlbums = appState.homeFilter === 'all' || appState.homeFilter === 'albums';

  container.innerHTML = `
    <div class="home-header">
      ${['all', 'playlists', 'artists', 'albums', 'mixes'].map(f => `
        <button class="pill ${appState.homeFilter === f ? 'active' : ''}" data-home-filter="${f}">
          ${f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
        </button>
      `).join('')}
    </div>

    ${appState.tracks.length === 0 ? `
      <div class="home-section" style="text-align:center;padding:64px 24px;">
        <h2 style="font-size:28px;font-weight:800;margin-bottom:10px;">Your Librefy library is empty</h2>
        <p style="color:var(--text-subdued);margin-bottom:20px;">Add a folder with MP3, FLAC, OGG, WAV or M4A music files to get started.</p>
        <button class="btn-primary" id="empty-add-folder">Add Music Folder</button>
      </div>
    ` : `
      <div class="home-section">
        <div class="quick-grid">
          ${quickItems.map(q => `
            <div class="quick-card" data-qtype="${q.type}" data-qid="${escHtml(q.id)}">
              <div class="quick-card-art ${q.isLiked ? 'liked-gradient' : ''}">
                ${q.isLiked
                  ? `<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`
                  : renderCoverHtml(q.covers)}
              </div>
              <div class="quick-card-title">${escHtml(q.title)}</div>
              <button class="quick-play-btn" data-qplay="${escHtml(q.id)}" title="Play">${playSvg(16)}</button>
            </div>
          `).join('')}
        </div>
      </div>

      ${showMixes && mixes.length ? `
        <div class="home-section">
          <div class="section-header">
            <h2 class="section-title">Made For You</h2>
          </div>
          <div class="cards-grid">
            ${mixes.map(m => {
              const mTracks = m.trackIds.map(id => appState.trackMap.get(id)).filter(Boolean);
              const covers = mTracks.map(t => t.coverPath ? fileUrl(t.coverPath) : null).filter(Boolean).slice(0, 4);
              return `
                <div class="media-card" data-open-mix="${m.id}">
                  <div class="media-card-art">
                    ${renderCoverHtml(covers)}
                    <button class="card-play-fab" data-play-mix="${m.id}">${playSvg(18)}</button>
                  </div>
                  <div class="media-card-title">${escHtml(m.name)}</div>
                  <div class="media-card-sub">${escHtml(m.description)}</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      ${showPlaylists ? `
        <div class="home-section">
          <div class="section-header">
            <h2 class="section-title">Your playlists</h2>
          </div>
          <div class="cards-grid">
            ${appState.state.playlists.map(pl => {
              const covers = getPlaylistCovers(pl);
              const cnt = getPlaylistTracks(pl).length;
              return `
                <div class="media-card" data-open-pl="${pl.id}">
                  <div class="media-card-art">
                    ${renderCoverHtml(covers)}
                    <button class="card-play-fab" data-play-pl="${pl.id}">${playSvg(18)}</button>
                  </div>
                  <div class="media-card-title">${escHtml(pl.name)}</div>
                  <div class="media-card-sub">${cnt} songs • Local</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      ${recentTracks.length ? `
        <div class="home-section">
          <div class="section-header">
            <h2 class="section-title">Recently played</h2>
          </div>
          <div class="cards-grid">
            ${recentTracks.slice(0, 8).map(t => `
              <div class="media-card" data-play-track="${t.id}">
                <div class="media-card-art">
                  ${t.coverPath ? `<img src="${fileUrl(t.coverPath)}" loading="lazy"/>` : renderCoverHtml([])}
                  <button class="card-play-fab">${playSvg(18)}</button>
                </div>
                <div class="media-card-title">${escHtml(t.title)}</div>
                <div class="media-card-sub">${escHtml(t.artists.join(', '))}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      ${showArtists ? `
        <div class="home-section">
          <div class="section-header">
            <h2 class="section-title">Top artists in your library</h2>
          </div>
          <div class="cards-grid">
            ${topArtists.slice(0, 12).map(a => `
              <div class="media-card" data-open-artist="${escHtml(a.name)}">
                <div class="media-card-art round">
                  ${a.coverPath ? `<img src="${fileUrl(a.coverPath)}" loading="lazy"/>` : renderCoverHtml([])}
                  <button class="card-play-fab" data-play-artist="${escHtml(a.name)}">${playSvg(18)}</button>
                </div>
                <div class="media-card-title">${escHtml(a.name)}</div>
                <div class="media-card-sub">Artist • ${a.tracks.length} tracks</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      ${showAlbums ? `
        <div class="home-section">
          <div class="section-header">
            <h2 class="section-title">Albums</h2>
          </div>
          <div class="cards-grid">
            ${[...appState.albumsMap.values()].slice(0, 12).map(alb => `
              <div class="media-card" data-open-album="${escHtml(alb.key)}">
                <div class="media-card-art">
                  ${alb.coverPath ? `<img src="${fileUrl(alb.coverPath)}" loading="lazy"/>` : renderCoverHtml([])}
                  <button class="card-play-fab" data-play-album="${escHtml(alb.key)}">${playSvg(18)}</button>
                </div>
                <div class="media-card-title">${escHtml(alb.name)}</div>
                <div class="media-card-sub">${escHtml(alb.artist)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `}
  `;

  container.querySelectorAll('[data-home-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      appState.homeFilter = btn.dataset.homeFilter;
      renderHomeView();
    });
  });

  document.getElementById('empty-add-folder')?.addEventListener('click', addMusicFolderFlow);

  container.querySelectorAll('.quick-card').forEach(card => {
    card.addEventListener('click', (e) => {
      const type = card.dataset.qtype;
      const id = card.dataset.qid;
      if (e.target.closest('.quick-play-btn')) {
        const item = quickItems.find(x => x.id === id);
        if (item?.trackIds.length) {
          playTrackFromContext(item.trackIds[0], item.trackIds, { type, id, name: item.title });
        }
        return;
      }
      if (type === 'liked') navigate({ name: 'liked' });
      else if (type === 'playlist') navigate({ name: 'playlist', id });
      else if (type === 'artist') navigate({ name: 'artist', artistName: id });
    });
  });

  container.querySelectorAll('[data-open-pl]').forEach(el => {
    el.addEventListener('click', (e) => {
      const id = el.dataset.openPl;
      if (e.target.closest('.card-play-fab')) {
        const pl = appState.state.playlists.find(p => p.id === id);
        const ids = getPlaylistTracks(pl).map(t => t.id);
        if (ids.length) playTrackFromContext(ids[0], ids, { type: 'playlist', id, name: pl.name });
        return;
      }
      navigate({ name: 'playlist', id });
    });
  });

  container.querySelectorAll('[data-open-mix]').forEach(el => {
    el.addEventListener('click', (e) => {
      const id = el.dataset.openMix;
      const m = mixes.find(x => x.id === id);
      if (e.target.closest('.card-play-fab')) {
        if (m?.trackIds.length) playTrackFromContext(m.trackIds[0], m.trackIds, { type: 'mix', id, name: m.name });
        return;
      }
      navigate({ name: 'mix', id });
    });
  });

  container.querySelectorAll('[data-open-artist]').forEach(el => {
    el.addEventListener('click', (e) => {
      const name = el.dataset.openArtist;
      if (e.target.closest('.card-play-fab')) {
        const a = appState.artistsMap.get(name);
        const ids = a?.tracks.map(t => t.id) || [];
        if (ids.length) playTrackFromContext(ids[0], ids, { type: 'artist', id: name, name });
        return;
      }
      navigate({ name: 'artist', artistName: name });
    });
  });

  container.querySelectorAll('[data-open-album]').forEach(el => {
    el.addEventListener('click', (e) => {
      const key = el.dataset.openAlbum;
      const alb = appState.albumsMap.get(key);
      if (e.target.closest('.card-play-fab')) {
        const ids = alb?.tracks.map(t => t.id) || [];
        if (ids.length) playTrackFromContext(ids[0], ids, { type: 'album', id: key, name: alb.name });
        return;
      }
      navigate({ name: 'album', albumKey: key });
    });
  });

  container.querySelectorAll('[data-play-track]').forEach(el => {
    el.addEventListener('click', () => {
      const tid = el.dataset.playTrack;
      playTrackFromContext(tid, recentTracks.map(t => t.id), { type: 'home', id: 'recent', name: 'Recently Played' });
    });
  });
}

// ==================== TRACK LIST BUILDER ====================
function renderTrackTable(tracks, contextMeta, { playlist = null, compact = false, showPlays = false } = {}) {
  const headHtml = compact
    ? `<div class="track-table-head compact"><div>#</div><div>Title</div><div>${showPlays ? 'Plays' : 'Date added'}</div><div style="text-align:right">⏱</div></div>`
    : `<div class="track-table-head"><div>#</div><div>Title</div><div>Album</div><div>Date added</div><div style="text-align:right">⏱</div></div>`;

  const rowsHtml = tracks.map((t, i) => {
    const isThis = t.id === appState.currentTrackId;
    const liked = isLiked(t.id);
    const plays = appState.state.playCounts[t.id] || 0;
    const artistLinks = t.artists.map(a => `<span class="artist-link" data-artist-nav="${escHtml(a)}">${escHtml(a)}</span>`).join(', ');

    return `
      <div class="track-row ${compact ? 'compact' : ''} ${isThis ? 'playing' : ''}"
           data-track-id="${t.id}" data-index="${i + 1}"
           ${playlist && appState.playlistSort === 'custom' ? 'draggable="true"' : ''}>
        <div class="track-idx">
          ${isThis
            ? `<div class="eq-bars ${appState.isPlaying ? '' : 'paused'}"><span></span><span></span><span></span></div>
               <button class="row-play-btn">${appState.isPlaying ? pauseSvg(14) : playSvg(14)}</button>`
            : `<span class="track-idx-num">${i + 1}</span>
               <button class="row-play-btn">${playSvg(14)}</button>`
          }
        </div>
        <div class="track-main">
          <div class="track-thumb">
            ${t.coverPath ? `<img src="${fileUrl(t.coverPath)}" loading="lazy"/>` : renderCoverHtml([])}
          </div>
          <div class="track-titles">
            <div class="track-name">${escHtml(t.title)}</div>
            <div class="track-artists">${t.explicit ? `<span class="e-badge">E</span>` : ''}${artistLinks}</div>
          </div>
        </div>
        ${compact ? '' : `<div class="track-album"><span data-album-nav="${escHtml(`${t.album}___${t.albumArtist || t.artist}`)}">${escHtml(t.album)}</span></div>`}
        <div class="track-date">${showPlays ? plays.toLocaleString() : fmtRelativeDate(t.addedAt)}</div>
        <div class="track-right-cell">
          <button class="like-check-btn ${liked ? 'liked' : ''}" data-like-tid="${t.id}" title="${liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}">
            ${likeSvg(liked, 16)}
          </button>
          <span style="min-width:36px;text-align:right;">${fmtTime(t.duration)}</span>
          <button class="row-more-btn" data-more-tid="${t.id}" title="More options">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
          </button>
        </div>
      </div>
    `;
  }).join('');

  return `<div class="track-table-wrap">${headHtml}${rowsHtml}</div>`;
}

function wireTrackTableEvents(container, tracks, contextMeta, playlist = null) {
  const trackIds = tracks.map(t => t.id);

  container.querySelectorAll('.track-row').forEach(row => {
    const tid = row.dataset.trackId;

    row.addEventListener('dblclick', () => {
      playTrackFromContext(tid, trackIds, contextMeta);
    });

    row.querySelector('.row-play-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (appState.currentTrackId === tid) togglePlayPause();
      else playTrackFromContext(tid, trackIds, contextMeta);
    });

    row.querySelector('[data-like-tid]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLike(tid);
    });

    row.querySelector('[data-more-tid]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrackContextMenu(e.clientX, e.clientY, tid, playlist);
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openTrackContextMenu(e.clientX, e.clientY, tid, playlist);
    });

    // Drag-and-drop reorder inside custom playlist
    if (playlist && appState.playlistSort === 'custom') {
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', tid);
        row.style.opacity = '0.4';
      });
      row.addEventListener('dragend', () => {
        row.style.opacity = '1';
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        row.style.borderTop = '2px solid var(--accent)';
      });
      row.addEventListener('dragleave', () => {
        row.style.borderTop = '';
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.style.borderTop = '';
        const draggedId = e.dataTransfer.getData('text/plain');
        if (!draggedId || draggedId === tid) return;
        const fromIdx = playlist.trackIds.indexOf(draggedId);
        const toIdx = playlist.trackIds.indexOf(tid);
        if (fromIdx < 0 || toIdx < 0) return;
        playlist.trackIds.splice(fromIdx, 1);
        playlist.trackIds.splice(toIdx, 0, draggedId);
        playlist.updatedAt = Date.now();
        persistState();
        renderPlaylistView(playlist.id);
      });
    }
  });

  container.querySelectorAll('[data-artist-nav]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      navigate({ name: 'artist', artistName: el.dataset.artistNav });
    });
  });

  container.querySelectorAll('[data-album-nav]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = el.dataset.albumNav;
      if (appState.albumsMap.has(key)) {
        navigate({ name: 'album', albumKey: key });
      }
    });
  });
}

// ==================== PLAYLIST VIEW ====================
function sortTracksList(tracks, sortKey) {
  const arr = [...tracks];
  if (sortKey === 'title') arr.sort((a, b) => a.title.localeCompare(b.title));
  else if (sortKey === 'artist') arr.sort((a, b) => a.artist.localeCompare(b.artist));
  else if (sortKey === 'album') arr.sort((a, b) => a.album.localeCompare(b.album));
  else if (sortKey === 'duration') arr.sort((a, b) => (b.duration || 0) - (a.duration || 0));
  else if (sortKey === 'added') arr.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  else if (sortKey === 'plays') arr.sort((a, b) => (appState.state.playCounts[b.id] || 0) - (appState.state.playCounts[a.id] || 0));
  return arr;
}

async function renderPlaylistView(playlistId) {
  const pl = appState.state.playlists.find(p => p.id === playlistId);
  if (!pl) {
    navigate({ name: 'home' });
    return;
  }

  const allTracks = getPlaylistTracks(pl);
  const covers = getPlaylistCovers(pl);
  const domCol = await getDominantColor(covers[0]);
  setHeaderGradient(domCol);

  const q = appState.playlistSearch.trim().toLowerCase();
  let visible = q
    ? allTracks.filter(t => `${t.title} ${t.artists.join(' ')} ${t.album}`.toLowerCase().includes(q))
    : allTracks;
  visible = sortTracksList(visible, appState.playlistSort);

  const contextMeta = { type: 'playlist', id: pl.id, name: pl.name };
  const playingHere = isContextPlaying(appState.route) && appState.isPlaying;

  const container = document.getElementById('main-content');
  container.innerHTML = `
    <div class="hero-header">
      <div class="hero-cover clickable" id="hero-cover-edit">
        ${renderCoverHtml(covers)}
      </div>
      <div class="hero-info">
        <div class="hero-type">${pl.isFolderPlaylist ? 'Folder Playlist' : 'Local Playlist'}</div>
        <h1 class="hero-title" id="hero-title-edit" style="cursor:pointer;">${escHtml(pl.name)}</h1>
        ${pl.description ? `<div class="hero-desc">${escHtml(pl.description)}</div>` : ''}
        <div class="hero-stats">
          <strong>${escHtml(appState.state.ui.profileName || 'Local')}</strong>
          <span>• ${allTracks.length} songs, ${fmtTotalDuration(allTracks)}</span>
        </div>
      </div>
    </div>

    <div class="action-bar">
      <div class="action-left">
        <button class="big-play-btn" id="hero-play-btn" title="Play">
          ${playingHere ? pauseSvg(24) : playSvg(24)}
        </button>
        <button class="action-icon-btn ${appState.state.playback.shuffle ? 'active active-dot' : ''}" id="hero-shuffle-btn" title="Shuffle">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
        <button class="pill-action-btn" id="btn-pl-add">+ Add</button>
        <button class="pill-action-btn" id="btn-pl-mix" title="Smart Mix & Shuffle">Mix</button>
        <button class="pill-action-btn" id="btn-pl-details">Name & details</button>
        <button class="action-icon-btn" id="btn-pl-more" title="More options">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
        </button>
      </div>
      <div class="action-right">
        <div class="inline-filter">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#b3b3b3" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input type="text" id="pl-filter-input" placeholder="Search in playlist" value="${escHtml(appState.playlistSearch)}" />
        </div>
        <select class="sort-select" id="pl-sort-select">
          <option value="custom" ${appState.playlistSort === 'custom' ? 'selected' : ''}>Custom order</option>
          <option value="title" ${appState.playlistSort === 'title' ? 'selected' : ''}>Title</option>
          <option value="artist" ${appState.playlistSort === 'artist' ? 'selected' : ''}>Artist</option>
          <option value="album" ${appState.playlistSort === 'album' ? 'selected' : ''}>Album</option>
          <option value="added" ${appState.playlistSort === 'added' ? 'selected' : ''}>Date added</option>
          <option value="duration" ${appState.playlistSort === 'duration' ? 'selected' : ''}>Duration</option>
          <option value="plays" ${appState.playlistSort === 'plays' ? 'selected' : ''}>Plays</option>
        </select>
      </div>
    </div>

    ${visible.length ? renderTrackTable(visible, contextMeta, { playlist: pl }) : `<div style="padding:40px 24px;color:var(--text-subdued);text-align:center;">No tracks match your filter.</div>`}
  `;

  wireTrackTableEvents(container, visible, contextMeta, pl);

  document.getElementById('hero-play-btn').addEventListener('click', () => {
    if (isContextPlaying(appState.route)) togglePlayPause();
    else if (visible.length) {
      const first = appState.state.playback.shuffle ? visible[Math.floor(Math.random() * visible.length)] : visible[0];
      playTrackFromContext(first.id, visible.map(t => t.id), contextMeta);
    }
  });

  document.getElementById('hero-shuffle-btn').addEventListener('click', toggleShuffle);
  document.getElementById('btn-pl-mix').addEventListener('click', () => {
    appState.state.playback.shuffle = true;
    appState.state.playback.crossfadeSeconds = Math.max(4, appState.state.playback.crossfadeSeconds);
    audio.crossfadeSeconds = appState.state.playback.crossfadeSeconds;
    persistState();
    updateControlToggles();
    if (visible.length) {
      const pick = visible[Math.floor(Math.random() * visible.length)];
      playTrackFromContext(pick.id, visible.map(t => t.id), contextMeta);
      showToast(`Mix Mode ON (${audio.crossfadeSeconds}s crossfade + shuffle)`);
    }
  });

  document.getElementById('hero-cover-edit').addEventListener('click', () => openEditPlaylistModal(pl));
  document.getElementById('hero-title-edit').addEventListener('click', () => openEditPlaylistModal(pl));
  document.getElementById('btn-pl-details').addEventListener('click', () => openEditPlaylistModal(pl));
  document.getElementById('btn-pl-add').addEventListener('click', () => openAddTracksModal(pl));
  document.getElementById('btn-pl-more').addEventListener('click', (e) => {
    openLibraryContextMenu(e.clientX, e.clientY, 'playlist', pl.id);
  });

  const filterInput = document.getElementById('pl-filter-input');
  filterInput.addEventListener('input', (e) => {
    appState.playlistSearch = e.target.value;
    renderPlaylistView(pl.id);
    const nextInput = document.getElementById('pl-filter-input');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  });

  document.getElementById('pl-sort-select').addEventListener('change', (e) => {
    appState.playlistSort = e.target.value;
    renderPlaylistView(pl.id);
  });
}

// ==================== LIKED SONGS & MIX VIEW ====================
function renderLikedView() {
  setHeaderGradient('rgb(43, 29, 255)');
  const tracks = appState.state.likedTrackIds.map(id => appState.trackMap.get(id)).filter(Boolean);
  const contextMeta = { type: 'liked', id: 'liked', name: 'Liked Songs' };
  const playingHere = isContextPlaying(appState.route) && appState.isPlaying;

  const container = document.getElementById('main-content');
  container.innerHTML = `
    <div class="hero-header">
      <div class="hero-cover liked-gradient">
        <svg width="72" height="72" viewBox="0 0 24 24" fill="#fff"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
      </div>
      <div class="hero-info">
        <div class="hero-type">Playlist</div>
        <h1 class="hero-title">Liked Songs</h1>
        <div class="hero-stats">
          <strong>${escHtml(appState.state.ui.profileName || 'Local')}</strong>
          <span>• ${tracks.length} songs, ${fmtTotalDuration(tracks)}</span>
        </div>
      </div>
    </div>
    <div class="action-bar">
      <div class="action-left">
        <button class="big-play-btn" id="hero-play-btn">${playingHere ? pauseSvg(24) : playSvg(24)}</button>
        <button class="action-icon-btn ${appState.state.playback.shuffle ? 'active active-dot' : ''}" id="hero-shuffle-btn">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
      </div>
    </div>
    ${tracks.length ? renderTrackTable(tracks, contextMeta) : `<div style="padding:40px 24px;color:var(--text-subdued);">Click the + / check button on any song to save it here.</div>`}
  `;

  wireTrackTableEvents(container, tracks, contextMeta);
  document.getElementById('hero-play-btn').addEventListener('click', () => {
    if (isContextPlaying(appState.route)) togglePlayPause();
    else if (tracks.length) playTrackFromContext(tracks[0].id, tracks.map(t => t.id), contextMeta);
  });
  document.getElementById('hero-shuffle-btn').addEventListener('click', toggleShuffle);
}

async function renderMixView(mixId) {
  const mix = generateSmartMixes().find(m => m.id === mixId);
  if (!mix) return navigate({ name: 'home' });
  const tracks = mix.trackIds.map(id => appState.trackMap.get(id)).filter(Boolean);
  const covers = tracks.map(t => t.coverPath ? fileUrl(t.coverPath) : null).filter(Boolean).slice(0, 4);
  setHeaderGradient(await getDominantColor(covers[0]));
  const contextMeta = { type: 'mix', id: mix.id, name: mix.name };

  const container = document.getElementById('main-content');
  container.innerHTML = `
    <div class="hero-header">
      <div class="hero-cover">${renderCoverHtml(covers)}</div>
      <div class="hero-info">
        <div class="hero-type">Auto-Generated Local Mix</div>
        <h1 class="hero-title">${escHtml(mix.name)}</h1>
        <div class="hero-desc">${escHtml(mix.description)}</div>
        <div class="hero-stats"><strong>Librefy</strong><span>• ${tracks.length} songs, ${fmtTotalDuration(tracks)}</span></div>
      </div>
    </div>
    <div class="action-bar">
      <div class="action-left">
        <button class="big-play-btn" id="hero-play-btn">${playSvg(24)}</button>
        <button class="pill-action-btn" id="btn-save-mix">Save as Playlist</button>
      </div>
    </div>
    ${renderTrackTable(tracks, contextMeta)}
  `;
  wireTrackTableEvents(container, tracks, contextMeta);
  document.getElementById('hero-play-btn').addEventListener('click', () => {
    if (tracks.length) playTrackFromContext(tracks[0].id, tracks.map(t => t.id), contextMeta);
  });
  document.getElementById('btn-save-mix').addEventListener('click', () => {
    const id = 'pl_' + Date.now();
    appState.state.playlists.push({
      id,
      name: mix.name,
      description: mix.description,
      trackIds: tracks.map(t => t.id),
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    persistState();
    renderLeftSidebar();
    showToast(`Saved "${mix.name}" to Your Library`);
    navigate({ name: 'playlist', id });
  });
}

// ==================== ARTIST VIEW (Matches Screenshot 3!) ====================
async function renderArtistView(artistName) {
  const artist = appState.artistsMap.get(artistName);
  if (!artist) return navigate({ name: 'home' });

  const bgUrl = (artist.bannerPath || artist.coverPath) ? fileUrl(artist.bannerPath || artist.coverPath) : '';
  setHeaderGradient(await getDominantColor(bgUrl));

  const sortedTracks = [...artist.tracks].sort((a, b) => (appState.state.playCounts[b.id] || 0) - (appState.state.playCounts[a.id] || 0));
  const followed = appState.state.followedArtists.includes(artistName);
  const contextMeta = { type: 'artist', id: artistName, name: artistName };
  const playingHere = isContextPlaying(appState.route) && appState.isPlaying;
  const debugOn = Boolean(appState.state.ui.debugMode);

  // Albums by this artist
  const artistAlbums = [...appState.albumsMap.values()].filter(alb => alb.tracks.some(t => t.artists.includes(artistName)));

  const subtitleText = artist.customListeners
    ? escHtml(artist.customListeners)
    : `${artist.tracks.length} tracks in library • ${artist.totalPlays.toLocaleString()} local plays`;

  const container = document.getElementById('main-content');
  container.innerHTML = `
    <div class="artist-hero">
      ${bgUrl ? `<div class="artist-hero-bg" style="background-image:url('${bgUrl}')"></div>` : ''}
      <div class="artist-hero-scrim"></div>
      <div class="artist-hero-inner">
        ${artist.verified !== false ? `
          <div class="verified-badge">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.9 2.2 3.6-.3 1.1 3.5 3.1 1.9-1 3.5 1.8 3.2-2.7 2.5-.4 3.6-3.6.5-2.6 2.5-3.3-1.4-3.3 1.4-2.6-2.5-3.6-.5-.4-3.6L.5 16l1.8-3.2-1-3.5 3.1-1.9L5.5 3.9l3.6.3L12 2z"/><path d="M8.5 12.2l2.3 2.3 4.8-4.8" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            <span>Verified Artist</span>
          </div>
        ` : ''}
        <h1 class="hero-title" style="margin-bottom:8px;">${escHtml(artistName)}</h1>
        <div style="font-size:15px;color:#fff;">${subtitleText}</div>
      </div>
    </div>

    <div class="action-bar">
      <div class="action-left">
        <button class="big-play-btn" id="hero-play-btn">${playingHere ? pauseSvg(24) : playSvg(24)}</button>
        <button class="action-icon-btn ${appState.state.playback.shuffle ? 'active active-dot' : ''}" id="hero-shuffle-btn">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
        <button class="pill-action-btn outline ${followed ? 'following' : ''}" id="btn-follow-artist">
          ${followed ? 'Following' : 'Follow'}
        </button>
        ${debugOn ? `<button class="pill-action-btn" id="btn-debug-edit-artist" style="border:1px solid var(--accent);"><span class="debug-badge">DEBUG</span> Edit Artist Profile</button>` : ''}
      </div>
    </div>

    <div style="padding: 0 24px 12px;">
      <h2 class="section-title" style="font-size:22px;margin-bottom:10px;">Popular</h2>
    </div>
    ${sortedTracks.length
      ? renderTrackTable(sortedTracks, contextMeta, { compact: true, showPlays: true })
      : `<div style="padding:16px 24px;color:var(--text-subdued);">No tracks assigned to this artist yet.${debugOn ? ' Click "Edit Artist Profile" to assign tracks.' : ''}</div>`}

    ${artist.bio ? `
      <div class="home-section" style="margin-top:16px;">
        <div class="section-header"><h2 class="section-title">About</h2></div>
        <div style="background:#1b1b1b;border-radius:8px;padding:20px;max-width:720px;line-height:1.55;color:#e2e2e2;white-space:pre-line;">
          ${escHtml(artist.bio)}
        </div>
      </div>
    ` : ''}

    ${artistAlbums.length ? `
      <div class="home-section" style="margin-top:20px;">
        <div class="section-header"><h2 class="section-title">Discography in Library</h2></div>
        <div class="cards-grid">
          ${artistAlbums.map(alb => `
            <div class="media-card" data-open-album="${escHtml(alb.key)}">
              <div class="media-card-art">
                ${alb.coverPath ? `<img src="${fileUrl(alb.coverPath)}" loading="lazy"/>` : renderCoverHtml([])}
                <button class="card-play-fab">${playSvg(18)}</button>
              </div>
              <div class="media-card-title">${escHtml(alb.name)}</div>
              <div class="media-card-sub">${alb.year || 'Local'} • ${alb.tracks.length} tracks</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}
  `;

  wireTrackTableEvents(container, sortedTracks, contextMeta);

  document.getElementById('btn-debug-edit-artist')?.addEventListener('click', () => openArtistDebugModal(artistName));

  document.getElementById('hero-play-btn').addEventListener('click', () => {
    if (isContextPlaying(appState.route)) togglePlayPause();
    else if (sortedTracks.length) playTrackFromContext(sortedTracks[0].id, sortedTracks.map(t => t.id), contextMeta);
  });
  document.getElementById('hero-shuffle-btn').addEventListener('click', toggleShuffle);
  document.getElementById('btn-follow-artist').addEventListener('click', () => {
    const idx = appState.state.followedArtists.indexOf(artistName);
    if (idx >= 0) {
      appState.state.followedArtists.splice(idx, 1);
      showToast(`Unfollowed ${artistName}`);
    } else {
      appState.state.followedArtists.unshift(artistName);
      showToast(`Following ${artistName}`);
    }
    persistState();
    renderArtistView(artistName);
    renderLeftSidebar();
  });

  container.querySelectorAll('[data-open-album]').forEach(el => {
    el.addEventListener('click', (e) => {
      const key = el.dataset.openAlbum;
      const alb = appState.albumsMap.get(key);
      if (e.target.closest('.card-play-fab') && alb?.tracks.length) {
        playTrackFromContext(alb.tracks[0].id, alb.tracks.map(t => t.id), { type: 'album', id: key, name: alb.name });
        return;
      }
      navigate({ name: 'album', albumKey: key });
    });
  });
}

// ==================== ALBUM VIEW ====================
async function renderAlbumView(albumKey) {
  const alb = appState.albumsMap.get(albumKey);
  if (!alb) return navigate({ name: 'home' });

  const bgUrl = alb.coverPath ? fileUrl(alb.coverPath) : '';
  setHeaderGradient(await getDominantColor(bgUrl));
  const tracks = [...alb.tracks].sort((a, b) => (a.trackNo || 999) - (b.trackNo || 999));
  const contextMeta = { type: 'album', id: alb.key, name: alb.name };

  const container = document.getElementById('main-content');
  container.innerHTML = `
    <div class="hero-header">
      <div class="hero-cover">${bgUrl ? `<img src="${bgUrl}"/>` : renderCoverHtml([])}</div>
      <div class="hero-info">
        <div class="hero-type">Album</div>
        <h1 class="hero-title">${escHtml(alb.name)}</h1>
        <div class="hero-stats">
          <strong class="artist-link" id="alb-artist-link" style="color:#fff;">${escHtml(alb.artist)}</strong>
          <span>• ${alb.year || 'Local'} • ${tracks.length} songs, ${fmtTotalDuration(tracks)}</span>
        </div>
      </div>
    </div>
    <div class="action-bar">
      <div class="action-left">
        <button class="big-play-btn" id="hero-play-btn">${isContextPlaying(appState.route) && appState.isPlaying ? pauseSvg(24) : playSvg(24)}</button>
        <button class="action-icon-btn ${appState.state.playback.shuffle ? 'active active-dot' : ''}" id="hero-shuffle-btn">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
      </div>
    </div>
    ${renderTrackTable(tracks, contextMeta)}
  `;

  wireTrackTableEvents(container, tracks, contextMeta);
  document.getElementById('alb-artist-link').addEventListener('click', () => navigate({ name: 'artist', artistName: alb.artist }));
  document.getElementById('hero-play-btn').addEventListener('click', () => {
    if (isContextPlaying(appState.route)) togglePlayPause();
    else if (tracks.length) playTrackFromContext(tracks[0].id, tracks.map(t => t.id), contextMeta);
  });
  document.getElementById('hero-shuffle-btn').addEventListener('click', toggleShuffle);
}

// ==================== SEARCH & BROWSE ====================
function renderSearchView() {
  setHeaderGradient('rgb(18, 36, 74)');
  const q = appState.searchQuery.trim().toLowerCase();
  if (!q) {
    renderBrowseView();
    return;
  }

  const matchedTracks = appState.tracks.filter(t => `${t.title} ${t.artists.join(' ')} ${t.album}`.toLowerCase().includes(q));
  const matchedArtists = [...appState.artistsMap.values()].filter(a => a.name.toLowerCase().includes(q));
  const matchedAlbums = [...appState.albumsMap.values()].filter(alb => `${alb.name} ${alb.artist}`.toLowerCase().includes(q));
  const matchedPlaylists = appState.state.playlists.filter(pl => pl.name.toLowerCase().includes(q));

  const topArtist = matchedArtists[0];
  const topTrack = matchedTracks[0];
  const useArtistAsTop = topArtist && (!topTrack || topArtist.name.toLowerCase().startsWith(q));

  const container = document.getElementById('main-content');
  if (!matchedTracks.length && !matchedArtists.length && !matchedAlbums.length && !matchedPlaylists.length) {
    container.innerHTML = `<div class="search-page" style="text-align:center;padding-top:80px;"><h2>No results found for "${escHtml(appState.searchQuery)}"</h2><p style="color:var(--text-subdued);margin-top:8px;">Check your spelling or scan another folder.</p></div>`;
    return;
  }

  container.innerHTML = `
    <div class="search-page">
      <div class="search-top-grid">
        <div>
          <h2 class="section-title" style="margin-bottom:14px;">Top result</h2>
          ${useArtistAsTop ? `
            <div class="top-result-card" id="top-res-card" data-kind="artist" data-id="${escHtml(topArtist.name)}">
              <div class="top-result-art round">${topArtist.coverPath ? `<img src="${fileUrl(topArtist.coverPath)}"/>` : renderCoverHtml([])}</div>
              <div class="top-result-title">${escHtml(topArtist.name)}</div>
              <div class="top-result-sub"><span class="type-badge">Artist</span><span>${topArtist.tracks.length} tracks</span></div>
              <button class="card-play-fab" style="opacity:1;transform:none;right:20px;bottom:20px;width:48px;height:48px;">${playSvg(20)}</button>
            </div>
          ` : topTrack ? `
            <div class="top-result-card" id="top-res-card" data-kind="track" data-id="${topTrack.id}">
              <div class="top-result-art">${topTrack.coverPath ? `<img src="${fileUrl(topTrack.coverPath)}"/>` : renderCoverHtml([])}</div>
              <div class="top-result-title">${escHtml(topTrack.title)}</div>
              <div class="top-result-sub"><span class="type-badge">Song</span><span>${escHtml(topTrack.artists.join(', '))}</span></div>
              <button class="card-play-fab" style="opacity:1;transform:none;right:20px;bottom:20px;width:48px;height:48px;">${playSvg(20)}</button>
            </div>
          ` : ''}
        </div>

        <div>
          <h2 class="section-title" style="margin-bottom:14px;">Songs</h2>
          <div id="search-songs-slot"></div>
        </div>
      </div>

      ${matchedArtists.length ? `
        <div style="margin-bottom:28px;">
          <h2 class="section-title" style="margin-bottom:14px;">Artists</h2>
          <div class="cards-grid">
            ${matchedArtists.slice(0, 6).map(a => `
              <div class="media-card" data-open-artist="${escHtml(a.name)}">
                <div class="media-card-art round">${a.coverPath ? `<img src="${fileUrl(a.coverPath)}"/>` : renderCoverHtml([])}<button class="card-play-fab">${playSvg(18)}</button></div>
                <div class="media-card-title">${escHtml(a.name)}</div>
                <div class="media-card-sub">Artist</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      ${matchedAlbums.length ? `
        <div style="margin-bottom:28px;">
          <h2 class="section-title" style="margin-bottom:14px;">Albums</h2>
          <div class="cards-grid">
            ${matchedAlbums.slice(0, 6).map(alb => `
              <div class="media-card" data-open-album="${escHtml(alb.key)}">
                <div class="media-card-art">${alb.coverPath ? `<img src="${fileUrl(alb.coverPath)}"/>` : renderCoverHtml([])}<button class="card-play-fab">${playSvg(18)}</button></div>
                <div class="media-card-title">${escHtml(alb.name)}</div>
                <div class="media-card-sub">${escHtml(alb.artist)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const topSongs = matchedTracks.slice(0, 4);
  const songsSlot = document.getElementById('search-songs-slot');
  songsSlot.innerHTML = renderTrackTable(topSongs, { type: 'search', id: q, name: `Search: ${q}` }, { compact: true });
  wireTrackTableEvents(songsSlot, topSongs, { type: 'search', id: q, name: `Search: ${q}` });

  document.getElementById('top-res-card')?.addEventListener('click', (e) => {
    const card = e.currentTarget;
    if (card.dataset.kind === 'artist') {
      const a = appState.artistsMap.get(card.dataset.id);
      if (e.target.closest('.card-play-fab') && a?.tracks.length) {
        playTrackFromContext(a.tracks[0].id, a.tracks.map(t => t.id), { type: 'artist', id: a.name, name: a.name });
      } else {
        navigate({ name: 'artist', artistName: card.dataset.id });
      }
    } else if (card.dataset.kind === 'track') {
      playTrackFromContext(card.dataset.id, matchedTracks.map(t => t.id), { type: 'search', id: q, name: `Search: ${q}` });
    }
  });

  container.querySelectorAll('[data-open-artist]').forEach(el => {
    el.addEventListener('click', () => navigate({ name: 'artist', artistName: el.dataset.openArtist }));
  });
  container.querySelectorAll('[data-open-album]').forEach(el => {
    el.addEventListener('click', () => navigate({ name: 'album', albumKey: el.dataset.openAlbum }));
  });
}

function renderBrowseView() {
  setHeaderGradient('rgb(18, 45, 98)');
  const container = document.getElementById('main-content');
  const topTwo = [...appState.artistsMap.values()].sort((a, b) => b.tracks.length - a.tracks.length).slice(0, 2);
  const tiles = [
    { title: 'All Local Songs', color: '#1d75ff', action: () => {
      const allIds = appState.tracks.map(t => t.id);
      if (allIds.length) playTrackFromContext(allIds[0], allIds, { type: 'library', id: 'all', name: 'All Songs' });
    }},
    { title: 'Liked Songs', color: '#2b1dff', action: () => navigate({ name: 'liked' }) },
    { title: 'On Repeat', color: '#0e52ba', action: () => navigate({ name: 'mix', id: 'mix_heavy' }) },
    { title: 'Slowed & Late Night', color: '#3b2d8f', action: () => navigate({ name: 'mix', id: 'mix_chill' }) },
    ...topTwo.map((a, idx) => ({
      title: `Top: ${a.name}`,
      color: idx === 0 ? '#194a8a' : '#0d6e6e',
      action: () => navigate({ name: 'artist', artistName: a.name })
    }))
  ];

  container.innerHTML = `
    <div class="search-page">
      <h2 class="section-title" style="margin-bottom:18px;">Browse your library</h2>
      <div class="browse-categories" style="margin-bottom:32px;">
        ${tiles.map((t, i) => `<div class="browse-tile" data-tile="${i}" style="background:linear-gradient(135deg, ${t.color}, #121212);">${escHtml(t.title)}</div>`).join('')}
      </div>
      <h2 class="section-title" style="margin-bottom:14px;">All Tracks (${appState.tracks.length})</h2>
      <div id="browse-all-tracks"></div>
    </div>
  `;

  tiles.forEach((t, i) => {
    container.querySelector(`[data-tile="${i}"]`).addEventListener('click', t.action);
  });

  const slot = document.getElementById('browse-all-tracks');
  slot.innerHTML = renderTrackTable(appState.tracks, { type: 'library', id: 'all', name: 'All Local Songs' });
  wireTrackTableEvents(slot, appState.tracks, { type: 'library', id: 'all', name: 'All Local Songs' });
}

// ==================== RIGHT SIDEBAR (NOW PLAYING / QUEUE / LYRICS / EQ) ====================
let visualizerRaf = null;
function startVisualizerLoop() {
  if (visualizerRaf) cancelAnimationFrame(visualizerRaf);
  const draw = () => {
    const canvas = document.getElementById('np-visualizer');
    const fsCanvas = document.getElementById('fs-visualizer');
    const activeCanvases = [canvas, fsCanvas].filter(Boolean);
    if (activeCanvases.length && appState.isPlaying) {
      const bins = new Uint8Array(64);
      if (audio.getFrequencyData(bins)) {
        for (const c of activeCanvases) {
          const ctx = c.getContext('2d');
          ctx.clearRect(0, 0, c.width, c.height);
          const count = 32;
          const barW = (c.width / count) - 3;
          for (let i = 0; i < count; i++) {
            const v = bins[i] / 255;
            const h = Math.max(3, v * (c.height - 6));
            ctx.fillStyle = `rgba(29, 117, 255, ${0.45 + v * 0.55})`;
            ctx.fillRect(i * (barW + 3), c.height - h, barW, h);
          }
        }
      }
    }
    visualizerRaf = requestAnimationFrame(draw);
  };
  visualizerRaf = requestAnimationFrame(draw);
}

let cachedLyricsTrackId = null;
let cachedLyricsData = null;

async function loadLyricsIfNeeded(track) {
  if (!track) return null;
  if (cachedLyricsTrackId === track.id) return cachedLyricsData;
  cachedLyricsTrackId = track.id;
  cachedLyricsData = await window.librefyAPI.getLyrics(track);
  if (appState.state.ui.rightPanelTab === 'lyrics') {
    renderRightSidebar();
  }
  return cachedLyricsData;
}

function parseLrc(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.match(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/);
    if (match) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const ms = match[3] ? parseInt(match[3].padEnd(3, '0'), 10) : 0;
      lines.push({ time: min * 60 + sec + ms / 1000, text: match[4].trim() || '♪' });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function renderRightSidebar() {
  const panel = document.getElementById('right-sidebar');
  panel.classList.toggle('hidden', !appState.state.ui.rightPanelOpen);

  const tab = appState.state.ui.rightPanelTab || 'now-playing';

  // Update bottom bar indicators
  document.getElementById('btn-rpanel-np').classList.toggle('active', appState.state.ui.rightPanelOpen && tab === 'now-playing');
  document.getElementById('btn-rpanel-lyrics').classList.toggle('active', appState.state.ui.rightPanelOpen && tab === 'lyrics');
  document.getElementById('btn-rpanel-queue').classList.toggle('active', appState.state.ui.rightPanelOpen && tab === 'queue');
  document.getElementById('btn-rpanel-eq').classList.toggle('active', (appState.state.ui.rightPanelOpen && tab === 'eq') || appState.state.playback.eqEnabled || appState.state.playback.reverbEnabled);

  if (!appState.state.ui.rightPanelOpen) return;

  const track = appState.trackMap.get(appState.currentTrackId);
  const body = document.getElementById('right-body');
  const titleEl = document.getElementById('right-panel-title');

  if (tab === 'now-playing') {
    titleEl.textContent = appState.contextMeta.name || 'Now Playing';
    if (!track) {
      body.innerHTML = `<div style="padding:32px 8px;text-align:center;color:var(--text-subdued);">Play any song to see track details and credits.</div>`;
      return;
    }
    const artistObj = appState.artistsMap.get(track.artist);
    const followed = appState.state.followedArtists.includes(track.artist);
    const liked = isLiked(track.id);
    const nextId = appState.queue[0] || (appState.contextPos + 1 < appState.contextList.length ? appState.contextList[appState.contextPos + 1] : null);
    const nextTrack = nextId ? appState.trackMap.get(nextId) : null;

    body.innerHTML = `
      <div class="np-art-wrap">
        ${track.coverPath ? `<img src="${fileUrl(track.coverPath)}"/>` : renderCoverHtml([])}
        ${appState.visualizerEnabled ? `<canvas class="np-visualizer-canvas" id="np-visualizer" width="320" height="52"></canvas>` : ''}
        <button class="np-art-pill ${appState.visualizerEnabled ? 'active' : ''}" id="np-toggle-viz" title="Toggle live audio visualizer">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="10" width="3" height="10" rx="1"/><rect x="9" y="5" width="3" height="15" rx="1"/><rect x="15" y="8" width="3" height="12" rx="1"/></svg>
          <span>${appState.visualizerEnabled ? 'Hide visualizer' : 'Visualizer'}</span>
        </button>
      </div>
      <div class="np-meta-row">
        <div style="min-width:0;flex:1;">
          <div class="np-track-title">${escHtml(track.title)}</div>
          <div class="np-track-artist">${track.artists.map(a => `<span class="artist-link" data-np-artist="${escHtml(a)}">${escHtml(a)}</span>`).join(', ')}</div>
        </div>
        <button class="like-check-btn liked" id="np-like-btn" style="opacity:1;">${likeSvg(liked, 22)}</button>
      </div>

      <div class="info-card">
        <div class="info-card-banner">
          ${(artistObj?.bannerPath || artistObj?.coverPath) ? `<img src="${fileUrl(artistObj.bannerPath || artistObj.coverPath)}"/>` : ''}
          <div class="info-card-banner-title">About the artist</div>
        </div>
        <div class="info-card-body">
          <div class="info-card-head">
            <div>
              <h4 class="artist-link" id="np-about-artist" style="color:#fff;">${escHtml(track.artist)}</h4>
              <div style="font-size:13px;color:var(--text-subdued);margin-top:4px;">
                ${artistObj?.customListeners ? escHtml(artistObj.customListeners) : (artistObj ? `${artistObj.tracks.length} tracks in library • ${artistObj.totalPlays.toLocaleString()} plays` : 'Local artist')}
              </div>
            </div>
            <button class="pill-action-btn outline ${followed ? 'following' : ''}" id="np-follow-btn" style="padding:6px 14px;font-size:13px;">
              ${followed ? 'Following' : 'Follow'}
            </button>
          </div>
          ${artistObj?.bio ? `<div style="font-size:13px;color:var(--text-subdued);line-height:1.45;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;">${escHtml(artistObj.bio)}</div>` : ''}
        </div>
      </div>

      <div class="info-card">
        <div class="info-card-body">
          <div class="info-card-head">
            <h4>Credits</h4>
            <button class="section-link" id="np-show-file">Show file</button>
          </div>
          ${track.artists.map((aName, idx) => {
            const isF = appState.state.followedArtists.includes(aName);
            return `
              <div class="credit-row">
                <div class="credit-main">
                  <div class="credit-name artist-link" data-np-artist="${escHtml(aName)}">${escHtml(aName)}</div>
                  <div class="credit-role">${idx === 0 ? 'Main Artist • Local Library' : 'Featured Artist'}</div>
                </div>
                <button class="pill-action-btn outline ${isF ? 'following' : ''}" data-credit-follow="${escHtml(aName)}" style="padding:5px 12px;font-size:12px;">
                  ${isF ? 'Following' : 'Follow'}
                </button>
              </div>
            `;
          }).join('')}
          <div class="credit-row" style="border-top:1px solid var(--border-subtle);margin-top:6px;padding-top:10px;">
            <div class="credit-main">
              <div class="credit-name">${escHtml(track.album)}</div>
              <div class="credit-role">${escHtml(track.codec || 'Audio')} ${track.bitrate ? `• ${track.bitrate} kbps` : ''}${track.year ? ` • ${track.year}` : ''}</div>
            </div>
          </div>
        </div>
      </div>

      ${nextTrack ? `
        <div class="info-card">
          <div class="info-card-body">
            <div class="info-card-head">
              <h4>Next in queue</h4>
              <button class="section-link" id="np-open-queue">Open queue</button>
            </div>
            <div class="queue-item" id="np-play-next-card">
              ${nextTrack.coverPath ? `<img src="${fileUrl(nextTrack.coverPath)}"/>` : ''}
              <div class="queue-item-meta">
                <div class="queue-item-title">${escHtml(nextTrack.title)}</div>
                <div class="queue-item-sub">${escHtml(nextTrack.artists.join(', '))}</div>
              </div>
            </div>
          </div>
        </div>
      ` : ''}
    `;

    document.getElementById('np-toggle-viz')?.addEventListener('click', () => {
      appState.visualizerEnabled = !appState.visualizerEnabled;
      renderRightSidebar();
    });
    body.querySelectorAll('[data-np-artist]').forEach(el => {
      el.addEventListener('click', () => navigate({ name: 'artist', artistName: el.dataset.npArtist }));
    });
    body.querySelectorAll('[data-credit-follow]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.creditFollow;
        const idx = appState.state.followedArtists.indexOf(name);
        if (idx >= 0) appState.state.followedArtists.splice(idx, 1);
        else appState.state.followedArtists.unshift(name);
        persistState();
        renderRightSidebar();
        renderLeftSidebar();
      });
    });
    document.getElementById('np-about-artist')?.addEventListener('click', () => navigate({ name: 'artist', artistName: track.artist }));
    document.getElementById('np-like-btn')?.addEventListener('click', () => toggleLike(track.id));
    document.getElementById('np-follow-btn')?.addEventListener('click', () => {
      const idx = appState.state.followedArtists.indexOf(track.artist);
      if (idx >= 0) appState.state.followedArtists.splice(idx, 1);
      else appState.state.followedArtists.unshift(track.artist);
      persistState();
      renderRightSidebar();
      renderLeftSidebar();
    });
    document.getElementById('np-show-file')?.addEventListener('click', () => window.librefyAPI.showInFolder(track.filePath));
    document.getElementById('np-open-queue')?.addEventListener('click', () => {
      appState.state.ui.rightPanelTab = 'queue';
      persistState();
      renderRightSidebar();
    });
    document.getElementById('np-play-next-card')?.addEventListener('click', () => playNext(false));
  } else if (tab === 'queue') {
    titleEl.textContent = 'Queue';
    const upNext = appState.contextPos >= 0 ? appState.contextList.slice(appState.contextPos + 1, appState.contextPos + 25) : [];
    body.innerHTML = `
      ${track ? `
        <div style="font-size:13px;font-weight:700;color:var(--text-subdued);margin-bottom:8px;">Now playing</div>
        <div class="queue-item" style="background:rgba(29,117,255,0.12);margin-bottom:16px;">
          ${track.coverPath ? `<img src="${fileUrl(track.coverPath)}"/>` : ''}
          <div class="queue-item-meta">
            <div class="queue-item-title" style="color:var(--accent);">${escHtml(track.title)}</div>
            <div class="queue-item-sub">${escHtml(track.artists.join(', '))}</div>
          </div>
        </div>
      ` : ''}

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span style="font-size:13px;font-weight:700;color:var(--text-subdued);">Next in queue</span>
        ${appState.queue.length ? `<button class="section-link" id="btn-clear-queue">Clear queue</button>` : ''}
      </div>
      ${appState.queue.length === 0 ? `<div style="font-size:13px;color:var(--text-muted);margin-bottom:16px;">Right-click any track → Add to queue.</div>` : `
        <div style="margin-bottom:16px;">
          ${appState.queue.map((id, idx) => {
            const qt = appState.trackMap.get(id);
            if (!qt) return '';
            return `
              <div class="queue-item" data-q-idx="${idx}">
                ${qt.coverPath ? `<img src="${fileUrl(qt.coverPath)}"/>` : ''}
                <div class="queue-item-meta">
                  <div class="queue-item-title">${escHtml(qt.title)}</div>
                  <div class="queue-item-sub">${escHtml(qt.artists.join(', '))}</div>
                </div>
                <button class="lib-icon-btn" data-q-rm="${idx}" title="Remove">×</button>
              </div>
            `;
          }).join('')}
        </div>
      `}

      ${upNext.length ? `
        <div style="font-size:13px;font-weight:700;color:var(--text-subdued);margin-bottom:8px;">Next from: ${escHtml(appState.contextMeta.name)}</div>
        ${upNext.map(id => {
          const nt = appState.trackMap.get(id);
          if (!nt) return '';
          return `
            <div class="queue-item" data-ctx-play="${nt.id}">
              ${nt.coverPath ? `<img src="${fileUrl(nt.coverPath)}"/>` : ''}
              <div class="queue-item-meta">
                <div class="queue-item-title">${escHtml(nt.title)}</div>
                <div class="queue-item-sub">${escHtml(nt.artists.join(', '))}</div>
              </div>
            </div>
          `;
        }).join('')}
      ` : ''}
    `;

    document.getElementById('btn-clear-queue')?.addEventListener('click', () => {
      appState.queue = [];
      appState.state.playback.queue = [];
      persistState();
      renderRightSidebar();
    });
    body.querySelectorAll('[data-q-rm]').forEach(b => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        appState.queue.splice(Number(b.dataset.qRm), 1);
        appState.state.playback.queue = [...appState.queue];
        persistState();
        renderRightSidebar();
      });
    });
    body.querySelectorAll('[data-ctx-play]').forEach(el => {
      el.addEventListener('click', () => playTrackFromContext(el.dataset.ctxPlay, appState.contextList, appState.contextMeta));
    });
  } else if (tab === 'lyrics') {
    titleEl.textContent = 'Lyrics';
    if (!track) {
      body.innerHTML = `<div style="padding:32px 8px;color:var(--text-subdued);text-align:center;">Play a song to view or edit local lyrics (.lrc / .txt).</div>`;
      return;
    }
    loadLyricsIfNeeded(track).then(() => {});
    const lyr = cachedLyricsTrackId === track.id ? cachedLyricsData : null;
    let contentHtml = '';
    if (!lyr) {
      contentHtml = `<div style="color:var(--text-subdued);padding:20px 0;line-height:1.5;">No embedded or local <code>.lrc</code> lyrics found for this track yet.<br/>You can paste synced <code>.lrc</code> or plain lyrics below and save them locally.</div>`;
    } else if (lyr.type === 'lrc') {
      const parsed = parseLrc(lyr.text);
      contentHtml = `<div class="lyrics-container" id="lyrics-lines">
        ${parsed.map((l, i) => `<div class="lyric-line" data-ltime="${l.time}" data-lidx="${i}">${escHtml(l.text)}</div>`).join('')}
      </div>`;
    } else {
      contentHtml = `<div class="lyrics-container">${lyr.text.split(/\r?\n/).map(line => `<div class="lyric-line active" style="font-size:15px;color:#e5e5e5;">${escHtml(line || ' ')}</div>`).join('')}</div>`;
    }

    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <div style="font-weight:700;font-size:14px;">${escHtml(track.title)}</div>
        <button class="pill-action-btn" id="btn-edit-lyrics" style="padding:4px 12px;font-size:12px;">Edit / Paste</button>
      </div>
      ${contentHtml}
    `;

    body.querySelectorAll('[data-ltime]').forEach(el => {
      el.addEventListener('click', () => audio.seek(parseFloat(el.dataset.ltime)));
    });
    document.getElementById('btn-edit-lyrics')?.addEventListener('click', () => openEditLyricsModal(track, lyr?.text || ''));
  } else if (tab === 'eq') {
    titleEl.textContent = 'Equalizer & Audio FX';
    const pb = appState.state.playback;
    body.innerHTML = `
      <div class="eq-section">
        <div class="dsp-card">
          <div class="dsp-row">
            <strong>10-Band Equalizer</strong>
            <button class="pill ${pb.eqEnabled ? 'active' : ''}" id="btn-eq-toggle">${pb.eqEnabled ? 'ON' : 'OFF'}</button>
          </div>
          <select class="modal-input" id="eq-preset-select" style="padding:7px 10px;">
            ${Object.keys(EQ_PRESETS).map(name => `<option value="${name}" ${pb.eqPreset === name ? 'selected' : ''}>${name}</option>`).join('')}
            ${pb.eqPreset === 'Custom' ? `<option value="Custom" selected>Custom</option>` : ''}
          </select>
          <div class="eq-sliders">
            ${EQ_BANDS.map((hz, i) => `
              <div class="eq-band">
                <span>${pb.eqGains[i] > 0 ? '+' : ''}${pb.eqGains[i]}</span>
                <input type="range" min="-12" max="12" step="1" value="${pb.eqGains[i]}" data-eq-band="${i}" />
                <label>${hz >= 1000 ? `${hz / 1000}k` : hz}</label>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="dsp-card">
          <strong>Slowed + Reverb & Speed DSP</strong>
          <div class="dsp-row">
            <span style="font-size:13px;color:var(--text-subdued);">Speed: <strong id="lbl-speed" style="color:#fff;">${pb.playbackRate.toFixed(2)}x</strong></span>
            <div style="display:flex;gap:6px;">
              <button class="pill" id="btn-preset-slowed" style="font-size:11px;padding:4px 9px;">Slowed+Reverb</button>
              <button class="pill" id="btn-preset-normal" style="font-size:11px;padding:4px 9px;">1.0x</button>
            </div>
          </div>
          <input type="range" min="0.65" max="1.35" step="0.01" value="${pb.playbackRate}" id="rng-speed" style="accent-color:var(--accent);" />
          <div class="dsp-row" style="margin-top:4px;">
            <span style="font-size:13px;color:var(--text-subdued);">Room Reverb (${Math.round(pb.reverbAmount * 100)}%)</span>
            <button class="pill ${pb.reverbEnabled ? 'active' : ''}" id="btn-reverb-toggle">${pb.reverbEnabled ? 'ON' : 'OFF'}</button>
          </div>
          <input type="range" min="0" max="1" step="0.05" value="${pb.reverbAmount}" id="rng-reverb" style="accent-color:var(--accent);" />
        </div>

        <div class="dsp-card">
          <div class="dsp-row">
            <strong>Crossfade</strong>
            <span id="lbl-crossfade" style="color:var(--accent);font-weight:700;">${pb.crossfadeSeconds}s</span>
          </div>
          <input type="range" min="0" max="12" step="1" value="${pb.crossfadeSeconds}" id="rng-crossfade" style="accent-color:var(--accent);" />
        </div>
      </div>
    `;

    document.getElementById('btn-eq-toggle').addEventListener('click', () => {
      pb.eqEnabled = !pb.eqEnabled;
      audio.setEqEnabled(pb.eqEnabled);
      persistState();
      renderRightSidebar();
    });
    document.getElementById('eq-preset-select').addEventListener('change', (e) => {
      const name = e.target.value;
      if (EQ_PRESETS[name]) {
        pb.eqPreset = name;
        pb.eqGains = [...EQ_PRESETS[name]];
        pb.eqEnabled = true;
        audio.setEqEnabled(true);
        audio.setEqGains(pb.eqGains);
        persistState();
        renderRightSidebar();
      }
    });
    body.querySelectorAll('[data-eq-band]').forEach(rng => {
      rng.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.eqBand);
        pb.eqGains[idx] = Number(e.target.value);
        pb.eqPreset = 'Custom';
        pb.eqEnabled = true;
        audio.setEqEnabled(true);
        audio.setEqGains(pb.eqGains);
        e.target.previousElementSibling.textContent = `${pb.eqGains[idx] > 0 ? '+' : ''}${pb.eqGains[idx]}`;
        persistState();
      });
    });
    document.getElementById('rng-speed').addEventListener('input', (e) => {
      pb.playbackRate = Number(e.target.value);
      document.getElementById('lbl-speed').textContent = `${pb.playbackRate.toFixed(2)}x`;
      audio.setPlaybackRate(pb.playbackRate);
      persistState();
    });
    document.getElementById('btn-preset-slowed').addEventListener('click', () => {
      pb.playbackRate = 0.85;
      pb.reverbEnabled = true;
      pb.reverbAmount = 0.38;
      audio.setPlaybackRate(0.85);
      audio.setReverb(true, 0.38);
      persistState();
      renderRightSidebar();
      showToast('Slowed + Reverb enabled');
    });
    document.getElementById('btn-preset-normal').addEventListener('click', () => {
      pb.playbackRate = 1.0;
      pb.reverbEnabled = false;
      audio.setPlaybackRate(1.0);
      audio.setReverb(false, pb.reverbAmount);
      persistState();
      renderRightSidebar();
    });
    document.getElementById('btn-reverb-toggle').addEventListener('click', () => {
      pb.reverbEnabled = !pb.reverbEnabled;
      audio.setReverb(pb.reverbEnabled, pb.reverbAmount);
      persistState();
      renderRightSidebar();
    });
    document.getElementById('rng-reverb').addEventListener('input', (e) => {
      pb.reverbAmount = Number(e.target.value);
      pb.reverbEnabled = true;
      audio.setReverb(true, pb.reverbAmount);
      persistState();
    });
    document.getElementById('rng-crossfade').addEventListener('input', (e) => {
      pb.crossfadeSeconds = Number(e.target.value);
      audio.crossfadeSeconds = pb.crossfadeSeconds;
      document.getElementById('lbl-crossfade').textContent = `${pb.crossfadeSeconds}s`;
      persistState();
    });
  }
}

// ==================== PLAYER BAR ====================
function renderPlayerBar() {
  const track = appState.trackMap.get(appState.currentTrackId);
  const coverEl = document.getElementById('player-cover');
  const titleEl = document.getElementById('player-title');
  const artistEl = document.getElementById('player-artist');
  const likeBtn = document.getElementById('player-like-btn');

  if (!track) {
    coverEl.innerHTML = renderCoverHtml([]);
    titleEl.textContent = 'Select a track';
    artistEl.textContent = 'Librefy Local';
    likeBtn.innerHTML = likeSvg(false, 18);
    likeBtn.classList.remove('liked');
  } else {
    coverEl.innerHTML = track.coverPath ? `<img src="${fileUrl(track.coverPath)}"/>` : renderCoverHtml([]);
    titleEl.textContent = track.title;
    artistEl.innerHTML = track.artists.map(a => `<span class="artist-link" data-p-artist="${escHtml(a)}">${escHtml(a)}</span>`).join(', ');
    artistEl.querySelectorAll('[data-p-artist]').forEach(el => {
      el.addEventListener('click', () => navigate({ name: 'artist', artistName: el.dataset.pArtist }));
    });
    const liked = isLiked(track.id);
    likeBtn.innerHTML = likeSvg(liked, 18);
    likeBtn.classList.toggle('liked', liked);
  }
  updatePlayStateUI();
  updateControlToggles();
}

function updateControlToggles() {
  const pb = appState.state.playback;
  const shuf = document.getElementById('btn-shuffle');
  shuf.classList.toggle('active', pb.shuffle);
  shuf.classList.toggle('active-dot', pb.shuffle);

  const rep = document.getElementById('btn-repeat');
  rep.classList.toggle('active', pb.repeat !== 'off');
  rep.classList.toggle('active-dot', pb.repeat !== 'off');
  const existingBadge = rep.querySelector('.repeat-one-badge');
  if (pb.repeat === 'one' && !existingBadge) {
    rep.insertAdjacentHTML('beforeend', `<span class="repeat-one-badge">1</span>`);
  } else if (pb.repeat !== 'one' && existingBadge) {
    existingBadge.remove();
  }

  const volFill = document.getElementById('volume-fill');
  volFill.style.width = `${(pb.muted ? 0 : pb.volume) * 100}%`;
}

function renderFullscreenOverlay() {
  const ov = document.getElementById('fullscreen-overlay');
  if (ov.classList.contains('hidden')) return;
  const track = appState.trackMap.get(appState.currentTrackId);
  if (!track) return;
  const coverSrc = track.coverPath ? fileUrl(track.coverPath) : '';
  document.getElementById('fs-bg').style.backgroundImage = coverSrc ? `url('${coverSrc}')` : 'none';
  document.getElementById('fs-cover').innerHTML = coverSrc ? `<img src="${coverSrc}"/>` : renderCoverHtml([]);
  document.getElementById('fs-title').textContent = track.title;
  document.getElementById('fs-artist').textContent = track.artists.join(', ');
  document.getElementById('fs-context').textContent = appState.contextMeta.name;
}

// ==================== MODALS & CONTEXT MENUS ====================
function closeContextMenu() {
  document.getElementById('context-menu').classList.add('hidden');
}

function showContextMenu(x, y, items) {
  const menu = document.getElementById('context-menu');
  menu.innerHTML = items.map((it, i) => {
    if (it.divider) return `<div class="ctx-divider"></div>`;
    return `<button class="ctx-item" data-ctx-idx="${i}"><span>${escHtml(it.label)}</span>${it.hint ? `<span style="color:var(--text-muted);font-size:11px;">${escHtml(it.hint)}</span>` : ''}</button>`;
  }).join('');

  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;

  menu.querySelectorAll('.ctx-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.ctxIdx);
      closeContextMenu();
      items[idx].onClick?.();
    });
  });
}

function openTrackContextMenu(x, y, trackId, playlist = null) {
  const track = appState.trackMap.get(trackId);
  if (!track) return;
  const customPlaylists = appState.state.playlists;
  const items = [
    {
      label: 'Add to queue',
      onClick: () => {
        appState.queue.push(trackId);
        appState.state.playback.queue = [...appState.queue];
        persistState();
        renderRightSidebar();
        showToast('Added to queue');
      }
    },
    {
      label: isLiked(trackId) ? 'Remove from Liked Songs' : 'Save to Liked Songs',
      onClick: () => toggleLike(trackId)
    },
    { divider: true },
    {
      label: `Go to artist (${track.artist})`,
      onClick: () => navigate({ name: 'artist', artistName: track.artist })
    },
    {
      label: `Go to album`,
      onClick: () => navigate({ name: 'album', albumKey: `${track.album}___${track.albumArtist || track.artist}` })
    },
    { divider: true },
    ...customPlaylists.slice(0, 6).map(pl => ({
      label: `Add to "${pl.name}"`,
      onClick: () => {
        if (!pl.trackIds.includes(trackId)) {
          pl.trackIds.push(trackId);
          pl.updatedAt = Date.now();
          persistState();
          renderLeftSidebar();
          showToast(`Added to ${pl.name}`);
        } else {
          showToast(`Already in ${pl.name}`);
        }
      }
    })),
    ...(playlist ? [{
      label: `Remove from "${playlist.name}"`,
      onClick: () => {
        playlist.trackIds = playlist.trackIds.filter(id => id !== trackId);
        playlist.updatedAt = Date.now();
        persistState();
        renderPlaylistView(playlist.id);
        renderLeftSidebar();
      }
    }] : []),
    { divider: true },
    ...(appState.state.ui.debugMode ? [{
      label: 'Edit Track Metadata (Debug)',
      onClick: () => openTrackDebugModal(trackId)
    }] : []),
    {
      label: 'Show file in folder',
      onClick: () => window.librefyAPI.showInFolder(track.filePath)
    }
  ];
  showContextMenu(x, y, items);
}

function openLibraryContextMenu(x, y, type, id) {
  if (type === 'liked') {
    showContextMenu(x, y, [
      { label: isPinned('liked', 'liked') ? 'Unpin' : 'Pin', onClick: () => togglePin('liked', 'liked') }
    ]);
    return;
  }
  if (type === 'artist') {
    showContextMenu(x, y, [
      { label: isPinned('artist', id) ? 'Unpin artist' : 'Pin artist', onClick: () => togglePin('artist', id) },
      {
        label: 'Unfollow artist',
        onClick: () => {
          appState.state.followedArtists = appState.state.followedArtists.filter(a => a !== id);
          persistState();
          renderLeftSidebar();
        }
      }
    ]);
    return;
  }
  if (type === 'playlist') {
    const pl = appState.state.playlists.find(p => p.id === id);
    if (!pl) return;
    showContextMenu(x, y, [
      { label: isPinned('playlist', id) ? 'Unpin playlist' : 'Pin playlist', onClick: () => togglePin('playlist', id) },
      { label: 'Edit details', onClick: () => openEditPlaylistModal(pl) },
      {
        label: 'Export as .m3u8',
        onClick: async () => {
          const paths = getPlaylistTracks(pl).map(t => t.filePath);
          const saved = await window.librefyAPI.exportPlaylistM3U({ name: pl.name, filePaths: paths });
          if (saved) showToast('Exported M3U8 playlist');
        }
      },
      { divider: true },
      {
        label: 'Delete playlist',
        onClick: () => {
          appState.state.playlists = appState.state.playlists.filter(p => p.id !== id);
          appState.state.pinnedItems = appState.state.pinnedItems.filter(p => p.id !== id);
          persistState();
          renderLeftSidebar();
          if (appState.route.name === 'playlist' && appState.route.id === id) navigate({ name: 'home' });
          showToast('Playlist deleted');
        }
      }
    ]);
  }
}

function openModal(html, onBind) {
  const bd = document.getElementById('modal-backdrop');
  const card = document.getElementById('modal-card');
  card.innerHTML = html;
  bd.classList.remove('hidden');
  onBind?.(card, () => bd.classList.add('hidden'));
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function openEditPlaylistModal(pl) {
  openModal(`
    <div class="modal-head">
      <h3>Edit details</h3>
      <button class="lib-icon-btn" id="m-close">×</button>
    </div>
    <div style="display:flex;gap:16px;align-items:center;">
      <div class="hero-cover clickable" id="m-cover-pick" style="width:120px;height:120px;">
        ${renderCoverHtml(getPlaylistCovers(pl))}
      </div>
      <div style="flex:1;display:flex;flex-direction:column;gap:10px;">
        <input class="modal-input" id="m-pl-name" value="${escHtml(pl.name)}" placeholder="Playlist name" />
        <textarea class="modal-input" id="m-pl-desc" rows="3" placeholder="Add an optional description">${escHtml(pl.description || '')}</textarea>
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;">
      <button class="btn-secondary" id="m-cancel">Cancel</button>
      <button class="btn-primary" id="m-save">Save</button>
    </div>
  `, (card, close) => {
    let pickedCover = pl.customCover || null;
    card.querySelector('#m-close').onclick = close;
    card.querySelector('#m-cancel').onclick = close;
    card.querySelector('#m-cover-pick').onclick = async () => {
      const img = await window.librefyAPI.pickImage();
      if (img) {
        pickedCover = img;
        card.querySelector('#m-cover-pick').innerHTML = `<img src="${fileUrl(img)}"/>`;
      }
    };
    card.querySelector('#m-save').onclick = () => {
      const name = card.querySelector('#m-pl-name').value.trim();
      if (name) pl.name = name;
      pl.description = card.querySelector('#m-pl-desc').value.trim();
      pl.customCover = pickedCover;
      pl.updatedAt = Date.now();
      persistState();
      close();
      renderLeftSidebar();
      renderPlaylistView(pl.id);
    };
  });
}

function openAddTracksModal(pl) {
  openModal(`
    <div class="modal-head">
      <h3>Add tracks to "${escHtml(pl.name)}"</h3>
      <button class="lib-icon-btn" id="m-close">×</button>
    </div>
    <input class="modal-input" id="m-add-search" placeholder="Search songs in library..." />
    <div id="m-add-list" style="overflow-y:auto;max-height:360px;display:flex;flex-direction:column;gap:4px;"></div>
  `, (card, close) => {
    card.querySelector('#m-close').onclick = close;
    const listEl = card.querySelector('#m-add-list');
    const renderList = (q = '') => {
      const term = q.trim().toLowerCase();
      const matches = appState.tracks.filter(t => !term || `${t.title} ${t.artists.join(' ')}`.toLowerCase().includes(term)).slice(0, 60);
      listEl.innerHTML = matches.map(t => {
        const added = pl.trackIds.includes(t.id);
        return `
          <div class="queue-item" style="justify-content:space-between;">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
              ${t.coverPath ? `<img src="${fileUrl(t.coverPath)}"/>` : ''}
              <div class="queue-item-meta">
                <div class="queue-item-title">${escHtml(t.title)}</div>
                <div class="queue-item-sub">${escHtml(t.artists.join(', '))}</div>
              </div>
            </div>
            <button class="pill-action-btn" data-toggle-tid="${t.id}" style="padding:5px 12px;font-size:12px;">
              ${added ? 'Added ✓' : 'Add'}
            </button>
          </div>
        `;
      }).join('');
      listEl.querySelectorAll('[data-toggle-tid]').forEach(btn => {
        btn.onclick = () => {
          const tid = btn.dataset.toggleTid;
          if (pl.trackIds.includes(tid)) pl.trackIds = pl.trackIds.filter(x => x !== tid);
          else pl.trackIds.push(tid);
          pl.updatedAt = Date.now();
          persistState();
          renderList(card.querySelector('#m-add-search').value);
          renderLeftSidebar();
          renderPlaylistView(pl.id);
        };
      });
    };
    renderList();
    card.querySelector('#m-add-search').addEventListener('input', (e) => renderList(e.target.value));
  });
}

function openEditLyricsModal(track, initialText) {
  openModal(`
    <div class="modal-head">
      <h3>Lyrics — ${escHtml(track.title)}</h3>
      <button class="lib-icon-btn" id="m-close">×</button>
    </div>
    <p style="font-size:12px;color:var(--text-subdued);">Supports plain text or synced <code>[mm:ss.xx]</code> LRC timestamps.</p>
    <textarea class="modal-input" id="m-lyr-text" rows="12" placeholder="[00:12.00] First line...">${escHtml(initialText)}</textarea>
    <div style="display:flex;justify-content:flex-end;gap:10px;">
      <button class="btn-secondary" id="m-cancel">Cancel</button>
      <button class="btn-primary" id="m-save">Save Lyrics</button>
    </div>
  `, (card, close) => {
    card.querySelector('#m-close').onclick = close;
    card.querySelector('#m-cancel').onclick = close;
    card.querySelector('#m-save').onclick = async () => {
      const txt = card.querySelector('#m-lyr-text').value;
      await window.librefyAPI.saveLyrics(track.id, txt);
      cachedLyricsTrackId = null;
      cachedLyricsData = null;
      close();
      renderRightSidebar();
      showToast('Lyrics saved locally');
    };
  });
}

async function addMusicFolderFlow() {
  const dir = await window.librefyAPI.pickFolder();
  if (!dir) return;
  if (!appState.state.folders.includes(dir)) {
    appState.state.folders.push(dir);
    persistState();
  }
  showToast(`Scanning ${dir}...`);
  const res = await window.librefyAPI.rescanLibrary(false);
  appState.rawTracks = res.tracks;
  appState.state = res.state;
  rebuildIndexes();
  renderLeftSidebar();
  renderMainView();
  showToast(`Library updated (${appState.tracks.length} tracks)`);
}

function openSettingsModal() {
  navigate({ name: 'settings' });
}

// ==================== SEEK & VOLUME SLIDERS ====================
function setupSlider(containerId, onChange) {
  const wrap = document.getElementById(containerId);
  let dragging = false;
  const calc = (clientX) => {
    const rect = wrap.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };
  wrap.addEventListener('mousedown', (e) => {
    dragging = true;
    wrap.classList.add('dragging');
    onChange(calc(e.clientX), true);
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    onChange(calc(e.clientX), false);
  });
  window.addEventListener('mouseup', (e) => {
    if (!dragging) return;
    dragging = false;
    wrap.classList.remove('dragging');
    onChange(calc(e.clientX), true);
  });
}

// ==================== INITIALIZATION ====================
async function init() {
  const { state, tracks } = await window.librefyAPI.getInitialData();
  appState.state = state;
  appState.rawTracks = tracks;

  rebuildIndexes();

  // Backfill playEvents from existing recentlyPlayed/playCounts on first upgrade
  if (!Array.isArray(appState.state.playEvents)) appState.state.playEvents = [];
  if (appState.state.playEvents.length === 0 && Object.keys(appState.state.playCounts || {}).length > 0) {
    const recentMap = new Map((appState.state.recentlyPlayed || []).map(r => [r.trackId, r.playedAt]));
    for (const [tid, cnt] of Object.entries(appState.state.playCounts)) {
      const tr = appState.trackMap.get(tid);
      const ts = recentMap.get(tid) || Date.now();
      const dur = tr?.duration || 160;
      for (let k = 0; k < Math.min(cnt, 20); k++) {
        appState.state.playEvents.push({ trackId: tid, ts: ts - k * 180000, seconds: dur });
      }
    }
    persistState();
  }

  // Restore audio settings
  const pb = state.playback;
  audio.setVolume(pb.volume);
  audio.setMuted(pb.muted);
  audio.setEqEnabled(pb.eqEnabled);
  audio.setEqGains(pb.eqGains);
  audio.setPlaybackRate(pb.playbackRate);
  audio.setReverb(pb.reverbEnabled, pb.reverbAmount);
  audio.crossfadeSeconds = pb.crossfadeSeconds || 0;
  appState.queue = [...(pb.queue || [])];

  document.getElementById('avatar-initial').textContent = (state.ui.profileName || 'D')[0].toUpperCase();

  // Restore last track paused
  if (pb.currentTrackId && appState.trackMap.has(pb.currentTrackId)) {
    const t = appState.trackMap.get(pb.currentTrackId);
    appState.currentTrackId = t.id;
    appState.contextMeta = pb.context || { type: 'library', id: 'all', name: 'Library' };
    appState.contextList = appState.tracks.map(x => x.id);
    appState.contextPos = appState.contextList.indexOf(t.id);
    await audio.loadAndPlay(t.filePath, { startPosition: pb.position || 0, autoplay: false });
    updateMediaSession(t);
  }

  // Audio callbacks
  let lastSavedPos = 0;
  let lastTickTs = Date.now();
  audio.onTimeUpdate = (cur, dur) => {
    document.getElementById('time-current').textContent = fmtTime(cur);
    document.getElementById('time-total').textContent = fmtTime(dur);
    const pct = dur > 0 ? (cur / dur) * 100 : 0;
    document.getElementById('seek-fill').style.width = `${pct}%`;

    const nowTs = Date.now();
    const dt = (nowTs - lastTickTs) / 1000;
    lastTickTs = nowTs;
    if (appState.isPlaying && dt > 0 && dt < 5 && appState.activePlayEventIdx >= 0 && appState.state.playEvents[appState.activePlayEventIdx]) {
      appState.state.playEvents[appState.activePlayEventIdx].seconds += dt;
    }

    if (Math.abs(cur - lastSavedPos) > 4) {
      lastSavedPos = cur;
      appState.state.playback.position = cur;
      persistState();
    }

    // Highlight active synced lyrics line
    if (appState.state.ui.rightPanelOpen && appState.state.ui.rightPanelTab === 'lyrics') {
      const lines = document.querySelectorAll('#lyrics-lines .lyric-line');
      if (lines.length) {
        let activeEl = null;
        for (const el of lines) {
          if (parseFloat(el.dataset.ltime) <= cur + 0.15) activeEl = el;
          else break;
        }
        lines.forEach(el => el.classList.toggle('active', el === activeEl));
        if (activeEl && !activeEl.dataset.scrolled) {
          lines.forEach(el => delete el.dataset.scrolled);
          activeEl.dataset.scrolled = '1';
          activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      }
    }
  };

  audio.onEnded = (crossfade) => playNext(true, crossfade);
  audio.onPlayStateChange = (playing) => {
    appState.isPlaying = playing;
    updatePlayStateUI();
  };

  // Window buttons
  document.getElementById('win-min').onclick = () => window.librefyAPI.minimize();
  document.getElementById('win-max').onclick = () => window.librefyAPI.maximize();
  document.getElementById('win-close').onclick = () => window.librefyAPI.close();

  // Top nav
  document.getElementById('btn-back').onclick = () => {
    if (appState.historyIdx > 0) {
      appState.historyIdx--;
      navigate(appState.history[appState.historyIdx], false);
    }
  };
  document.getElementById('btn-forward').onclick = () => {
    if (appState.historyIdx < appState.history.length - 1) {
      appState.historyIdx++;
      navigate(appState.history[appState.historyIdx], false);
    }
  };
  document.getElementById('btn-home').onclick = () => navigate({ name: 'home' });
  document.getElementById('btn-browse').onclick = () => navigate({ name: 'browse' });
  document.getElementById('btn-stats').onclick = () => navigate({ name: 'stats' });
  document.getElementById('btn-settings').onclick = () => navigate({ name: 'settings' });
  document.getElementById('btn-activity').onclick = () => {
    appState.state.ui.rightPanelOpen = true;
    appState.state.ui.rightPanelTab = 'queue';
    persistState();
    renderRightSidebar();
  };
  document.getElementById('btn-rescan').onclick = async () => {
    showToast('Rescanning local folders...');
    const res = await window.librefyAPI.rescanLibrary(false);
    appState.rawTracks = res.tracks;
    appState.state = res.state;
    rebuildIndexes();
    renderLeftSidebar();
    renderMainView();
    showToast(`Found ${appState.tracks.length} tracks`);
  };
  document.getElementById('btn-app-menu').onclick = (e) => {
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Create new playlist', onClick: createPlaylistPrompt },
      { label: 'Add music folder...', onClick: addMusicFolderFlow },
      { label: 'Import .m3u8 playlist...', onClick: importM3UFlow },
      { divider: true },
      { label: 'Listening Stats (Weekly)', onClick: () => navigate({ name: 'stats' }) },
      { label: 'Rescan library', onClick: () => document.getElementById('btn-rescan').click() },
      { label: 'Settings', onClick: () => navigate({ name: 'settings' }) }
    ]);
  };

  // Search
  const searchInput = document.getElementById('global-search-input');
  const clearSearchBtn = document.getElementById('search-clear-btn');
  searchInput.addEventListener('input', (e) => {
    appState.searchQuery = e.target.value;
    clearSearchBtn.classList.toggle('hidden', !appState.searchQuery);
    if (appState.searchQuery.trim()) {
      navigate({ name: 'search' }, appState.route.name !== 'search');
    } else if (appState.route.name === 'search') {
      navigate({ name: 'browse' }, false);
    }
  });
  clearSearchBtn.onclick = () => {
    searchInput.value = '';
    appState.searchQuery = '';
    clearSearchBtn.classList.add('hidden');
    navigate({ name: 'browse' });
  };

  // Left sidebar controls
  document.getElementById('btn-toggle-sidebar').onclick = () => {
    appState.state.ui.sidebarCollapsed = !appState.state.ui.sidebarCollapsed;
    persistState();
    renderLeftSidebar();
  };
  document.getElementById('btn-create-menu').onclick = (e) => {
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Create a new playlist', onClick: createPlaylistPrompt },
      { label: 'Import .m3u8 playlist', onClick: importM3UFlow },
      { label: 'Add local music folder', onClick: addMusicFolderFlow }
    ]);
  };
  document.querySelectorAll('#library-pills .pill').forEach(btn => {
    btn.onclick = () => {
      appState.libFilter = appState.libFilter === btn.dataset.libFilter ? null : btn.dataset.libFilter;
      renderLeftSidebar();
    };
  });
  document.getElementById('lib-search-input').addEventListener('input', (e) => {
    appState.libSearch = e.target.value;
    renderLeftSidebar();
  });
  document.getElementById('btn-lib-sort').onclick = () => {
    const order = ['recents', 'alpha', 'count'];
    appState.libSort = order[(order.indexOf(appState.libSort) + 1) % order.length];
    renderLeftSidebar();
  };

  // Left sidebar resizer
  const resizer = document.getElementById('left-resizer');
  const leftSb = document.getElementById('left-sidebar');
  let resizing = false;
  resizer.addEventListener('mousedown', () => { resizing = true; resizer.classList.add('dragging'); });
  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    if (appState.state.ui.sidebarCollapsed) return;
    const w = Math.max(240, Math.min(440, e.clientX - 8));
    leftSb.style.width = `${w}px`;
  });
  window.addEventListener('mouseup', () => { resizing = false; resizer.classList.remove('dragging'); });

  // Right sidebar tabs & toggles
  const switchRightTab = (tab) => {
    if (appState.state.ui.rightPanelOpen && appState.state.ui.rightPanelTab === tab) {
      appState.state.ui.rightPanelOpen = false;
    } else {
      appState.state.ui.rightPanelOpen = true;
      appState.state.ui.rightPanelTab = tab;
    }
    persistState();
    renderRightSidebar();
  };
  document.getElementById('btn-right-more').onclick = (e) => {
    e.stopPropagation();
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Now Playing View', onClick: () => { appState.state.ui.rightPanelTab = 'now-playing'; persistState(); renderRightSidebar(); } },
      { label: 'Queue', onClick: () => { appState.state.ui.rightPanelTab = 'queue'; persistState(); renderRightSidebar(); } },
      { label: 'Lyrics', onClick: () => { appState.state.ui.rightPanelTab = 'lyrics'; persistState(); renderRightSidebar(); } },
      { label: 'Equalizer & Audio FX', onClick: () => { appState.state.ui.rightPanelTab = 'eq'; persistState(); renderRightSidebar(); } },
      { divider: true },
      { label: appState.visualizerEnabled ? 'Hide Cover Visualizer' : 'Show Cover Visualizer', onClick: () => { appState.visualizerEnabled = !appState.visualizerEnabled; renderRightSidebar(); } }
    ]);
  };
  document.getElementById('btn-right-expand').onclick = () => {
    document.getElementById('fullscreen-overlay').classList.remove('hidden');
    renderFullscreenOverlay();
  };
  document.getElementById('btn-close-right').onclick = () => {
    appState.state.ui.rightPanelOpen = false;
    persistState();
    renderRightSidebar();
  };
  document.getElementById('btn-rpanel-np').onclick = () => switchRightTab('now-playing');
  document.getElementById('btn-rpanel-lyrics').onclick = () => switchRightTab('lyrics');
  document.getElementById('btn-rpanel-queue').onclick = () => switchRightTab('queue');
  document.getElementById('btn-rpanel-eq').onclick = () => switchRightTab('eq');

  // Bottom player controls
  document.getElementById('btn-play-pause').onclick = togglePlayPause;
  document.getElementById('btn-next').onclick = () => playNext(false);
  document.getElementById('btn-prev').onclick = playPrev;
  document.getElementById('btn-shuffle').onclick = toggleShuffle;
  document.getElementById('btn-repeat').onclick = cycleRepeat;
  document.getElementById('player-like-btn').onclick = () => toggleLike(appState.currentTrackId);
  document.getElementById('player-cover').onclick = () => {
    appState.state.ui.rightPanelOpen = true;
    appState.state.ui.rightPanelTab = 'now-playing';
    persistState();
    renderRightSidebar();
  };
  document.getElementById('btn-mute').onclick = () => {
    appState.state.playback.muted = !appState.state.playback.muted;
    audio.setMuted(appState.state.playback.muted);
    persistState();
    updateControlToggles();
  };

  setupSlider('seek-bar', (pct, commit) => {
    const dur = audio.duration || 0;
    document.getElementById('seek-fill').style.width = `${pct * 100}%`;
    if (commit && dur > 0) audio.seek(pct * dur);
  });

  setupSlider('volume-bar', (pct, commit) => {
    appState.state.playback.volume = pct;
    appState.state.playback.muted = pct === 0;
    audio.setMuted(pct === 0);
    audio.setVolume(pct);
    updateControlToggles();
    if (commit) persistState();
  });

  // Miniplayer & Fullscreen
  let miniOn = false;
  document.getElementById('btn-miniplayer').onclick = async () => {
    miniOn = await window.librefyAPI.setMiniplayer(!miniOn);
    document.getElementById('app-shell').classList.toggle('miniplayer', miniOn);
  };
  document.getElementById('btn-fullscreen-np').onclick = () => {
    document.getElementById('fullscreen-overlay').classList.remove('hidden');
    renderFullscreenOverlay();
  };
  document.getElementById('btn-fs-close').onclick = () => {
    document.getElementById('fullscreen-overlay').classList.add('hidden');
  };

  // Global click closes context menu, modal backdrop click closes modal
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#context-menu') && !e.target.closest('#btn-app-menu') && !e.target.closest('#btn-create-menu') && !e.target.closest('[data-more-tid]') && !e.target.closest('#btn-pl-more')) {
      closeContextMenu();
    }
  });
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA';
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (e.key === 'Escape') {
      document.getElementById('fullscreen-overlay').classList.add('hidden');
      closeModal();
      closeContextMenu();
      return;
    }
    if (isTyping) return;
    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'ArrowRight') {
      audio.seek(audio.currentTime + 5);
    } else if (e.key === 'ArrowLeft') {
      audio.seek(audio.currentTime - 5);
    } else if (e.key.toLowerCase() === 'm') {
      document.getElementById('btn-mute').click();
    }
  });

  // Default route: open Home
  navigate({ name: 'home' }, true);
  renderPlayerBar();
  renderRightSidebar();
  startVisualizerLoop();
}

function createPlaylistPrompt() {
  const num = appState.state.playlists.length + 1;
  const id = 'pl_' + Date.now();
  const pl = {
    id,
    name: `My Playlist #${num}`,
    description: '',
    trackIds: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  appState.state.playlists.push(pl);
  persistState();
  renderLeftSidebar();
  navigate({ name: 'playlist', id });
  openEditPlaylistModal(pl);
}

async function importM3UFlow() {
  const res = await window.librefyAPI.importPlaylistM3U();
  if (!res) return;
  const pathMap = new Map(appState.tracks.map(t => [t.filePath, t.id]));
  const ids = res.filePaths.map(p => pathMap.get(p)).filter(Boolean);
  const id = 'pl_' + Date.now();
  appState.state.playlists.push({
    id,
    name: res.name,
    description: 'Imported M3U8 playlist',
    trackIds: ids,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });
  persistState();
  renderLeftSidebar();
  navigate({ name: 'playlist', id });
  showToast(`Imported "${res.name}" (${ids.length} tracks)`);
}

init();

// ==================== WEEKLY LISTENING STATS ====================
function getMondayKey(ts) {
  const d = new Date(ts);
  const day = d.getDay(); // 0=Sun, 1=Mon...
  const diff = (day === 0 ? -6 : 1 - day);
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function parseMondayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function shiftWeekKey(key, deltaWeeks) {
  const d = parseMondayKey(key);
  d.setDate(d.getDate() + deltaWeeks * 7);
  return getMondayKey(d.getTime());
}

function formatWeekLabel(key, currentKey) {
  if (key === 'all') return 'All Time';
  const start = parseMondayKey(key);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const fmt = (dt) => dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const range = `${fmt(start)} – ${fmt(end)}`;
  if (key === currentKey) return `This week (${range})`;
  if (key === shiftWeekKey(currentKey, -1)) return `Last week (${range})`;
  return `${range}, ${start.getFullYear()}`;
}

function computeStatsForWindow(events, weekKey) {
  let startMs = 0;
  let endMs = Infinity;
  if (weekKey !== 'all') {
    const start = parseMondayKey(weekKey);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    startMs = start.getTime();
    endMs = end.getTime();
  }

  const daySeconds = [0, 0, 0, 0, 0, 0, 0]; // Mon..Sun
  const trackAgg = new Map();
  const artistAgg = new Map();
  const albumAgg = new Map();
  let totalSeconds = 0;
  let totalStreams = 0;

  for (const ev of events) {
    if (ev.ts < startMs || ev.ts >= endMs) continue;
    const t = appState.trackMap.get(ev.trackId);
    if (!t) continue;
    const sec = Math.max(ev.seconds || 0, 15); // count at least 15s for started plays
    totalSeconds += sec;
    totalStreams += 1;

    const d = new Date(ev.ts);
    const monIdx = (d.getDay() + 6) % 7; // 0=Mon .. 6=Sun
    daySeconds[monIdx] += sec;

    // Track
    if (!trackAgg.has(t.id)) trackAgg.set(t.id, { track: t, plays: 0, seconds: 0 });
    const ta = trackAgg.get(t.id);
    ta.plays += 1;
    ta.seconds += sec;

    // Artists
    for (const aName of (t.artists || [t.artist])) {
      if (!artistAgg.has(aName)) artistAgg.set(aName, { name: aName, plays: 0, seconds: 0 });
      const aa = artistAgg.get(aName);
      aa.plays += 1;
      aa.seconds += sec;
    }

    // Album
    const albKey = `${t.album}___${t.albumArtist || t.artist}`;
    if (!albumAgg.has(albKey)) albumAgg.set(albKey, { key: albKey, name: t.album, artist: t.artist, coverPath: t.coverPath, plays: 0, seconds: 0 });
    const al = albumAgg.get(albKey);
    al.plays += 1;
    al.seconds += sec;
  }

  const topTracks = [...trackAgg.values()].sort((a, b) => b.seconds - a.seconds || b.plays - a.plays);
  const topArtists = [...artistAgg.values()].sort((a, b) => b.seconds - a.seconds || b.plays - a.plays);
  const topAlbums = [...albumAgg.values()].sort((a, b) => b.seconds - a.seconds || b.plays - a.plays);

  return {
    totalMinutes: Math.round(totalSeconds / 60),
    totalSeconds,
    totalStreams,
    uniqueTracks: trackAgg.size,
    uniqueArtists: artistAgg.size,
    dayMinutes: daySeconds.map(s => Math.round(s / 60)),
    topTracks,
    topArtists,
    topAlbums
  };
}

function renderStatsView() {
  setHeaderGradient('rgb(18, 52, 122)');
  const container = document.getElementById('main-content');
  const events = appState.state.playEvents || [];
  const currentWeekKey = getMondayKey(Date.now());
  if (!appState.statsWeekKey) appState.statsWeekKey = currentWeekKey;

  // Build available weeks list (all weeks in events + last 8 weeks so user can browse history!)
  const weekSet = new Set([currentWeekKey]);
  for (let i = 1; i <= 8; i++) weekSet.add(shiftWeekKey(currentWeekKey, -i));
  for (const ev of events) weekSet.add(getMondayKey(ev.ts));
  const sortedWeeks = [...weekSet].sort((a, b) => b.localeCompare(a));

  const selectedKey = appState.statsWeekKey;
  const stats = computeStatsForWindow(events, selectedKey);
  const prevStats = selectedKey !== 'all' ? computeStatsForWindow(events, shiftWeekKey(selectedKey, -1)) : null;

  let deltaHtml = `<span class="stats-kpi-delta">Local listening capsule</span>`;
  if (prevStats && prevStats.totalMinutes > 0) {
    const diffPct = Math.round(((stats.totalMinutes - prevStats.totalMinutes) / prevStats.totalMinutes) * 100);
    deltaHtml = `<span class="stats-kpi-delta ${diffPct < 0 ? 'down' : ''}">${diffPct >= 0 ? '▲' : '▼'} ${Math.abs(diffPct)}% vs previous week</span>`;
  } else if (prevStats && stats.totalMinutes > 0) {
    deltaHtml = `<span class="stats-kpi-delta">▲ New activity this week</span>`;
  }

  const maxDayMin = Math.max(1, ...stats.dayMinutes);
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const todayIdx = (new Date().getDay() + 6) % 7;
  const peakDayIdx = stats.dayMinutes.indexOf(Math.max(...stats.dayMinutes));

  const selectedIdx = sortedWeeks.indexOf(selectedKey);
  const canGoNewer = selectedKey !== 'all' && selectedKey !== currentWeekKey;
  const canGoOlder = selectedKey !== 'all' && selectedIdx < sortedWeeks.length - 1;

  container.innerHTML = `
    <div class="stats-page">
      <div class="stats-topbar">
        <div>
          <h1 class="stats-heading">Listening stats</h1>
          <div class="stats-subtitle">${escHtml(formatWeekLabel(selectedKey, currentWeekKey))} • ${escHtml(appState.state.ui.profileName || 'User')}</div>
        </div>
        <div class="stats-week-nav">
          <button class="nav-circle-btn" id="stats-prev-week" title="Previous week" ${selectedKey === 'all' || !canGoOlder ? 'disabled' : ''}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>
          </button>
          <select class="stats-week-select" id="stats-week-select">
            ${sortedWeeks.map(wk => `<option value="${wk}" ${wk === selectedKey ? 'selected' : ''}>${escHtml(formatWeekLabel(wk, currentWeekKey))}</option>`).join('')}
            <option value="all" ${selectedKey === 'all' ? 'selected' : ''}>All Time</option>
          </select>
          <button class="nav-circle-btn" id="stats-next-week" title="Next week" ${!canGoNewer ? 'disabled' : ''}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        </div>
      </div>

      <div class="stats-kpi-grid">
        <div class="stats-kpi-card">
          <div class="stats-kpi-label">Time Listened</div>
          <div class="stats-kpi-value">${stats.totalMinutes.toLocaleString()} <span>min</span></div>
          ${deltaHtml}
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-label">Tracks Played</div>
          <div class="stats-kpi-value">${stats.totalStreams.toLocaleString()} <span>streams</span></div>
          <div class="stats-kpi-delta">${stats.uniqueTracks} unique songs</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-label">Artists Explored</div>
          <div class="stats-kpi-value">${stats.uniqueArtists} <span>artists</span></div>
          <div class="stats-kpi-delta">${stats.topArtists[0] ? `#1: ${escHtml(stats.topArtists[0].name)}` : 'Play music to track'}</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-label">Peak Listening Day</div>
          <div class="stats-kpi-value">${stats.totalMinutes > 0 ? dayNames[peakDayIdx] : '—'}</div>
          <div class="stats-kpi-delta">${stats.totalMinutes > 0 ? `${stats.dayMinutes[peakDayIdx]} min that day` : 'No plays in this period'}</div>
        </div>
      </div>

      <div class="stats-chart-card">
        <div class="stats-chart-head">
          <h3 style="font-size:17px;font-weight:700;">Daily activity</h3>
          <span style="font-size:12px;color:var(--text-subdued);">Minutes listened per day</span>
        </div>
        <div class="stats-bars-grid">
          ${dayNames.map((dn, idx) => {
            const mins = stats.dayMinutes[idx];
            const pct = stats.totalMinutes > 0 ? Math.max(4, Math.round((mins / maxDayMin) * 100)) : 3;
            const isPeak = stats.totalMinutes > 0 && idx === peakDayIdx;
            const isToday = selectedKey === currentWeekKey && idx === todayIdx;
            return `
              <div class="stats-bar-col ${isToday ? 'today' : ''}">
                <div class="stats-bar-min">${mins > 0 ? `${mins}m` : '0'}</div>
                <div class="stats-bar-track">
                  <div class="stats-bar-fill ${isPeak ? 'peak' : ''}" style="height:${pct}%;"></div>
                </div>
                <div class="stats-bar-day">${dn}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="stats-columns">
        <div class="stats-list-card">
          <div class="info-card-head">
            <h4>Top artists</h4>
            <span style="font-size:12px;color:var(--text-subdued);">${stats.topArtists.length} total</span>
          </div>
          ${stats.topArtists.length === 0 ? `<div style="color:var(--text-subdued);padding:20px 0;">No artist plays recorded in this period yet.</div>` : stats.topArtists.slice(0, 10).map((item, i) => {
            const aObj = appState.artistsMap.get(item.name);
            return `
              <div class="stats-rank-row ${i === 0 ? 'top1' : ''}" data-stats-artist="${escHtml(item.name)}">
                <div class="stats-rank-num">${i + 1}</div>
                <div class="stats-rank-art round">${aObj?.coverPath ? `<img src="${fileUrl(aObj.coverPath)}"/>` : renderCoverHtml([])}</div>
                <div class="stats-rank-meta">
                  <div class="stats-rank-title">${escHtml(item.name)}</div>
                  <div class="stats-rank-sub">${item.plays} plays</div>
                </div>
                <div class="stats-rank-right">${Math.max(1, Math.round(item.seconds / 60))} min</div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="stats-list-card">
          <div class="info-card-head">
            <h4>Top songs</h4>
            <span style="font-size:12px;color:var(--text-subdued);">${stats.topTracks.length} total</span>
          </div>
          ${stats.topTracks.length === 0 ? `<div style="color:var(--text-subdued);padding:20px 0;">No songs played in this period yet.</div>` : stats.topTracks.slice(0, 10).map((item, i) => `
            <div class="stats-rank-row ${i === 0 ? 'top1' : ''}" data-stats-track="${item.track.id}">
              <div class="stats-rank-num">${i + 1}</div>
              <div class="stats-rank-art">${item.track.coverPath ? `<img src="${fileUrl(item.track.coverPath)}"/>` : renderCoverHtml([])}</div>
              <div class="stats-rank-meta">
                <div class="stats-rank-title">${escHtml(item.track.title)}</div>
                <div class="stats-rank-sub">${escHtml(item.track.artists.join(', '))}</div>
              </div>
              <div class="stats-rank-right">${item.plays}× • ${Math.max(1, Math.round(item.seconds / 60))}m</div>
            </div>
          `).join('')}
        </div>
      </div>

      ${stats.topAlbums.length ? `
        <div class="stats-list-card" style="margin-top:20px;">
          <div class="info-card-head"><h4>Top albums</h4></div>
          <div class="cards-grid" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr));">
            ${stats.topAlbums.slice(0, 5).map(alb => `
              <div class="media-card" data-stats-album="${escHtml(alb.key)}">
                <div class="media-card-art">
                  ${alb.coverPath ? `<img src="${fileUrl(alb.coverPath)}"/>` : renderCoverHtml([])}
                </div>
                <div class="media-card-title">${escHtml(alb.name)}</div>
                <div class="media-card-sub">${alb.plays} plays • ${escHtml(alb.artist)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;

  document.getElementById('stats-week-select').onchange = (e) => {
    appState.statsWeekKey = e.target.value;
    renderStatsView();
  };
  document.getElementById('stats-prev-week').onclick = () => {
    if (canGoOlder) {
      appState.statsWeekKey = sortedWeeks[selectedIdx + 1];
      renderStatsView();
    }
  };
  document.getElementById('stats-next-week').onclick = () => {
    if (canGoNewer) {
      appState.statsWeekKey = sortedWeeks[Math.max(0, selectedIdx - 1)];
      renderStatsView();
    }
  };

  container.querySelectorAll('[data-stats-artist]').forEach(el => {
    el.onclick = () => navigate({ name: 'artist', artistName: el.dataset.statsArtist });
  });
  container.querySelectorAll('[data-stats-track]').forEach(el => {
    el.onclick = () => {
      const ids = stats.topTracks.map(x => x.track.id);
      playTrackFromContext(el.dataset.statsTrack, ids, { type: 'stats', id: selectedKey, name: 'Top Songs' });
    };
  });
  container.querySelectorAll('[data-stats-album]').forEach(el => {
    el.onclick = () => navigate({ name: 'album', albumKey: el.dataset.statsAlbum });
  });
}

// ==================== SETTINGS PAGE + DEBUG MODE ====================
function renderSettingsView() {
  setHeaderGradient('rgb(20, 44, 92)');
  const container = document.getElementById('main-content');
  const pb = appState.state.playback;
  const ui = appState.state.ui;
  const debugOn = Boolean(ui.debugMode);
  const allArtists = [...appState.artistsMap.keys()].sort((a, b) => a.localeCompare(b));

  container.innerHTML = `
    <div class="settings-page">
      <h1 class="settings-title">Settings</h1>

      <div class="settings-section">
        <h3>Profile & Activity</h3>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Display Name</div>
            <div class="settings-row-desc">Shown on playlists and your weekly Listening Stats</div>
          </div>
          <input class="modal-input" id="set-profile-name" value="${escHtml(ui.profileName || 'User')}" style="max-width:220px;" />
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Weekly Listening Stats</div>
            <div class="settings-row-desc">View minutes listened, top artists, top songs, and previous weeks</div>
          </div>
          <button class="pill-action-btn" id="set-open-stats">Open Listening Stats</button>
        </div>
      </div>

      <div class="settings-section">
        <h3>Local Music Library</h3>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Music Folders (${appState.state.folders.length})</div>
            <div class="settings-row-desc">${appState.tracks.length} tracks indexed locally</div>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="pill-action-btn" id="set-add-folder">+ Add Folder</button>
            <button class="pill-action-btn outline" id="set-force-rescan">Force Rescan</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
          ${appState.state.folders.map((f, i) => `
            <div style="display:flex;justify-content:space-between;align-items:center;background:#1b1b1b;padding:10px 14px;border-radius:6px;font-size:13px;">
              <span>${escHtml(f)}</span>
              ${appState.state.folders.length > 1 ? `<button class="section-link" data-set-rm-folder="${i}">Remove</button>` : ''}
            </div>
          `).join('')}
        </div>
      </div>

      <div class="settings-section">
        <h3>Playback & Audio</h3>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Crossfade songs</div>
            <div class="settings-row-desc">Smooth transition between tracks (${pb.crossfadeSeconds}s)</div>
          </div>
          <input type="range" min="0" max="12" step="1" value="${pb.crossfadeSeconds}" id="set-crossfade" style="width:180px;accent-color:var(--accent);" />
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Equalizer (${escHtml(pb.eqPreset)})</div>
            <div class="settings-row-desc">10-band graphic EQ + Bass Boost / Lo-Fi Warmth / Smooth Chill presets</div>
          </div>
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="pill-action-btn" id="set-open-eq">Open EQ Panel</button>
            <div class="toggle-switch ${pb.eqEnabled ? 'on' : ''}" id="set-eq-toggle"></div>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Slowed + Reverb DSP</div>
            <div class="settings-row-desc">0.85x speed with pitch drop & room reverb</div>
          </div>
          <div class="toggle-switch ${pb.reverbEnabled && pb.playbackRate < 0.95 ? 'on' : ''}" id="set-slowed-toggle"></div>
        </div>
      </div>

      <div class="settings-section">
        <h3>Developer & Customization</h3>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">Debug Mode (Artist Profiles & Track Editor)</div>
            <div class="settings-row-desc">Unlocks creating custom artist profiles, editing artist banners/avatars/bios, and editing track titles/covers without cluttering the normal UI.</div>
          </div>
          <div class="toggle-switch ${debugOn ? 'on' : ''}" id="set-debug-toggle"></div>
        </div>

        ${debugOn ? `
          <div class="debug-banner">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <div>
                <span class="debug-badge">DEBUG MODE ACTIVE</span>
                <span style="font-size:13px;color:#e5e5e5;margin-left:8px;">Artist & Track editing enabled</span>
              </div>
              <button class="btn-primary" id="dbg-create-artist" style="padding:7px 16px;font-size:13px;">+ Create Artist Profile</button>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <select class="modal-input" id="dbg-pick-artist" style="flex:1;min-width:220px;">
                ${allArtists.map(a => `<option value="${escHtml(a)}">${escHtml(a)}</option>`).join('')}
              </select>
              <button class="pill-action-btn" id="dbg-edit-artist-btn">Edit Selected Artist</button>
            </div>
            <div style="font-size:12px;color:var(--text-subdued);">
              Tip: On any Artist page you now have <strong>Edit Artist Profile</strong>, and in any track's <code>...</code> menu you have <strong>Edit Track Metadata (Debug)</strong>.
            </div>
          </div>
        ` : ''}
      </div>
    </div>
  `;

  document.getElementById('set-profile-name').addEventListener('change', (e) => {
    const val = e.target.value.trim();
    if (val) {
      ui.profileName = val;
      document.getElementById('avatar-initial').textContent = val[0].toUpperCase();
      persistState();
      showToast('Profile name updated');
    }
  });
  document.getElementById('set-open-stats').onclick = () => navigate({ name: 'stats' });
  document.getElementById('set-add-folder').onclick = addMusicFolderFlow;
  document.getElementById('set-force-rescan').onclick = async () => {
    showToast('Full rescan running...');
    const res = await window.librefyAPI.rescanLibrary(true);
    appState.rawTracks = res.tracks;
    appState.state = res.state;
    rebuildIndexes();
    renderLeftSidebar();
    renderSettingsView();
    showToast(`Rescan complete (${appState.tracks.length} tracks)`);
  };
  container.querySelectorAll('[data-set-rm-folder]').forEach(btn => {
    btn.onclick = () => {
      appState.state.folders.splice(Number(btn.dataset.setRmFolder), 1);
      persistState();
      renderSettingsView();
    };
  });
  document.getElementById('set-crossfade').addEventListener('input', (e) => {
    pb.crossfadeSeconds = Number(e.target.value);
    audio.crossfadeSeconds = pb.crossfadeSeconds;
    persistState();
    e.target.previousElementSibling.querySelector('.settings-row-desc').textContent = `Smooth transition between tracks (${pb.crossfadeSeconds}s)`;
  });
  document.getElementById('set-eq-toggle').onclick = () => {
    pb.eqEnabled = !pb.eqEnabled;
    audio.setEqEnabled(pb.eqEnabled);
    persistState();
    renderSettingsView();
    renderRightSidebar();
  };
  document.getElementById('set-open-eq').onclick = () => {
    ui.rightPanelOpen = true;
    ui.rightPanelTab = 'eq';
    persistState();
    renderRightSidebar();
  };
  document.getElementById('set-slowed-toggle').onclick = () => {
    const turnOn = !(pb.reverbEnabled && pb.playbackRate < 0.95);
    pb.playbackRate = turnOn ? 0.85 : 1.0;
    pb.reverbEnabled = turnOn;
    pb.reverbAmount = turnOn ? 0.38 : pb.reverbAmount;
    audio.setPlaybackRate(pb.playbackRate);
    audio.setReverb(pb.reverbEnabled, pb.reverbAmount);
    persistState();
    renderSettingsView();
    renderRightSidebar();
  };
  document.getElementById('set-debug-toggle').onclick = () => {
    ui.debugMode = !ui.debugMode;
    persistState();
    renderSettingsView();
    showToast(ui.debugMode ? 'Debug Mode enabled' : 'Debug Mode disabled');
  };

  document.getElementById('dbg-create-artist')?.addEventListener('click', () => openArtistDebugModal('', true));
  document.getElementById('dbg-edit-artist-btn')?.addEventListener('click', () => {
    const name = document.getElementById('dbg-pick-artist').value;
    if (name) openArtistDebugModal(name, false);
  });
}

// ==================== DEBUG ARTIST & TRACK EDITORS ====================
function openArtistDebugModal(initialName = '', isNew = false) {
  const existing = !isNew ? appState.artistsMap.get(initialName) : null;
  const prof = (!isNew && appState.state.artistProfiles?.[initialName]) || {};

  let avatarPath = prof.avatarImage || existing?.coverPath || '';
  let bannerPath = prof.bannerImage || existing?.bannerPath || '';
  let verified = prof.verified !== undefined ? prof.verified : true;
  const assignedSet = new Set(existing ? existing.tracks.map(t => t.id) : []);

  openModal(`
    <div class="modal-head">
      <h3>${isNew ? 'Create Artist Profile (Debug)' : `Edit Artist: ${escHtml(initialName)}`}</h3>
      <button class="lib-icon-btn" id="m-close">×</button>
    </div>
    <div style="overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:4px;">
      <div>
        <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">Artist Name</label>
        <input class="modal-input" id="dbg-a-name" value="${escHtml(initialName)}" placeholder="e.g. Artist Name" />
      </div>
      <div style="display:flex;gap:12px;align-items:center;">
        <div style="flex:1;">
          <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">Monthly Listeners Text (optional)</label>
          <input class="modal-input" id="dbg-a-listeners" value="${escHtml(prof.customListeners || '')}" placeholder="e.g. 68,420,000 monthly listeners" />
        </div>
        <div style="display:flex;flex-direction:column;align-items:center;gap:4px;">
          <label style="font-size:12px;color:var(--text-subdued);">Verified</label>
          <div class="toggle-switch ${verified ? 'on' : ''}" id="dbg-a-verified"></div>
        </div>
      </div>
      <div style="display:flex;gap:12px;">
        <div style="flex:1;">
          <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">Avatar Photo</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="pill-action-btn" id="dbg-pick-avatar" style="padding:6px 12px;font-size:12px;">Choose Image</button>
            <button class="section-link" id="dbg-clear-avatar" style="font-size:12px;">Reset</button>
          </div>
          <div id="dbg-avatar-prev" style="margin-top:6px;font-size:11px;color:var(--text-subdued);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(avatarPath || 'Auto from tracks')}</div>
        </div>
        <div style="flex:1;">
          <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">Banner Photo</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="pill-action-btn" id="dbg-pick-banner" style="padding:6px 12px;font-size:12px;">Choose Image</button>
            <button class="section-link" id="dbg-clear-banner" style="font-size:12px;">Reset</button>
          </div>
          <div id="dbg-banner-prev" style="margin-top:6px;font-size:11px;color:var(--text-subdued);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(bannerPath || 'Auto from avatar')}</div>
        </div>
      </div>
      <div>
        <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">About the artist (Bio)</label>
        <textarea class="modal-input" id="dbg-a-bio" rows="3" placeholder="Artist biography, discography notes...">${escHtml(prof.bio || '')}</textarea>
      </div>
      <div>
        <label style="font-size:12px;color:var(--text-subdued);display:block;margin-bottom:4px;">Assign / Manage Songs (${assignedSet.size} selected)</label>
        <input class="modal-input" id="dbg-a-track-search" placeholder="Filter songs to assign..." style="margin-bottom:6px;" />
        <div id="dbg-a-tracks-list" style="max-height:150px;overflow-y:auto;background:#181818;border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px;"></div>
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-subdued);">
        <input type="checkbox" id="dbg-a-follow" ${isNew || appState.state.followedArtists.includes(initialName) ? 'checked' : ''} /> Pin / Follow in Your Library
      </label>
      <div style="display:flex;gap:8px;">
        <button class="btn-secondary" id="m-cancel">Cancel</button>
        <button class="btn-primary" id="m-save">Save Profile</button>
      </div>
    </div>
  `, (card, close) => {
    card.querySelector('#m-close').onclick = close;
    card.querySelector('#m-cancel').onclick = close;

    card.querySelector('#dbg-a-verified').onclick = (e) => {
      verified = !verified;
      e.currentTarget.classList.toggle('on', verified);
    };
    card.querySelector('#dbg-pick-avatar').onclick = async () => {
      const p = await window.librefyAPI.pickImage();
      if (p) {
        avatarPath = p;
        card.querySelector('#dbg-avatar-prev').textContent = p;
      }
    };
    card.querySelector('#dbg-clear-avatar').onclick = () => {
      avatarPath = '';
      card.querySelector('#dbg-avatar-prev').textContent = 'Auto from tracks';
    };
    card.querySelector('#dbg-pick-banner').onclick = async () => {
      const p = await window.librefyAPI.pickImage();
      if (p) {
        bannerPath = p;
        card.querySelector('#dbg-banner-prev').textContent = p;
      }
    };
    card.querySelector('#dbg-clear-banner').onclick = () => {
      bannerPath = '';
      card.querySelector('#dbg-banner-prev').textContent = 'Auto from avatar';
    };

    const tracksListEl = card.querySelector('#dbg-a-tracks-list');
    const renderTrackChecklist = (q = '') => {
      const term = q.trim().toLowerCase();
      const list = appState.tracks.filter(t => !term || `${t.title} ${t.artists.join(' ')}`.toLowerCase().includes(term)).slice(0, 60);
      tracksListEl.innerHTML = list.map(t => `
        <label style="display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:4px;cursor:pointer;font-size:12px;">
          <input type="checkbox" data-assign-tid="${t.id}" ${assignedSet.has(t.id) ? 'checked' : ''} />
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(t.title)} — <span style="color:var(--text-subdued);">${escHtml(t.artist)}</span></span>
        </label>
      `).join('');
      tracksListEl.querySelectorAll('[data-assign-tid]').forEach(cb => {
        cb.onchange = () => {
          if (cb.checked) assignedSet.add(cb.dataset.assignTid);
          else assignedSet.delete(cb.dataset.assignTid);
        };
      });
    };
    renderTrackChecklist();
    card.querySelector('#dbg-a-track-search').addEventListener('input', (e) => renderTrackChecklist(e.target.value));

    card.querySelector('#m-save').onclick = () => {
      const finalName = card.querySelector('#dbg-a-name').value.trim();
      if (!finalName) return;

      if (!appState.state.artistProfiles) appState.state.artistProfiles = {};
      if (!appState.state.trackOverrides) appState.state.trackOverrides = {};

      // If renamed existing artist, clean old profile key
      if (!isNew && initialName && initialName !== finalName && appState.state.artistProfiles[initialName]) {
        delete appState.state.artistProfiles[initialName];
      }

      appState.state.artistProfiles[finalName] = {
        avatarImage: avatarPath || null,
        bannerImage: bannerPath || null,
        bio: card.querySelector('#dbg-a-bio').value.trim(),
        customListeners: card.querySelector('#dbg-a-listeners').value.trim(),
        verified
      };

      // Update track artist overrides for assigned / unassigned tracks
      for (const t of appState.tracks) {
        const wants = assignedSet.has(t.id);
        const hasNow = t.artists.includes(initialName || finalName);
        if (wants !== hasNow || (!isNew && initialName !== finalName && t.artists.includes(initialName))) {
          let nextArtists = [...t.artists];
          if (!isNew && initialName && initialName !== finalName) {
            nextArtists = nextArtists.map(a => a === initialName ? finalName : a);
          }
          if (wants && !nextArtists.includes(finalName)) nextArtists.unshift(finalName);
          if (!wants) nextArtists = nextArtists.filter(a => a !== finalName);
          if (nextArtists.length === 0) nextArtists = ['Unknown Artist'];

          appState.state.trackOverrides[t.id] = {
            ...(appState.state.trackOverrides[t.id] || {}),
            artists: nextArtists
          };
        }
      }

      const shouldFollow = card.querySelector('#dbg-a-follow').checked;
      if (shouldFollow && !appState.state.followedArtists.includes(finalName)) {
        appState.state.followedArtists.unshift(finalName);
      } else if (!shouldFollow) {
        appState.state.followedArtists = appState.state.followedArtists.filter(a => a !== finalName);
      }

      persistState();
      rebuildIndexes();
      renderLeftSidebar();
      close();
      navigate({ name: 'artist', artistName: finalName });
      showToast(`Saved artist profile: ${finalName}`);
    };
  });
}

function openTrackDebugModal(trackId) {
  const track = appState.trackMap.get(trackId);
  if (!track) return;
  let customCover = track.coverPath || '';
  let explicit = Boolean(track.explicit);

  openModal(`
    <div class="modal-head">
      <h3>Edit Track Metadata (Debug)</h3>
      <button class="lib-icon-btn" id="m-close">×</button>
    </div>
    <div style="display:flex;gap:14px;align-items:center;">
      <div class="hero-cover clickable" id="dbg-t-cover" style="width:100px;height:100px;">
        ${customCover ? `<img src="${fileUrl(customCover)}"/>` : renderCoverHtml([])}
      </div>
      <div style="flex:1;display:flex;flex-direction:column;gap:8px;">
        <input class="modal-input" id="dbg-t-title" value="${escHtml(track.title)}" placeholder="Track title" />
        <input class="modal-input" id="dbg-t-artists" value="${escHtml(track.artists.join(', '))}" placeholder="Artists (comma separated)" />
      </div>
    </div>
    <div style="display:flex;gap:10px;">
      <input class="modal-input" id="dbg-t-album" value="${escHtml(track.album)}" placeholder="Album" style="flex:2;" />
      <input class="modal-input" id="dbg-t-year" value="${escHtml(track.year || '')}" placeholder="Year" style="flex:1;" />
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;">
        <input type="checkbox" id="dbg-t-explicit" ${explicit ? 'checked' : ''} /> Explicit badge (E)
      </label>
      <button class="section-link" id="dbg-t-reset">Reset to original tags</button>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;">
      <button class="btn-secondary" id="m-cancel">Cancel</button>
      <button class="btn-primary" id="m-save">Save Track</button>
    </div>
  `, (card, close) => {
    card.querySelector('#m-close').onclick = close;
    card.querySelector('#m-cancel').onclick = close;
    card.querySelector('#dbg-t-cover').onclick = async () => {
      const p = await window.librefyAPI.pickImage();
      if (p) {
        customCover = p;
        card.querySelector('#dbg-t-cover').innerHTML = `<img src="${fileUrl(p)}"/>`;
      }
    };
    card.querySelector('#dbg-t-reset').onclick = () => {
      if (appState.state.trackOverrides) delete appState.state.trackOverrides[trackId];
      persistState();
      rebuildIndexes();
      close();
      renderLeftSidebar();
      renderMainView();
      renderPlayerBar();
      renderRightSidebar();
      showToast('Track reset to original file tags');
    };
    card.querySelector('#m-save').onclick = () => {
      if (!appState.state.trackOverrides) appState.state.trackOverrides = {};
      const title = card.querySelector('#dbg-t-title').value.trim() || track.title;
      const artists = card.querySelector('#dbg-t-artists').value.split(',').map(s => s.trim()).filter(Boolean);
      const album = card.querySelector('#dbg-t-album').value.trim() || track.album;
      const yearRaw = card.querySelector('#dbg-t-year').value.trim();
      const year = yearRaw ? Number(yearRaw) || yearRaw : null;

      appState.state.trackOverrides[trackId] = {
        title,
        artists: artists.length ? artists : [track.artist],
        album,
        year,
        coverPath: customCover || null,
        explicit: card.querySelector('#dbg-t-explicit').checked
      };
      persistState();
      rebuildIndexes();
      close();
      renderLeftSidebar();
      renderMainView();
      renderPlayerBar();
      renderRightSidebar();
      showToast('Track metadata updated');
    };
  });
}
