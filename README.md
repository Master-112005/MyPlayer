# MyPlayer

MyPlayer installs three separate apps: **MyMusic**, **MyCinema** and **MyPhotos**. The installer creates separate Start menu and desktop shortcuts, and each shortcut opens directly into its app. MyMusic plays and organises a music library, MyCinema scans video folders and plays them with libmpv, and MyPhotos turns photo folders into a searchable gallery with a separate viewer for image information, editing and slideshows.

MyCinemaPlayer uses libmpv with FFmpeg for broad video and audio codec support, including common MP4/MOV, MKV/WebM, AVI, MPEG, FLV and Ogg containers. Container support is not a promise that every codec or every damaged, encrypted, or proprietary file will decode. There is no player that can guarantee support for every file called one of “2,000 formats.”

MyPhotos displays normal web image formats directly and renders Apple HEIC/HEIF, TIFF, DNG/Apple ProRAW and camera RAW files through an on-device decode cache. RAW files use the camera's embedded preview so colours match the camera; HEIC is decoded with libheif. An Apple Photos `.photoslibrary` can be added as a folder and its `originals` images are shown.

## Run from source

1. Install Node.js 22 or newer and Visual Studio Build Tools with the C++ workload.
2. Install dependencies with `npm install`.
3. Install the Windows x64 libmpv development files from the [MPV Windows builds](https://mpv.io/installation/) page under `%USERPROFILE%\libmpv`, with headers in `include\mpv`, the DLL in `bin`, and an MSVC import library at `lib\mpv.lib`.
4. From an x64 Visual Studio developer command prompt, create the import library with `powershell -ExecutionPolicy Bypass -File .\node_modules\electron-mpv-video\scripts\create-libmpv-import-lib.ps1`, then run `npm run build:mpv`. If the addon is missing, `npm run start:cinema` builds it automatically before launching.
5. Run `npm start` for MyMusic, `npm run start:cinema` for MyCinema, or `npm run start:photos` for MyPhotos.

## Build the Windows installer

Run `npm run dist`. The command builds the native MPV addon first, then writes the single installer under `dist/` for all three apps.

The bundled MPV/FFmpeg build has separate third-party licensing terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Releases

`.github/workflows/release.yml` runs on every push and pull request:

1. **Verify** installs dependencies, applies the dependency patch, checks the JavaScript syntax, confirms the required files exist, and ensures `package.json` and `package-lock.json` share one version.
2. On `main`, **Build and release** compares that version with the existing `v<version>` release. If it already exists, nothing is published. Otherwise the workflow downloads libmpv, builds the native player addon and the NSIS installer, and publishes a GitHub release with `MyPlayer-Setup-<version>.exe` and a SHA-256 checksum.

To publish a new release, bump the version and push to `main`:

```powershell
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "Release 1.4.4"
git push
```

`electron-mpv-video` is installed from `vendor/electron-mpv-video-0.1.1.tgz`. The two releases published to npm are inconsistent with each other, so this known-good patched build keeps clean installs and CI reproducible. Keep the patch in `scripts/patch-mpv-tracks.cjs` when changing that dependency.

## Source layout

- `src/MyMusic/` contains `music.html` and `music.js` for the MyMusic home page and library/player logic.
- `src/MyCinema/` contains `cinema.html` and the MyCinema library; `src/MyCinema/CinemaPlayer/` contains the separate `CinemaPlayer.html`, `.js`, and `.css` window and controls.
- `src/MyPhotos/` contains `photos.html` and `photos.js` for the photo gallery, folder selection, search and thumbnails; `src/MyPhotos/PhotoViewer/` contains the separate `PhotoViewer.html`, `.js`, and `.css` window with image information, zoom and slideshow, plus `photoedit.js` with the Lightroom-style adjustment engine and save pipeline.
- `src/utilities/` contains the shared Electron main process (including the photo decoder/cache), preload, shared home styling, startup mode selection, and scroll-fade behavior.
