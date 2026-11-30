# MyPlayer – Project Report

**Version:** 1.3.21  
**Description:** A black-and-white Liquid Glass desktop music and video player  
**Author:** MyPlayer  
**License:** UNLICENSED  

---

## 1. Overview

MyPlayer is an Electron-based desktop application that plays music and video libraries. It provides a translucent "liquid glass" UI with per‑album‑art edge coloring, a visualizer, and optional cinema‑mode video playback using the native **mpv** library via the `electron-mpv-video` addon.

The project is split into two "players":

- **MyMusic** – Music player with playlist, queue, folder‑watching, and an audio‑reactive visualizer.
- **MyCinema** – Video player using MPV inside a rounded‑corner glass window, with volume‑boost and tap‑to‑play controls.

All code lives in `src/`, the Electron main process in `src/utilities/`, and the renderer scripts in `src/MyMusic/` / `src/MyCinema/`.

---

## 2. Core Technologies

| Layer | Technology | Purpose |
|-------|------------|---------|
| **Runtime** | **Electron** `^45.1.0` | Chromium-based framework for desktop apps; provides `BrowserWindow`, IPC, native bindings. |
| | **Node.js** | Runtime for the main process (`main.cjs`), npm scripts, and native addons. |
| **UI** | **HTML5 / CSS** | Liquid‑glass styling, rounded corners, glass blur, animated edges. |
| | **Vanilla JavaScript** | All player logic – no frameworks (React/Vue/Angular). Keeps bundle size small. |
| **Video** | **electron-mpv-video** `^0.1.1` | Bundled native libmpv addon; embeds MPV video window in `BrowserWindow`. |
| | **MPV** (binary, runtime) | Open‑source media player backend; handles decoding, rendering, audio‑device management. |
| **Audio** | **HTMLAudioElement** (`<audio>`) | Music playback in MyMusic; simple seek/play/pause with `volume` control. |
| | **Web Audio API** (`AudioContext`, `AnalyserNode`, `GainNode`) | Visualizer + per‑track volume boost (0–200%). Runs entirely in the renderer process. |
| **Metadata** | **music-metadata** `^11.9.0` | Parse ID3/FLAC/MP3 tags (title, artist, album, album art, year, lyrics, genre, composer). |
| **Folder watching** | **fs.watch** (Node) + **IPC** | Reactive music‑folder change detection; sends `music-folder-changed` event to renderer. |
| **Settings persistence** | **localStorage** + **userData JSON files** (`mycinema-settings.json`, `mymusic-settings.json`) | UI preferences (volume boost, colorful notes, mini‑edge color, folder paths, resume positions). |
| **Crash reporting** | **electron‑crashpad‑handler** (built‑in) + custom `crashReporter.start()` | Collects minidumps locally; never uploads. |
| **Packaging** | **electron-builder** `^26.2.0` | Creates Windows NSIS installers (`win` target). |
| **Icons** | **ICO files** (`assets/mymusicplayer.ico`, `assets/mycinema.ico`, `assets/myplayer.ico`) | App and taskbar icons. |
| **Build tools** | **npm scripts** (`start`, `start:music`, `start:cinema`, `build:mpv`, `dist`) | Development server, MPV native build, and distribution pipeline. |
| **Dependencies** | **devDeps:** electron, electron-builder | Production build chain. |
| | **runtimeDeps:** music-metadata, electron-mpv-video | Core player functionality. |
| | **overrides:** node-gyp `^12.2.0` | Guarantees a compatible native‑build toolchain. |

---

## 3. Architecture

```
┌─────────────────────┐
│   Electron Main     │  (src/utilities/main.cjs)
│  – app lifecycle    │
│  – IPC handlers     │
│  – crashReporter    │
│  – settings load/save│
└─────────┬───────────┘
          │
   (contextBridge / preload.cjs)
          │
┌─────────▼───────────┐
│   Renderer Process  │  (music.html / music.js / cinema.html / cinema.js)
│  – BrowserWindow    │
│  – HTML/CSS/JS UI   │
│  – <audio> element  │
│  – Web Audio API    │
│  – MPV video elem.  │
└─────────┬───────────┘
          │
   (IPC renderer→main)
```

- The **main process** owns: app startup, folder scanning, metadata parsing, settings files, crash reporting, and the native `mpv-addon` creation (`createMpvMain()`).
- The **renderer** owns: UI rendering, event handling, the visualizer loop, and all player controls (play/pause, seek, volume, mute, mini‑mode toggle).
- Both sides communicate via **IPC** (`ipcMain / ipcRenderer`) using `invoke` (promises) and `send` (events).
- The `preload.cjs` bridge exposes a small, typed API to the renderer (`player.*`, `window.player.*`).

---

## 4. Project Structure (key folders)

```
src/
├─ utilities/
│  ├─ main.cjs            # Electron main process – 603 lines
│  ├─ preload.cjs         # contextBridge + IPC exposure – 54 lines
│  ├─ styles.css          # Shared CSS variables & theming – 516 lines
│  └─ mode.js             # Mini‑mode / full‑mode switching – 1 line
├─ MyMusic/
│  ├─ music.html          # Music UI – 127 lines
│  └─ music.js            # Music logic – 2062 lines
│     ├─ visualizer (AudioContext + Analyser)
│     ├─ folder scanning / watch
│     ├─ metadata via music-metadata
│     ├─ volume‑boost (0–200%)
│     └─ mini‑mode / resume
├─ MyCinema/
│  ├─ cinema.html         # Cinema UI – 67 lines
│  ├─ cinema.js           # Cinema controls – 350 lines
│  └─ CinemaPlayer/
│     ├─ CinemaPlayer.js  # MPV video player – 529 lines
│     ├─ CinemaPlayer.html# Video UI – 61 lines
│     └─ CinemaPlayer.css # Video styling – 136 lines
└─ utilities/
   └─ RecomendationAlgorithm.js  # Simple recommendation engine – 744 lines
```

---

## 5. Non‑functional notes

- **No build framework** (Webpack/Vite/Parcel) – the app bundles everything inline via Electron’s `asar` (implicit) and the `package.json` `"files"` field. Source files are shipped as‑is.
- **`--no-sandbox`** is set on the renderer (see `main.cjs:175`) because the app needs full Node access for metadata and folder watching.
- **`nodeIntegration: false`**, **`contextIsolation: true`** – the `preload.cjs` bridge is the *only* bridge between renderer and Node world.
- **Transparent glass window** is achieved with `backgroundColor: '#00000000'`, `frame: false`, and CSS `backdrop-filter: blur(...)`‑style rules (not used directly but the effect is mimicked by the CSS gradients).
- **Volume boost** in Cinema mode uses MPV's native volume property; MyMusic implements its own 0–200% gain node because the HTML `<audio>` element caps at 1.0.
- **Java 24** is installed on the dev machine, but the project remains Electron‑JS; Java would require a separate sidecar or a full rewrite (see the separate migration consideration).

---

## 6. Quick‑start

```bash
# install
npm install

# develop (music mode)
npm run start           # => electron . --player=music

# develop (cinema mode)
npm run start:cinema    # => electron . --player=cinema

# build Windows NSIS installer
npm run dist
```

---

*Report generated on 2026‑11‑23 for the MyPlayer codebase.*