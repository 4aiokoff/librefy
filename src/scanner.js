const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDataDir } = require('./paths');

const AUDIO_EXTS = new Set([
  '.mp3', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.wav', '.wma', '.webm', '.aiff'
]);

const COVER_FILENAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'front.png', 'album.jpg', 'album.png'];

const DATA_DIR = getDataDir();
const COVERS_DIR = path.join(DATA_DIR, 'covers');
const LYRICS_DIR = path.join(DATA_DIR, 'lyrics');
const LIBRARY_CACHE = path.join(DATA_DIR, 'library.json');

function hashId(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 16);
}

function cleanArtistList(common, filenameTitle) {
  const set = new Set();
  const addStr = (s) => {
    if (!s) return;
    // Split on common separators like ", ", " & ", " feat. ", " ft. " only when safe
    const parts = String(s)
      .split(/\s*(?:,|;|\/|\bfeat\.?\b|\bft\.?\b)\s*/i)
      .map(x => x.trim())
      .filter(Boolean);
    for (const p of parts) {
      if (p.length > 0 && p.length < 80) set.add(p);
    }
  };

  if (Array.isArray(common.artists) && common.artists.length > 0) {
    for (const a of common.artists) addStr(a);
  }
  if (set.size === 0 && common.artist) {
    addStr(common.artist);
  }
  if (set.size === 0 && common.albumartist) {
    addStr(common.albumartist);
  }
  if (set.size === 0 && filenameTitle && filenameTitle.includes(' - ')) {
    addStr(filenameTitle.split(' - ')[0]);
  }
  if (set.size === 0) set.add('Unknown Artist');
  return Array.from(set);
}

function parseFilenameFallback(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  const idx = base.indexOf(' - ');
  if (idx > 0) {
    return {
      artist: base.slice(0, idx).trim(),
      title: base.slice(idx + 3).trim()
    };
  }
  return { artist: 'Unknown Artist', title: base };
}

function findFolderCover(dirPath) {
  try {
    const entries = fs.readdirSync(dirPath);
    const lowerMap = new Map(entries.map(e => [e.toLowerCase(), e]));
    for (const name of COVER_FILENAMES) {
      if (lowerMap.has(name)) {
        return path.join(dirPath, lowerMap.get(name));
      }
    }
  } catch {}
  return null;
}

function walkAudioFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkAudioFiles(full, rootDir, out);
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (AUDIO_EXTS.has(ext)) {
        const rel = path.relative(rootDir, dir);
        const topFolder = rel ? rel.split(path.sep)[0] : path.basename(rootDir);
        out.push({
          filePath: full,
          folderPath: dir,
          rootDir,
          playlistFolder: rel ? path.join(rootDir, topFolder) : null,
          playlistName: rel ? topFolder : null
        });
      }
    }
  }
  return out;
}

function extractLyrics(meta, filePath, trackId) {
  // 1. Check custom saved lyrics in Librefy lyrics dir
  const customLrc = path.join(LYRICS_DIR, `${trackId}.lrc`);
  if (fs.existsSync(customLrc)) {
    return { type: 'lrc', text: fs.readFileSync(customLrc, 'utf8') };
  }
  const customTxt = path.join(LYRICS_DIR, `${trackId}.txt`);
  if (fs.existsSync(customTxt)) {
    return { type: 'plain', text: fs.readFileSync(customTxt, 'utf8') };
  }

  // 2. Check sidecar .lrc or .txt next to audio file
  const baseNoExt = filePath.slice(0, filePath.length - path.extname(filePath).length);
  if (fs.existsSync(`${baseNoExt}.lrc`)) {
    return { type: 'lrc', text: fs.readFileSync(`${baseNoExt}.lrc`, 'utf8') };
  }
  if (fs.existsSync(`${baseNoExt}.txt`)) {
    return { type: 'plain', text: fs.readFileSync(`${baseNoExt}.txt`, 'utf8') };
  }

  // 3. Embedded lyrics in tags
  if (meta && meta.common && Array.isArray(meta.common.lyrics) && meta.common.lyrics.length > 0) {
    const first = meta.common.lyrics[0];
    const txt = typeof first === 'string' ? first : (first?.text || '');
    if (txt && txt.trim()) {
      const isLrc = /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(txt);
      return { type: isLrc ? 'lrc' : 'plain', text: txt };
    }
  }
  return null;
}

async function scanLibrary(folders, { force = false, onProgress = null } = {}) {
  fs.mkdirSync(COVERS_DIR, { recursive: true });
  fs.mkdirSync(LYRICS_DIR, { recursive: true });

  let existingByPath = new Map();
  if (!force && fs.existsSync(LIBRARY_CACHE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(LIBRARY_CACHE, 'utf8'));
      for (const t of (cached.tracks || [])) {
        existingByPath.set(t.filePath, t);
      }
    } catch {}
  }

  const { parseFile } = await import('music-metadata');
  const discovered = [];
  for (const folder of folders) {
    walkAudioFiles(folder, folder, discovered);
  }

  const tracks = [];
  const total = discovered.length;

  for (let i = 0; i < total; i++) {
    const item = discovered[i];
    let stat;
    try {
      stat = fs.statSync(item.filePath);
    } catch {
      continue;
    }

    const trackId = hashId(item.filePath);
    const cached = existingByPath.get(item.filePath);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      (!cached.coverPath || fs.existsSync(cached.coverPath))
    ) {
      // Refresh sidecar lyrics quickly
      cached.playlistFolder = item.playlistFolder;
      cached.playlistName = item.playlistName;
      tracks.push(cached);
      continue;
    }

    const fallback = parseFilenameFallback(item.filePath);
    let meta = null;
    try {
      meta = await parseFile(item.filePath, { duration: true });
    } catch (e) {
      // Fallback to filename metadata
    }

    const common = meta?.common || {};
    const format = meta?.format || {};

    let coverPath = null;
    if (common.picture && common.picture.length > 0) {
      const pic = common.picture[0];
      const picHash = crypto.createHash('sha1').update(pic.data).digest('hex').slice(0, 16);
      const ext = (pic.format && pic.format.includes('png')) ? '.png' : '.jpg';
      const outCover = path.join(COVERS_DIR, `${picHash}${ext}`);
      if (!fs.existsSync(outCover)) {
        fs.writeFileSync(outCover, pic.data);
      }
      coverPath = outCover;
    } else {
      coverPath = findFolderCover(item.folderPath);
    }

    const artists = cleanArtistList(common, path.basename(item.filePath, path.extname(item.filePath)));
    const title = (common.title && common.title.trim()) || fallback.title;
    const album = (common.album && common.album.trim()) || (item.playlistName || 'Local Singles');
    const explicit = /\bexplicit\b/i.test(String(common.comment || '')) || /\(feat\.|slowed|reverb/i.test(title) ? false : false;
    const lyricsObj = extractLyrics(meta, item.filePath, trackId);

    const track = {
      id: trackId,
      filePath: item.filePath,
      fileName: path.basename(item.filePath),
      title,
      artist: artists[0],
      artists,
      album,
      albumArtist: common.albumartist || artists[0],
      trackNo: common.track?.no || null,
      year: common.year || null,
      genre: Array.isArray(common.genre) && common.genre.length > 0 ? common.genre[0] : null,
      duration: Math.round(format.duration || 0),
      bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : null,
      sampleRate: format.sampleRate || null,
      codec: format.codec || path.extname(item.filePath).slice(1).toUpperCase(),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      addedAt: stat.birthtimeMs || stat.mtimeMs,
      coverPath,
      hasLyrics: Boolean(lyricsObj),
      playlistFolder: item.playlistFolder,
      playlistName: item.playlistName,
      explicit
    };

    tracks.push(track);

    if (onProgress && (i % 10 === 0 || i === total - 1)) {
      onProgress({ current: i + 1, total });
    }
  }

  tracks.sort((a, b) => a.title.localeCompare(b.title));

  fs.writeFileSync(LIBRARY_CACHE, JSON.stringify({ scannedAt: Date.now(), tracks }, null, 2), 'utf8');
  return tracks;
}

function getLyricsForTrack(track) {
  if (!track) return null;
  const customLrc = path.join(LYRICS_DIR, `${track.id}.lrc`);
  if (fs.existsSync(customLrc)) {
    return { type: 'lrc', text: fs.readFileSync(customLrc, 'utf8'), source: 'local' };
  }
  const customTxt = path.join(LYRICS_DIR, `${track.id}.txt`);
  if (fs.existsSync(customTxt)) {
    return { type: 'plain', text: fs.readFileSync(customTxt, 'utf8'), source: 'local' };
  }
  const baseNoExt = track.filePath.slice(0, track.filePath.length - path.extname(track.filePath).length);
  if (fs.existsSync(`${baseNoExt}.lrc`)) {
    return { type: 'lrc', text: fs.readFileSync(`${baseNoExt}.lrc`, 'utf8'), source: 'sidecar' };
  }
  if (fs.existsSync(`${baseNoExt}.txt`)) {
    return { type: 'plain', text: fs.readFileSync(`${baseNoExt}.txt`, 'utf8'), source: 'sidecar' };
  }
  return null;
}

function saveLyricsForTrack(trackId, text, isLrc = false) {
  fs.mkdirSync(LYRICS_DIR, { recursive: true });
  const lrcPath = path.join(LYRICS_DIR, `${trackId}.lrc`);
  const txtPath = path.join(LYRICS_DIR, `${trackId}.txt`);
  if (isLrc || /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(text)) {
    if (fs.existsSync(txtPath)) fs.unlinkSync(txtPath);
    fs.writeFileSync(lrcPath, text, 'utf8');
  } else {
    if (fs.existsSync(lrcPath)) fs.unlinkSync(lrcPath);
    fs.writeFileSync(txtPath, text, 'utf8');
  }
  return true;
}

module.exports = {
  scanLibrary,
  getLyricsForTrack,
  saveLyricsForTrack,
  COVERS_DIR,
  LYRICS_DIR
};
