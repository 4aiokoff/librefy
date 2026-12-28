<p align="center">
  <img src="src/icon.svg" alt="Librefy Logo" width="96" height="96" />
</p>

<h1 align="center">Librefy</h1>

<p align="center">
  <strong>Fast, ad-free, 100% local desktop music player with a dark vibrant-blue UI, weekly listening stats, 10-band EQ, Slowed + Reverb DSP, synced lyrics, and a hidden Debug Studio.</strong>
</p>

<p align="center">
  <a href="https://github.com/4aiokoff/librefy/releases"><img src="https://img.shields.io/github/v/release/4aiokoff/librefy?color=1d75ff&label=Download" alt="Release"></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-1d75ff" alt="Platforms">
  <img src="https://img.shields.io/badge/license-MIT-1d75ff" alt="License">
</p>

---

## Download (No Setup Required)

Grab the latest pre-built binaries from [**Releases**](https://github.com/4aiokoff/librefy/releases):

- **Windows (Portable)**: `Librefy 1.0.0.exe` — run immediately without installation
- **Windows (Installer)**: `Librefy Setup 1.0.0.exe` — installs with Start Menu shortcut
- **Linux**: `Librefy-1.0.0.AppImage` — `chmod +x` and run

---

## Features

### Clean 3-Panel Desktop UI (`#1d75ff` Electric Blue Accent)
- **Zero Ads, 100% Local**: Plays `.mp3`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`, `.wav`, `.wma`, `.webm`, and `.aiff` directly from your folders.
- **Collapsible Library Sidebar**: Pinned items, `Liked Songs`, folder-synced playlists, custom playlists with 2×2 collage covers, followed artists, album filter, search, and sorting.
- **Dynamic Views**:
  - **Home**: Quick-access grid, your playlists, recently played, top artists, albums, and **Auto-Generated Smart Mixes** (`On Repeat Mix`, `Late Night & Slowed Mix`, `Daily Mix 1`, `Recently Added Mix`).
  - **Playlists**: Dynamic dominant-color header gradient extracted from artwork, drag-and-drop track reordering, custom covers, inline search & sorting, **Mix Mode** (shuffle + crossfade), and `.m3u8` export/import.
  - **Artist & Album Pages**: Blurred hero banner, verified badge, local play counts, `Follow` / `Following` toggle, `Popular` tracklist, and `Discography in Library`.
  - **Clean Right Panel**: Track artwork (with optional hover `Visualizer`), `About the artist`, `Credits` (with artist Follow buttons), `Next in queue`, plus switchable **Queue**, **Lyrics**, and **EQ & FX** views.
  - **Instant Search (`Ctrl + K`)**: Searches across tracks, artists, albums, and playlists with a `Top result` card.

### Weekly Listening Stats
- Browse **This week**, **Last week**, any **previous week**, or **All Time** (`<` / `>` navigation + week dropdown).
- **Minutes Listened** (with `%` delta vs previous week), **Tracks Played**, **Artists Explored**, and **Peak Listening Day**.
- **Mon–Sun Daily Activity Bar Chart** + ranked **Top Artists**, **Top Songs**, and **Top Albums** for the selected period.

### Real-Time Web Audio Engine
- **10-Band Graphic Equalizer** (`60Hz – 16kHz`) with presets: `Flat`, `Bass Boost`, `Hip-Hop / Boom-Bap`, `Lo-Fi Warmth`, `Smooth Chill`, `Vocal Clarity`, `Electronic`, and `Custom`.
- **Slowed + Reverb & Speed DSP**: Adjust playback speed (`0.65x – 1.35x`) with natural pitch drop and convolution room reverb.
- **Crossfade (`0 – 12s`)**: Smooth dual-deck transitions between tracks.
- **Miniplayer & Fullscreen Cinema Mode**: Floating compact player or full-screen blurred artwork with live spectrum visualizer.
- **Linux/OS Media Keys**: Integrated `MediaSession` metadata and hardware media key support.

### Synced Lyrics (`.lrc` & Embedded)
- Reads embedded lyrics and sidecar `.lrc` / `.txt` files.
- Highlights and auto-scrolls the current line (click any line to seek) + built-in **Edit / Paste Lyrics** editor saved locally.

### Settings & Hidden Debug Studio
- Full **Settings** page (profile name, local music folders, `Force Rescan`, audio/EQ/crossfade controls).
- **Debug Mode** (OFF by default to keep the UI clean):
  - **Create custom artist profiles** or edit existing ones (custom avatar, banner photo, monthly listeners text, bio, verified badge, and track assignments).
  - **Edit track metadata** non-destructively (title, artists, album, year, custom cover art, `E` Explicit badge) stored in `state.json` without touching your audio files.

---

## Run or Build from Source

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)

```bash
git clone https://github.com/4aiokoff/librefy.git
cd librefy
npm install
npm start
```

### Build Executables
```bash
# Windows (.exe portable + NSIS installer in dist/)
npm run build:win

# Linux (.AppImage in dist/)
npm run build:linux

# macOS (.dmg in dist/)
npm run build:mac
```

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` | Play / Pause |
| `Ctrl + K` | Focus global search |
| `←` / `→` | Seek -5s / +5s |
| `M` | Mute / Unmute |
| `Esc` | Close fullscreen / modal / context menu |

---

## Privacy & Data

All library indexes, extracted cover cache, lyrics, listening history, and settings are stored locally on your machine (`./data` in portable/dev mode, or your OS application data directory when installed). No telemetry, no tracking, no ads.

---

<p align="center">
  Built by <a href="https://github.com/4aiokoff">4aiokoff</a> • <a href="LICENSE">MIT License</a>
</p>
