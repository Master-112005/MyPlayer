# MyPlayer — Suite Report

**App:** MyPlayer (desktop suite) — MyMusic, MyCinema, MyPhotos  
**Version:** 1.6.12  
**Platform:** Windows (Electron `^45.1.0`, x64)  
**Scope:** MyMusic player and recommender; MyCinema Live Captions; MyPhotos library, viewer and editor  
**Last verified:** 21 December 2026

MyPlayer is a single Electron desktop application that hosts three focused apps behind one window and one preload bridge (`window.player`):

- **MyMusic** — a local-folder music player with search, playlists, favorites, a queue with swipe/wheel gestures, an audio visualizer, a compact mini-player mode, and an on-device hybrid recommender.
- **MyCinema** — a video player whose **Live Captions** feature generates English captions locally with Whisper when no subtitle file exists.
- **MyPhotos** — a local photo library with an Apple Photos `.photoslibrary` reader, favorites, search, move/copy transfers, a separate photo viewer window with slideshow/info panels, and a non-destructive/overwrite photo editor.

The active app is chosen at load time from the `?app=` query parameter or `<html data-app-mode="…">` (see `src/utilities/mode.js`), defaulting to `music`. The main process reuses one `BrowserWindow` for the shell and resizes it through `set-app-mode` presets; MyPhotos opens a second, dedicated viewer window on demand.

This report is a static source review of the desktop implementation. Verification date is 21 December 2026. Only the MyCinema caption engine has automated tests (section 23); the MyMusic and MyPhotos parts were verified by reading the source, and that limitation is stated in their test sections. `README.md` is partly stale (for example, it describes MyPhotos saving only JPEG/PNG and does not mention WebP or replace-original), so this report follows the source code.

## Contents

**Part I — MyMusic**

1. At a glance
2. Architecture and components
3. Views, modes and state
4. End-to-end flow
5. How it works, stage by stage
6. Output and data reference
7. Storage layout
8. Renderer bridge, IPC and main-process wiring
9. Security, privacy and control boundaries
10. Known limits and behavior notes
11. Tests and verification
12. Source file map

**Part II — MyCinema Live Captions**

13. At a glance
14. Models and engine components
15. Modes
16. End-to-end flow
17. How it works, stage by stage
18. Output reference
19. Storage layout
20. Renderer bridge, IPC and main-process wiring
21. Security, privacy and control boundaries
22. Known limits and behavior notes
23. Tests and verification
24. Source file map

**Part III — MyPhotos**

25. At a glance
26. Architecture and components
27. Views, selection and state
28. End-to-end flow
29. How it works, stage by stage
30. Output and data reference
31. Storage layout
32. Renderer bridge, IPC and main-process wiring
33. Security, privacy and control boundaries
34. Known limits and behavior notes
35. Tests and verification
36. Source file map

---

# Part I — MyMusic

**App:** MyMusic (MyPlayer suite) — local music player and recommender  
**Version:** 1.6.12  
**Platform:** Windows (Electron `^45.1.0`, x64)  
**Scope:** `src/MyMusic/` renderer plus its shared main-process and preload hooks  
**Last verified:** 21 December 2026

## 1. At a glance

| Item | Detail |
| --- | --- |
| Where it appears | The default app of the MyPlayer shell (`?app=music` or no `app` parameter; `music.html` + `music.js`) |
| Source of music | One local folder chosen by the user (`musicFolder`), scanned recursively; files are played in place via `file://` URLs and never copied or uploaded |
| Audio formats | `.mp3`, `.m4a`, `.aac`, `.wav`, `.flac`, `.ogg`, `.opus`, `.wma`, `.aiff`, `.aif` |
| Metadata | `music-metadata` in the main process: track info for playback (duration + embedded artwork or a folder cover image), fielded search metadata (title, artist, album, genre, composer, year, lyrics), recommendation features |
| Library views | Home, All Songs, Playlist, Favorites, Made for You (recommendations), Search, Queue, Settings |
| Playback context | All Songs, playlist, favorites, or recommendations (`playbackSource`), plus a transient "play next" list |
| Queue controls | Shuffle (anchor-retained Fisher–Yates), repeat off / all / one, play-next, remove, drag reorder (manual sort), swipe and horizontal-wheel gestures on track rows |
| Search | Field prefixes, exclusions, quoted phrases, NFKD-normalized weighted matching, prefix/substring matching, and bounded Damerau–Levenshtein fuzzy matching with typo resale |
| Playlists | User-created named lists with 8 built-in cover styles, optional cover, inline rename/delete, play-next/add/remove track actions |
| Recommender | Fully on-device hybrid ranking (`recommendation.js`): content, collaborative, transition, affinity, discovery and popularity components, reranked with MMR; shows the first 10 on Home and a full "Made for You" view |
| Visualizer | Web Audio `AnalyserNode`; log-spaced, mirrored bar spectrum tinted by the cover's dominant hue; compact CSS-variable edge glow in mini mode |
| Mini mode | Small always-on-top, non-resizable player window (base 340×88, plus 176 px when the mini queue is revealed) |
| Window scaling | Renderer zoom factor `1.10` (`MUSIC_UI_SCALE`); normal preset ≈ 385×660 (min 352×605, max 473×814) |
| Keyboard | Space, arrows, H, S, M, F, I, 0–9, Esc (section 5.11) |
| Automated tests | None for MyMusic (static source verification only; the repository's three Node tests cover MyCinema captions) |

---

## 2. Architecture and components

MyMusic is split across three processes/contexts, all local:

| Layer | Files | Responsibility |
| --- | --- | --- |
| Renderer shell | `src/MyMusic/music.html`, `src/MyMusic/music.js` (≈2,730 lines), `src/utilities/mode.js` | Markup, all player UI state, localStorage persistence, search, playlists, queue, gestures, visualizer, mini-mode behavior, keyboard shortcuts |
| Renderer recommender | `src/MyMusic/recommendation.js` (≈815 lines) | On-device recommender; loaded with a plain `<script>` before `music.js` and exposes its factory to the music controller |
| Preload bridge | `src/utilities/preload.cjs` | `window.player.*` allowlisted IPC calls and event subscriptions (shared by the whole suite) |
| Main process | `src/utilities/main.cjs` | Folder picker, recursive audio scan, music-folder `fs.watch`, `music-metadata` parsing, window presets/mini-mode sizing, `open-default-apps`, zoom factor |
| Shared utility | `src/utilities/mode.js` | Resolves `appMode` from `?app=` or `data-app-mode`, defaulting to `music`; applies `data-app-mode` to `<html>` |

`music.html` declares a strict Content-Security-Policy and loads `recommendation.js` followed by `music.js` as module-style scripts. All UI text, cards, queue rows and search results are rendered by `music.js` into statically defined containers in `music.html` (home cards, search panel, queue panel, mini queue, settings, player screen).

The main process does not keep a music database. Every launch re-scans the saved folder and rebuilds the renderer's in-memory track list; only preferences, playlists, favorites, listening stats and indexes live in `localStorage`.

---

## 3. Views, modes and state

### 3.1 Home views

`showHome(view, playlistId, queueReturn)` switches the shell between the home screen and the player screen and renders one of these `homeView` values:

| View | Content |
| --- | --- |
| `home` | Home dashboard: library/search header, playlist cards, playlists area, recommendation card and preview, notes |
| `all` | All songs in the current folder (sortable) |
| `playlist` | Tracks of the selected playlist, with playlist menu actions |
| `favorites` | Tracks whose path is in `favorites` |
| `recommendations` | "Made for You" — the full recommendation list |
| `search` | Search results for the parsed query |
| `queue` | The playback queue as a page; remembers the screen it was opened from so Back returns there |
| `settings` | Folder picker/rescan, default audio app, app controls |

The sort toolbar is shown only for `all`, `playlist` and `favorites` (and hidden while the queue is opened from the player). Sort choices are `manual`, `title`, and `date-added`.

### 3.2 Player and mini mode

- The shell (`.window-shell`) carries either `home-open` or `player-open`. `showPlayer()` records the origin view, playlist id, queue return target and search text in `playerReturn*` variables and opens the Queue detour from the player; `returnToPlayerEntry()` goes back to that saved view (falling back to Home if the playlist no longer exists).
- **Mini mode** replaces the normal player window with a compact always-on-top, non-resizable window. The revealable queue adds 176 px of height below the 88 px mini bar. `miniMode` is synchronized with the main process via `get-mini-mode` / `set-mini-mode`, and queue reveal is reported via `set-mini-queue`.

### 3.3 Core renderer state

| Variable | Meaning |
| --- | --- |
| `folder` | Current music folder (absolute path) |
| `tracks` | In-memory library entries `{ path, url, filename, addedAt, …metadata }` in manual/library order |
| `sortMode` | `manual` (default), `title`, or `date-added` |
| `currentIndex` | Index into `tracks` of the loaded track, or `-1` |
| `playbackSource` | Current context: `{ type: 'all' }`, `{ type: 'favorites' }`, `{ type: 'recommendations' }`, or `{ type: 'playlist', id }` |
| `playbackPaths` | Ordered path list for the active context (shuffled when shuffle is on; recommendation order when playing Made for You) |
| `playNextPaths` | Queue of paths explicitly scheduled to play next |
| `shuffle`, `repeatMode` | Shuffle flag; repeat mode `off`, `all`, or `one` |
| `favorites` | `Set` of track paths, persisted as a JSON array |
| `playlists` | Array of `{ id, name, cover?, tracks: [path] }` |
| `selectedPlaylistId` | Playlist currently shown in the playlist view/menu |
| `playbackResumePath`, `playbackResumeActive` | Previous track carried as the resume anchor when the playback context is rebuilt (for example, changing shuffle/repeat while a track is playing) |
| `pendingResume` | `{ path, time }` restored from `lastPlayedPosition` to resume where playback left off on launch |
| `trackRequest` | Monotonic token so stale asynchronous track-info responses are ignored |
| `homeView`, `playerReturnView` | Current home view and the view the player should return to |
| `miniMode`, `miniQueueOpen`, `miniQueueReveal` | Mini player state and the 0–1 reveal progress of the mini queue |

`playbackSource` is normalized when read: `favorites`, `recommendations` and `all` are accepted directly; a saved playlist source is kept only when its playlist still exists (is returned with only `{ type, id }`); anything else is discarded.

---

## 4. End-to-end flow

```
Chosen folder (musicFolder, persisted in localStorage)
   │
   ▼
window.player.scanFolder(folder)  ──IPC: scan-folder──▶  main.cjs scanFolder()
   │  recursive; skips dot-directories; audioExtensions filter;
   │  returns [{ path, url, filename }] sorted filename (numeric, case-insensitive)
   ▼
music.js builds `tracks`
   │  ├─ restores manual order per folder        (music-order:<folder>)
   │  ├─ restores/generates added dates          (music-added:<folder>)
   │  ├─ indexes search metadata in background   (track-search-info, 3 at a time)
   │  └─ feeds recommendation profile metadata   (track-search-info / track-info, 2 at a time)
   ▼
User picks a track / playlist / favorite / Made for You / search result
   │
   ▼
playTrack(index) → sourceTrackPaths() / setPlaybackPaths()
   │  ├─ builds playbackPaths (shuffle applies anchor-retained Fisher–Yates)
   │  ├─ sets audio.src = track.url, loads it
   │  └─ window.player.getTrackInfo(path) ──IPC: track-info──▶ music-metadata parseFile
   │        returns duration + embedded artwork (or folder cover image as data URL)
   ▼
<audio> playback (volume/mute persisted)
   │  ├─ play/pause/seek/ended handled in renderer
   │  ├─ handleTrackEnded(): repeat one → replay; else play-next → queue → next context track
   │  ├─ Web Audio AnalyserNode drives visualizer bars and mini edge glow
   │  └─ listening progress + start/finish events feed recommendation.js
   ▼
Mini mode / player screen / queue gestures → UI + localStorage
```

The recommender runs out-of-band from playback: it reads listening stats, transitions and library features, scores a candidate pool, and publishes a ranked list that the Home card preview and Made for You view consume.

## 5. How it works, stage by stage

### 5.1 Folder selection, scanning and watching

1. The user chooses a folder from the home/settings UI through the main-process dialog (`choose-folder`). The absolute path is stored in `localStorage.musicFolder`.
2. `rescan()` (also used on startup and by Refresh/Rescan controls) calls `window.player.scanFolder(folder)`. In `main.cjs`, `scanFolder()` walks the tree with a pending-directory stack:
   - directories whose names start with `.` are skipped;
   - files whose lower-cased extension is in `audioExtensions` (`.mp3`, `.m4a`, `.aac`, `.wav`, `.flac`, `.ogg`, `.opus`, `.wma`, `.aiff`, `.aif`) are added as `{ path, url: pathToFileURL(path), filename }`;
   - the result is sorted by `filename.localeCompare(..., { numeric: true, sensitivity: 'base' })`, so `2 Track` precedes `10 Track`.
3. The renderer merges the scan result into `tracks`, removes entries that no longer exist in the folder, assigns added dates for new paths, restores manual order (`restoreTrackOrder()` reads `music-order:<folder>`), and re-applies the active sort.
4. The main process starts a recursive `fs.watch` on the folder (`watchMusicFolder`). Filesystem events are debounced by **350 ms** before `mainWindow.webContents.send('music-folder-changed')` fires. The preload bridge exposes `onMusicFolderChanged(callback)`, but `music.js` does not currently register a listener for it; library updates in the renderer happen on explicit rescan/refresh or next scan.
5. Startup with a file argument (`?filePath=…`): the renderer derives the containing folder, scans it, adds it to the library, and starts playback of that file once the scan resolves.

### 5.2 Metadata, artwork and background indexing

- **Now-playing track info:** `window.player.getTrackInfo(path)` invokes `track-info`. Main runs `music-metadata.parseFile(path, { skipCovers: false, duration: true })`. If the file has embedded artwork, the first picture is converted to a data URL using its declared MIME type when it starts with `image/` (else `image/jpeg`). If there is no embedded picture, the same folder is checked for a file matching `^(cover|folder|album|front)\.(jpg|jpeg|png|webp|avif)$` (case-insensitive); the first match becomes a data URL. Parse failures return `null`.
- **Search metadata:** `window.player.getTrackSearchInfo(path, includeLyrics)` invokes `track-search-info`. It calls `parseFile` with covers skipped and `duration: false` and supplies the searchable fields (title, artist, album, genre, composer, year, lyrics). The renderer indexes tracks in the background with a concurrency of **3** when a fielded/fuzzy search needs metadata (triggered when search is open and on `title` sort in library views), caching extracted fields per path.
- **Recommendation metadata:** the recommender requests track metadata through its own separate low-priority task queue with concurrency **2**, so profile building does not compete with search indexing.
- **Artwork warming:** artwork for queue/list cards is requested through an observer-based queue: rows enqueue artwork when they intersect the visible area, and a small pool of **2** workers runs during idle time via `requestIdleCallback` (timeout 700 ms, with a short timer fallback) so decoding data URLs does not stall playback or input.

### 5.3 Playback, context and resume

- **Starting a track:** `playTrack(index)` loads `tracks[index]`. If it belongs to a playlist/favorites/all/recommendations view, the playback source is set and the context paths are rebuilt. `audio.src` is set to the track's `file://` URL and `audio.load()` is called. `lastPlayedTrack` is saved. The header shows the filename (minus extension) and "Loading track information…" until `track-info` resolves with title/artist/duration/artwork.
- **Playback source and ordering:** `sourceTrackPaths()` returns:
  - for a playlist: its stored paths mapped to existing tracks and passed through `applySortOrder`;
  - for favorites: tracks in the favorites set, sorted by `applySortOrder`;
  - for recommendations: `playbackPaths` if already generated, otherwise `recommender.recommend(currentIndex)`;
  - otherwise All Songs, sorted by `applySortOrder`.
- **Shuffle:** `setPlaybackPaths(paths, firstPath)` de-duplicates paths, filters unknown ones, and when `shuffle` is on performs a Fisher–Yates shuffle of the whole list, then moves the current/first path to the anchor position so the playing track stays continuous. With shuffle off, order is preserved. Changing shuffle triggers `refreshPlaybackContext()` so the active queue is rebuilt around the current track.
- **Play-next:** `playNextPaths` is a separate ordered list. `queuePlayNext(path)` appends tracks to it; play-next entries render between the current track and the remaining context, and are consumed before the normal next track. Removing an item from play-next just splices it from the array.
- **Track end:** `handleTrackEnded()`:
  - repeat `one`: replays the current track;
  - otherwise: if `playNextPaths` has an entry, play it; else advance within the remaining playback queue/context;
  - repeat `all`: cycle back to the beginning of the context when the end is reached;
  - repeat `off`: stop after the last track.
  Shuffle and repeat are mutually exclusive controls: turning shuffle on sets `repeatMode = 'off'`; choosing a repeat mode sets `shuffle = false`; clicking the active repeat mode toggles it back to `off`.
- **Seeking:** the progress control and the `0`–`9` keys call `seekSongToPercentage(percent)`, which ignores calls while duration is not finite/positive and sets `audio.currentTime = duration * percent / 100`.
- **Resume:** playback position is saved in `lastPlayedPosition` as `{ path, time }` (and periodic saving occurs during playback). At startup, a non-zero saved position for the saved track becomes `pendingResume`; when that track loads, the position is restored and clamped to at most `duration − 0.25` seconds. Loading any other track clears `pendingResume` and writes `{ path, time: 0 }`.
- **Volume and mute:** `audio.volume` defaults to `0.75`. The volume bar saves `volume` (0–100), and `setMuted(bool)` saves `muted`. Arrow Up/Down changes volume by 2% steps; M or the mute button toggles mute (with "Muted"/"Unmuted" toasts). Setting a non-zero volume unmutes.
- **Errors:** on an `<audio>` error, `handleTrackPlaybackError()` stops playback and re-scans the folder once per track request. If the file is gone it reconciles the library (removing the missing entries) and toasts `Song removed from your music folder`; if the file still exists it toasts `This audio format could not be played by Windows`; if the scan itself fails it toasts `Could not check the music folder`.

### 5.4 Queue, play-next and row gestures

The queue panel (and the mini queue) renders the playback order as:

1. the current track;
2. any `playNextPaths` entries flagged as play-next;
3. the upcoming tracks from `playbackPaths` after the current index.

- **Drag reorder:** when `sortMode === 'manual'`, rows accept pointer drag reordering; the new order is written through `saveTrackOrder()` into `music-order:<folder>`, and `moveTrack()` updates both the queue and manual library order.
- **Swipe gestures:** each queue row tracks horizontal pointer movement with rubber-banding capped at **132 px** (`SWIPE_MAX`), with a **34 px** edge limit (`SWIPE_EDGE`) when removal is not allowed:
  - swiping **right**: commits play-next when the distance reaches **46 px** (`SWIPE_COMMIT`), or a flick exceeds velocity **0.5** with distance > 14 px;
  - swiping **left**: only when the row allows removal (`data-can-remove="1"`). In the Queue view or mini queue it collapses the row and removes the track from the queue; in the Playlist view it removes the track from the open playlist; in other library views (for example All Songs) a left swipe instead drops the song from the queue without changing the library;
  - non-committing gestures snap back with a **200 ms** cubic-bezier settle; a short swipe cooldown (`SWIPE_SETTLE_MS`) prevents inertial events from immediately starting a second action; rows suppress the click for 250 ms after a horizontal drag so swiping does not also start playback.
- **Horizontal wheel gesture:** trackpad/tilt-wheel horizontal deltas (`|deltaX| > |deltaY|`) are accumulated with `WHEEL_IDLE_MS = 90` (commits after 90 ms without new deltas), end early when the exponential moving average of deltas falls under 55% of its peak (coasting), and are capped at `WHEEL_MAX_MS = 750`. Same-direction wheel momentum within 100 ms is ignored, while a deliberate reversal can start immediately after a settle. The same thresholds and actions apply through `finishSwipeRow()`.
- **Remove from queue:** `removeTrackFromQueue(path, fromQueueView, row)` always removes the path from `playNextPaths` (and clears it as resume path if it matched). When called from the Queue view (or the mini queue for a non-play-next row), it also materialises the visible order into `playbackPaths` if needed and filters the path out, so the removed song does not reappear; otherwise the library stays untouched. It toasts `Removed from queue`.
- **Playlist removal:** `removeTrackFromPlaylist(path)` removes the path from the selected playlist; if that playlist is the active playback source it also calls `syncPlaybackQueueFromPlaylist(playlist)`, and then saves playlists, refreshes the header/playlists/queue and shows `Removed from <name>`.
- **Mini queue:** in mini mode the queue is hidden below the mini bar. Scrolling/dragging the mini bar or using the mini queue button reveals it by up to `MINI_QUEUE_REVEAL_PX = 130` px of the 176 px extra window height. `setMiniQueueReveal(progress)` updates CSS variables and, when the open state changes, tells the main process via `setMiniQueue(open)` so the window can grow/shrink (`set-mini-queue`). Esc or an upward scroll closes it.

### 5.5 Search

Search runs entirely in the renderer over the in-memory track fields, with metadata filled in the background.

**Query syntax** (`parseMusicSearch`):

| Syntax | Meaning |
| --- | --- |
| `artist:radiohead` | Restrict the clause to one field |
| `title:`, `track:`, `song:` | Title/filename fields (`track` kind: title weighted 0, filename weighted 2) |
| `artist:`, `album:`, `genre:`, `year:`, `composer:`, `lyrics:` | Corresponding metadata field |
| `-word` or `artist:-word` | Exclude tracks that match the clause |
| `"exact phrase"` or `'exact phrase'` | Phrase clause; spaces inside quotes stay one clause |
| bare words | Match across all fields |

- Tokens are split by a Unicode-aware regex; a leading `-` (before or after a field prefix) marks exclusion.
- **Normalization:** NFKD decomposition, combining marks stripped, locale lower-casing, then extraction of Unicode letter/number runs. Query words and field text go through the same normalization, so accents and punctuation do not block a match.
- **Scoring** for each query word across the candidate fields (`searchTermScore`), keeping the lowest (best) cost:

  | Match | Score |
  | --- | --- |
  | Whole normalized word equals the query word | field weight |
  | A field word starts with the query word | `3 + weight` |
  | Query length ≥ 3 and a field word contains the query word | `9 + weight` |
  | Damerau–Levenshtein typo match: max distance 2 for query length ≥ 8, max distance 1 for length ≥ 4, none below 4; word lengths must be within the distance limit | `28 + distance × 12 + weight` |

  Field weights: title `0`, filename `2`, artist `4`, album `6`, year `7`, composer `9`, genre `11`, lyrics `20`.
- **Phrase clause:** if the normalized phrase is a contiguous substring of a field's normalized text, the clause costs `field weight − 8`; otherwise it falls back to summing the individual word scores.
- **Track scoring:** clauses are summed; an excluded clause that matches (`score` finite) rejects the track; a required clause with no match rejects the track. Lower totals sort first, and matches with non-zero typo costs are re-sorted after scoring so typo hits appear below exact/prefix hits.
- **Result ordering and indexing:** visible Playlist or Favorites entries are placed first through `prioritisedIndexOrder()` so the list you are searching within settles first. `indexSearchMetadata()` runs up to **3** concurrent `getTrackSearchInfo()` calls from a shared cursor, skipping tracks already marked `searchIndexed`, and after indexing clears the field cache and calls `recommender.invalidate(track)`. Every 24 newly indexed tracks it schedules a queue refresh while the search/home is showing the same library.
- **Search availability:** opening search from the home/player debounces input (90 ms in the home search box); while typing, the query is parsed and filtered as metadata arrives. Empty queries render the "Search by song, artist, album, or lyrics" hint.

### 5.6 Playlists

- **Model:** `playlists` is a JSON array of `{ id, name, cover?, tracks: [path] }`; on load, entries without a string `id`/`name` or array `tracks` are dropped, and non-string track paths are filtered out. `playlists` persists under the `playlists` key.
- **Covers:** eight built-in gradient cover keys are available — `aurora`, `ember`, `tide`, `grove`, `violet`, `sunset`, `gold`, `mono` (CSS classes `cover-<key>`). When a playlist has no explicit cover, `playlistCoverKey(playlist)` chooses one deterministically from a hash of its id and name. Playlists can also carry a chosen cover in the create/rename dialog, and the playlist menu exposes the swatch grid to change it.
- **Create / rename / delete:** creating or renaming uses the inline dialog with a name input and cover swatches. Deletion removes the playlist; if the active playback source referenced it, the header/queue fall back to the library. Actions are driven by the playlist menu and focus the dialog for keyboard/AT users.
- **Track membership:** from All Songs / Search rows the "add to playlist" menu appends the track to a chosen playlist; inside a playlist, rows expose play-next, add-to-playlist, and remove-from-playlist actions. `savePlaylists()` writes after every mutation, then `renderPlaylists()`, the player header and the queue refresh.
- **Playing a playlist:** opening a playlist and pressing play sets `playbackSource = { type: 'playlist', id }`, and `sourceTrackPaths()` maps its paths to current library tracks, applying the active sort (`applySortOrder`). A removed track that is playing keeps the source object until the next context refresh.

### 5.7 Favorites and sorting

- **Favorites:** a `Set` of track paths persisted as a JSON array in `favorites`. Toggling a heart adds/removes the path and refreshes the current row, the Home count (`favoriteSongCount`) and any open Favorites view. The Favorites view filters `tracks` by the set and applies the sort order. Favorites feed both the recommender affinity signal and the favorites playback source.
- **Sorting:** `applySortOrder(list)`:
  - `manual` → returns the list as stored (manual order restored from `music-order:<folder>`, then filename-natural order for new paths);
  - `title` → compares the display title (`title` metadata or filename without extension) with `localeCompare(..., { numeric: true, sensitivity: 'base' })`;
  - `date-added` → newest `addedAt` first, then filename-natural comparison.
  Manual reordering in the queue/library saves the whole path order to `music-order:<folder>`. Added dates are stored per path in `music-added:<folder>`; `restoreTrackAddedDates()` keeps known timestamps and assigns `Date.now()` to new tracks.

### 5.8 On-device recommender

`recommendation.js` is a self-contained recommender factory (`create({ getTracks, getFavorites, getPlaylists, storage })`) consumed by `music.js`. It never calls the network; all learning stays in `localStorage`.

**Limits and constants**

| Constant | Value | Role |
| --- | --- | --- |
| `TRACK_LIMIT` | 3000 | Maximum tracks read into the profile |
| `TRANSITION_LIMIT` | 4000 | Maximum stored transition rows |
| `RESULT_LIMIT` | 10 | Recommendations returned per request (Home shelf size; Made for You shows the list) |
| `MAX_SEEDS` | 30 | Maximum seed tracks drawn from recent listening/favorites |
| `MAX_POOL` | 120 | Candidate pool size before reranking |
| `MAX_PLAYLIST_TRACKS` | 80 | Maximum tracks per playlist consulted for collaborative signals |
| `HALF_LIFE_DAYS` | 21 | Recency half-life for listening stats |
| `EDGE_HALF_LIFE_DAYS` | 90 | Recency half-life for transition edges |
| `SESSION_GAP_MS` | 30 min | Gap that starts a new listening session |
| `RECENT_REPEAT_MS` | 20 min | Window during which recently played tracks are skipped |
| `MMR_LAMBDA` | 0.72 | Relevance vs. diversity trade-off in maximal marginal relevance reranking |
| Field weights | artist `3`, album `1.6`, genre `1.35`, composer `1`, title `0.5`, era `0.7` | Content feature weighting |
| Base component weights | content `0.3`, collaborative `0.2`, transition `0.17`, affinity `0.2`, discovery `0.08`, popularity `0.05` | Hybrid blend before cold-start adjustment |

**Signal collection**

- **Listening stats** (`musicListeningStats`, JSON object keyed by track path): `start(path)` marks the active track and session; `recordProgress(seconds)` accumulates listened seconds; `finish(completed, skipped, duration)` closes the play, increments `sessions`, adds the listen ratio, marks skips when a skipped play listened less than `min(30, max(8, length × 0.15))` seconds and under 30% of the duration, stores `lastSkippedAt`/`lastFinishedAt`/`lastFinishedSkipped`, and bumps `dataVersion`. Half-life decay across 21 days is applied when scoring stats.
- **Transitions** (`musicListeningTransitions`, JSON array): consecutive track pairs (`from` → `to`) are recorded when a finished track is followed by another; rows are capped at `TRANSITION_LIMIT`, deduplicated and aged with the 90-day half-life.
- **Playback hooks used by `music.js`:** `recommender.start(path)` when a track starts, `recommender.recordProgress()` periodically during playback, `recommender.finish(completed, skipped, duration)` when it ends or is skipped, and `recommender.flush()` to persist pending writes. `isTracking()` reports whether a play is active, and `invalidate(track)` marks cached profile data stale when metadata arrives.

**Recommendation pipeline (`recommend(currentIndex)`)**

1. Prune stats to `TRACK_LIMIT` tracks, drop duplicate titles, and skip recently repeated plays (`RECENT_REPEAT_MS`) when the library is larger than 40 tracks.
2. Gather seeds from recent/high-affinity listens and favorites (up to `MAX_SEEDS`).
3. Build candidate features and component scores:
   - **content** — TF-IDF-style similarity over weighted metadata fields (artist, album, genre, composer, title, era) with duplicate-title suppression;
   - **collaborative** — co-occurrence within playlists (up to `MAX_PLAYLIST_TRACKS` per list);
   - **transition** — learned from `musicListeningTransitions` with 90-day decay;
   - **affinity** — affinity from listening/favorite history with 21-day decay;
   - **discovery** and **popularity** — novelty/popularity priors.
4. On a cold profile (`confidence` below 1), discovery gets a `1 + 2 × cold` boost and popularity `1 + 0.5 × cold`; component weights are normalised to sum to 1.
5. Combine components into each candidate's score, subtract a skip penalty (`0.16 × skip`), add a `0.03` favorite bonus, and add a deterministic daily tie-breaker jitter up to `1e-4` keyed by `path:daySalt` so the rail is stable within a day.
6. Rerank the top candidate pool with MMR (`MMR_LAMBDA = 0.72`) under artist/album caps, keeping an exploration slot for less-heard artists.
7. Return up to `RESULT_LIMIT` (10) tracks. `music.js` renders the first 10 on the Home "Made for You" card/preview and the full list in the Made for You view; playing it sets `playbackSource = { type: 'recommendations' }` and stores the ordered result in `playbackPaths`.

**Model caching:** an expensive TF-IDF/profile result is cached for **400 ms** (reused while the library fingerprint, playlists, transition version, data version, day salt and current track key are unchanged), avoiding recomputation during rapid UI refreshes while still reacting to a track change or new data.

### 5.9 Visualizer

- **Audio graph:** on first play, `startVisualizer()` creates an `AudioContext`, an `AnalyserNode` (`fftSize = 2048`, `smoothingTimeConstant = 0.55`, `minDecibels = -100`, `maxDecibels = -25`), routes `MediaElementAudioSourceNode(audio) → analyser → destination`, then resumes the context and starts a `requestAnimationFrame` loop. On failure (for example no Web Audio) the visualizer silently stays off and audio continues.
- **Bar layout:** the canvas is drawn at device-pixel-ratio resolution. Half the bars are computed (`Math.max(14, Math.min(40, Math.floor(width / 13)))`) and mirrored around the centre: index 0 near the centre is bass, the outermost index is treble. Bar width/radius are derived from the canvas width; heights range from 3 px to 94% of the canvas height.
- **Log-spaced bands:** `visualizerBandEdges()` places `bars + 1` edges logarithmically from **45 Hz** to `min(15000 Hz, sampleRate / 2 − 2 × binHz)`, cached per bar count/sample rate/FFT size. Narrow low bands interpolate between FFT bins; wider bands blend the mean and peak with a position-dependent peak share (35% near bass up to 75% near treble) so treble bursts are not flattened.
- **Level shaping:** each band removes a position-dependent noise floor (`0.12 → 0.05`), all bands are smoothed with a neighbour blend (`0.6` self / `0.2` each neighbour), and bars use an adaptive gain (`0.95 / adaptivePeak`), per-band peak normalisation toward treble, a slight power curve, and asymmetric attack/release smoothing (faster when motion is allowed, slower/reduced under `prefers-reduced-motion`). Peak caps are drawn above bars when not reduced-motion.
- **Cover tint:** when artwork resolves, it is sampled on a small canvas. Only pixels with chroma ≥ 24 and max channel ≥ 40 are counted, grouped into **24 hue bands** (15° each) and weighted by chroma; if too little colour is found (below `size² × 1%`) the default grey waveform is used. The winning band's mean RGB becomes the HSL tint: saturation is clamped to 45–90%, lightness to 35–52% in light theme or 50–68% in dark theme, and the bar gradient uses alpha 0.9/1.0/0.9 vertically.
- **Mini edge energy:** the same analyser loop computes overall RMS energy (smoothed attack 0.32 / release 0.12) and a bass-beat detector below roughly 250 Hz. When in mini mode, throttled to ~30 updates per second, it writes `--mini-edge-energy`, `--mini-edge-wobble` (beat pulse; 0 under reduced motion) and `--mini-flow-angle` (continuously rotating flow, only when motion is allowed) on `.window-shell` so CSS can animate the mini player's edge glow/flow. Values reset to 0 when idle or when the visualizer stops.
- **Pause/stop:** on pause the loop cancels and the bars settle by animating down; when silent, the canvas clears. `stopVisualizer()` cancels the frame, clears timers/canvas and resets the mini edge CSS variables. In mini mode the main canvas has zero size, so the drawing loop exits while the analyser still feeds the edge energy.

### 5.10 Mini mode and window presets

Constants in `main.cjs`:

| Constant | Value |
| --- | --- |
| `MINI_WINDOW` | `{ width: 340, height: 88, queueExtra: 176 }` |
| `MUSIC_UI_SCALE` | `1.10` (applied as `webContents.setZoomFactor` for the music window on `dom-ready` and in `set-app-mode`) |
| `MUSIC_WINDOW_PRESET` | `scaleMusicBounds(350, 600, 320, 550, 430, 740)` → base 385×660, min 352×605, max 473×814, title "MyMusic" |

- **Entering/leaving mini:** the player exposes a mini toggle and the `I` key; `resizePlayer(enableMini, destination)` fades the shell out (260 ms, or 0 with reduced motion), toggles the `mini-mode` class, awaits `setMiniMode(requestedMode)` from the main process, updates the player view (or Home when `destination === 'home'`, used by `H` from mini), and fades back in. A failed native resize restores the previous mode and toasts `Could not resize the player`. On the main side, `set-mini-mode` validates that the sender is the main window, then:
  - mini: width 340, height 88, positioned 18 px below the top of the current display's work area, horizontally centred, always-on-top, not resizable, not maximizable, zoom factor `1`, maximum size 340 × 264 (bar plus the 176 px queue allowance);
  - normal: width 385, height 660, centred in the work area, not always-on-top, resizable and maximizable, zoom factor `1.10`, min/max restored to the `MUSIC_WINDOW_PRESET` limits.
  The window is restored/shown/focused after the resize; `get-mini-mode` reports the current flag to the renderer at startup.
- **Revealing the mini queue:** the window height grows by the full `queueExtra` (176 px) once the queue opens, and returns to 88 px when it closes. Near the bottom of the screen the main process slides the window upward by the overflow and moves it back down on close (`set-mini-queue` validates the sender and that mini mode is active). Wheel-down on the mini bar opens the sheet (once fully open, the list scrolls natively); scrolling up at the top of the list slides it closed; the mini queue button toggles it; Esc closes it. Arrow Up/Down scroll the open mini queue by 30 px per press (smooth unless reduced motion).
- **App-mode presets (`set-app-mode`):**

  | Mode | Size | Min | Max | Zoom | Title |
  | --- | --- | --- | --- | --- | --- |
  | `music` | 385×660 (from `MUSIC_WINDOW_PRESET`) | 352×605 | 473×814 | 1.10 | MyMusic |
  | `cinema` | 1000×720 | 640×520 | 1500×1100 | 1 | MyCinema |
  | `photos` | 1000×720 | 640×520 | 1500×1100 | 1 | MyPhotos |

  Switching mode clears mini mode, disables always-on-top, re-enables resizing/maximising, sets zoom, min/max limits and size, and positions the window inside the current display's work area.
- **Shell controls:** the home close/minimize buttons call `window.player.close()` (`window-close` IPC → closes the window, which quits on non-macOS) and `window.player.minimize()` (`window-minimize` IPC → `BrowserWindow.minimize()`).
- **Default audio app:** the settings "Choose" button calls `window.player.openDefaultApps('audio')`; on failure it toasts `Install MyPlayer to register MyMusic with Windows.`

### 5.11 Keyboard shortcuts

Global shortcuts run on `window` `keydown` and are ignored when `appMode !== 'music'`, `defaultPrevented`, any of Alt/Ctrl/Meta/Shift is held, a `<dialog open>` exists, or focus is in an input (except `type="range"`), textarea, select or contenteditable region. Mouse clicks on buttons are blurred after pointer clicks so Space does not re-trigger the last clicked button.

| Key | Action |
| --- | --- |
| `Space` | Play / pause (clicks the play button) |
| `↑` / `↓` | Volume +2% / −2% (updates and persists the volume bar; shows a "Volume N%" toast) |
| `←` / `→` | Previous / Next track |
| `H` | Home; in mini mode returns from mini to the normal window |
| `S` | Open search (ignored in mini mode) |
| `M` | Mute / unmute toggle with toast |
| `F` | `togglePlayerWithF()`: in mini mode returns to the normal window; on the player returns to the origin view; elsewhere opens the player |
| `I` | Toggle mini mode: from an open player window enters/leaves mini; from home enters mini |
| `0`–`9` (top row or numpad) | Seek to 0–90% of duration (`digit × 10%`), only when duration is known |
| `Esc` | Closes open menus/dialogs and the mini queue (handled by those components, not the global table) |

Playback nuance: the Previous button (and `←`) restarts the current track when `repeatMode === 'one'`, otherwise resets to 0 when more than **3 seconds** have played, otherwise moves to the previous track. Next in `repeatMode === 'one'` restarts the current track; otherwise it moves forward.

---

## 6. Output and data reference

### 6.1 Track object

Built in the renderer from the scan result; metadata is merged in place.

```js
{
  path: 'D:\\Music\\Artist\\Album\\01 Track.flac',
  url: 'file:///D:/Music/Artist/Album/01%20Track.flac', // pathToFileURL from main
  filename: '01 Track.flac',
  addedAt: 1766275200000,          // epoch ms, from music-added:<folder>
  title: '…', artist: '…', album: '…', genre: '…',
  composer: '…', year: 2019, lyrics: '…',
  artwork: 'data:image/jpeg;base64,…', // via track-info
  duration: 215.4,                     // seconds, via track-info
  searchIndexed: true, recommendationIndexed: true
}
```

Only `path`, `url`, `filename` and `addedAt` are guaranteed before background indexing; title falls back to the filename without extension.

### 6.2 Main-process responses

**`choose-folder`**

```js
{ folder: 'D:\\Music', tracks: [ { path, url, filename }, … ] } // or null when cancelled
```

Also starts watching the chosen folder.

**`scan-folder`** → `[{ path, url, filename }, …]` sorted filename-natural; returns `[]` for non-string input; also starts/retargets the folder watcher.

**`track-info`** → always an object (or `null` only for non-string input):

```js
{
  title: '…',            // metadata title, else filename without extension
  artist: '…',           // artist || albumartist || 'Unknown artist'
  album: '…',            // '' when absent
  duration: 215.4,       // seconds, 0 when unavailable
  artwork: 'data:image/...;base64,…' // embedded picture, else folder cover file, else null
}
```

Artwork MIME uses the embedded picture's declared `image/*` format (default `image/jpeg`); folder covers are matched by the case-insensitive regex `^(cover|folder|album|front)\.(jpg|jpeg|png|webp|avif)$` (first match only).

**`track-search-info`** (when `includeLyrics !== false`) → fields or `null` on parse error:

```js
{
  title: '…', artist: '…', album: '…',
  genre: '…',      // array joined with spaces
  composer: '…',   // array joined with spaces
  year: 2019,
  lyrics: '…'      // array entries or item.text joined with spaces; '' when includeLyrics is false
}
```

### 6.3 IPC events (main → renderer)

| Channel | Preload listener | Payload | Notes |
| --- | --- | --- | --- |
| `music-folder-changed` | `onMusicFolderChanged(cb)` | none | Sent by the main process after the 350 ms watch debounce. The bridge subscription exists; `music.js` does not currently register it. |

### 6.4 Renderer data shapes

**Playlist:**

```js
{ id: 'p-…', name: 'Road trip', cover: 'aurora', tracks: ['D:\\Music\\a.mp3', …] }
```

**Playback source:**

```js
{ "type": "all" }
{ "type": "favorites" }
{ "type": "recommendations" }
{ "type": "playlist", "id": "<playlist id>" }
```

**Queue composition (rendered order):** current track → `playNextPaths` entries (validated against the library) → remaining `playbackPaths` after the anchor index. If no explicit `playbackPaths` exists yet, the visible order comes from `sourceTrackPaths()` / `applySortOrder`.

**Recommendation result:** an ordered array of path keys (at most 10, from `RESULT_LIMIT`) produced by `recommender.recommend(currentIndex)`. `playbackPaths` retains the full returned order while the Made for You view is playing.

---

## 7. Storage layout

All MyMusic preferences live in the renderer's `localStorage` for the app origin; the music files stay in the user's chosen folder and are not copied into app data.

| Key | Value |
| --- | --- |
| `musicFolder` | Absolute path of the chosen music folder |
| `musicSortMode` | `manual` (default/fallback), `title`, or `date-added` |
| `music-order:<folder>` | JSON array of track paths in manual order for that folder |
| `music-added:<folder>` | JSON object mapping track path → epoch-ms timestamp when first seen (for `date-added` sort) |
| `shuffle` | `'true'` / `'false'` |
| `repeatMode` | `'off'`, `'all'`, or `'one'` (legacy/invalid values normalize to off) |
| `favorites` | JSON array of favored track paths |
| `playlists` | JSON array of `{ id, name, cover?, tracks: [path] }` |
| `playbackSource` | JSON playback-source object (see 6.4) |
| `muted` | `'true'` / `'false'` |
| `volume` | Volume 0–100 (default 75) |
| `lastPlayedTrack` | Path of the most recently started track |
| `lastPlayedPosition` | JSON `{ path, time }` in seconds, used to resume on launch |
| `musicListeningStats` | Recommender stats keyed by track path (sessions, listen ratio, completion, skip timestamps, recency, transition bookkeeping) |
| `musicListeningTransitions` | Recommender transition rows (capped at `TRANSITION_LIMIT = 4000`) |

Main-process side effects for MyMusic:

- `fs.watch(folder, { recursive: true })` — one active music watcher, retargeted when the folder changes; closed with the watcher/window lifecycle.
- `music-metadata` parsing runs on demand; nothing is written to disk by the music feature itself.
- Electron user-data still holds shared app files (window state, caption cache, photo cache, etc.), but MyMusic contributes none of them.

---

## 8. Renderer bridge, IPC and main-process wiring

### 8.1 Preload API (`window.player` — MyMusic subset)

| Method | IPC channel | Purpose |
| --- | --- | --- |
| `chooseFolder()` | `choose-folder` (invoke) | Show folder picker; returns `{ folder, tracks }` or `null`; starts watching |
| `scanFolder(folder)` | `scan-folder` (invoke) | Recursively list audio files; starts watching |
| `onMusicFolderChanged(callback)` | listens to `music-folder-changed` | Subscribe to debounced folder changes; returns an unsubscribe function |
| `getTrackInfo(path)` | `track-info` (invoke) | Now-playing metadata + artwork data URL |
| `getTrackSearchInfo(path, includeLyrics = true)` | `track-search-info` (invoke) | Search/recommendation metadata fields |
| `openDefaultApps('audio')` | `open-default-apps` (invoke) | Register/open MyPlayer as the default audio app on Windows |
| `setAppMode(mode)` | `set-app-mode` (invoke) | Apply the music window preset and zoom factor |
| `getMiniMode()` | `get-mini-mode` (invoke) | Query current mini-mode flag |
| `setMiniMode(bool)` | `set-mini-mode` (invoke) | Enter/leave mini mode; returns applied flag |
| `setMiniQueue(open)` | `set-mini-queue` (invoke) | Grow/shrink the mini window by the queue height |
| `minimize()` | `window-minimize` (send) | Minimise the shell window |
| `close()` | `window-close` (send) | Close the shell window |

### 8.2 Main process (`src/utilities/main.cjs`)

- **Scanning:** `scanFolder(folder)` iteratively walks directories (stack of pending folders), skips dot-directories, filters by `audioExtensions` (`.mp3`, `.m4a`, `.aac`, `.wav`, `.flac`, `.ogg`, `.opus`, `.wma`, `.aiff`, `.aif`), builds `{ path, url, filename }` and sorts filename-natural.
- **Watching:** `watchMusicFolder(folder)` resolves the path, avoids re-creating an identical watcher, closes any previous watcher, and starts `fs.watch(folder, { recursive: true })`; change events are debounced by `musicFolderWatchTimer` at **350 ms**, then `music-folder-changed` is sent to `mainWindow`.
- **`choose-folder`:** `dialog.showOpenDialog(mainWindow, { title: 'Choose your music folder', properties: ['openDirectory'] })`; on selection scans and watches before returning `{ folder, tracks }`.
- **`track-info` / `track-search-info`:** lazy `import('music-metadata')`, parse options as in section 6.2; failures degrade to a null artwork / null object rather than throwing.
- **`set-app-mode`:** handles `music`, `cinema`, and `photos` presets; for music sets zoom `MUSIC_UI_SCALE` (1.10), applies min/max/size, clears mini-mode flags, disables always-on-top and restores resizability. `dom-ready` also applies zoom 1.10 for the music window.
- **`set-mini-mode` / `get-mini-mode` / `set-mini-queue`:** main-window-only (validated against `mainWindow.webContents`), synchronous sizing as described in section 5.10; `set-mini-queue` is a no-op unless mini mode is active.
- **`window-close` / `window-minimize`:** generic for any sender window: closes (keeping references until `closed` fires where needed) or minimises the sender's `BrowserWindow`.
- **`open-default-apps`:** shared handler used by the settings button.

### 8.3 Renderer controller (`music.js`)

Key subsystems, all in the single module:

- **UI element map (`ui`)** — statically cached references for home, player, queue, mini queue, settings and dialog elements.
- **Library** — scan/reconcile (`rescan`, `reconcileLibraryScan`), order and added-date persistence, metadata indexing (`indexSearchMetadata`).
- **Playback** — `playTrack`, `moveTrack`, `handleTrackEnded`, `stopPlaybackAtQueueEnd`, `handleTrackPlaybackError`, `playbackSource`/`playbackPaths`/`playNextPaths`, resume handling, volume/mute, progress persistence.
- **Search** — `parseMusicSearch`, `normalizeSearch`, `damerauDistance`, `searchTermScore`, `scoreSearchClause`, `scoreTrackSearch`, `prioritisedIndexOrder`, result rendering.
- **Playlists & favorites** — create/rename/delete, cover selection, add/remove/move, favorite toggles.
- **Queue interactions** — queue rendering, HTML5 drag reorder, pointer swipe and horizontal wheel handling, mini-queue reveal.
- **Visualizer** — Web Audio setup, band levels, canvas painting, tint extraction, mini edge CSS variables.
- **Mini mode** — `resizePlayer`, `togglePlayerWithF`, `returnHomeFromMini`, mini queue open/close/scroll handlers.
- **Recommender integration** — creates the recommender with library/favorites/playlists accessors and `localStorage`; hooks start/progress/finish/flush/invalidate; renders shelf and Made for You.
- **Keyboard and pointer listeners** — window-level shortcuts, click blur, wheel handling, gesture pointer listeners.

---

## 9. Security, privacy and control boundaries

- **Local-only media:** audio is read from the user's folder and played through `file://` URLs; nothing is uploaded or streamed. The only network activity in the app comes from update/caption features outside MyMusic.
- **Main-process file access:** folder selection goes through the native dialog; scanning and metadata parsing run only in the main process, exposed to the renderer through the four allowlisted music methods in `window.player`.
- **Context isolation:** the renderer has no Node access (`contextBridge.exposeInMainWorld('player', …)` in the preload). Main-window-only checks guard mini-mode state changes; `set-mini-queue` verifies both the sender and that mini mode is active.
- **No HTML/script injection from metadata:** track fields and filenames are written through `textContent`/DOM properties; artwork is only used as `data:` URLs returned by `track-info` or in CSS `background-image` after main-process data-URL construction. Library paths are never evaluated as code.
- **Persistent data is local:** preferences, playlists, stats and transitions are in `localStorage`; no cookies, telemetry, crash upload or account system is involved in MyMusic.
- **Recommendations are computed on-device:** the hybrid recommender only reads the local library metadata, favorites, playlists and `musicListeningStats`/`musicListeningTransitions`.
- **Sandboxing note:** Web Audio, `Audio` and `requestIdleCallback`/`requestAnimationFrame` are standard renderer APIs; the CSP in `music.html` restricts script sources to the app itself.

---

## 10. Known limits and behavior notes

- **Format support depends on Chromium and Windows:** `.wma` and some lossless/container variants may scan successfully but fail to play; the error path then toasts either `Song removed from your music folder` or `This audio format could not be played by Windows` depending on whether the file still exists.
- **One music folder at a time:** `musicFolder` is a single path. Changing folders replaces the library; per-folder manual order and added dates are keyed separately, so switching back restores them.
- **Folder watching is wired but not consumed:** `main.cjs` watches the folder and emits `music-folder-changed`, and `preload.cjs` exposes `onMusicFolderChanged`, but `music.js` does not subscribe; external additions/removals appear after a manual refresh/rescan or the next launch (an error-triggered rescan also reconciles).
- **Manual sort only via queue/library drag:** drag reordering only applies while `sortMode === 'manual'`; `title` and `date-added` recompute order. Swiping a row in the library removes it from the queue, not from the folder or library.
- **Shuffle and repeat are exclusive:** turning shuffle on turns repeat off; picking repeat turns shuffle off. Repeat modes are `all` and `one` (plus `off`).
- **Search is Unicode-normalized but field-scoped:** accents/case are ignored, yet a field-prefixed clause only checks that field; lyrics are the heaviest-weight field and are empty if `includeLyrics` is false. Fuzzy matching is bounded to Damerau–Levenshtein distance ≤ 1 for 4–7 characters and ≤ 2 for 8+ characters; shorter queries require exact/prefix/substring.
- **Metadata indexing is incremental:** until background indexing finishes, title sort/search/recommendations use filename-derived titles and partial fields; the queue refreshes periodically as data arrives.
- **Artwork:** only the first embedded picture or a folder image whose base name is exactly `cover`, `folder`, `album`, or `front` with `.jpg/.jpeg/.png/.webp/.avif` is used; data URLs can be large for many tracks, though requests are pooled (2 workers) and cached per track.
- **Mini mode constraints:** resizing is limited to 340 × 88 (optionally +176 px for the queue) and non-resizable/non-maximizable while mini; the window is re-centred in the current display's work area on every mode switch rather than restored to its previous position.
- **Recommender scope:** local hybrid heuristics, not a hosted model; up to 3000 tracks, 4000 transitions and 10 results per request. It skips recent repeats for libraries over 40 tracks and avoids duplicate titles. Deleting `localStorage` resets all learned taste. Stats grow with listening history with no user-facing reset control documented in the UI.
- **No export/import:** playlists, favorites, stats and settings are not exported or synced between machines; `.m3u`/`.pls` files are not read or written.
- **Visualizer dependencies:** requires Web Audio; if constructing the audio graph throws, the visualizer is skipped silently. `prefers-reduced-motion` disables flow/wobble/peak caps and slows bar motion; the canvas is hidden in mini mode while edge CSS variables still respond.
- **Lyrics:** lyrics are indexed for search and never displayed as synchronized/unsynchronized lyrics; there is no lyrics pane.
- **No equalizer, ReplayGain, or gapless playback controls** are implemented in this module; volume is applied directly to the HTML audio element in 2% keyboard steps.
- **Window scale is fixed:** UI zoom is always 1.10 for music in normal mode (1 in mini); it is not user-adjustable.

---

## 11. Tests and verification

No automated test covers MyMusic. The repository's three Node tests (`tests/caption-logic.test.cjs`, `tests/captions-engine.test.cjs`, `tests/captions.test.mjs`) target MyCinema captions only.

Verification on 21 December 2026 was a static source review of:

- `src/MyMusic/music.js` — state, scan/reconcile, sort order and added dates, playback/resume, queue composition, swipe/wheel gesture thresholds, search parsing/scoring/fuzzy matching, playlists, favorites, visualizer, mini-mode functions, keyboard shortcuts and event wiring.
- `src/MyMusic/recommendation.js` — limits, field and base weights, stat/transition persistence and pruning, skip detection, hybrid blending, cold-start boosts, daily jitter, MMR reranking, 400 ms model cache.
- `src/MyMusic/music.html` — script order, CSP, static element ids referenced from `music.js`.
- `src/utilities/main.cjs` — `scanFolder`, `watchMusicFolder`, `choose-folder`, `scan-folder`, `track-info`, `track-search-info`, `set-app-mode`, `get-mini-mode`, `set-mini-mode`, `set-mini-queue`, `window-close`, `window-minimize`, `open-default-apps`.
- `src/utilities/preload.cjs` — exposed MyMusic bridge methods.
- `src/utilities/mode.js` — default `music` app mode.

No runtime session, audio playback, or UI interaction was executed for this part; behavior statements above reflect the code paths as written.

---

## 12. Source file map

| File | Role |
| --- | --- |
| `src/MyMusic/music.js` | Entire renderer player: library/state, scan reconciliation, metadata indexing, playback/queue logic, playlists/favorites, search, gestures, visualizer, mini mode, keyboard shortcuts, recommender integration |
| `src/MyMusic/recommendation.js` | On-device hybrid recommender: limits, listening stats/transitions persistence, feature components, cold-start weighting, MMR reranking, model cache |
| `src/MyMusic/music.html` | MyMusic markup, inline styles, CSP, and script loading order (`recommendation.js` then `music.js`) |
| `src/utilities/main.cjs` | Main process: music folder scan/watch, metadata IPC, window presets, mini-mode/queue sizing, default-app registration, window controls |
| `src/utilities/preload.cjs` | `window.player` allowlisted bridge including the MyMusic methods and `music-folder-changed` listener |
| `src/utilities/mode.js` | App-mode resolution from `?app=` / `data-app-mode`, defaulting to `music` |

---

# Part II — MyCinema Live Captions

**App:** MyCinema (MyPlayer suite) — MyCinema player  
**Version:** 1.6.12  
**Platform:** Windows (Electron `^45.1.0`, x64)  
**Scope:** On-device live captions for videos that have no subtitle file  
**Last verified:** 21 December 2026

Live Captions is a MyCinema feature that listens to a video file's audio, runs speech recognition locally with Whisper, and draws timed English captions over playback. It requires no subtitle file, no account and no cloud service. After the speech engine and one Whisper model are downloaded, caption generation works offline.

This report covers the desktop implementation only. The phone implementation is a separate native engine with a similar flow.

---

## 13. At a glance

| Item | Detail |
| --- | --- |
| Where it appears | MyCinema player (subtitles/settings panel) and the MyCinema library Settings panel |
| Default state | Off |
| Recognition model | Whisper via `whisper-cli.exe` (whisper.cpp) |
| Available models | **Fast** = `whisper-base` (~150 MB) · **Accurate** = `whisper-small` (~370 MB) |
| Audio decode | FFmpeg → 16 kHz mono 32-bit float PCM |
| Speech detection | Energy-based `SpeechSegmenter`; segments up to ~25 seconds |
| Output | Timed cues `{ start, end, text }` in seconds, streamed to an HTML subtitle overlay |
| Caption cache | Per-video/per-model/per-mode JSON cache; cues plus covered time ranges |
| Network use | One-time engine downloads + selected model download; nothing is uploaded |
| Process split | Main process runs the engine; renderer controls the session and draws cues |
| Entry point | `src/utilities/captions.cjs` (engine), `src/MyCinema/CinemaPlayer/captions.js` (renderer) |

---

## 14. Models and engine components

### 14.1 Whisper models

Defined in `MODELS` in `src/utilities/captions.cjs`:

| UI label | Model ID | Whisper model | Approx. size | Download URL | Intended use |
| --- | --- | --- | --- | --- | --- |
| **Fast** | `whisper-base` | Whisper base (`ggml-base.bin`) | ~150 MB | `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin` | Quickest; fine for clear English speech |
| **Accurate** | `whisper-small` | Whisper small (`ggml-small.bin`) | ~370 MB | `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin` | Much better for Japanese and Korean; needs a fast PC |

- The default settings are `{ mode: 'off', model: 'whisper-base' }`.
- The UI shows a hint recommending **Accurate** whenever Japanese → English or Korean → English is selected.
- The number shown in the UI (“One-time download of about 150 MB / 370 MB. Captions then work offline.”) is the model size only. The speech engine binaries are downloaded separately the first time.
- Downloading a model also installs the engine if it is missing. A missing engine alone displays: `The speech engine downloads with the first model.`

### 14.2 Speech engine binaries

| Tool | Source | Where it is installed |
| --- | --- | --- |
| `whisper-cli.exe` (whisper.cpp v1.8.3, Windows x64) | `https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip` | `<userData>/captions/bin/whisper/` (ZIP unpacked there; `whisper-cli.exe` is located recursively) |
| `ffmpeg.exe` (FFmpeg 9.1 essentials build) | `https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip` | `<userData>/captions/bin/ffmpeg.exe` (found inside the extracted archive and copied there) |

`<userData>` is Electron's `app.getPath('userData')`.

ZIP extraction tries Windows' built-in `tar -xf` first and falls back to PowerShell `Expand-Archive`. The engine is considered ready only when both `whisper-cli.exe` and `ffmpeg.exe` exist.

---

## 15. Modes

Modes are defined in `CAPTION_MODES` in `src/MyCinema/CinemaPlayer/captions.js`:

| Mode value | UI label | Whisper language (`-l`) | Whisper task | Flag passed to `whisper-cli` |
| --- | --- | --- | --- | --- |
| `off` | Off | — | — | No session starts |
| `en` | English | `en` | `transcribe` | No `-tr` flag |
| `ja` | Japanese → English | `ja` | `translate` | `-tr` |
| `ko` | Korean → English | `ko` | `translate` | `-tr` |
| `auto` | Auto-detect → English | `auto` (empty language sent from renderer, engine maps it to `auto`) | `translate` | `-tr` |

The engine's `start()` validation accepts language values `''`, `en`, `ja`, `ko`, `zh`, `es`, `fr`, `de` and `hi`, and tasks `transcribe` or `translate`. Only the five modes above are exposed in the UI. For `auto`, Whisper detects the spoken language and translates the result to English because the task is `translate`.

Settings are saved in renderer `localStorage` under the key `mycinema-caption-settings` as JSON containing `mode` and `model`. Both the player window and the library settings window read and write this key and stay in sync through `storage` events. Invalid mode values normalize back to `off`; an empty model falls back to `whisper-base`.

---

## 16. End-to-end flow

```
Video file (local)
   │
   ▼
FFmpeg (main process)
   │  decode selected audio track, ahead of the playhead
   │  16 kHz mono, 32-bit float PCM (f32le)
   ▼
SpeechSegmenter  (caption-logic.cjs)
   │  energy/voice activity detection on 30 ms frames
   │  keeps speech runs, drops silence, splits runs ≤ ~25 s
   ▼
Temporary WAV per speech segment (16 kHz, mono, 16-bit PCM)
   │
   ▼
whisper-cli.exe with selected Whisper model
   │  -oj JSON output, transcribe or translate
   ▼
CaptionText.clean + cuesFromWhisper + CaptionText.toCues
   │  removes noise/hallucinations, splits sentences, wraps at 84 chars,
   │  assigns proportional timings, returns { start, end, text }
   ▼
IPC event: captions-cues  →  renderer LiveCaptions  →  SubtitleTrack.merge
   │
   ▼
SubtitleTrack.update(currentTime) on playback ticks
   │
   ▼
#subtitleLayer  →  <div class="subtitle-line"> active cue(s)
```

The same cue list and covered time ranges are written to a per-video cache file while processing, so replaying or seeking back into an already-captioned range shows cues from cache.

---

## 17. How it works, stage by stage

### 17.1 Session start

1. The video window loads a video and calls `startLiveCaptions({ fresh: true })` after playback info is available.
2. `startLiveCaptions()` in `CinemaPlayer.js` reads the current playhead and duration, then calls `liveCaptions.start(item, position, { audioTrack, fresh, duration })`.
3. The renderer `LiveCaptions` controller:
   - returns immediately if the mode is `off`;
   - refreshes engine/model status from the main process if it has not loaded it yet;
   - checks whether the chosen model is installed. If not, the phase becomes `needs-model` and no backend session starts;
   - calls `window.player.startCaptions({ id, path, model, language, task, from, duration, audioTrack, sendCached })`;
   - sets the overlay track to live mode with `subtitles.beginLive('Live captions')` when `fresh` is true.
4. The main process validates the request (video path, known model, supported language and task, non-negative start, positive duration, optional positive integer audio track), stops any previous session, creates a new session ID, and runs it asynchronously.
5. `startCaptions` resolves with `{ session: <id> }`. Cue/state events that arrived before the response are buffered by the renderer until the response arrives, then replayed.

Only the video window may start caption sessions or update the caption playhead. Status, model download, delete and stop requests are accepted from the main window or video window; other senders are rejected.

### 17.2 Model and engine download

`CaptionEngine.downloadModel(modelId, sender)` manages installation:

1. Rejects an unknown model or a second concurrent download.
2. Builds download jobs only for missing pieces:
   - `whisper.zip` if `whisper-cli.exe` is missing;
   - `ffmpeg.zip` if `bin/ffmpeg.exe` is missing;
   - `model.bin` if the selected model is missing.
3. Sends `HEAD` requests to probe each file size for progress reporting.
4. Downloads into `<target>.part` files and emits `captions-model-progress` events with `{ model, received, total }` (bytes) at most about every 120 ms.
5. Download behavior:
   - resumes partial files using HTTP `Range` requests;
   - retries up to 4 attempts with short backoff (`650 ms × attempt`);
   - aborts a stream after 20 seconds without data so a silent stall is retried/resumed;
   - supports cancellation through an `AbortController`; cancellation reports `Download cancelled`.
6. Installs each completed job:
   - removes and re-extracts `whisper/`, verifying `whisper-cli.exe` exists;
   - extracts FFmpeg to a temporary folder, locates `ffmpeg.exe`, copies it to `bin/ffmpeg.exe`, and removes the temporary files;
   - renames the model `.part` file to `models/<model-id>/model.bin`.
7. Returns refreshed engine status. The renderer clears its download state and, if captions are enabled in the player, starts captioning with the new model.

Deleting a model removes `<userData>/captions/models/<model-id>/` recursively. It does not remove the shared engine binaries or existing cached caption files.

The download row stays available even while the mode is `off` whenever the selected model is missing or the engine is unavailable, so a model can be pre-downloaded before enabling captions. While a download is running, the same button becomes **Cancel** and a progress bar fills from `received / total`.

### 17.3 Audio decoding and look-ahead

For each caption session the engine starts FFmpeg with:

```
-hide_banner -loglevel error -nostdin
-ss <start> -i <video path>
[-t <stop - start>]
-vn -sn -dn
[-map 0:a:<audioTrack - 1>?]
-ac 1 -ar 16000 -f f32le pipe:1
```

- Audio is decoded from the local file directly, not captured from speakers or a microphone.
- Output is 16 kHz mono 32-bit float PCM, matching Whisper's expected input.
- If the viewer selected an audio track, the engine maps it with `0:a:<track - 1>` because mpv numbers audio tracks from 1 among audio streams, while FFmpeg's audio specifier is zero-based. If no track is supplied, FFmpeg's default audio stream is decoded.
- The renderer reports the playhead about once per second via `updateCaptionPlayhead({ position })`.
- The main engine updates `session.playhead` and wakes any waiting loops.
- While decoding, if the next audio chunk is more than **60 seconds ahead** of the playhead (`LOOKAHEAD_SEC = 60`), the engine pauses reading from FFmpeg and emits a `captions-state` event with state `ahead`. When the playhead moves, processing resumes. This is why the phase can alternate between `running` and `ahead`, and why captions can appear before the corresponding video reaches them once recognized.
- A periodic `running` state event is emitted about every 2 seconds with `position` set to the processed-up-to time inside the current decode range.

### 17.4 Speech segmentation

`SpeechSegmenter` in `src/utilities/caption-logic.cjs` is an energy-based voice activity detector. It is fed the float PCM stream and emits complete speech segments through `onSegment(startSec, samples)`.

Constants and behavior:

| Constant | Value | Meaning |
| --- | --- | --- |
| `FRAME` | 480 samples | 30 ms frame at 16 kHz |
| `PRE_ROLL` | 8 frames | ~240 ms kept before a speech run starts |
| `START_RUN` | 3 voiced frames in a row | Opens a speech segment (~90 ms) |
| `END_SILENCE` | 17 quiet frames | Closes the segment after ~510 ms of quiet |
| `KEEP_TAIL` | 6 frames | Keeps up to ~180 ms of quiet tail after the last speech |
| `MAX_FRAMES` | 833 frames | ~24.99 seconds, below Whisper's 30-second window |
| `CUT_WINDOW` | 150 frames | Looks for the quietest frame in the last ~4.5 seconds when a run hits `MAX_FRAMES` |
| `MIN_VOICED` | 8 frames | Drops speech runs shorter than ~240 ms |
| `FLOOR_DB` / `MARGIN_DB` | -48 dB / 9 dB | Minimum threshold and margin above the adaptive noise floor |

Details:

- Each 30 ms frame is scored by RMS energy in dB.
- The noise floor adapts: it follows dips instantly and rises slowly (`+0.01 × (dB − noiseFloor)`), clamped between -70 dB and -35 dB.
- A frame is voiced when its level is above `max(noiseFloor + 9 dB, -48 dB)`.
- When a segment reaches the maximum length, it is cut at the quietest frame in the recent window, and the rest stays in the active segment, so no segment exceeds Whisper's window.
- `processedUntil` reports the time up to which audio has either been handed to Whisper or judged silent. This drives cache coverage.
- `flush()` closes any open segment at end of stream. Segments shorter than 0.1 seconds are skipped before recognition.

### 17.5 Whisper recognition

For each segment, the main process:

1. Writes the segment samples to a temporary 16-bit mono PCM WAV file in `<userData>/captions/tmp/` (`float32ToWav`).
2. Runs `whisper-cli.exe` with:
   - `-m <modelPath>`
   - `-f <segment WAV>`
   - `-l <language or auto>`
   - `-tr` when the task is `translate`
   - `-oj` to write JSON output
   - `-of <output base>`
   - `-np`
   - `-t <threads>` where threads = `max(2, min(8, CPU cores − 2))`
   - `-ng` (no GPU)
3. Reads `<output base>.json`. If it cannot be parsed, that segment yields no cues rather than failing the session.
4. Deletes the temporary WAV and JSON files in a `finally` block.

A non-zero `whisper-cli` exit emits a session error containing the last stderr line when available. While Whisper runs for a segment, the FFmpeg stream is paused because segment draining is awaited.

### 17.6 Cleanup and cue building

Whisper JSON contains a `transcription` array. Each item looks conceptually like:

```json
{
  "offsets": { "from": 200, "to": 2400 },
  "text": " Hello there."
}
```

Offsets are milliseconds relative to the start of that audio segment.

`cuesFromWhisper(json, startSec, durationSec)` converts the items and `CaptionText` cleans/builds them:

1. **Extract text** — `CaptionText.clean(raw)`:
   - collapses whitespace and trims;
   - rejects empty text, punctuation/symbol-only text, and lines containing only music symbols such as `♪`, `♬`, `♫`;
   - rejects short bracketed annotations such as `[Music]`, `(laughs)`, `（…）`, `【…】` (up to 30 characters inside brackets);
   - rejects known Whisper repetition loops:
     - 8 or more space-separated words where 25% or fewer are distinct (for example repeated “ha ha ha …”);
     - unspaced text of 24+ characters made mostly of one short repeated unit (1–6 characters).
2. **Deduplicate within the segment** — consecutive items with the same cleaned text are skipped.
3. **Convert offsets to absolute times**:
   - offsets are converted from milliseconds to seconds and added to `startSec`;
   - cues are clamped to the segment end (`startSec + max(0.1, durationSec)`);
   - if offsets are missing or invalid (`to <= from`), the whole segment span is used as a fallback;
   - cues with non-positive duration are dropped.
4. **Split and time text** — `CaptionText.toCues(text, cueStart, cueEnd)`:
   - splits text into sentences after `.`, `!`, `?`, `。`, `！`, `？` or `…` (with optional whitespace);
   - drops empty sentences;
   - greedily packs sentences into chunks of at most **84 characters** (`MAX_CHARS`);
   - wraps longer sentences on spaces, or hard-splits long unspaced words/scripts (for example Japanese or Korean run-ons) at 84 characters;
   - divides the cue time span among chunks in proportion to each chunk's character count; the span is at least 0.5 seconds (`Math.max(end - start, 0.5)`);
   - chunks are contiguous: each starts where the previous ends, and the last ends at `start + span`.

The result is a list of cues:

```js
{ start: 100.2, end: 102.4, text: "Hello there." }
```

### 17.7 Streaming cues to the player

Each recognized segment immediately emits an IPC event to the requesting window:

```js
// channel: captions-cues
{
  session: 7,
  cues: [
    { start: 100.2, end: 102.4, text: "Hello there." }
  ]
}
```

On the renderer side, `LiveCaptions`:

- ignores events whose `session` does not match the current session;
- on `captions-cues`, passes the array to `SubtitleTrack.merge(cues)` and updates its `reached` position for cues near the current playhead;
- on `captions-state`, updates its visible phase/message/position;
- calls `onChange` so the status text and any settings panels re-render.

`SubtitleTrack.merge()`:

- validates each cue (`text` is a string, `end > start`);
- deduplicates with a key of `round(start × 100) + ":" + text`;
- appends new `{ start, end, text }` cues;
- re-sorts by `start`;
- resets its cursor.

### 17.8 Overlay rendering

Live captions do not use mpv's subtitle renderer. They are drawn in the player's HTML subtitle layer:

```html
<div class="subtitle-layer" id="subtitleLayer" aria-live="off"></div>
```

On playback progress ticks, `CinemaPlayer.js` calls `liveCaptions.tick(current)` and `subtitleTrack.update(current)` for the active playback position. `SubtitleTrack.update(time)`:

- keeps a cursor near the playhead and walks forward/back as needed, so seeking works in both directions;
- finds all cues where `start <= time <= end`;
- does nothing if the active cue set is unchanged;
- otherwise replaces the layer's children with one `<div class="subtitle-line">` per active cue, or clears the layer when no cue is active.

Subtitle appearance settings apply to the overlay as well:

- position: **Top** or **Bottom** — the overlay layer gets the `is-top` class when set to Top;
- size: Small (`0.75`), Medium (`1`), Large (`1.25`), Extra large (`1.5`) — exposed as the `--sub-size` CSS variable on the layer.

The same position/size settings are also passed to mpv for embedded and sidecar subtitles (`setSubtitlePosition`, `setSubtitleScale`), while live captions remain an HTML overlay.

### 17.9 Caching and coverage

The engine stores caption work per video in `<userData>/captions/cache/<sha1>.json`.

The cache key is a SHA-1 hash of:

```
<resolved lower-cased file path>|<file size>|<file mtime>|<audio track or "">|<model id>|<language>|<task>
```

If the file cannot be stat'ed, the raw file path is used instead of path/size/mtime. This means a different track, model, language mode, task, or a modified video file gets a separate cache entry.

JSON format:

```json
{
  "cues": [
    { "s": 100.2, "e": 102.4, "t": "Hello there." }
  ],
  "covered": [
    [0, 42.5],
    [80, 121.2]
  ]
}
```

- `s` / `e` are cue start/end in seconds; `t` is the text.
- `covered` is a merged list of `[from, to]` time ranges that have already been captioned (or judged silent).

At session start:

1. The engine loads the cache if present.
2. If `sendCached` is true and cached cues exist, it emits them immediately as a `captions-cues` event before decoding anything.
3. It starts from the requested `from` time and walks through uncovered spans:
   - `firstUncovered(from)` finds the first time at or after `from` not covered yet;
   - if that time is within 0.5 seconds of the video duration, captioning is complete;
   - `nextCoveredStart(start, duration)` finds where the next already-covered span begins;
   - `#decodeRange` decodes and recognizes only that uncovered range;
   - the loop then continues to the next uncovered gap.
4. During decoding, `Coverage` is updated as the segmenter advances (`processedUntil`) and cache is saved periodically (at most every 8 seconds) and in the session's `finally` block. Saves are written atomically: write to `<cache>.tmp`, then rename.

New-video starts and mode/model restarts use `fresh: true` (`sendCached: true`), which clears the live overlay track and replays cached cues. Seeks outside the already-handled range use `fresh: false` (`sendCached: false`), keeping existing cues visible without replaying the whole cache.

### 17.10 Playback, seeking and track changes

- **Normal progress:** about once per second while a caption session is active, the renderer sends `updateCaptionPlayhead({ position })`. The engine uses this as the throttling reference for its 60-second look-ahead. The renderer also calls `subtitleTrack.update(time)` each tick to draw the active cue.
- **Seeking:** `noteCaptionSeek(position)` passes the new time to `liveCaptions.seeked(time)`, debounced 400 ms. If the target lies inside `[runFrom − 0.25, reached + 0.25]` and the session is not in error, it only sends a playhead tick. Otherwise it restarts the caption session at the new position with `fresh: false` and `sendCached: false`.
- **Changing audio track:** selecting another audio track updates `captionAudioTrack` and restarts live captions from the current playhead with `fresh: true` if a caption session is active. Selecting “Audio Off” passes no track, so the engine falls back to FFmpeg's default audio stream.
- **Selecting a subtitle track:** choosing an embedded or external subtitle track calls `disableCaptionsForSubtitle()`, which saves mode `off`, stops live captions and clears the live overlay. This prevents generated captions from mixing with a chosen subtitle track. Turning subtitles back off does not automatically re-enable live captions; the viewer selects a caption mode again.
- **Turning live captions off:** choosing Off in the mode control stops the session and clears the live overlay. If the overlay is showing a file subtitle track, `stop()` leaves it untouched because it only unloads when `subtitles.source === 'live'`.
- **Changing mode or model in the player:** changing to a non-Off mode restarts captions from the current playhead (`fresh: true`). Changing the model while a mode is active also restarts. If the newly selected model is not installed, the phase becomes `needs-model`.
- **Closing the video window:** main process calls `captionEngine?.stop()` when the video window closes.
- **Quitting the app:** `before-quit` calls `captionEngine?.shutdown()`, which cancels any active download and stops the active session.

---

## 18. Output reference

### 18.1 Cue object

Everywhere in the renderer and IPC events, a cue is:

```js
{
  start: Number, // seconds, from start of video
  end: Number,   // seconds, > start
  text: String   // cleaned, wrapped caption text
}
```

Example:

```json
{ "start": 12.48, "end": 15.12, "text": "No subtitle file? Let MyCinema listen." }
```

### 18.2 IPC events (main → renderer)

| Event channel | Preload listener | Payload |
| --- | --- | --- |
| `captions-cues` | `onCaptionCues(callback)` | `{ session, cues: [{ start, end, text }] }` |
| `captions-state` | `onCaptionState(callback)` | `{ session, state, position?, message? }` |
| `captions-model-progress` | `onCaptionModelProgress(callback)` | `{ model, received, total }` (bytes) |

State values emitted by the engine:

| State | When emitted | Extra fields |
| --- | --- | --- |
| `loading` | Session started, before cache load/decoding | — |
| `running` | After setup and about every 2 seconds during decoding | `position` (processed-up-to seconds) |
| `ahead` | Decoding paused because it is more than 60 seconds ahead of playhead | `position` (current playhead) |
| `done` | All uncovered ranges through duration have been processed | — |
| `error` | Model/engine missing, decode failure, Whisper failure, cancellation-related setup error, etc. | `message` (human-readable) |

If a session is cancelled by a stop/restart, the engine does not emit an error event for that cancelled run.

### 18.3 Status object

`caption-status` returns:

```json
{
  "available": true,
  "models": [
    { "id": "whisper-base", "label": "Fast", "note": "Whisper base — quickest, fine for clear English speech", "approxMb": 150, "installed": true },
    { "id": "whisper-small", "label": "Accurate", "note": "Whisper small — much better for Japanese and Korean, needs a fast PC", "approxMb": 370, "installed": false }
  ]
}
```

When the engine tools are not installed, `available` is `false` and `reason` is `"The speech engine downloads with the first model."` If the bridge is unavailable in the renderer, the status falls back to `{ available: false, reason: 'Live captions are unavailable in this window.', models: [] }`.

### 18.4 Renderer state and visible status text

`LiveCaptions` phases are `off`, `needs-model`, `loading`, `running`, `ahead`, `done`, `error`. `describeCaptionState(captions, config)` maps them to the text shown in the player and settings panels:

| Condition | Text shown |
| --- | --- |
| Mode is `off` | `Off` |
| Renderer bridge unsupported | `Unavailable` |
| Phase `off` while mode is on | `Starts when a video plays` |
| Phase `needs-model` | `Download a model to start` |
| Phase `loading` | `Loading the speech model…` |
| Phase `running` with no cues yet | `Listening…` |
| Phase `running` with cues | `Captioning · N lines` |
| Phase `ahead` | `Captions are ahead of playback` |
| Phase `done` | `Complete · N lines` |
| Phase `error` | Error message, or `Captions stopped` |
| Any other phase | `Starting…` |

The library settings window uses a shorter summary (`Off`, `Download a model to start`, mode label + model, etc.) while sharing the same settings and download flow.

---

## 19. Storage layout

Under `<userData>/captions/`:

```
captions/
├─ bin/
│  ├─ ffmpeg.exe
│  └─ whisper/
│     └─ ... (whisper.cpp release files, including whisper-cli.exe)
├─ models/
│  ├─ whisper-base/
│  │  └─ model.bin
│  └─ whisper-small/
│     └─ model.bin
├─ cache/
│  └─ <sha1>.json          # cues + covered ranges per video/model/mode/track
└─ tmp/
   ├─ whisper.zip.part     # transient during download
   ├─ ffmpeg.zip.part      # transient during download
   ├─ seg-<id>.wav         # transient segment audio
   └─ seg-<id>.json        # transient Whisper output
```

Transient segment WAV/JSON files are deleted after each segment; temporary download files are removed as jobs finish. Old cache files are not pruned by the caption engine itself.

Renderer preferences live in `localStorage` under `mycinema-caption-settings` (shared by the player and library windows).

---

## 20. Renderer bridge, IPC and main-process wiring

### 20.1 Preload API (`src/utilities/preload.cjs` → `window.player`)

| Method | IPC channel | Purpose |
| --- | --- | --- |
| `captionStatus()` | `caption-status` | Read engine availability and model list/installed flags |
| `downloadCaptionModel({ model })` | `caption-model-download` | Download/install engine tools and the selected model; progress via event |
| `cancelCaptionDownload()` | `caption-model-cancel` | Cancel the active download |
| `deleteCaptionModel({ model })` | `caption-model-delete` | Delete an installed model folder and return refreshed status |
| `startCaptions(params)` | `captions-start` | Start a session; resolves `{ session }` |
| `updateCaptionPlayhead({ position })` | `captions-playhead` | Update look-ahead reference |
| `stopCaptions(params)` | `captions-stop` | Stop the active session |
| `onCaptionCues(cb)` | listens to `captions-cues` | Subscribe to cue batches |
| `onCaptionState(cb)` | listens to `captions-state` | Subscribe to session state changes |
| `onCaptionModelProgress(cb)` | listens to `captions-model-progress` | Subscribe to download byte progress |

`captionInvoke()` strips Electron's `Error invoking remote method '...'` prefix and the `CaptionException:` prefix so the renderer receives the engine's own readable message.

### 20.2 Main process (`src/utilities/main.cjs`)

- Lazily creates a single `CaptionEngine` through `getCaptionEngine()` on the first caption IPC call.
- Registers `ipcMain.handle` handlers for all channels listed above.
- Validates sender windows:
  - `captionEventAllowed(event)` permits the main window or the video window for status, model download/cancel/delete and stop;
  - `captionVideoAllowed(event)` permits only the video window for `captions-start` and `captions-playhead`.
- On video window close, calls `captionEngine?.stop()`.
- On `before-quit`, calls `captionEngine?.shutdown()`.

### 20.3 Settings UI

- **Player Subtitles panel (`CinemaPlayer.html` + `CinemaPlayer.js`):** caption status text, language-mode options, model options, tip/hint line, download/progress row and Cancel button.
- **Library Settings panel (`cinema.html` + `cinema.js`):** a Captions section with the same status, mode/model options and download/progress controls. The library window only manages settings and downloads; it uses the shared `LiveCaptions` controller with a no-op subtitle track because playback sessions belong to the player window.
- **Shared state sync:** both windows read `mycinema-caption-settings` and listen for `storage` events so mode/model changes made in one window are picked up in the other.

---

## 21. Security, privacy and control boundaries

- All decoding, segmentation and recognition happen locally in subprocesses started by the Electron main process.
- No caption text, audio or video frames are uploaded anywhere by the caption code. Network requests are only the engine/model download URLs and their `HEAD` size probes.
- Model/engine downloads are only accepted from the main or video window; caption sessions can only be started from the video window.
- Captions are generated only while a video is open; closing the video window stops the engine session.
- Settings and cached cues are stored locally in `localStorage` and `<userData>/captions/`.

---

## 22. Known limits and behavior notes

- **First use needs internet:** engine tools and the selected model are downloaded on demand. After that, caption generation is fully offline.
- **Download size:** the model's displayed size (150 MB Fast / 370 MB Accurate) excludes the one-time `whisper.cpp` and FFmpeg archives/tools. Total first-time download is larger than the model figure alone.
- **CPU only:** `whisper-cli` is launched with `-ng` (no GPU) and 2–8 CPU threads. Slow machines may take time to build the initial look-ahead; the `ahead` phase means processing is waiting on playback rather than failing.
- **Speech-oriented:** Whisper is designed for speech. Music, loud noise or singing can produce stray or invented text. The cleaner drops common hallucinations (music notes, bracketed tags, repeated loops) but cannot remove every inaccurate line.
- **Forced language modes:** selecting Japanese → English forces `-l ja -tr`; selecting Korean → English forces `-l ko -tr`. If the audio is a different language, captions may be wrong. Auto-detect lets Whisper choose the language and translates to English.
- **Codec/container dependency:** FFmpeg must be able to decode an audio stream in the file. If no audio can be read, the session ends with a readable error such as “This video's audio could not be read”.
- **No mixing with subtitle tracks:** choosing a subtitle file/embedded track disables live captions, and live captions are drawn in a separate HTML overlay rather than through mpv's subtitle renderer.
- **Cache scope:** cache is tied to file path, size, mtime, audio track, model, language and task. Editing/replacing the video file or changing any of those creates a different cache key; old cache entries are left in place.
- **One active engine session:** starting a new session stops any previous one; a cancelled session's in-flight FFmpeg and Whisper child processes are killed and pending sleeps are woken.
- **No caption transcription export:** the feature streams cues to the overlay and caches them locally; there is no SRT/VTT export path in the caption modules.

---

## 23. Tests and verification

Verified on 21 December 2026 with Node.js:

```powershell
node tests/caption-logic.test.cjs   # passed
node tests/captions-engine.test.cjs # passed
node tests/captions.test.mjs        # passed
```

Coverage highlights:

- **`caption-logic.test.cjs`** — speech segmenter behavior (pre-roll, silence gaps, max segment length, short-blip filtering), `CaptionText.clean` noise/repetition filtering, sentence splitting and 84-character cue packing with proportional timing, `Coverage` merge/queries, 16-bit WAV generation, and Whisper JSON conversion (including missing/invalid offsets and duplicate suppression).
- **`captions-engine.test.cjs`** — fresh-install status and model metadata, invalid start/download inputs, readable error events, playhead behavior after session end, model install/delete status, missing engine/model error paths, concurrent download guard, cancellation flag/abort, and shutdown cleanup.
- **`captions.test.mjs`** — mode/default settings and normalization, SRT/VTT parsing and `SubtitleTrack` rendering, live session start payload (language, task, track, duration), session filtering, cue merge/dedupe/rendering, throttled playhead ticks, seek restart logic, download progress/cancel handling, model deletion, missing-model and unsupported-bridge degradation.

---

## 24. Source file map

| File | Role |
| --- | --- |
| `src/utilities/captions.cjs` | Main-process `CaptionEngine`: model/tool downloads, FFmpeg and Whisper processes, session lifecycle, coverage cache, state/progress/cue events |
| `src/utilities/caption-logic.cjs` | Pure logic: `SpeechSegmenter`, `CaptionText`, `Coverage`, `float32ToWav`, `cuesFromWhisper`, constants and `CaptionException` |
| `src/MyCinema/CinemaPlayer/captions.js` | Renderer `LiveCaptions` controller, `CAPTION_MODES`, defaults/normalization, status text helper |
| `src/MyCinema/CinemaPlayer/subtitles.js` | `SubtitleTrack` cue store and HTML overlay renderer; SRT/VTT parser for file subtitles |
| `src/MyCinema/CinemaPlayer/CinemaPlayer.js` | Player integration: starting/stopping, playhead ticks, seek/track handling, settings panel, download UI |
| `src/MyCinema/CinemaPlayer/CinemaPlayer.html` | Player subtitle overlay and Live captions settings controls |
| `src/MyCinema/CinemaPlayer/CinemaPlayer.css` | Overlay and caption settings styling |
| `src/MyCinema/cinema.js` | Library settings: caption mode/model, model download/delete, `localStorage` + `storage` sync |
| `src/MyCinema/cinema.html` | Library Captions settings section |
| `src/utilities/main.cjs` | Caption IPC handlers, sender checks, lifecycle shutdown |
| `src/utilities/preload.cjs` | `window.player.caption*` bridge and event subscriptions |
| `tests/caption-logic.test.cjs` | Unit tests for pure caption logic |
| `tests/captions-engine.test.cjs` | Tests for main-process engine status/errors/download guards |
| `tests/captions.test.mjs` | Tests for renderer controller, settings, subtitles track and seek/download behavior |

<!-- APPEND -->
