# MyPlayer

MyPlayer is a black-and-white, liquid-glass desktop suite for Windows with three separate apps: **MyMusic**, **MyCinema** and **MyPhotos**. One installer creates a Start menu shortcut for each app, and every shortcut opens straight into its app.

Everything runs on the device. There is no account, no cloud library, no telemetry and no network requirement after installation. Libraries stay in the folders you choose, playlists and favourites are stored locally, and edited photos are written as new files next to the originals.

## The three apps

### MyMusic

A library player that scans one music folder recursively and keeps up with changes while it runs.

- Reads title, artist, album, composer, genre, year, lyrics and embedded artwork with `music-metadata`, and falls back to `cover.jpg`, `folder.jpg`, `album.jpg` or `front.jpg` when a track has no embedded art.
- Home view with All Songs, Favourites, playlists and a **Recommendations** shelf. Each playlist has a name and a cover taken from its first track.
- Search by song, artist, album, composer, genre, year or lyrics. Supports field filters (`artist:`, `album:`, `track:`, `genre:`, `year:`, `composer:`, `lyrics:`), quoted phrases, exclusions with `-`, and fuzzy matching for small typos.
- Queue with play-next, reorder, remove and swipe gestures; Shuffle and Repeat All/One are stored between sessions.
- Compact **mini player** (always on top) with a slide-out Up Next queue, volume and playback options. Toggle it with `F` or `I`.
- Canvas visualiser behind the seek bar in the player, driven by the Web Audio API.
- Remembers the last track and position, plus whether playback came from the whole library, a playlist or Recommendations, so reopening resumes that context.
- Local recommendation engine (`recommendation.js`) built from plays, completion, skips, favourites and playlists combined with a TF-IDF content model and a transition graph. It also diversifies results so one artist or album cannot take over the list. Nothing leaves the machine.
- The settings panel chooses the music folder, refreshes the library and opens the Windows default-apps page.

**Audio formats:** MP3, M4A/AAC, WAV, FLAC, OGG, Opus, WMA, AIFF/AIF.

### MyCinema

A video library and player built on libmpv with FFmpeg.

- The home library opens in a normal window; use the fullscreen button (or `F11`) to fill the desktop work area without hiding the Windows taskbar, and `Esc` to return to the window.
- Add one or more video folders; each is scanned recursively and the library can be refreshed or searched from the header.
- Thumbnail posters are generated from frames in the files themselves, lazily and two at a time, with a small in-memory cache.
- Videos open in a separate frameless 16:9 player window with play/pause, seek, ±10 second buttons, volume, fullscreen and a continue-watching prompt.
- Audio and subtitle track menus, including turning either off, plus saved subtitle position (top/bottom) and size.
- Optional volume boost up to 200%, guarded by a warning, chosen in the player's own settings panel, and an optional tap-to-pause mode on the video surface.
- Resume positions are stored per file and skipped when a video is within the first or last ten seconds.
- Keyboard: `Space` play/pause, `←`/`→` ±10s, `Ctrl+←/→` ±30s, `Alt+←/→` ±60s, `↑`/`↓` volume, `M` mute, `V` subtitle track, `B` audio track, `F` fullscreen, `Esc` leave fullscreen, `0`–`9` jump to 0–90%.

**Video formats:** libmpv handles a very broad set, including MP4/MOV, MKV/WebM, AVI, MPEG/MPG, FLV, WMV/ASF, TS/M2TS, VOB, 3GP, OGV and MXF. The exact codecs inside a container still depend on the bundled FFmpeg build; damaged, encrypted or unusual proprietary files may not decode. No player can guarantee every file.

### MyPhotos

A folder-based photo library with a separate viewer and a full adjustment editor.

**Library**

- The library opens in a normal window; use the fullscreen button (or `F11`) to fill the desktop work area without hiding the Windows taskbar, and `Esc` to return to the window.
- Add any number of folders, or an Apple Photos `.photoslibrary`; for a library it reads the `originals` folder. Scans are recursive and skip dot-folders, `node_modules`, `$RECYCLE.BIN` and `System Volume Information`.
- Watches added folders, so new or removed photos appear without a manual refresh.
- Direct display for JPEG, PNG, GIF, WebP, AVIF, BMP, ICO and SVG. Apple HEIC/HEIF is decoded with libheif, TIFF and RAW files are rendered with `sharp`, and camera RAW uses the embedded preview so colours match the camera. Rendered copies go through an on-device cache capped at two concurrent renders, 1,200 files and 45 days.
- Search by name, folder/path, format/extension or date/year, with field filters, quoted phrases and `-` exclusions. Sort by newest, oldest or name, and filter with folder chips.
- Favourites, multi-select, **Add to favourites**, **Move to folder** (with Ignore existing / Replace / Keep both conflict choices and progress reporting) and delete to the Windows Recycle Bin.
- Slideshow directly from the library, with a 3, 5, 8 or 12 second interval.

**Viewer**

- Previous/next through the library, zoom and pan, fit, rotate, fullscreen (fills the work area, keeping the taskbar usable), image information (EXIF, dates, size, format, GPS where present), copy details or reveal the file in Explorer.
- Favourite and Recycle Bin actions, plus slideshow.
- Keyboard: arrows/Page Up/Page Down navigate, `Space` slideshow, `I` info, `E` editor, `R` rotate (Shift for anticlockwise), `F` fullscreen, `H` favourite, `Delete` Recycle Bin, `+`/`-` zoom, `0` fit.

**Editor**

A Lightroom-style, non-destructive editor that exports a new copy:

- **Presets:** Original, Vivid, Warm, Cool, Mono, Fade, Noir, Pop.
- **Light:** exposure, brightness, contrast, highlights, shadows, whites, blacks, temperature, tint, vibrance, saturation and hue shift.
- **Color:** HSL, Point Color and Color Range mixer modes across eight colour channels.
- **Grading:** shadows, midtones, highlights and global wheels with blending and balance.
- **Curve:** RGB plus per-channel tone curves.
- **Detail:** sharpening, radius, masking and denoise.
- **Effects:** blur, grain and vignette.
- **Optics / Geometry:** distortion correction, crop with free, 1:1, 4:3, 3:2, 16:9 or original aspect, and straighten.
- **Masking** controls, compare with the original, reset, and **Save copy** as JPEG or PNG. Files are written next to the source as `<name>-edited.jpg`/`.png`, never over the original.

Rotation in the viewer is view-only; the editor applies rotation to the exported copy.

## Install

1. Download `MyPlayer-Setup-<version>.exe` from [Releases](https://github.com/Master-112005/MyPlayer/releases/latest).
2. Run it. The installer is per-user, needs no administrator rights and lets you choose the install folder.
3. Launch MyMusic, MyCinema or MyPhotos from the Start menu. The installer registers each app's file types and capabilities; use each app's settings to open the Windows default-apps page and make it the default.
4. Uninstalling removes the apps, their shortcuts and their local settings. Your music, videos and photos are never touched.

The installer is not code-signed, so Windows SmartScreen may show a "Windows protected your PC" prompt on first run.

## Run from source

Requirements:

- Windows 10 or 11, x64
- Node.js 22 or newer
- Visual Studio Build Tools with the **Desktop development with C++** workload, plus Python 3 for `node-gyp`
- The Windows x64 libmpv development files in `%USERPROFILE%\libmpv`:
  - headers in `include\mpv`
  - `libmpv-2.dll` in `bin`
  - an MSVC import library at `lib\mpv.lib`

Steps:

1. Install dependencies:
   ```powershell
   npm install
   ```
2. If `libmpv.dll.a` is all you have, generate `mpv.lib` from an x64 Visual Studio developer prompt:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\node_modules\electron-mpv-video\scripts\create-libmpv-import-lib.ps1
   ```
3. Build the native player addon:
   ```powershell
   npm run build:mpv
   ```
   `npm run start:cinema` also builds it automatically when the addon is missing.
4. Start an app:
   ```powershell
   npm start              # MyMusic
   npm run start:cinema   # MyCinema
   npm run start:photos   # MyPhotos
   ```

`MyPlayer.exe --player=music|cinema|photos` opens a specific app. Passing a file path instead (for example a double-clicked `.mkv`) opens the matching app, or the player/viewer directly for video and photos.

## Build the Windows installer

```powershell
npm run dist
```

`predist` builds the native MPV addon first, then electron-builder writes the NSIS installer to:

```
dist\MyPlayer-Setup-<version>.exe
```

The build is unsigned. Signing can be enabled by configuring electron-builder's Windows signing options.

## How it fits together

MyPlayer is one Electron application with three renderer entry points:

- `src/utilities/main.cjs` — the main process: app lifecycle, frameless windows, file-association startup, IPC, folder scanning and watching, photo decoding and cache, cinema settings and resume positions, in-app update checks, mini-player window mode and a local stability log.
- `src/utilities/preload.cjs` — a context-isolated `window.player` API exposed through `contextBridge`. Renderers never get Node.js access directly.
- `src/utilities/mode.js`, `scroll-fade.js`, `styles.css` — shared mode flag, scroll behaviour and the 140 KB liquid-glass design system.

Each app is a plain HTML/CSS/JS renderer:

- `src/MyMusic/` — `music.html`, `music.js` (library, playback, queue, playlists, mini player, search) and `recommendation.js` (on-device recommender).
- `src/MyCinema/` — `cinema.html`, `cinema.js` (folders, library, posters) and `CinemaPlayer/` (the separate player window, controls and track menus).
- `src/MyPhotos/` — `photos.html`, `photos.js` (library, search, selection, moves) and `PhotoViewer/` (`PhotoViewer.html`, `PhotoViewer.js`, `PhotoViewer.css` for info/zoom/slideshow, plus `photoedit.js` for the adjustment engine and export pipeline).

Supporting folders:

- `scripts/patch-mpv-tracks.cjs` — postinstall patch that repairs the vendored `electron-mpv-video` addon (relative seeking, audio track cycling, subtitle position/scale and pan-scan). It is idempotent.
- `scripts/ensure-mpv.cjs` — builds the addon before `start:cinema` when it is missing.
- `scripts/register-default-apps.nsh` — NSIS include that registers file associations, capabilities and the three Start menu shortcuts.
- `scripts/check-version.cjs` — keeps `package.json` and `package-lock.json` on one version; used by CI.
- `vendor/electron-mpv-video-0.1.1.tgz` — the known-good, already-patched copy of the native player package. It is installed from this tarball because the npm releases are inconsistent: `0.1.1` references native methods it never defines, and `0.1.0` lacks the methods the app needs.
- `assets/` — the four app icons and installer artwork.

## Data and privacy

Everything lives under `%APPDATA%\MyPlayer`:

- Playlists, favourites, playback state, volume, sort order, folder choices and UI settings in Electron's local storage.
- `mycinema-settings.json` — volume boost and tap-to-pause.
- `mycinema-resume.json` — per-video resume positions.
- `photo-cache\` — decoded HEIC/RAW/TIFF renditions, pruned automatically.
- `stability.log` — renderer and process crash notes, capped at 2 MB.
- Crashpad dumps, kept locally and never uploaded (`uploadToServer: false`).

The updater caches downloaded installers in `%LOCALAPPDATA%\myplayer-updater`.

Recommendations and search run locally. The apps do not call home, require an account or send analytics.

## Releases

`.github/workflows/release.yml` runs on every push and pull request:

1. **Verify** installs dependencies without native builds, applies the MPV patch, checks the JavaScript syntax, confirms the required files exist and verifies that `package.json` and `package-lock.json` share one version.
2. On `main`, **Build and release** reads the version and checks for an existing `v<version>` release. If it exists, nothing is published. Otherwise it downloads libmpv, generates the MSVC import library, builds the native addon and the NSIS installer, and publishes a GitHub release with `MyPlayer-Setup-<version>.exe` and `SHA256SUMS.txt`.

To publish a new release, bump the version and push to `main`:

```powershell
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "Release 1.4.5"
git push
```

The workflow does nothing when the version has not changed, so ordinary commits can be pushed safely.

### In-app updates

Installed builds use `electron-updater` to look for a newer GitHub release a few seconds after startup. When one exists, a small in-app window asks whether to download; when the download finishes it asks whether to restart and install. Choosing **Later** installs the update the next time the app quits, and your library, playlists and settings are kept. Running from source (`npm start`) never checks, because only a packaged install can replace itself.

Every app also has **Settings → About**, which shows the installed version and platform and has a **Check for updates** button. A progress bar there shows the search, then the download percentage, and turns into **Restart & install** when the update is ready.

The workflow publishes `latest.yml` and the installer's `.blockmap` next to the installer. `latest.yml` tells the app which version is current, and the blockmap lets it download only the changed parts instead of the full ~160 MB each time.

Updates use the same unsigned installer, so Windows SmartScreen may still warn during the install step until the build is code-signed.

## Troubleshooting

- **"Video engine unavailable"** — the native addon or libmpv is missing. Run `npm run build:mpv`, or reinstall the app and make sure `%USERPROFILE%\libmpv` is complete when building from source.
- **A video will not play** — libmpv supports many containers and codecs, but not every damaged, encrypted or proprietary file. Try remuxing or re-encoding the file.
- **HEIC, TIFF or RAW opens slowly the first time** — the first view decodes and caches a JPEG rendition. Later views reuse the cache.
- **RAW colours look like the camera preview rather than a full RAW development** — MyPlayer uses the embedded camera preview by design.
- **Volume above 100% distorts** — the boost is optional and capped at 200%; keep it off for laptop speakers.
- **Windows warns about the installer** — the build is unsigned, so SmartScreen reputation has to build up over time.

## Third-party notices

The bundled MPV/FFmpeg build has separate licensing terms, as do the other dependencies. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
