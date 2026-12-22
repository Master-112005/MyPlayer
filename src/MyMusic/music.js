const audio = document.getElementById('audio');
const $ = id => document.getElementById(id);
const ui = {
  searchButton: $('searchButton'), searchInput: $('searchInput'), modeToggle: $('modeToggle'), minimizeButton: $('minimizeButton'), closeButton: $('closeButton'), miniMuteButton: $('miniMuteButton'), playerBackButton: $('playerBackButton'),
  playButton: $('playButton'), previousButton: $('previousButton'), nextButton: $('nextButton'),
  playbackOptions: document.querySelector('.playback-options'), playbackOptionsButton: $('playbackOptionsButton'), miniPlaybackOptionsButton: $('miniPlaybackOptionsButton'), playbackOptionsMenu: $('playbackOptionsMenu'), shuffleOption: $('shuffleOption'), repeatOptions: [...document.querySelectorAll('[data-repeat-mode]')], queueButton: $('queueButton'), homeButton: $('homeButton'), refreshLibraryButton: $('refreshLibraryButton'),
  favoriteButton: $('favoriteButton'), miniFavoriteButton: $('miniFavoriteButton'), playerAddPlaylistButton: $('playerAddPlaylistButton'), seekBar: $('seekBar'), volumeBar: $('volumeBar'), volumeMuteButton: $('volumeMuteButton'),
  volumeValue: $('volumeValue'), currentTime: $('currentTime'), duration: $('duration'),
  trackTitle: $('trackTitle'), trackArtist: $('trackArtist'), trackCount: $('trackCount'), libraryLabel: $('libraryLabel'),
  artwork: $('artwork'), artworkWrap: $('artworkWrap'), visualizer: $('visualizer'), queuePanel: $('queuePanel'), queueList: $('queueList'),
  toast: $('toast'), homeTitle: $('homeTitle'), homeShortcuts: $('homeShortcuts'), homeLibrary: $('homeLibrary'), sortToolbar: $('sortToolbar'), sortBy: $('sortBy'), sortPickerButton: $('sortPickerButton'), sortPickerValue: $('sortPickerValue'), sortPickerOptions: $('sortPickerOptions'), settingsView: $('settingsView'),
  playlistGrid: $('playlistGrid'), homeSongCount: $('homeSongCount'), favoriteSongCount: $('favoriteSongCount'), recommendationSongCount: $('recommendationSongCount'), recommendationPreview: $('recommendationPreview'), recommendationsCard: $('recommendationsCard'), homeNotes: $('homeNotes'), homeSearch: document.querySelector('.home-search'), homeSearchButton: $('homeSearchButton'), homeRefreshButton: $('homeRefreshButton'), homeCreatePlaylistButton: $('homeCreatePlaylistButton'), homeSettingsButton: $('homeSettingsButton'), homeHomeButton: $('homeHomeButton'), playlistBackButton: $('playlistBackButton'), homeCloseButton: $('homeCloseButton'), homeMinimizeButton: $('homeMinimizeButton'), settingsFolderButton: $('settingsFolderButton'), settingsRescanButton: $('settingsRescanButton'), defaultAudioButton: $('defaultAudioButton'),
  allSongsCard: $('allSongsCard'), favoritesCard: $('favoritesCard'), playlistDialog: $('playlistDialog'), playlistForm: $('playlistForm'), playlistMenuWrap: $('playlistMenuWrap'), playlistMenuButton: $('playlistMenuButton'), playlistMenu: $('playlistMenu'), playlistCoverGrid: $('playlistCoverGrid'), playlistMenuName: $('playlistMenuName'), playlistMenuSave: $('playlistMenuSave'), playlistMenuDelete: $('playlistMenuDelete'), recommendationsToggle: $('recommendationsToggle'),
  playlistName: $('playlistName'), cancelPlaylist: $('cancelPlaylist'), addPlaylistDialog: $('addPlaylistDialog'), addPlaylistForm: $('addPlaylistForm'), playlistChoices: $('playlistChoices'), cancelAddPlaylist: $('cancelAddPlaylist'), confirmationDialog: $('confirmationDialog'), confirmationTitle: $('confirmationTitle'), confirmationMessage: $('confirmationMessage'), nowPlayingPlay: $('nowPlayingPlay'),
  nowPlayingBar: $('nowPlayingBar'), nowPlayingTitle: $('nowPlayingTitle'), nowPlayingArtist: $('nowPlayingArtist'), nowPlayingArt: $('nowPlayingArt'),
  miniQueueButton: $('miniQueueButton'), miniQueuePanel: $('miniQueue'), miniQueueList: $('miniQueueList'), miniQueueClose: $('miniQueueClose'),
  miniRiver: $('miniRiver')
};
let tracks = [];
let folder = localStorage.getItem('musicFolder') || '';
let currentIndex = -1;
let pendingResume = null;
let lastPositionSavedAt = 0;
let sortMode = ['title', 'date-added'].includes(localStorage.getItem('musicSortMode')) ? localStorage.getItem('musicSortMode') : 'manual';
let shuffle = localStorage.getItem('shuffle') === 'true';
let repeatMode = ['all', 'one'].includes(localStorage.getItem('repeatMode')) ? localStorage.getItem('repeatMode') : 'all';
// Older saved state could enable Shuffle and Repeat at the same time. Keep
// Shuffle when restoring that state, and make the three modes exclusive.
if (shuffle && repeatMode !== 'off') {
  repeatMode = 'off';
  localStorage.setItem('repeatMode', repeatMode);
}
let favorites = new Set(JSON.parse(localStorage.getItem('favorites') || '[]'));
let toastTimer;
let trackRequest = 0;
let audioErrorRequest = -1;
let miniMode = false;
let miniQueueOpen = false;
let miniQueueReveal = 0;
let miniQueueSettleTimer = 0;
let miniQueueWheelLockUntil = 0;
let miniQueueRowsTimer = 0;
let miniResizePending = false;
let miniModeSyncPending = true;
let homeView = 'home';
let searchReturnView = 'home';
let searchReturnPlaylistId = null;
let selectedPlaylistId = null;
let playerReturnView = 'home';
let playerReturnPlaylistId = null;
let playerReturnToPlayer = false;
let playerReturnSearch = '';
let playbackPaths = null;
let playNextPaths = [];
let playbackSource = null;
// When a one-off song from another playlist is queued, this remembers the
// playlist song it interrupted so playback resumes from the right place.
let playbackResumePath = '';
let playbackResumeActive = false;
let queueReturnToPlayer = false;
let searchMetadataSource = null;
let searchMetadataTask = null;
let searchIndexing = false;
let recommendationMetadataSource = null;
let recommendationMetadataTask = null;
let recommendationIndexing = false;
let searchRenderTimer;
const windowShell = document.querySelector('.window-shell');
// Render bookkeeping: lists are only rebuilt when what they show has changed,
// and never while they are off screen. This is what keeps the app smooth.
let queueSignature = '';
let queueViewKey = '';
let queueRefreshTimer = 0;
let playlistGridSignature = '';
let recommendationSignature = '';
let trackPathMap = new Map();
let trackPathMapSource = null;
let artworkWarmupTimer = 0;
const artworkWarmPending = new Set();
let artworkWarmActive = 0;
let artworkWarmScheduled = false;
let recommendationSessionPosition = 0;
const searchFieldCache = new WeakMap();
const queueArtworkObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    queueArtworkObserver.unobserve(entry.target);
    const track = entry.target.__musicTrack;
    if (!track || track.artworkLoaded) { if (track) paintQueueArtwork(entry.target, track); continue; }
    void fetchTrackInfo(track).then(() => paintQueueArtwork(entry.target, track)).catch(() => paintQueueArtwork(entry.target, track));
  }
}, { root: document.getElementById('queueList'), rootMargin: '72px' });
const miniQueueArtworkObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    miniQueueArtworkObserver.unobserve(entry.target);
    const track = entry.target.__musicTrack;
    if (!track || track.artworkLoaded) { if (track) paintQueueArtwork(entry.target, track); continue; }
    void fetchTrackInfo(track).then(() => paintQueueArtwork(entry.target, track)).catch(() => paintQueueArtwork(entry.target, track));
  }
}, { root: document.getElementById('miniQueueList'), rootMargin: '32px' });
const recommendationArtworkObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    recommendationArtworkObserver.unobserve(entry.target);
    const track = entry.target.__musicTrack;
    if (!track || track.artworkLoaded) { if (track) paintRecommendationArtwork(entry.target, track); continue; }
    void fetchTrackInfo(track).then(() => paintRecommendationArtwork(entry.target, track)).catch(() => paintRecommendationArtwork(entry.target, track));
  }
}, { root: ui.recommendationPreview, rootMargin: '24px 36px' });
let trackToAdd = null;
let trackToPromote = false;
let selectedPlaylistIds = new Set();
let playlists = [];
try { const saved = JSON.parse(localStorage.getItem('playlists') || '[]'); if (Array.isArray(saved)) playlists = saved.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && Array.isArray(item.tracks)).map(item => ({ ...item, tracks: item.tracks.filter(path => typeof path === 'string') })); } catch {}
const recommender = window.Recommendation.create({
  getTracks: () => tracks,
  getFavorites: () => favorites,
  getPlaylists: () => playlists
});
let draggedIndex = -1;
let draggedPath = '';
let suppressRowClick = false;
let visualizerContext, analyser, visualizerFrame;
// Main colour of the current cover; null means the plain grey card.
let visualizerTint = null;
let visualizerTintSource = '';
let edgeEnergy = 0;
let edgeBeat = 0;
let edgeFlowAngle = 0;
let lastEdgeStyleTime = 0;
let previousBass = 0;
let previousVisualizerTime = 0;
let miniRiverFrame = 0;
let miniRiverEnergy = 0;
let miniRiverBeat = 0;
let miniRiverPreviousLevel = 0;
// Spectrum bars: smoothed heights, falling peak caps and an adaptive gain so
// quiet and loud tracks both fill the waveform.
let barValues = new Float32Array(0), barPeaks = new Float32Array(0), barHold = new Float32Array(0);
let barTargets = new Float32Array(0), barEdges = null, barEdgeKey = '';
let adaptivePeak = 0.5;
let bandPeaks = new Float32Array(0);
let visualizerFade = 0;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
updatePlaybackOptions();
ui.sortBy.value = sortMode;
syncSortPicker();
audio.volume = 0.75;

function syncSortPicker() {
  if (!ui.sortPickerValue) return;
  ui.sortPickerValue.textContent = ui.sortBy.selectedOptions[0]?.text || 'Manual';
  ui.sortPickerOptions.querySelectorAll('[data-sort-value]').forEach(option => {
    option.setAttribute('aria-selected', String(option.dataset.sortValue === ui.sortBy.value));
  });
}
function closeSortPicker(returnFocus = false) {
  ui.sortPickerOptions.hidden = true;
  ui.sortPickerButton.setAttribute('aria-expanded', 'false');
  if (returnFocus) ui.sortPickerButton.focus();
}

function updatePlaybackOptions() {
  const open = !ui.playbackOptionsMenu.hidden;
  ui.playbackOptionsButton.setAttribute('aria-expanded', String(open));
  ui.miniPlaybackOptionsButton.setAttribute('aria-expanded', String(open));
  ui.playbackOptionsButton.classList.toggle('active', shuffle || repeatMode !== 'off');
  ui.miniPlaybackOptionsButton.classList.toggle('is-shuffle', shuffle);
  ui.miniPlaybackOptionsButton.classList.toggle('is-repeat-all', repeatMode === 'all');
  ui.miniPlaybackOptionsButton.classList.toggle('is-repeat-one', repeatMode === 'one');
  const activeMode = shuffle ? 'Shuffle' : repeatMode === 'all' ? 'Repeat All' : repeatMode === 'one' ? 'Repeat One' : '';
  ui.miniPlaybackOptionsButton.classList.toggle('active', Boolean(activeMode));
  ui.miniPlaybackOptionsButton.setAttribute('aria-pressed', String(Boolean(activeMode)));
  ui.miniPlaybackOptionsButton.title = activeMode || 'Playback options';
  ui.miniPlaybackOptionsButton.setAttribute('aria-label', activeMode ? `${activeMode} active. Open playback options` : 'Playback options');
  ui.playbackOptionsButton.classList.toggle('is-shuffle', shuffle);
  ui.playbackOptionsButton.classList.toggle('is-repeat-all', repeatMode === 'all');
  ui.playbackOptionsButton.classList.toggle('is-repeat-one', repeatMode === 'one');
  ui.playbackOptionsButton.title = activeMode || 'Playback options';
  ui.playbackOptionsButton.setAttribute('aria-label', activeMode ? `${activeMode} active. Open playback options` : 'Playback options');
  ui.shuffleOption.classList.toggle('selected', shuffle);
  ui.shuffleOption.setAttribute('aria-pressed', String(shuffle));
  ui.shuffleOption.title = shuffle ? 'Shuffle on' : 'Shuffle off';
  ui.shuffleOption.setAttribute('aria-label', ui.shuffleOption.title);
  ui.repeatOptions.forEach(option => {
    const selected = option.dataset.repeatMode === repeatMode;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
    option.title = option.dataset.repeatMode === 'all' ? 'Repeat all' : 'Repeat one';
    option.setAttribute('aria-label', option.title);
  });
}

function closePlaybackOptions() {
  ui.playbackOptionsMenu.hidden = true;
  updatePlaybackOptions();
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
function showToast(message, duration = 2600, audioStatus = false) {
  ui.toast.textContent = message;
  ui.toast.classList.toggle('audio-status', audioStatus);
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), duration);
}
function confirmInApp(message) {
  ui.confirmationTitle.textContent = 'Remove playlist?';
  ui.confirmationMessage.textContent = message;
  return new Promise(resolve => {
    ui.confirmationDialog.addEventListener('close', () => resolve(ui.confirmationDialog.returnValue === 'confirm'), { once: true });
    ui.confirmationDialog.showModal();
  });
}
function setPlaying(playing) {
  ui.artworkWrap.classList.toggle('is-playing', playing);
  ui.playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  ui.playButton.querySelector('.play-icon').classList.toggle('hidden', playing);
  ui.playButton.querySelector('.pause-icon').classList.toggle('hidden', !playing);
  ui.nowPlayingPlay.querySelector('.mini-play-icon').classList.toggle('hidden', playing);
  ui.nowPlayingPlay.querySelector('.mini-pause-icon').classList.toggle('hidden', !playing);
  ui.nowPlayingPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
}
function paintRange(input, percent) { input.style.setProperty('--progress', `${Math.max(0, Math.min(100, percent))}%`); }
function setSeekValue(value) {
  const clamped = Math.max(0, Math.min(1000, Math.round(value)));
  ui.seekBar.value = String(clamped);
  ui.seekBar.setAttribute('aria-valuenow', String(clamped));
  paintRange(ui.seekBar, clamped / 10);
}
// The order songs appear in the current view. With Shuffle off this is also
// the order they play in, so sorting a playlist sorts its queue too.
function applySortOrder(list) {
  if (sortMode === 'title') return [...list].sort((a, b) => (a.title || a.filename.replace(/\.[^.]+$/, '')).localeCompare(b.title || b.filename.replace(/\.[^.]+$/, ''), undefined, { numeric: true, sensitivity: 'base' }));
  if (sortMode === 'date-added') return [...list].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' }));
  return list;
}
function sourceTrackPaths() {
  if (playbackSource?.type === 'playlist') {
    const playlistTracks = playlists.find(item => item.id === playbackSource.id)?.tracks || [];
    return applySortOrder(playlistTracks.map(path => tracks.find(track => track.path === path)).filter(Boolean)).map(track => track.path);
  }
  if (playbackSource?.type === 'favorites') return applySortOrder(tracks.filter(track => favorites.has(track.path))).map(track => track.path);
  if (playbackSource?.type === 'recommendations') return playbackPaths || recommender.recommend(currentIndex);
  return applySortOrder(tracks).map(track => track.path);
}
function setPlaybackPaths(paths, firstPath = tracks[currentIndex]?.path) {
  playNextPaths = [];
  playbackResumePath = '';
  playbackResumeActive = false;
  const available = [...new Set(paths)].filter(path => tracks.some(track => track.path === path));
  if (shuffle && available.length > 1) {
    for (let i = available.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [available[i], available[j]] = [available[j], available[i]];
    }
    const first = available.indexOf(firstPath);
    if (first > 0) available.unshift(...available.splice(first, 1));
  }
  playbackPaths = available;
}
// Keep an active playlist's queue in step with edits (adding or removing songs)
// without resetting the order the user is currently listening to.
function syncPlaybackQueueFromPlaylist(playlist) {
  if (!playlist || playbackSource?.type !== 'playlist' || playbackSource.id !== playlist.id) return;
  const available = playlist.tracks.filter(path => tracks.some(track => track.path === path));
  const availableSet = new Set(available);
  const previous = (playbackPaths || []).filter(path => tracks.some(track => track.path === path));
  const kept = previous.filter(path => availableSet.has(path));
  for (let index = 0; index < available.length; index++) {
    const path = available[index];
    if (kept.includes(path)) continue;
    // New songs slot in next to the playlist neighbour already in the queue.
    let insertAt = kept.length;
    for (let earlier = index - 1; earlier >= 0; earlier--) {
      const position = kept.indexOf(available[earlier]);
      if (position >= 0) { insertAt = position + 1; break; }
    }
    kept.splice(insertAt, 0, path);
  }
  const currentPath = tracks[currentIndex]?.path;
  // A context song removed from the playlist keeps playing, so keep it at the
  // front. A one-off from another playlist resumes separately instead.
  if (currentPath && !playbackResumeActive && !availableSet.has(currentPath) && !kept.includes(currentPath)) kept.unshift(currentPath);
  if (playbackResumePath && !availableSet.has(playbackResumePath)) { playbackResumePath = ''; playbackResumeActive = false; }
  playbackPaths = [...new Set(kept)];
}
// Position in the active list to continue from. Normally that is the current
// song; while a one-off from another playlist plays, it is the song it
// interrupted, so the playlist queue continues where it left off.
function playbackAnchorIndex(sequence) {
  if (playbackResumeActive && playbackResumePath) {
    const resumePosition = sequence.indexOf(playbackResumePath);
    if (resumePosition >= 0) return resumePosition;
  }
  const currentPath = tracks[currentIndex]?.path;
  return currentPath ? sequence.indexOf(currentPath) : -1;
}
// Rebuild the queue from the selected playlist while keeping one-off additions
// and the resume point intact (used by shuffle/repeat toggles).
function refreshPlaybackContext() {
  const queued = playNextPaths;
  const resumePath = playbackResumePath;
  const resumeActive = playbackResumeActive;
  // A shuffled playlist should continue from the song the one-off interrupted.
  const firstPath = resumeActive && resumePath ? resumePath : tracks[currentIndex]?.path;
  setPlaybackPaths(sourceTrackPaths(), firstPath);
  if (resumeActive && resumePath && playbackPaths?.includes(resumePath)) {
    playbackResumePath = resumePath;
    playbackResumeActive = true;
  }
  playNextPaths = queued.filter(path => tracks.some(track => track.path === path));
}
// Remember which list the current song is playing from (a playlist, favorites,
// Made for You or the whole library) so reopening the app resumes that context
// instead of falling back to "all songs".
function savePlaybackSource() {
  if (!playbackSource) { localStorage.removeItem('playbackSource'); return; }
  localStorage.setItem('playbackSource', JSON.stringify(playbackSource));
}
function loadPlaybackSource() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('playbackSource') || 'null'); } catch {}
  if (!saved || typeof saved !== 'object') return null;
  if (saved.type === 'playlist') return playlists.some(item => item.id === saved.id) ? { type: 'playlist', id: saved.id } : null;
  if (saved.type === 'favorites' || saved.type === 'recommendations' || saved.type === 'all') return { type: saved.type };
  return null;
}
function setMuted(muted) {
  audio.muted = muted;
  ui.volumeMuteButton.classList.toggle('muted', muted);
  ui.volumeMuteButton.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  ui.volumeMuteButton.title = muted ? 'Unmute' : 'Mute';
  ui.miniMuteButton.classList.toggle('muted', muted);
  ui.miniMuteButton.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  ui.miniMuteButton.title = muted ? 'Unmute' : 'Mute';
  localStorage.setItem('muted', String(muted));
}
// Picks the main colour of the cover so the waveform matches the song card.
// Colourful pixels count more than grey, black or white ones.
function setVisualizerTint(artwork) {
  visualizerTintSource = artwork || '';
  visualizerTint = null;
  updateDiscTint();
  if (!artwork) return;
  const image = new Image();
  image.onload = () => {
    if (visualizerTintSource !== artwork) return;
    const size = 32, sample = document.createElement('canvas');
    sample.width = size; sample.height = size;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, size, size);
    const pixels = context.getImageData(0, 0, size, size).data;
    // Group pixels into 24 hue bands and use the heaviest one, so two
    // different colours on a cover are not blended into a third.
    const bands = Array.from({ length: 24 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
      if (chroma < 24 || max < 40) continue;
      const hue = rgbToHsl(r, g, b)[0];
      const band = bands[Math.floor(hue / 15) % 24];
      const weight = chroma / 255;
      band.weight += weight; band.r += r * weight; band.g += g * weight; band.b += b * weight;
    }
    const best = bands.reduce((a, b) => (b.weight > a.weight ? b : a));
    // Too little colour (black and white covers) keeps the grey waveform.
    if (best.weight < size * size * 0.01) return;
    const [hue, saturation, lightness] = rgbToHsl(best.r / best.weight, best.g / best.weight, best.b / best.weight);
    visualizerTint = { hue, saturation, lightness };
    updateDiscTint();
  };
  image.src = artwork;
}
// Paints the CD grooves with the same cover colour as the waveform.
function updateDiscTint() {
  const disc = document.querySelector('.artwork-disc');
  if (!disc) return;
  if (!visualizerTint) {
    for (const name of ['--disc-groove-strong', '--disc-groove-soft', '--disc-sheen', '--disc-sheen-soft']) disc.style.removeProperty(name);
    return;
  }
  const saturation = Math.round(Math.min(0.9, Math.max(0.45, visualizerTint.saturation)) * 100);
  const lightness = Math.round(Math.min(0.7, Math.max(0.5, visualizerTint.lightness)) * 100);
  const hue = Math.round(visualizerTint.hue);
  const tint = alpha => `hsla(${hue}, ${saturation}%, ${lightness}%, ${alpha})`;
  disc.style.setProperty('--disc-groove-strong', tint(0.55));
  disc.style.setProperty('--disc-groove-soft', tint(0.26));
  disc.style.setProperty('--disc-sheen', tint(0.18));
  disc.style.setProperty('--disc-sheen-soft', tint(0.09));
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
  const lightness = (max + min) / 2;
  if (!chroma) return [0, 0, lightness];
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return [sector * 60, saturation, lightness];
}
// Stays close to the cover's shade, kept muted so the bars read as plain colour.
function visualizerColor(alpha) {
  const light = document.documentElement.dataset.theme === 'light';
  if (!visualizerTint) return light ? `hsla(240, 3%, 50%, ${alpha})` : `hsla(0, 0%, 82%, ${alpha})`;
  const saturation = Math.round(Math.min(0.5, Math.max(0.22, visualizerTint.saturation * 0.65)) * 100);
  const [low, high] = light ? [0.35, 0.52] : [0.55, 0.7];
  const lightness = Math.round(Math.min(high, Math.max(low, visualizerTint.lightness)) * 100);
  return `hsla(${Math.round(visualizerTint.hue)}, ${saturation}%, ${lightness}%, ${alpha})`;
}
// Log-spaced band edges (in FFT bins) so bass, mids and treble each get a fair
// share of the bars instead of the bass taking most of them.
function visualizerBandEdges(bars) {
  const sampleRate = visualizerContext ? visualizerContext.sampleRate : 44100;
  const binHz = sampleRate / analyser.fftSize;
  const key = `${bars}|${sampleRate}|${analyser.fftSize}`;
  if (barEdges && barEdgeKey === key) return barEdges;
  const low = 45, high = Math.min(15000, sampleRate / 2 - binHz * 2);
  barEdges = new Float32Array(bars + 1);
  for (let i = 0; i <= bars; i++) barEdges[i] = (low * Math.pow(high / low, i / bars)) / binHz;
  barEdgeKey = key;
  return barEdges;
}
function visualizerBandLevel(levels, from, to, position) {
  // Narrow low bands fall between bins, so interpolate instead of repeating one bin.
  if (to - from < 1) {
    const centre = (from + to) / 2, base = Math.floor(centre), frac = centre - base;
    return ((levels[base] || 0) * (1 - frac) + (levels[base + 1] || 0) * frac) / 255;
  }
  const start = Math.max(0, Math.floor(from)), end = Math.min(levels.length - 1, Math.ceil(to));
  let sum = 0, peak = 0, count = 0;
  for (let bin = start; bin <= end; bin++) { sum += levels[bin]; peak = Math.max(peak, levels[bin]); count++; }
  // Bass follows the average; treble leans on peaks, because hats and cymbals
  // are short bursts that an average would flatten.
  const peakShare = 0.35 + 0.4 * position;
  return (sum / Math.max(1, count) * (1 - peakShare) + peak * peakShare) / 255;
}
function updateVisualizerBars(levels, delta, active) {
  const bars = barValues.length;
  if (bandPeaks.length !== bars) bandPeaks = new Float32Array(bars).fill(0.3);
  if (active) {
    const edges = visualizerBandEdges(bars);
    let framePeak = 0;
    for (let i = 0; i < bars; i++) {
      const position = i / (bars - 1);
      let v = visualizerBandLevel(levels, edges[i], edges[i + 1], position);
      // Treble sits far below the bass in real music, so its noise floor is lower.
      const floor = 0.12 - 0.07 * position;
      v = Math.max(0, (v - floor) / (1 - floor));
      barTargets[i] = v;
      framePeak = Math.max(framePeak, v * (0.85 + 0.55 * position));
    }
    // Neighbour blend keeps the shape flowing rather than jagged.
    for (let i = 0; i < bars; i++) {
      const before = barTargets[Math.max(0, i - 1)], after = barTargets[Math.min(bars - 1, i + 1)];
      barTargets[i] = barTargets[i] * 0.6 + before * 0.2 + after * 0.2;
    }
    adaptivePeak = Math.max(0.45, framePeak, adaptivePeak - delta * 0.12);
  }
  const globalGain = active ? 0.95 / adaptivePeak : 0;
  const attackRate = reduceMotion ? 12 : 34, releaseBase = reduceMotion ? 6 : active ? 9 : 5;
  for (let i = 0; i < bars; i++) {
    const position = i / (bars - 1);
    let target = 0;
    if (active) {
      const raw = barTargets[i];
      // Each band also tracks its own recent peak: the bass keeps the shared gain
      // it always had, while towards the right every bar scales to its own range
      // so the treble fills the height instead of idling near the bottom.
      bandPeaks[i] = Math.max(raw, bandPeaks[i] - delta * 0.25, 0.2);
      const shared = raw * (0.85 + 0.55 * position) * globalGain;
      const own = raw / bandPeaks[i];
      const mix = Math.pow(position, 0.8) * 0.9;
      target = Math.min(1, Math.pow(Math.min(1, shared * (1 - mix) + own * mix), 1.2));
    }
    // The right side is made of short bursts, so it also lets go a little quicker.
    const attack = 1 - Math.exp(-delta * attackRate);
    const release = 1 - Math.exp(-delta * releaseBase * (1 + 0.8 * position));
    barValues[i] += (target - barValues[i]) * (target > barValues[i] ? attack : release);
    if (barValues[i] >= barPeaks[i]) { barPeaks[i] = barValues[i]; barHold[i] = 0.28; }
    else if (barHold[i] > 0) barHold[i] -= delta;
    else barPeaks[i] = Math.max(barValues[i], barPeaks[i] - delta * 0.85);
  }
}
// The bars start in the middle (bass) and spread outwards to both sides
// (treble), so the left and right halves are mirror images. barValues holds one
// half: index 0 is the centre, the last index is the outer edge.
function paintVisualizerBars(context, width, height, beat) {
  const half = barValues.length, total = half * 2, gap = 2.5;
  const barWidth = Math.max(2, (width - gap * (total - 1)) / total);
  const maxHeight = height * 0.94, centreY = height / 2, centreX = width / 2;
  // One flat colour for every bar instead of a bright gradient.
  context.fillStyle = visualizerColor(1);
  context.globalAlpha = 0.88;
  const rightX = k => centreX + gap / 2 + k * (barWidth + gap);
  const leftX = k => centreX - gap / 2 - barWidth - k * (barWidth + gap);
  for (let k = 0; k < half; k++) {
    const value = barValues[k];
    const barHeight = Math.max(3, value * maxHeight);
    const y = centreY - barHeight / 2;
    context.beginPath(); context.roundRect(rightX(k), y, barWidth, barHeight, barWidth / 2); context.fill();
    context.beginPath(); context.roundRect(leftX(k), y, barWidth, barHeight, barWidth / 2); context.fill();
  }
  if (!reduceMotion) {
    context.globalAlpha = 0.5;
    for (let k = 0; k < half; k++) {
      const lift = Math.max(3, barPeaks[k] * maxHeight) / 2 + 3.5;
      if (barPeaks[k] - barValues[k] < 0.03 || lift > height / 2) continue;
      for (const x of [rightX(k), leftX(k)]) {
        context.beginPath(); context.roundRect(x, centreY - lift - 1, barWidth, 2, 1); context.fill();
        context.beginPath(); context.roundRect(x, centreY + lift - 1, barWidth, 2, 1); context.fill();
      }
    }
  }
  context.globalAlpha = 1;
}
function prepareVisualizerBars(width) {
  // Same overall density as before, but each side only needs half the bars.
  const half = Math.max(14, Math.min(40, Math.floor(width / 13)));
  if (barValues.length !== half) {
    barValues = new Float32Array(half); barPeaks = new Float32Array(half); barHold = new Float32Array(half);
    barTargets = new Float32Array(half); barEdges = null;
  }
}
function drawVisualizer() {
  const canvas = ui.visualizer;
  const shell = document.querySelector('.window-shell');
  const bounds = canvas.getBoundingClientRect();
  // The mini player hides the canvas; stop the loop instead of trying to draw
  // bars into a zero-sized bitmap.
  if (bounds.width < 1 || bounds.height < 1) {
    cancelAnimationFrame(visualizerFrame); visualizerFrame = 0;
    return;
  }
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(bounds.width * ratio) || canvas.height !== Math.round(bounds.height * ratio)) {
    canvas.width = Math.round(bounds.width * ratio); canvas.height = Math.round(bounds.height * ratio);
  }
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const width = bounds.width, height = bounds.height, levels = new Uint8Array(analyser.frequencyBinCount);
  prepareVisualizerBars(width);
  cancelAnimationFrame(visualizerFrame);
  visualizerFade++;
  const draw = timestamp => {
    visualizerFrame = requestAnimationFrame(draw);
    context.clearRect(0, 0, width, height);
    if (audio.paused || audio.ended) {
      cancelAnimationFrame(visualizerFrame); visualizerFrame = 0;
      edgeEnergy = 0; edgeBeat = 0; previousBass = 0; previousVisualizerTime = 0;
      shell.style.setProperty('--mini-edge-energy', '0');
      shell.style.setProperty('--mini-edge-wobble', '0');
      return;
    }
    analyser.getByteFrequencyData(levels);
    let total = 0;
    for (const level of levels) total += level * level;
    const target = Math.min(1, Math.sqrt(total / levels.length) / 90);
    edgeEnergy += (target - edgeEnergy) * (target > edgeEnergy ? 0.32 : 0.12);
    // Bass is everything below roughly 250 Hz, whatever the FFT size.
    const binHz = (visualizerContext ? visualizerContext.sampleRate : 44100) / analyser.fftSize;
    const bassBins = Math.max(2, Math.min(levels.length, Math.round(250 / binHz)));
    let bassTotal = 0;
    for (let i = 1; i < bassBins; i++) bassTotal += levels[i] * levels[i];
    const bass = Math.sqrt(bassTotal / Math.max(1, bassBins - 1)) / 255;
    const bassRise = bass - previousBass;
    if (bass > 0.3 && bassRise > 0.03) edgeBeat = Math.min(1, edgeBeat + Math.min(0.5, bassRise * 3 + 0.12));
    else edgeBeat *= 0.9;
    previousBass = bass;
    const motionEnergy = Math.min(1, edgeEnergy * 0.7 + edgeBeat * 0.75);
    const delta = previousVisualizerTime ? Math.min(0.05, (timestamp - previousVisualizerTime) / 1000) : 1 / 60;
    previousVisualizerTime = timestamp;
    if (timestamp - lastEdgeStyleTime >= 1000 / 30) {
      lastEdgeStyleTime = timestamp;
      if (!reduceMotion) edgeFlowAngle = (edgeFlowAngle + delta * (14 + (1 - motionEnergy) * 150)) % 360;
      if (miniMode) {
        shell.style.setProperty('--mini-edge-energy', motionEnergy.toFixed(3));
        shell.style.setProperty('--mini-edge-wobble', reduceMotion ? '0' : edgeBeat.toFixed(3));
        if (!reduceMotion) shell.style.setProperty('--mini-flow-angle', `${edgeFlowAngle.toFixed(1)}deg`);
      }
    }
    updateVisualizerBars(levels, delta, true);
    paintVisualizerBars(context, width, height, edgeBeat);
  };
  draw(performance.now());
}
function startVisualizer() {
  try {
    if (!analyser) {
      visualizerContext = new AudioContext();
      // 2048 points give real bass detail; the bars do their own smoothing, so
      // the analyser only needs a light touch.
      analyser = visualizerContext.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      analyser.minDecibels = -100; analyser.maxDecibels = -25;
      visualizerContext.createMediaElementSource(audio).connect(analyser);
      analyser.connect(visualizerContext.destination);
    }
    visualizerContext.resume().then(drawVisualizer).catch(() => {});
  } catch {}
}
// On pause the bars settle down instead of vanishing, then the canvas clears.
function stopVisualizer() {
  cancelAnimationFrame(visualizerFrame); visualizerFrame = 0;
  const canvas = ui.visualizer, context = canvas.getContext('2d');
  edgeEnergy = 0;
  edgeBeat = 0; previousBass = 0; previousVisualizerTime = 0;
  lastEdgeStyleTime = 0;
  document.querySelector('.window-shell').style.setProperty('--mini-edge-energy', '0');
  document.querySelector('.window-shell').style.setProperty('--mini-edge-wobble', '0');
  const token = ++visualizerFade;
  const bounds = canvas.getBoundingClientRect();
  const clear = () => { context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, canvas.width, canvas.height); };
  if (!barValues.length || bounds.width < 1 || bounds.height < 1 || reduceMotion) { barValues.fill(0); barPeaks.fill(0); clear(); return; }
  const ratio = window.devicePixelRatio || 1;
  let last = performance.now();
  const settle = now => {
    if (token !== visualizerFade) return;
    const delta = Math.min(0.05, (now - last) / 1000); last = now;
    updateVisualizerBars(null, delta, false);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, bounds.width, bounds.height);
    paintVisualizerBars(context, bounds.width, bounds.height, 0);
    if (barValues.some((value, i) => value > 0.02 || barPeaks[i] > 0.02)) requestAnimationFrame(settle);
    else { barValues.fill(0); barPeaks.fill(0); clear(); }
  };
  requestAnimationFrame(settle);
}
/* Mini player water river: a soft ribbon of the cover colour drifting left to
   right behind the compact card. Only bass-heavy hits push it harder. */
function miniRiverColor(alpha, hueShift = 0) {
  const light = document.documentElement.dataset.theme === 'light';
  if (!visualizerTint) {
    return light ? `rgba(88, 98, 112, ${alpha})` : `rgba(188, 198, 212, ${alpha})`;
  }
  const hue = Math.round((visualizerTint.hue + hueShift + 360) % 360);
  const saturation = Math.round(Math.min(0.86, Math.max(0.42, visualizerTint.saturation * 0.95)) * 100);
  const [low, high] = light ? [0.42, 0.58] : [0.54, 0.7];
  const lightness = Math.round(Math.min(high, Math.max(low, visualizerTint.lightness)) * 100);
  return `hsla(${hue}, ${saturation}%, ${lightness}%, ${alpha})`;
}
function drawMiniRiver(now, active = true) {
  const canvas = ui.miniRiver;
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  if (bounds.width < 1 || bounds.height < 1) return;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.round(bounds.width * ratio));
  const pixelHeight = Math.max(1, Math.round(bounds.height * ratio));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth; canvas.height = pixelHeight;
  }
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const width = bounds.width, height = bounds.height;
  context.clearRect(0, 0, width, height);

  let energyTarget = 0;
  if (active && analyser) {
    const levels = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(levels);
    // Follow the backing track, not the lyrics: bass and high-end instruments
    // carry the river, while the vocal midrange is heavily de-emphasised.
    const binHz = (visualizerContext ? visualizerContext.sampleRate : 44100) / analyser.fftSize;
    let weighted = 0, weightSum = 0;
    for (let i = 1; i < levels.length; i++) {
      const hz = i * binHz;
      const weight = hz < 160 ? 1 : hz < 3500 ? 0.12 : 0.7;
      const value = levels[i] / 255;
      weighted += value * value * weight;
      weightSum += weight;
    }
    const rms = Math.sqrt(weighted / Math.max(1, weightSum));
    const rise = rms - miniRiverPreviousLevel;
    miniRiverPreviousLevel = rms;
    energyTarget = Math.min(1, Math.max(0, (rms - 0.04) / 0.3));
    if (rms > 0.09 && rise > 0.012) miniRiverBeat = Math.min(1, miniRiverBeat + Math.min(0.5, rise * 3 + 0.08));
    else miniRiverBeat *= 0.92;
  } else {
    miniRiverBeat *= 0.9;
    miniRiverPreviousLevel = 0;
  }
  miniRiverEnergy += (energyTarget - miniRiverEnergy) * (energyTarget > miniRiverEnergy ? 0.2 : 0.05);
  const energy = miniRiverEnergy;
  const pulse = Math.min(1, miniRiverBeat);
  const light = document.documentElement.dataset.theme === 'light';
  const t = now / 1000;
  const boost = energy * 0.65 + pulse * 0.35;
  const layers = [
    { y: 0.6, amp: 0.085, thick: 0.24, speed: 0.5, alpha: 0.3, hue: 0, phase: 0 },
    { y: 0.73, amp: 0.11, thick: 0.2, speed: 0.34, alpha: 0.2, hue: 14, phase: 1.7 },
    { y: 0.46, amp: 0.06, thick: 0.16, speed: 0.68, alpha: 0.15, hue: -12, phase: 3.1 }
  ];
  context.save();
  context.globalCompositeOperation = light ? 'source-over' : 'screen';
  context.lineJoin = 'round';
  layers.forEach((layer, index) => {
    const amp = height * (layer.amp + boost * 0.26);
    const baseY = height * layer.y;
    const wavelength = width * (0.92 + index * 0.22);
    // The river always moves at its own steady pace; music only changes its shape and glow.
    const phase = t * layer.speed + layer.phase;
    const top = [], bottom = [];
    const step = Math.max(4, width / 48);
    for (let x = -step; x <= width + step; x += step) {
      const nx = x / width;
      const wave =
        Math.sin(nx * Math.PI * 2 * (width / wavelength) - phase) * amp +
        Math.sin(nx * Math.PI * 2 * 2.2 + phase * 0.75 + layer.phase) * amp * 0.34;
      const swell = height * (layer.thick + energy * 0.13 + pulse * 0.09) *
        (0.72 + 0.28 * Math.sin(nx * Math.PI * 2 * 1.6 + phase * 0.6));
      top.push([x, baseY + wave - swell / 2]);
      bottom.push([x, baseY + wave + swell / 2]);
    }
    const alpha = Math.min(0.68, layer.alpha * (0.55 + energy * 0.95 + pulse * 0.45) * (light ? 0.7 : 1));
    const gradient = context.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, miniRiverColor(alpha * 0.2, layer.hue));
    gradient.addColorStop(0.28, miniRiverColor(alpha * 0.8, layer.hue));
    gradient.addColorStop(0.55, miniRiverColor(alpha, layer.hue));
    gradient.addColorStop(0.82, miniRiverColor(alpha * 0.75, layer.hue));
    gradient.addColorStop(1, miniRiverColor(alpha * 0.15, layer.hue));
    context.fillStyle = gradient;
    context.shadowColor = miniRiverColor(0.28 + energy * 0.25, layer.hue);
    context.shadowBlur = 10 + pulse * 20;
    context.beginPath();
    top.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
    for (let i = bottom.length - 1; i >= 0; i--) context.lineTo(bottom[i][0], bottom[i][1]);
    context.closePath();
    context.fill();
    // A thin bright crest makes the flowing water edge catch the light.
    context.shadowBlur = 6 + pulse * 14;
    context.strokeStyle = miniRiverColor(Math.min(0.55, 0.12 + energy * 0.25 + pulse * 0.2), layer.hue);
    context.lineWidth = 1 + pulse * 1.2;
    context.beginPath();
    top.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
    context.stroke();
  });
  context.restore();
}
function startMiniRiver() {
  if (!miniMode || !ui.miniRiver || miniRiverFrame) return;
  if (reduceMotion) { drawMiniRiver(performance.now(), false); return; }
  if (!analyser && !audio.paused) startVisualizer();
  miniRiverEnergy = 0;
  miniRiverBeat = 0;
  miniRiverPreviousLevel = 0;
  const tick = now => {
    if (!miniMode) { miniRiverFrame = 0; return; }
    miniRiverFrame = requestAnimationFrame(tick);
    drawMiniRiver(now, !audio.paused && Boolean(analyser));
  };
  miniRiverFrame = requestAnimationFrame(tick);
}
function stopMiniRiver(clear = true) {
  cancelAnimationFrame(miniRiverFrame);
  miniRiverFrame = 0;
  miniRiverEnergy = 0;
  miniRiverBeat = 0;
  miniRiverPreviousLevel = 0;
  if (!clear) return;
  const canvas = ui.miniRiver;
  if (!canvas) return;
  const context = canvas.getContext('2d');
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
}
function setTrackCount() {
  const playlist = playbackSource?.type === 'playlist' ? playlists.find(item => item.id === playbackSource.id) : null;
  const count = playbackSource?.type === 'favorites' ? tracks.filter(track => favorites.has(track.path)).length : playbackSource?.type === 'playlist' ? playlist?.tracks.length || 0 : playbackSource?.type === 'recommendations' ? (playbackPaths?.length || recommender.recommend(currentIndex).length) : tracks.length;
  ui.trackCount.textContent = `${count} TRACK${count === 1 ? '' : 'S'}`;
}
function updatePlaybackHeader() {
  const playlist = playbackSource?.type === 'playlist' ? playlists.find(item => item.id === playbackSource.id) : null;
  const name = playbackSource?.type === 'favorites' ? 'Favorites' : playbackSource?.type === 'recommendations' ? 'Made for You' : playlist?.name;
  if (playbackSource) ui.libraryLabel.textContent = `NOW PLAYING${name ? ` ${name}` : ''}`;
  setTrackCount();
}
function updateNowPlaying() {
  const track = tracks[currentIndex];
  const hasArtwork = ui.artwork.classList.contains('has-art');
  ui.nowPlayingTitle.textContent = track?.title || track?.filename?.replace(/\.[^.]+$/, '') || 'Not Playing';
  ui.nowPlayingArtist.textContent = track?.artist || (track ? 'Unknown artist' : 'Choose a song');
  ui.nowPlayingArt.style.backgroundImage = hasArtwork ? ui.artwork.style.backgroundImage : '';
  ui.nowPlayingArt.classList.toggle('has-art', hasArtwork);
}
const playlistCovers = [
  { key: 'aurora', label: 'Aurora' },
  { key: 'ember', label: 'Ember' },
  { key: 'tide', label: 'Tide' },
  { key: 'grove', label: 'Grove' },
  { key: 'violet', label: 'Violet' },
  { key: 'sunset', label: 'Sunset' },
  { key: 'gold', label: 'Gold' },
  { key: 'mono', label: 'Mono' }
];
function defaultPlaylistCoverKey(playlist) {
  // Every playlist gets one of the eight built-in posters automatically. The
  // id keeps the pick stable between launches, while new playlists naturally
  // spread across the whole set instead of all sharing the first cover.
  const seed = `${playlist?.id || ''}\u0001${playlist?.name || ''}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return playlistCovers[hash % playlistCovers.length].key;
}
function playlistCoverKey(playlist) {
  const cover = String(playlist?.cover || '');
  // A saved choice wins; anything else falls back to the playlist's poster.
  return playlistCovers.some(item => item.key === cover) ? cover : defaultPlaylistCoverKey(playlist);
}
function renderPlaylists() {
  // The counters are cheap and always stay current.
  ui.homeSongCount.textContent = `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`;
  const favoriteCount = tracks.filter(track => favorites.has(track.path)).length;
  ui.favoriteSongCount.textContent = `${favoriteCount} ${favoriteCount === 1 ? 'song' : 'songs'}`;
  ui.recommendationSongCount.textContent = !tracks.length ? 'Choose a music folder to begin' : recommendationIndexing ? 'Learning your listening taste…' : 'Picked from your library';
  // The recommendation shelf and the playlist cards live on the Home screen
  // only. Building them while another screen is open just wastes frames (the
  // first recommendation pass builds a whole taste model), so Home rebuilds
  // them when it is shown again.
  if (homeView !== 'home') return;
  renderRecommendationPreview();
  renderPlaylistGrid();
}
function renderPlaylistGrid() {
  const signature = playlists.map(playlist => `${playlist.id}\u0001${playlist.name}\u0001${playlistCoverKey(playlist)}\u0001${playlist.tracks.length}`).join('\u0002');
  if (signature === playlistGridSignature && ui.playlistGrid.childElementCount === playlists.length) return;
  playlistGridSignature = signature;
  const cards = document.createDocumentFragment();
  for (const playlist of playlists) {
    const card = document.createElement('button');
    card.className = 'home-card playlist-card'; card.type = 'button';
    const cover = document.createElement('span');
    cover.className = `playlist-cover cover-${playlistCoverKey(playlist)}`;
    cover.setAttribute('aria-hidden', 'true');
    card.append(cover);
    const name = document.createElement('strong'); name.textContent = playlist.name;
    const count = document.createElement('small'); count.textContent = `${playlist.tracks.length} ${playlist.tracks.length === 1 ? 'song' : 'songs'}`;
    card.append(name, count); card.addEventListener('click', () => showHome('playlist', playlist.id)); cards.append(card);
  }
  ui.playlistGrid.replaceChildren(cards);
}
function currentMenuPlaylist() {
  return homeView === 'playlist' ? playlists.find(item => item.id === selectedPlaylistId) || null : null;
}
function syncPlaylistMenuCovers(playlist) {
  const active = playlistCoverKey(playlist);
  for (const swatch of ui.playlistCoverGrid.querySelectorAll('[data-cover]')) {
    swatch.setAttribute('aria-pressed', String(swatch.dataset.cover === active));
  }
}
function renderPlaylistMenuCovers(playlist) {
  const active = playlistCoverKey(playlist);
  ui.playlistCoverGrid.replaceChildren(...playlistCovers.map(cover => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = `cover-swatch cover-${cover.key}`;
    swatch.dataset.cover = cover.key;
    swatch.setAttribute('aria-label', `${cover.label} playlist cover`);
    swatch.setAttribute('aria-pressed', String(cover.key === active));
    swatch.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
    return swatch;
  }));
}
function positionPlaylistMenu() {
  const button = ui.playlistMenuButton.getBoundingClientRect();
  const shellElement = document.querySelector('.window-shell');
  const shell = shellElement.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(shellElement).borderRightWidth) || 0;
  ui.playlistMenu.style.top = `${Math.round(button.bottom - shell.top - border + 10)}px`;
  ui.playlistMenu.style.right = `${Math.round(Math.max(8, shell.right - border - button.right))}px`;
}
function openPlaylistMenu() {
  const playlist = currentMenuPlaylist();
  if (!playlist) return;
  closeSortPicker();
  renderPlaylistMenuCovers(playlist);
  ui.playlistMenuName.value = playlist.name;
  positionPlaylistMenu();
  ui.playlistMenu.hidden = false;
  ui.playlistMenuButton.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => { ui.playlistMenuName.focus(); ui.playlistMenuName.select(); });
}
function closePlaylistMenu() {
  if (ui.playlistMenu.hidden) return;
  ui.playlistMenu.hidden = true;
  ui.playlistMenuButton.setAttribute('aria-expanded', 'false');
}
function togglePlaylistMenu() {
  if (ui.playlistMenu.hidden) openPlaylistMenu(); else closePlaylistMenu();
}
function renameCurrentPlaylist() {
  const playlist = currentMenuPlaylist();
  if (!playlist) return;
  const name = ui.playlistMenuName.value.trim();
  if (!name) { showToast('Playlist name cannot be empty', 1700); ui.playlistMenuName.focus(); return; }
  if (name === playlist.name) { closePlaylistMenu(); return; }
  playlist.name = name; savePlaylists();
  ui.homeTitle.textContent = name;
  updatePlaybackHeader(); renderPlaylists(); renderQueue();
  closePlaylistMenu();
  showToast(`Renamed to ${name}`, 1700);
}
async function deleteCurrentPlaylist() {
  const playlist = currentMenuPlaylist();
  if (!playlist) return;
  closePlaylistMenu();
  if (!await confirmInApp(`Remove “${playlist.name}”? The song files will stay in your library.`)) return;
  if (playbackSource?.type === 'playlist' && playbackSource.id === playlist.id) { playbackSource = { type: 'all' }; playbackPaths = null; playbackResumePath = ''; playbackResumeActive = false; savePlaybackSource(); }
  playlists = playlists.filter(item => item.id !== playlist.id);
  savePlaylists();
  updatePlaybackHeader();
  if (homeView === 'playlist' && selectedPlaylistId === playlist.id) showHome();
  else { renderPlaylists(); renderQueue(); }
  showToast(`Removed ${playlist.name}`);
}
function renderRecommendationPreview() {
  const waiting = !tracks.length || recommendationIndexing;
  const paths = waiting ? [] : recommender.recommend(currentIndex).slice(0, 10);
  const signature = waiting ? `wait:${tracks.length}` : `${tracks.length}|${paths.join('|')}`;
  // Same picks as last time: keep the existing shelf instead of rebuilding it.
  if (signature === recommendationSignature && ui.recommendationPreview.childElementCount) return;
  recommendationSignature = signature;
  recommendationArtworkObserver.disconnect();
  ui.recommendationPreview.replaceChildren();
  if (waiting) {
    const message = document.createElement('small');
    message.className = 'recommendation-preview-message';
    message.textContent = !tracks.length ? 'Add a music folder to get started' : 'Preparing your picks…';
    ui.recommendationPreview.append(message);
    if (ui.homeShortcuts.classList.contains('recommendations-revealed')) requestAnimationFrame(syncRecommendationsHeight);
    return;
  }
  const rail = document.createElement('div'); rail.className = 'recommendation-rail';
  for (const path of paths) {
    const track = trackForPath(path);
    if (!track) continue;
    const row = document.createElement('button');
    row.type = 'button'; row.className = 'recommendation-song';
    row.setAttribute('aria-label', `Play recommended song ${track.title || track.filename}`);
    const artwork = document.createElement('span'); artwork.className = 'recommendation-song-art'; artwork.setAttribute('aria-hidden', 'true');
    artwork.__musicTrack = track;
    const fallback = document.createElement('span'); fallback.className = 'recommendation-song-fallback'; fallback.textContent = String.fromCharCode(9835);
    const play = document.createElement('span'); play.className = 'recommendation-song-play'; play.setAttribute('aria-hidden', 'true');
    play.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M5 5.27c0-1.7 1.83-2.79 3.33-1.97l12.36 6.72a2.25 2.25 0 0 1 0 3.96L8.33 20.7A2.25 2.25 0 0 1 5 18.73V5.27Z"/></svg>';
    artwork.append(fallback, play);
    if (track.artwork) paintRecommendationArtwork(artwork, track);
    else if (!track.artworkLoaded) { artwork.__musicTrack = track; recommendationArtworkObserver.observe(artwork); }
    const copy = document.createElement('span'); copy.className = 'recommendation-song-copy';
    const title = document.createElement('strong'); title.textContent = track.title || track.filename.replace(/\.[^.]+$/, '');
    const artist = document.createElement('small'); artist.textContent = track.artist || 'Unknown artist';
    copy.append(title, artist); row.append(artwork, copy);
    row.addEventListener('click', () => playRecommendedTrack(track.path));
    rail.append(row);
  }
  ui.recommendationPreview.append(rail);
  warmArtwork(paths.map(trackForPath).filter(Boolean), 10);
  const updateFade = () => {
    const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth);
    rail.classList.toggle('recommendation-scrollable', maxScroll > 1);
    rail.classList.toggle('recommendation-fade-left', rail.scrollLeft > 1);
    rail.classList.toggle('recommendation-fade-right', rail.scrollLeft < maxScroll - 1);
  };
  rail.addEventListener('scroll', updateFade, { passive: true });
  rail.addEventListener('wheel', event => {
    if (!event.shiftKey || !event.deltaY) return;
    rail.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  requestAnimationFrame(updateFade);
  if (ui.homeShortcuts.classList.contains('recommendations-revealed')) requestAnimationFrame(syncRecommendationsHeight);
}
function paintRecommendationArtwork(element, track) {
  if (!element?.isConnected || !track?.artwork) return;
  element.style.backgroundImage = `url("${track.artwork}")`;
  element.classList.add('has-art');
}
function playRecommendedTrack(path) {
  const index = tracks.findIndex(track => track.path === path);
  if (index < 0) return;
  playbackSource = { type: 'recommendations' };
  setPlaybackPaths(recommender.recommend(currentIndex).slice(0, 10), path);
  void playTrack(index);
}
function ensureRecommendationMetadata() {
  const source = tracks;
  if (!source.length || recommendationMetadataSource === source && recommendationMetadataTask) return;
  recommendationIndexing = true;
  renderPlaylists();
  void indexRecommendationMetadata().then(() => {
    if (tracks !== source) return;
    recommendationIndexing = false;
    renderPlaylists();
    if (homeView === 'recommendations') renderQueue();
  }).catch(() => {
    recommendationIndexing = false;
    renderPlaylists();
    if (homeView === 'recommendations') renderQueue();
  });
}
function showHome(view = 'home', playlistId = null, returnToPlayer = false) {
  homeView = view; selectedPlaylistId = playlistId; queueReturnToPlayer = returnToPlayer;
  if (view === 'home') setRecommendationsExpanded(false);
  const playlist = playlists.find(item => item.id === playlistId);
  const shell = document.querySelector('.window-shell');
  shell.classList.add('home-open'); shell.classList.remove('player-open');
  ui.queuePanel.classList.add('open'); ui.queuePanel.setAttribute('aria-hidden', 'false');
  ui.homeShortcuts.classList.toggle('hidden', view !== 'home');
  ui.homeCreatePlaylistButton.classList.toggle('hidden', view !== 'home');
  ui.recommendationsToggle.classList.toggle('hidden', view !== 'home');
  ui.homeLibrary.classList.toggle('hidden', !['all', 'playlist', 'favorites', 'recommendations', 'search', 'queue'].includes(view));
  ui.settingsView.classList.toggle('hidden', view !== 'settings');
  ui.homeHomeButton.classList.toggle('hidden', view === 'home');
  const canGoBack = ['playlist', 'favorites', 'all', 'recommendations', 'search', 'queue'].includes(view);
  ui.playlistBackButton.classList.toggle('hidden', !canGoBack);
  ui.playlistBackButton.title = queueReturnToPlayer ? 'Back to player' : 'Back to home';
  ui.playlistBackButton.setAttribute('aria-label', queueReturnToPlayer ? 'Back to player' : 'Back to home');
  ui.homeSettingsButton.classList.toggle('hidden', view === 'settings');
  ui.homeLibrary.classList.toggle('all-songs-view', view === 'all');
  ui.sortToolbar.classList.toggle('hidden', queueReturnToPlayer || !['all', 'playlist', 'favorites'].includes(view));
  const canManagePlaylist = view === 'playlist' && Boolean(playlist) && !queueReturnToPlayer;
  ui.playlistMenuWrap.classList.toggle('hidden', !canManagePlaylist);
  closePlaylistMenu();
  ui.homeTitle.textContent = view === 'playlist' ? playlist?.name || 'Playlist' : view === 'favorites' ? 'Favorites' : view === 'recommendations' ? 'Made for You' : view === 'settings' ? 'Settings' : view === 'search' ? 'Search' : view === 'queue' ? 'Queue' : view === 'all' ? 'All Songs' : 'Home';
  ui.queuePanel.classList.remove('search-open'); ui.homeSearch.classList.add('hidden');
  ui.searchInput.value = '';
  renderPlaylists();
  // Home and Settings do not show the song list, so it is not built for them.
  if (['all', 'playlist', 'favorites', 'recommendations', 'search', 'queue'].includes(view)) renderQueue(true);
  if (view === 'playlist' && playlist) warmArtwork(playlist.tracks.map(trackForPath).filter(Boolean), 24);
  if (sortMode === 'title' && ['all', 'playlist', 'favorites'].includes(view)) void indexSearchMetadata();
  if (['home', 'recommendations'].includes(view)) ensureRecommendationMetadata();
}
function showPlayer() {
  closePlaylistMenu();
  const shell = document.querySelector('.window-shell');
  if (!shell.classList.contains('player-open')) {
    // The queue is a detour that opens from the player, so remembering it as
    // the player's origin makes Back bounce between the two screens. Keep the
    // view the player was actually opened from (home, playlist, search, ...).
    if (homeView !== 'queue') {
      playerReturnView = homeView;
      playerReturnPlaylistId = selectedPlaylistId;
      playerReturnToPlayer = queueReturnToPlayer;
      playerReturnSearch = ui.searchInput.value;
    }
  }
  shell.classList.remove('home-open'); shell.classList.add('player-open');
  ui.queuePanel.classList.remove('open'); ui.queuePanel.setAttribute('aria-hidden', 'true');
}
function returnToPlayerEntry() {
  if (playerReturnView === 'playlist' && !playlists.some(item => item.id === playerReturnPlaylistId)) return showHome();
  showHome(playerReturnView, playerReturnPlaylistId, playerReturnToPlayer);
  if (playerReturnView === 'search') {
    ui.homeSearch.classList.remove('hidden'); ui.queuePanel.classList.add('search-open');
    ui.searchInput.value = playerReturnSearch;
    ui.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
function savePlaylists() { localStorage.setItem('playlists', JSON.stringify(playlists)); }
function openSearch() {
  if (homeView === 'search' && ui.queuePanel.classList.contains('search-open')) {
    ui.searchInput.focus(); return;
  }
  searchReturnView = homeView;
  searchReturnPlaylistId = selectedPlaylistId;
  showHome('search');
  ui.homeSearch.classList.remove('hidden'); ui.queuePanel.classList.add('search-open');
  requestAnimationFrame(() => ui.searchInput.focus());
}
function addTrackToPlaylist(path, promoteAdded = false) {
  if (!playlists.length) { showToast('Create a playlist first'); return; }
  trackToAdd = path;
  trackToPromote = promoteAdded;
  selectedPlaylistIds = new Set(playlists.filter(playlist => playlist.tracks.includes(path)).map(playlist => playlist.id));
  ui.playlistChoices.replaceChildren(...playlists.map(playlist => {
    const alreadyAdded = playlist.tracks.includes(path);
    const option = document.createElement('button'); option.type = 'button'; option.className = 'playlist-choice';
    option.classList.toggle('selected', alreadyAdded); option.setAttribute('aria-pressed', String(alreadyAdded));
    const name = document.createElement('span'); name.textContent = playlist.name; option.append(name);
    const status = document.createElement('small');
    status.textContent = alreadyAdded ? 'Added' : '';
    option.append(status);
    option.addEventListener('click', () => {
      const selected = selectedPlaylistIds.has(playlist.id);
      if (selected) selectedPlaylistIds.delete(playlist.id); else selectedPlaylistIds.add(playlist.id);
      option.classList.toggle('selected', !selected); option.setAttribute('aria-pressed', String(!selected));
      status.textContent = selected ? (alreadyAdded ? 'Remove' : '') : (alreadyAdded ? 'Added' : 'Add');
    });
    return option;
  }));
  ui.addPlaylistDialog.showModal();
}
function removeTrackFromPlaylist(path) {
  const playlist = playlists.find(item => item.id === selectedPlaylistId);
  if (!playlist) return;
  playlist.tracks = playlist.tracks.filter(item => item !== path);
  if (playbackSource?.type === 'playlist' && playbackSource.id === playlist.id) {
    syncPlaybackQueueFromPlaylist(playlist);
  }
  savePlaylists(); updatePlaybackHeader(); renderPlaylists(); renderQueue(); showToast(`Removed from ${playlist.name}`);
}
function orderKey() { return 'music-order:' + folder; }
function restoreTrackOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(orderKey()) || '[]');
    const order = new Map((Array.isArray(saved) ? saved : []).map((file, index) => [file, index]));
    tracks.sort((a, b) => (order.get(a.path) ?? Infinity) - (order.get(b.path) ?? Infinity) || a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' }));
  } catch {}
}
function saveTrackOrder() { if (folder) localStorage.setItem(orderKey(), JSON.stringify(tracks.map(track => track.path))); }
function restoreTrackAddedDates(list = tracks) {
  if (!folder) return;
  const key = `music-added:${folder}`;
  let added = {};
  try { added = JSON.parse(localStorage.getItem(key) || '{}'); if (!added || typeof added !== 'object' || Array.isArray(added)) added = {}; } catch {}
  const now = Date.now(); let changed = false;
  for (const track of list) {
    if (Number.isFinite(added[track.path])) track.addedAt = added[track.path];
    else { track.addedAt = now; added[track.path] = now; changed = true; }
  }
  if (changed) localStorage.setItem(key, JSON.stringify(added));
}
function normalizeSearch(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}
function parseMusicSearch(value) {
  const fieldAliases = { track: 'track', title: 'track', song: 'track', artist: 'artist', album: 'album', genre: 'genre', year: 'year', composer: 'composer', lyrics: 'lyrics' };
  const clauses = [];
  const tokens = String(value || '').match(/-?(?:(?:track|title|song|artist|album|genre|year|composer|lyrics):)?-?(?:"[^"]*"|'[^']*'|[^\s]+)/giu) || [];
  for (let raw of tokens) {
    let exclude = raw.startsWith('-');
    if (exclude) raw = raw.slice(1);
    let field = null;
    const prefix = raw.match(/^(track|title|song|artist|album|genre|year|composer|lyrics):/i);
    if (prefix) { field = fieldAliases[prefix[1].toLocaleLowerCase()]; raw = raw.slice(prefix[0].length); }
    if (raw.startsWith('-')) { exclude = true; raw = raw.slice(1); }
    const phrase = (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"));
    const text = phrase ? raw.slice(1, -1) : raw;
    const words = normalizeSearch(text);
    if (words.length) clauses.push({ field, words, phrase, exclude });
  }
  return clauses;
}
function damerauDistance(left, right, limit) {
  const a = Array.from(left), b = Array.from(right);
  if (Math.abs(a.length - b.length) > limit) return Infinity;
  const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = 0; i <= a.length; i++) rows[i][0] = i;
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}
function searchTermScore(queryWord, fields) {
  let best = Infinity;
  for (const { words, weight } of fields) {
    if (!words.length) continue;
    if (words.includes(queryWord)) best = Math.min(best, weight);
    else if (words.some(word => word.startsWith(queryWord))) best = Math.min(best, 3 + weight);
    else if (queryWord.length >= 3 && words.some(word => word.includes(queryWord))) best = Math.min(best, 9 + weight);
    const maxDistance = queryWord.length >= 8 ? 2 : queryWord.length >= 4 ? 1 : 0;
    for (const word of words) {
      if (!maxDistance || Math.abs(word.length - queryWord.length) > maxDistance) continue;
      const distance = damerauDistance(queryWord, word, maxDistance);
      if (distance <= maxDistance) best = Math.min(best, 28 + distance * 12 + weight);
    }
  }
  return best;
}
function trackSearchFields(track, field = null) {
  let fields = searchFieldCache.get(track);
  if (!fields) {
    const title = track.title || track.filename.replace(/\.[^.]+$/, '');
    fields = [
      { text: title, weight: 0, kind: 'track' }, { text: track.filename, weight: 2, kind: 'track' },
      { text: track.artist, weight: 4, kind: 'artist' }, { text: track.album, weight: 6, kind: 'album' },
      { text: track.composer, weight: 9, kind: 'composer' }, { text: track.genre, weight: 11, kind: 'genre' },
      { text: track.year, weight: 7, kind: 'year' }, { text: track.lyrics, weight: 20, kind: 'lyrics' }
    ].map(item => { const words = normalizeSearch(item.text); return { ...item, words, normalized: words.join(' ') }; });
    searchFieldCache.set(track, fields);
  }
  return fields.filter(item => !field || item.kind === field);
}
function fetchTrackInfo(track) {
  if (!track.infoPromise) {
    track.infoPromise = window.player.getTrackInfo(track.path)
      .then(info => {
        track.artwork = info?.artwork || '';
        if (Number.isFinite(Number(info?.duration)) && Number(info.duration) > 0) track.duration = Number(info.duration);
        return info;
      })
      .catch(error => { track.artwork = ''; throw error; })
      .finally(() => { track.artworkLoaded = true; });
  }
  return track.infoPromise;
}
function paintQueueArtwork(element, track) {
  if (track.artwork) {
    element.classList.add('has-cover');
    element.style.backgroundImage = `url("${track.artwork}")`;
  }
}
function scoreSearchClause(track, clause) {
  const fields = trackSearchFields(track, clause.field);
  if (!fields.length) return Infinity;
  if (clause.phrase) {
    const phrase = clause.words.join(' ');
    for (const field of fields) {
      if (field.normalized.includes(phrase)) return field.weight - 8;
    }
  }
  return clause.words.reduce((sum, word) => {
    const term = searchTermScore(word, fields);
    return Number.isFinite(sum) && Number.isFinite(term) ? sum + term : Infinity;
  }, 0);
}
function scoreTrackSearch(track, clauses) {
  let score = 0;
  for (const clause of clauses) {
    const clauseScore = scoreSearchClause(track, clause);
    if (clause.exclude) { if (Number.isFinite(clauseScore)) return Infinity; continue; }
    if (!Number.isFinite(clauseScore)) return Infinity;
    score += clauseScore;
  }
  return score;
}
function prioritisedIndexOrder(source) {
  const playlist = homeView === 'playlist' ? playlists.find(item => item.id === selectedPlaylistId) : null;
  const first = playlist ? playlist.tracks.map(trackForPath).filter(Boolean) : homeView === 'favorites' ? source.filter(track => favorites.has(track.path)) : [];
  if (!first.length) return source;
  const seen = new Set(first);
  return [...first, ...source.filter(track => !seen.has(track))];
}
function indexSearchMetadata() {
  const source = tracks;
  if (!source.length) return Promise.resolve();
  if (recommendationIndexing && recommendationMetadataSource === source && recommendationMetadataTask) return recommendationMetadataTask.then(() => indexSearchMetadata());
  if (searchMetadataSource === source && searchMetadataTask) return searchMetadataTask;
  searchMetadataSource = source;
  searchIndexing = true;
  let cursor = 0, indexed = 0;
  // Songs of the list on screen go first, so a title-sorted playlist settles
  // quickly instead of reshuffling while the whole library is read.
  const order = prioritisedIndexOrder(source);
  searchMetadataTask = Promise.all(Array.from({ length: Math.min(3, source.length) }, async () => {
    while (cursor < order.length) {
      const track = order[cursor++];
      if (track.searchIndexed) continue;
      try { Object.assign(track, await window.player.getTrackSearchInfo(track.path) || {}); } catch {}
      searchFieldCache.delete(track);
      recommender.invalidate(track);
      track.searchIndexed = true;
      track.recommendationIndexed = true;
      if (++indexed % 24 === 0 && tracks === source) scheduleQueueRefresh();
    }
  })).then(() => {
    if (tracks === source) { searchIndexing = false; clearTimeout(queueRefreshTimer); queueRefreshTimer = 0; renderQueue(); }
  });
  return searchMetadataTask;
}
function indexRecommendationMetadata() {
  const source = tracks;
  if (!source.length) return Promise.resolve();
  if (searchIndexing && searchMetadataSource === source && searchMetadataTask) return searchMetadataTask.then(() => indexRecommendationMetadata());
  if (recommendationMetadataSource === source && recommendationMetadataTask) return recommendationMetadataTask;
  recommendationMetadataSource = source;
  let cursor = 0;
  recommendationMetadataTask = Promise.all(Array.from({ length: Math.min(2, source.length) }, async () => {
    while (cursor < source.length && tracks === source) {
      const track = source[cursor++];
      if (track.recommendationIndexed || track.searchIndexed) { track.recommendationIndexed = true; continue; }
      try { Object.assign(track, await window.player.getTrackSearchInfo(track.path, false) || {}); } catch {}
      track.recommendationIndexed = true;
      searchFieldCache.delete(track);
      recommender.invalidate(track);
    }
  })).then(() => {
    if (tracks === source) recommendationIndexing = false;
  });
  return recommendationMetadataTask;
}
const QUEUE_PLAYING_ICON = '<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="7" width="2" height="4" rx="1"/><rect x="6" y="4" width="2" height="10" rx="1"/><rect x="10" y="2" width="2" height="14" rx="1"/><rect x="14" y="6" width="2" height="6" rx="1"/></svg>';
const QUEUE_PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M5.75 3C4.78 3 4 3.78 4 4.75v14.5c0 .97.78 1.75 1.75 1.75h3.5c.96 0 1.75-.78 1.75-1.75V4.75C11 3.78 10.2 3 9.25 3h-3.5Zm9 0C13.78 3 13 3.78 13 4.75v14.5c0 .97.78 1.75 1.75 1.75h3.5c.96 0 1.75-.78 1.75-1.75V4.75C20 3.78 19.2 3 18.25 3h-3.5Z"/></svg>';
const QUEUE_PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M5 5.27c0-1.7 1.83-2.79 3.33-1.97l12.36 6.72a2.25 2.25 0 0 1 0 3.96L8.33 20.7A2.25 2.25 0 0 1 5 18.73V5.27Z"/></svg>';
function queueSurfaceVisible() {
  return windowShell.classList.contains('home-open') && !ui.homeLibrary.classList.contains('hidden');
}
// Path lookups used to scan the whole library for every row; a map keeps them instant.
function trackForPath(path) {
  if (trackPathMapSource !== tracks || trackPathMap.size !== tracks.length) {
    trackPathMap = new Map(tracks.map(track => [track.path, track]));
    trackPathMapSource = tracks;
  }
  return trackPathMap.get(path);
}
// Brings the rows that are already on screen in line with the current state
// (now playing, play/pause, queued, favourites, titles) without rebuilding them.
function syncQueueRowState() {
  const playing = currentIndex >= 0 && !audio.paused;
  const currentPath = tracks[currentIndex]?.path;
  const queueView = homeView === 'queue';
  for (const row of ui.queueList.children) {
    const track = row.__track;
    if (!track) continue;
    const isCurrent = track.path === currentPath;
    const queued = playNextPaths.includes(track.path);
    row.classList.toggle('current', isCurrent);
    row.classList.toggle('queued-next', queued);
    row.dataset.canRemove = queued || homeView === 'playlist' || (queueView && !isCurrent) ? '1' : '0';
    const showPlaying = isCurrent && playing;
    const artwork = row.querySelector('.queue-artwork');
    const indicator = artwork?.querySelector('.queue-artwork-playing');
    if (artwork && showPlaying && !indicator) {
      const marker = document.createElement('span');
      marker.className = 'queue-artwork-playing'; marker.setAttribute('aria-label', 'Now playing');
      marker.innerHTML = QUEUE_PLAYING_ICON;
      artwork.append(marker);
    } else if (!showPlaying && indicator) indicator.remove();
    const playButton = row.querySelector('.queue-play');
    const playState = showPlaying ? 'pause' : 'play';
    if (playButton && playButton.dataset.state !== playState) {
      playButton.innerHTML = showPlaying ? QUEUE_PAUSE_ICON : QUEUE_PLAY_ICON;
      playButton.dataset.state = playState;
    }
    const label = row.querySelector('.queue-track strong');
    if (label) {
      const title = track.title || track.filename.replace(/\.[^.]+$/, '');
      if (label.textContent !== title) label.textContent = title;
      const subtitle = label.nextElementSibling;
      const artist = track.artist || 'Tap to play';
      if (subtitle && subtitle.textContent !== artist) subtitle.textContent = artist;
    }
    const favorite = row.querySelector('.queue-favorite');
    const isFavorite = favorites.has(track.path);
    if (favorite && favorite.classList.contains('active') !== isFavorite) {
      favorite.classList.toggle('active', isFavorite);
      favorite.title = isFavorite ? 'Remove from favorites' : 'Add to favorites';
      favorite.setAttribute('aria-label', favorite.title);
      favorite.setAttribute('aria-pressed', String(isFavorite));
    }
  }
}
// Metadata indexing finishes tracks in bursts; refreshing the list for every
// burst made it reshuffle and blink, so refreshes are spaced out.
function scheduleQueueRefresh(delay = 400) {
  if (queueRefreshTimer) return;
  queueRefreshTimer = setTimeout(() => { queueRefreshTimer = 0; renderQueue(); }, delay);
}
// Cover art is read from the files on demand, which is why rows used to pop in
// as you scrolled. Playlist, favourite and recommended songs are loaded quietly
// in the background so their covers are already there when a list opens.
function warmArtwork(list, limit = 24) {
  for (const track of list.slice(0, limit)) {
    if (track && !track.artworkLoaded && !track.infoPromise) artworkWarmPending.add(track);
  }
  if (!artworkWarmPending.size || artworkWarmScheduled) return;
  artworkWarmScheduled = true;
  const run = () => {
    artworkWarmScheduled = false;
    while (artworkWarmActive < 2 && artworkWarmPending.size) {
      const track = artworkWarmPending.values().next().value;
      artworkWarmPending.delete(track);
      if (track.artworkLoaded || track.infoPromise) continue;
      artworkWarmActive++;
      fetchTrackInfo(track).catch(() => {}).finally(() => {
        artworkWarmActive--;
        if (artworkWarmPending.size) warmArtwork([]);
      });
    }
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 700 });
  else setTimeout(run, 80);
}
function warmLibraryArtwork() {
  const list = [];
  for (const playlist of playlists) for (const path of playlist.tracks.slice(0, 18)) { const track = trackForPath(path); if (track) list.push(track); }
  let favoriteCount = 0;
  for (const track of tracks) if (favorites.has(track.path)) { list.push(track); if (++favoriteCount >= 18) break; }
  warmArtwork(list, 400);
}
function scheduleArtworkWarmup() {
  clearTimeout(artworkWarmupTimer);
  artworkWarmupTimer = setTimeout(warmLibraryArtwork, 700);
}
function renderQueue(force = false) {
  // Nothing to draw while the player screen, Home or Settings is open. The
  // list is brought up to date the moment its screen is shown again.
  if (!force && !queueSurfaceVisible()) { updateQueueStatus(); return; }
  const previousScrollTop = ui.queueList.scrollTop;
  const indexOfTrack = new Map(tracks.map((item, position) => [item, position]));
  const playlist = homeView === 'playlist' ? playlists.find(item => item.id === selectedPlaylistId) : null;
  let visibleTracks = playlist ? playlist.tracks.map(trackForPath).filter(Boolean) : homeView === 'favorites' ? tracks.filter(track => favorites.has(track.path)) : homeView === 'recommendations' ? recommender.recommend(currentIndex).map(trackForPath).filter(Boolean) : tracks;
  const queueView = homeView === 'queue';
  if (queueView) {
    const currentPath = tracks[currentIndex]?.path;
    const queuedPathList = playNextPaths.filter(path => path !== currentPath && trackForPath(path));
    const sequence = (playbackPaths || tracks.map(track => track.path)).filter(path => trackForPath(path));
    const anchor = playbackAnchorIndex(sequence);
    const upcomingPaths = anchor >= 0 ? sequence.slice(anchor + 1) : [];
    const orderedPaths = [...(currentPath ? [currentPath] : []), ...queuedPathList, ...upcomingPaths];
    const seenPaths = new Set();
    visibleTracks = orderedPaths.filter(path => {
      if (seenPaths.has(path)) return false;
      seenPaths.add(path);
      return true;
    }).map(trackForPath).filter(Boolean);
  } else if (!['search', 'recommendations'].includes(homeView)) {
    // Playlists and the library always show their own arrangement; the playing
    // queue lives in the player and never reorders the list they came from.
    visibleTracks = applySortOrder(visibleTracks);
  }
  const queryClauses = parseMusicSearch(ui.searchInput.value);
  const matches = homeView === 'search' && !queryClauses.length ? [] : visibleTracks.map((track, position) => ({ track, index: indexOfTrack.get(track) ?? -1, position, score: scoreTrackSearch(track, queryClauses) })).filter(item => Number.isFinite(item.score));
  if (queryClauses.length) matches.sort((a, b) => a.score - b.score || a.position - b.position);
  // Skip the rebuild when the list would come out exactly as it is now. Song
  // changes, play/pause, favourites and late-arriving tags are patched in place
  // instead, so rows never blink or reload their artwork.
  const viewKey = `${homeView}:${playlist?.id || ''}`;
  const dependsOnCurrent = queueView || homeView === 'recommendations';
  const signature = [viewKey, ui.searchInput.value, sortMode, shuffle ? 1 : 0, dependsOnCurrent ? currentIndex : '', searchIndexing ? 1 : 0, recommendationIndexing ? 1 : 0, tracks.length, matches.map(item => `${item.index}:${item.track.path}`).join('\n')].join('\u0001');
  if (signature === queueSignature && ui.queueList.childElementCount === (matches.length || 1)) {
    syncQueueRowState();
    updateQueueStatus();
    return;
  }
  queueSignature = signature;
  const sameView = viewKey === queueViewKey;
  queueViewKey = viewKey;
  queueArtworkObserver.disconnect();
  const rows = document.createDocumentFragment();
  let shown = 0;
  matches.forEach(({ track, index }) => {
    shown++;
    const row = document.createElement('div');
    row.className = 'queue-item' + (index === currentIndex ? ' current' : '') + (playNextPaths.includes(track.path) ? ' queued-next' : '');
    const canReorder = queueView ? track.path !== tracks[currentIndex]?.path : (homeView === 'all' || homeView === 'playlist') && !shuffle && sortMode === 'manual';
    row.draggable = canReorder; row.dataset.index = String(index); row.dataset.path = track.path; row.__track = track; row.title = row.draggable ? (queueView ? 'Drag to move in the queue' : 'Drag to reorder') : '';
    row.dataset.canRemove = playNextPaths.includes(track.path) || homeView === 'playlist' || (homeView === 'queue' && track.path !== tracks[currentIndex]?.path) ? '1' : '0';
    const swipeNextHint = document.createElement('span');
    swipeNextHint.className = 'queue-swipe-hint next'; swipeNextHint.setAttribute('aria-hidden', 'true');
    swipeNextHint.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M13.27 4.2a.75.75 0 0 0-1.04 1.1l6.25 5.95H3.75a.75.75 0 0 0 0 1.5h14.73l-6.25 5.95a.75.75 0 0 0 1.04 1.1l7.42-7.08a1 1 0 0 0 0-1.44L13.27 4.2Z"/></svg>';
    const swipeRemoveHint = document.createElement('span');
    swipeRemoveHint.className = 'queue-swipe-hint remove'; swipeRemoveHint.setAttribute('aria-hidden', 'true');
    swipeRemoveHint.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="m4.4 4.55.07-.08a.75.75 0 0 1 .98-.07l.08.07L12 10.94l6.47-6.47a.75.75 0 1 1 1.06 1.06L13.06 12l6.47 6.47c.27.27.3.68.07.98l-.07.08a.75.75 0 0 1-.98.07l-.08-.07L12 13.06l-6.47 6.47a.75.75 0 0 1-1.06-1.06L10.94 12 4.47 5.53a.75.75 0 0 1-.07-.98l.07-.08-.07.08Z"/></svg>';
    const rowContent = document.createElement('div'); rowContent.className = 'queue-item-content';
    const indexCell = document.createElement('span'); indexCell.className = 'queue-index-cell';
    const artwork = document.createElement('span'); artwork.className = 'queue-artwork'; artwork.setAttribute('aria-hidden', 'true');
    const fallback = document.createElement('span'); fallback.className = 'queue-artwork-fallback'; fallback.textContent = String.fromCharCode(9835); artwork.append(fallback);
    if (track.artwork) paintQueueArtwork(artwork, track);
    else if (!track.artworkLoaded) { artwork.__musicTrack = track; queueArtworkObserver.observe(artwork); }
    if (index === currentIndex && !audio.paused) {
      const playing = document.createElement('span'); playing.className = 'queue-artwork-playing'; playing.setAttribute('aria-label', 'Now playing');
      playing.innerHTML = QUEUE_PLAYING_ICON;
      artwork.append(playing);
    }
    const favorite = document.createElement('button'); favorite.type = 'button'; favorite.className = 'queue-favorite' + (favorites.has(track.path) ? ' active' : ''); favorite.title = favorites.has(track.path) ? 'Remove from favorites' : 'Add to favorites'; favorite.setAttribute('aria-label', favorite.title); favorite.setAttribute('aria-pressed', String(favorites.has(track.path)));
    favorite.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    indexCell.append(artwork);
    favorite.addEventListener('click', () => { favorites.has(track.path) ? favorites.delete(track.path) : favorites.add(track.path); localStorage.setItem('favorites', JSON.stringify([...favorites])); updatePlaybackHeader(); renderPlaylists(); renderQueue(); updateFavorite(); });
    const play = document.createElement('button'); play.type = 'button'; play.className = 'queue-select'; play.setAttribute('aria-label', `Play ${track.title || track.filename}`);
    const copy = document.createElement('span'); copy.className = 'queue-track';
    const title = document.createElement('strong'); title.textContent = track.title || track.filename.replace(/\.[^.]+$/, '');
    const artist = document.createElement('span'); artist.textContent = track.artist || 'Tap to play';
    copy.append(title, artist);
    play.append(copy);
    const action = document.createElement('button'); action.type = 'button'; action.className = 'queue-add';
    action.textContent = '+';
    action.title = 'Add to playlist';
    action.setAttribute('aria-label', `${action.title}: ${track.title || track.filename}`);
    action.addEventListener('click', () => addTrackToPlaylist(track.path));
    const playButton = document.createElement('button'); playButton.type = 'button'; playButton.className = 'queue-play'; playButton.title = 'Play'; playButton.setAttribute('aria-label', `Play ${track.title || track.filename}`);
    playButton.innerHTML = index === currentIndex && !audio.paused ? QUEUE_PAUSE_ICON : QUEUE_PLAY_ICON;
    indexCell.append(playButton);
    rowContent.append(indexCell, play);
    // Rows are arranged by dragging; playlists and the queue keep no add/remove controls.
    if (homeView !== 'playlist' && !queueView) rowContent.append(action);
    rowContent.append(favorite);
    const playFromList = () => {
      if (suppressRowClick) { suppressRowClick = false; return; }
      const queueRow = homeView === 'queue';
      if (!queueRow) playbackSource = playlist ? { type: 'playlist', id: playlist.id } : homeView === 'favorites' ? { type: 'favorites' } : homeView === 'recommendations' ? { type: 'recommendations' } : { type: 'all' };
      const queuedOneOff = queueRow && playNextPaths.includes(track.path);
      if (queueRow) playNextPaths = playNextPaths.filter(path => path !== track.path);
      // Build the queue from the list the song was picked from, in the order it
      // is arranged on screen (sort order included). The queue view keeps the
      // queue it is showing.
      const paths = homeView === 'recommendations' ? visibleTracks.map(item => item.path) : sourceTrackPaths();
      if (!queueRow || !playbackPaths?.length) setPlaybackPaths(paths, track.path);
      renderQueue(); playTrack(Number(row.dataset.index), true, queuedOneOff);
    };
    play.addEventListener('click', () => { showPlayer(); playFromList(); });
    playButton.addEventListener('click', playFromList);
    row.addEventListener('dragstart', event => { if (row.dataset.swipeLock === '1') { event.preventDefault(); return; } draggedIndex = index; draggedPath = track.path; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', track.path); row.classList.add('dragging'); });
    row.addEventListener('dragend', () => { draggedIndex = -1; draggedPath = ''; row.classList.remove('dragging'); });
    row.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; row.classList.add('drag-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', event => {
      event.preventDefault(); row.classList.remove('drag-over');
      if (homeView === 'queue') {
        const currentPath = tracks[currentIndex]?.path;
        if (draggedPath === currentPath) return;
        const visible = [...ui.queueList.querySelectorAll('.queue-item')].map(item => item.dataset.path);
        const from = visible.indexOf(draggedPath);
        const to = visible.indexOf(track.path);
        if (from < 0 || to < 0 || from === to) return;
        visible.splice(to, 0, visible.splice(from, 1)[0]);
        const sequence = (playbackPaths || tracks.map(item => item.path)).filter(path => tracks.some(item => item.path === path));
        const anchor = playbackAnchorIndex(sequence);
        if (anchor >= 0) {
          playbackPaths = [...new Set([...sequence.slice(0, anchor + 1), ...visible.filter(path => path !== currentPath)])];
        } else {
          playbackPaths = visible;
        }
        playNextPaths = [];
        renderQueue(); updateQueueStatus();
        suppressRowClick = true; setTimeout(() => { suppressRowClick = false; }, 500);
        return;
      }
      if (homeView === 'playlist') {
        const target = playlists.find(item => item.id === selectedPlaylistId);
        if (!target) return;
        const from = target.tracks.indexOf(draggedPath);
        const to = target.tracks.indexOf(track.path);
        if (from < 0 || to < 0 || from === to) return;
        target.tracks.splice(from, 1); target.tracks.splice(to, 0, draggedPath);
        savePlaylists(); renderPlaylists();
        if (playbackSource?.type === 'playlist' && playbackSource.id === target.id) {
          const resumePath = playbackResumePath;
          const resumeActive = playbackResumeActive;
          setPlaybackPaths(target.tracks);
          playbackResumePath = resumePath;
          playbackResumeActive = resumeActive;
        }
        renderQueue();
        showToast(`Moved in ${target.name}`, 1200);
        suppressRowClick = true; setTimeout(() => { suppressRowClick = false; }, 500);
        return;
      }
      const from = draggedIndex, to = Number(row.dataset.index);
      if (from < 0 || from === to) return;
      const [moved] = tracks.splice(from, 1); tracks.splice(to, 0, moved);
      if (currentIndex === from) currentIndex = to;
      else if (from < currentIndex && to >= currentIndex) currentIndex--;
      else if (from > currentIndex && to <= currentIndex) currentIndex++;
      saveTrackOrder(); renderQueue(); updateFavorite();
      suppressRowClick = true; setTimeout(() => { suppressRowClick = false; }, 500);
    });
    row.append(swipeNextHint, swipeRemoveHint, rowContent);
    rows.append(row);
  });
  if (!shown) { const empty = document.createElement('div'); empty.className = 'queue-empty'; empty.textContent = queueView ? 'Nothing in the queue. Hover a song and swipe right to play it next.' : homeView === 'search' && !queryClauses.length ? 'Search by song, artist, album, or lyrics' : homeView === 'search' && searchIndexing ? 'Checking song details…' : homeView === 'recommendations' && recommendationIndexing ? 'Learning your music taste…' : queryClauses.length ? 'No matching songs' : homeView === 'favorites' ? 'Your favorite songs will appear here' : homeView === 'recommendations' ? 'Play and favorite songs to personalize your recommendations.' : !tracks.length ? 'Choose a folder to add songs' : playlist ? 'This playlist is empty. Add songs from All Songs.' : 'Choose a folder to add songs'; rows.append(empty); }
  // One swap, so the list is never seen half built.
  ui.queueList.replaceChildren(rows);
  updateQueueStatus();
  if (!sameView) ui.queueList.scrollTop = 0;
  else if (previousScrollTop && ui.queueList.scrollTop !== previousScrollTop) ui.queueList.scrollTop = previousScrollTop;
}
// Everything that plays after the current song, in order: manually queued
// songs first, then the rest of the active list (wrapping for repeat-all).
function upcomingQueuePaths() {
  const current = tracks[currentIndex] || null;
  // Nothing has been played yet: don't advertise the whole library as "next".
  if (!current) return [];
  const known = new Set(tracks.map(track => track.path));
  const sequence = (playbackPaths?.length ? playbackPaths : tracks.map(track => track.path)).filter(path => known.has(path));
  const anchor = playbackAnchorIndex(sequence);
  let upcoming = anchor >= 0 ? sequence.slice(anchor + 1) : sequence;
  if (repeatMode === 'all' && anchor > 0) upcoming = [...upcoming, ...sequence.slice(0, anchor)];
  const queued = playNextPaths.filter(path => path !== current.path && known.has(path));
  return [...new Set([...queued, ...upcoming])].filter(path => path !== current.path);
}
function updateQueueStatus() {
  const upcoming = upcomingQueuePaths().length;
  ui.queueButton.title = 'Queue';
  ui.queueButton.setAttribute('aria-label', 'Show queue');
  ui.miniQueueButton.classList.toggle('has-up-next', Boolean(upcoming));
  if (miniQueueOpen) renderMiniQueue();
}
function miniQueueSequence() {
  const current = tracks[currentIndex] || null;
  const ordered = current ? [current.path, ...upcomingQueuePaths()] : upcomingQueuePaths();
  return ordered.map(path => tracks.find(track => track.path === path)).filter(Boolean);
}
function renderMiniQueue() {
  if (!ui.miniQueueList) return;
  const previousScrollTop = ui.miniQueueList.scrollTop;
  const items = miniQueueSequence();
  const currentPath = tracks[currentIndex]?.path;
  miniQueueArtworkObserver.disconnect();
  ui.miniQueueList.replaceChildren();
  items.forEach(track => {
    const isCurrent = track.path === currentPath;
    const index = tracks.indexOf(track);
    const row = document.createElement('div');
    row.className = `queue-item mini-queue-item${isCurrent ? ' current' : ''}${playNextPaths.includes(track.path) ? ' queued-next' : ''}`;
    row.dataset.index = String(index);
    row.dataset.path = track.path;
    row.dataset.canRemove = isCurrent ? '0' : '1';
    row.title = isCurrent ? 'Now playing' : 'Swipe right to play next · swipe left to remove';
    const swipeNextHint = document.createElement('span');
    swipeNextHint.className = 'queue-swipe-hint next'; swipeNextHint.setAttribute('aria-hidden', 'true');
    swipeNextHint.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M13.27 4.2a.75.75 0 0 0-1.04 1.1l6.25 5.95H3.75a.75.75 0 0 0 0 1.5h14.73l-6.25 5.95a.75.75 0 0 0 1.04 1.1l7.42-7.08a1 1 0 0 0 0-1.44L13.27 4.2Z"/></svg>';
    const swipeRemoveHint = document.createElement('span');
    swipeRemoveHint.className = 'queue-swipe-hint remove'; swipeRemoveHint.setAttribute('aria-hidden', 'true');
    swipeRemoveHint.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="m4.4 4.55.07-.08a.75.75 0 0 1 .98-.07l.08.07L12 10.94l6.47-6.47a.75.75 0 1 1 1.06 1.06L13.06 12l6.47 6.47c.27.27.3.68.07.98l-.07.08a.75.75 0 0 1-.98.07l-.08-.07L12 13.06l-6.47 6.47a.75.75 0 0 1-1.06-1.06L10.94 12 4.47 5.53a.75.75 0 0 1-.07-.98l.07-.08-.07.08Z"/></svg>';
    const rowContent = document.createElement('div');
    rowContent.className = 'queue-item-content';
    const indexCell = document.createElement('span');
    indexCell.className = 'queue-index-cell';
    const artwork = document.createElement('span');
    artwork.className = 'queue-artwork';
    artwork.setAttribute('aria-hidden', 'true');
    const fallback = document.createElement('span');
    fallback.className = 'queue-artwork-fallback';
    fallback.textContent = String.fromCharCode(9835);
    artwork.append(fallback);
    if (track.artwork) paintQueueArtwork(artwork, track);
    else if (!track.artworkLoaded) { artwork.__musicTrack = track; miniQueueArtworkObserver.observe(artwork); }
    if (isCurrent && !audio.paused) {
      const playing = document.createElement('span');
      playing.className = 'queue-artwork-playing';
      playing.setAttribute('aria-label', 'Now playing');
      playing.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="7" width="2" height="4" rx="1"/><rect x="6" y="4" width="2" height="10" rx="1"/><rect x="10" y="2" width="2" height="14" rx="1"/><rect x="14" y="6" width="2" height="6" rx="1"/></svg>';
      artwork.append(playing);
    }
    const playButton = document.createElement('button');
    playButton.type = 'button';
    playButton.className = 'queue-play';
    playButton.title = 'Play';
    playButton.setAttribute('aria-label', `Play ${track.title || track.filename}`);
    playButton.innerHTML = isCurrent && !audio.paused
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M5.75 3C4.78 3 4 3.78 4 4.75v14.5c0 .97.78 1.75 1.75 1.75h3.5c.96 0 1.75-.78 1.75-1.75V4.75C11 3.78 10.2 3 9.25 3h-3.5Zm9 0C13.78 3 13 3.78 13 4.75v14.5c0 .97.78 1.75 1.75 1.75h3.5c.96 0 1.75-.78 1.75-1.75V4.75C20 3.78 19.2 3 18.25 3h-3.5Z"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M5 5.27c0-1.7 1.83-2.79 3.33-1.97l12.36 6.72a2.25 2.25 0 0 1 0 3.96L8.33 20.7A2.25 2.25 0 0 1 5 18.73V5.27Z"/></svg>';
    indexCell.append(artwork, playButton);
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'queue-select';
    play.setAttribute('aria-label', `Play ${track.title || track.filename}`);
    const copy = document.createElement('span');
    copy.className = 'queue-track';
    const title = document.createElement('strong');
    title.textContent = track.title || track.filename.replace(/\.[^.]+$/, '');
    const artist = document.createElement('span');
    artist.textContent = track.artist || 'Unknown artist';
    copy.append(title, artist);
    play.append(copy);
    rowContent.append(indexCell, play);
    if (isCurrent || playNextPaths.includes(track.path)) {
      const state = document.createElement('span');
      state.className = 'mini-queue-state';
      state.textContent = isCurrent ? 'NOW' : 'NEXT';
      rowContent.append(state);
    }
    const playFromMini = () => {
      if (suppressRowClick) { suppressRowClick = false; return; }
      if (isCurrent) { closeMiniQueue(true); return; }
      const queuedOneOff = playNextPaths.includes(track.path);
      playNextPaths = playNextPaths.filter(path => path !== track.path);
      void playTrack(index, true, queuedOneOff);
      closeMiniQueue();
    };
    play.addEventListener('click', playFromMini);
    playButton.addEventListener('click', playFromMini);
    row.append(swipeNextHint, swipeRemoveHint, rowContent);
    ui.miniQueueList.append(row);
  });
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'mini-queue-empty';
    empty.textContent = 'Play a song to see what comes next.';
    ui.miniQueueList.append(empty);
  }
  // Queue updates (track change, reorder) must not yank the list back to the
  // top while it is being scrolled.
  if (previousScrollTop) ui.miniQueueList.scrollTop = previousScrollTop;
}
const MINI_QUEUE_REVEAL_PX = 130;

function setMiniQueueReveal(progress) {
  miniQueueReveal = Math.min(1, Math.max(0, progress));
  const wasOpen = miniQueueOpen;
  miniQueueOpen = miniQueueReveal > 0;
  // The compact mini window grows downward while the queue is showing.
  if (miniQueueOpen !== wasOpen) window.player.setMiniQueue?.(miniQueueOpen)?.catch?.(() => {});
  ui.miniQueuePanel.style.setProperty('--mini-queue-progress', miniQueueReveal.toFixed(4));
  ui.miniQueuePanel.classList.toggle('open', miniQueueReveal >= 0.999);
  ui.miniQueuePanel.setAttribute('aria-hidden', String(!miniQueueOpen));
  ui.miniQueueButton.classList.toggle('active', miniQueueOpen);
  ui.miniQueueButton.setAttribute('aria-expanded', String(miniQueueOpen));
}

function openMiniQueue() {
  if (!miniMode || miniResizePending || miniModeSyncPending) return;
  const fresh = !miniQueueOpen;
  clearTimeout(miniQueueSettleTimer);
  if (fresh) {
    renderMiniQueue();
    ui.miniQueueList.scrollTop = 0;
  }
  setMiniQueueReveal(1);
  if (fresh && !reduceMotion) {
    // Restart the staggered row entrance on every open.
    ui.miniQueuePanel.classList.remove('rows-in');
    void ui.miniQueuePanel.offsetWidth;
    ui.miniQueuePanel.classList.add('rows-in');
    clearTimeout(miniQueueRowsTimer);
    miniQueueRowsTimer = setTimeout(() => ui.miniQueuePanel.classList.remove('rows-in'), 700);
  }
}
function closeMiniQueue(returnFocus = false, lockWheel = true) {
  clearTimeout(miniQueueSettleTimer);
  if (!miniQueueOpen) return;
  if (lockWheel) miniQueueWheelLockUntil = performance.now() + 300;
  setMiniQueueReveal(0);
  clearTimeout(miniQueueRowsTimer);
  ui.miniQueuePanel.classList.remove('rows-in');
  ui.miniQueueList.scrollTop = 0;
  if (returnFocus) ui.miniQueueButton.focus({ preventScroll: true });
}
function toggleMiniQueue() {
  if (miniQueueReveal >= 0.999) closeMiniQueue(true);
  else openMiniQueue();
}

// The queue follows the wheel like a sheet: scrolling down slides it up in
// step, and once it is fully open the same gesture keeps scrolling the list.
// Releasing mid-way snaps to whichever end is closer, so it never hangs open.
function revealMiniQueueBy(delta) {
  if (!miniMode || miniResizePending || miniModeSyncPending) return;
  if (miniQueueReveal <= 0) {
    renderMiniQueue();
    ui.miniQueueList.scrollTop = 0;
  }
  setMiniQueueReveal(miniQueueReveal + delta / MINI_QUEUE_REVEAL_PX);
  clearTimeout(miniQueueSettleTimer);
  miniQueueSettleTimer = setTimeout(() => {
    if (miniQueueReveal >= 0.5) openMiniQueue();
    // A half-open sheet that falls back is not a deliberate close, so do not
    // lock the wheel and make the next downward scroll feel unresponsive.
    else closeMiniQueue(false, false);
  }, 160);
}

function wheelDeltaPixels(event) {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * 100;
  return event.deltaY;
}

function updateFavorite() {
  const path = tracks[currentIndex]?.path;
  const active = Boolean(path && favorites.has(path));
  for (const button of [ui.favoriteButton, ui.miniFavoriteButton]) {
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', active ? 'Remove from favorites' : 'Add to favorites');
    button.title = active ? 'Remove from favorites' : 'Add to favorites';
  }
}
function toggleFavorite() {
  const file = tracks[currentIndex]?.path;
  if (!file) return showToast('Play a song to save it as a favorite');
  if (favorites.has(file)) favorites.delete(file); else favorites.add(file);
  localStorage.setItem('favorites', JSON.stringify([...favorites])); updatePlaybackHeader(); updateFavorite(); renderPlaylists(); renderQueue();
}
async function selectFolder() {
  try {
    const result = await window.player.chooseFolder();
    if (!result) return;
    folder = result.folder;
    localStorage.setItem('musicFolder', folder);
    reconcileLibraryScan(result.tracks, null);
    ui.searchInput.value = '';
    currentIndex = -1;
    playbackPaths = null;
    playbackSource = null;
    playbackResumePath = '';
    playbackResumeActive = false;
    savePlaybackSource();
    audio.pause(); audio.removeAttribute('src'); audio.load(); setPlaying(false);
    ui.trackTitle.textContent = tracks.length ? 'Choose a song' : 'No music found';
    ui.trackArtist.textContent = tracks.length ? 'Your collection is ready to play' : 'Try a folder with MP3, FLAC, WAV or AAC files';
    ui.libraryLabel.textContent = 'YOUR LIBRARY';
    resetArtwork(); setTrackCount(); renderQueue(); renderPlaylists(); updateFavorite(); updateNowPlaying();
    showToast(tracks.length ? `${tracks.length} songs added to your library` : 'No supported audio files in that folder');
  } catch { showToast('Could not open that folder'); }
}
function resetArtwork() {
  edgeEnergy = 0;
  edgeBeat = 0; previousBass = 0; previousVisualizerTime = 0;
  document.querySelector('.window-shell').style.setProperty('--mini-edge-energy', '0');
  document.querySelector('.window-shell').style.setProperty('--mini-edge-wobble', '0');
  ui.artwork.classList.remove('has-art');
  ui.artwork.style.backgroundImage = '';
  setVisualizerTint('');
  ui.artwork.querySelector('.cover-glyph').textContent = '?';
  updateNowPlaying();
}
async function playTrack(index, autoplay = true, oneOff = false) {
  if (!tracks.length) { showToast('Choose a music folder first'); return; }
  const nextPath = tracks[(index + tracks.length) % tracks.length]?.path;
  if (nextPath && recommender.isTracking(nextPath) === false) recommender.finish(false, true, audio.duration);
  if (!playbackSource) playbackSource = { type: 'all' };
  savePlaybackSource();
  if (!playbackPaths && shuffle) setPlaybackPaths(sourceTrackPaths(), tracks[(index + tracks.length) % tracks.length]?.path);
  savePlaybackPosition(true);
  // A one-off from a playlist keeps that playlist as the queue; remember the
  // song it interrupted so playback resumes there afterward.
  if (oneOff && !playbackResumeActive) {
    const previousPath = tracks[currentIndex]?.path;
    const contextPaths = playbackPaths?.length ? playbackPaths : sourceTrackPaths();
    if (previousPath && contextPaths.includes(previousPath)) {
      playbackResumePath = previousPath;
      playbackResumeActive = true;
    }
  }
  currentIndex = (index + tracks.length) % tracks.length;
  const track = tracks[currentIndex];
  if (!oneOff && playbackPaths?.includes(track.path)) playbackResumeActive = false;
  localStorage.setItem('lastPlayedTrack', track.path);
  if (pendingResume?.path.toLocaleLowerCase() !== track.path.toLocaleLowerCase()) {
    pendingResume = null;
    localStorage.setItem('lastPlayedPosition', JSON.stringify({ path: track.path, time: 0 }));
  }
  const request = ++trackRequest;
  audio.src = track.url;
  audio.load();
  ui.trackTitle.textContent = track.filename.replace(/\.[^.]+$/, '');
  ui.trackArtist.textContent = 'Loading track information…';
  updatePlaybackHeader();
  resetArtwork(); updateFavorite(); updateNowPlaying(); renderQueue();
  const playback = autoplay ? audio.play().then(() => true).catch(() => false) : Promise.resolve(true);
  if (!autoplay) setPlaying(false);
  try {
    const info = await fetchTrackInfo(track);
    track.title = info?.title || track.filename.replace(/\.[^.]+$/, '');
    track.artist = info?.artist || 'Unknown artist';
    track.album = info?.album || '';
    searchFieldCache.delete(track);
    recommender.invalidate(track);
    if (request === trackRequest) {
      ui.trackTitle.textContent = track.title;
      ui.trackArtist.textContent = info?.album ? `${track.artist}  ·  ${info.album}` : track.artist;
      if (info?.artwork) {
        ui.artwork.style.backgroundImage = `url("${info.artwork}")`;
        ui.artwork.classList.add('has-art');
        setVisualizerTint(info.artwork);
      }
      updateNowPlaying();
      if (info?.duration && !Number.isFinite(audio.duration)) ui.duration.textContent = formatTime(info.duration);
      renderQueue();
    }
  } catch {
    track.title = track.filename.replace(/\.[^.]+$/, ''); track.artist = 'Unknown artist';
  }
  if (!(await playback) && request === trackRequest) void handleTrackPlaybackError(track, request);
}
function savePlaybackPosition(force = false) {
  const track = tracks[currentIndex];
  if (!track || !Number.isFinite(audio.currentTime)) return;
  const now = Date.now();
  if (!force && now - lastPositionSavedAt < 3000) return;
  lastPositionSavedAt = now;
  localStorage.setItem('lastPlayedPosition', JSON.stringify({ path: track.path, time: audio.currentTime }));
}
function reconcileLibraryScan(found, previousTrackPath = tracks[currentIndex]?.path) {
  const available = new Set(found.map(track => track.path.toLocaleLowerCase()));
  const root = folder.replace(/[\\/]+$/, '').toLocaleLowerCase();
  const belongsToFolder = filePath => {
    const candidate = filePath.toLocaleLowerCase();
    return candidate === root || candidate.startsWith(`${root}\\`) || candidate.startsWith(`${root}/`);
  };
  const keepReference = filePath => !belongsToFolder(filePath) || available.has(filePath.toLocaleLowerCase());
  recommender.prune(savedPath => !belongsToFolder(savedPath) || available.has(savedPath.toLocaleLowerCase()));
  const lastPlayedPath = localStorage.getItem('lastPlayedTrack');
  if (lastPlayedPath && belongsToFolder(lastPlayedPath) && !available.has(lastPlayedPath.toLocaleLowerCase())) {
    localStorage.removeItem('lastPlayedTrack');
    try {
      const savedPosition = JSON.parse(localStorage.getItem('lastPlayedPosition') || 'null');
      if (savedPosition?.path?.toLocaleLowerCase() === lastPlayedPath.toLocaleLowerCase()) localStorage.removeItem('lastPlayedPosition');
    } catch { localStorage.removeItem('lastPlayedPosition'); }
  }
  let playlistsChanged = false;
  for (const playlist of playlists) {
    const keptTracks = playlist.tracks.filter(keepReference);
    if (keptTracks.length !== playlist.tracks.length) { playlist.tracks = keptTracks; playlistsChanged = true; }
  }
  const keptFavorites = [...favorites].filter(keepReference);
  const favoritesChanged = keptFavorites.length !== favorites.size;
  favorites = new Set(keptFavorites);
  if (playlistsChanged) savePlaylists();
  if (favoritesChanged) localStorage.setItem('favorites', JSON.stringify(keptFavorites));

  const addedKey = `music-added:${folder}`;
  try {
    const added = JSON.parse(localStorage.getItem(addedKey) || '{}');
    for (const savedPath of Object.keys(added)) if (!available.has(savedPath.toLocaleLowerCase())) delete added[savedPath];
    localStorage.setItem(addedKey, JSON.stringify(added));
  } catch {}

  // Keep the song objects we already have: they carry cover art, tags and the
  // search/recommendation index. Replacing them on every scan made the next
  // screen start from scratch and redraw everything.
  const previousTracks = tracks;
  const known = new Map(previousTracks.map(track => [track.path.toLocaleLowerCase(), track]));
  tracks = found.map(item => {
    const existing = known.get(item.path.toLocaleLowerCase());
    if (!existing) return item;
    existing.path = item.path; existing.url = item.url; existing.filename = item.filename;
    return existing;
  });
  restoreTrackAddedDates();
  restoreTrackOrder();
  const libraryUnchanged = previousTracks.length === tracks.length && previousTracks.every((track, position) => track === tracks[position]);
  if (libraryUnchanged) tracks = previousTracks;
  const previousKey = previousTrackPath?.toLocaleLowerCase();
  currentIndex = previousKey ? tracks.findIndex(track => track.path.toLocaleLowerCase() === previousKey) : -1;
  if (playbackPaths) playbackPaths = playbackPaths.filter(keepReference);
  const currentWasRemoved = Boolean(previousKey && currentIndex < 0);
  if (currentWasRemoved) {
    ++trackRequest;
    currentIndex = -1;
    audio.pause(); audio.removeAttribute('src'); audio.load();
    pendingResume = null;
    if (localStorage.getItem('lastPlayedTrack')?.toLocaleLowerCase() === previousKey) {
      localStorage.removeItem('lastPlayedTrack');
      try {
        const savedPosition = JSON.parse(localStorage.getItem('lastPlayedPosition') || 'null');
        if (savedPosition?.path?.toLocaleLowerCase() === previousKey) localStorage.removeItem('lastPlayedPosition');
      } catch { localStorage.removeItem('lastPlayedPosition'); }
    }
    ui.trackTitle.textContent = tracks.length ? 'Track unavailable' : 'No music found';
    ui.trackArtist.textContent = tracks.length ? 'Removed from your music folder' : 'Your folder may have moved';
    ui.currentTime.textContent = '0:00'; ui.duration.textContent = '0:00'; setSeekValue(0);
    setPlaying(false); resetArtwork();
  }
  // A rescan that found nothing new (the usual case) changes nothing on screen.
  if (libraryUnchanged && !currentWasRemoved && !playlistsChanged && !favoritesChanged) return false;
  setTrackCount(); renderQueue(); renderPlaylists(); updateFavorite(); updatePlaybackHeader(); updateNowPlaying();
  if (['home', 'recommendations'].includes(homeView)) ensureRecommendationMetadata();
  scheduleArtworkWarmup();
  return currentWasRemoved;
}

async function handleTrackPlaybackError(track, request) {
  if (!folder || request !== trackRequest || audioErrorRequest === request) return;
  audioErrorRequest = request;
  setPlaying(false);
  try {
    const found = await window.player.scanFolder(folder);
    if (request !== trackRequest) return;
    const stillAvailable = found.some(item => item.path.toLocaleLowerCase() === track.path.toLocaleLowerCase());
    const removed = reconcileLibraryScan(found, track.path);
    showToast(removed || !stillAvailable ? 'Song removed from your music folder' : 'This audio format could not be played by Windows');
  } catch {
    showToast('Could not check the music folder');
  }
}

async function rescan() {
  if (!folder) { await selectFolder(); return; }
  try {
    const oldTrack = tracks[currentIndex]?.path;
    const found = await window.player.scanFolder(folder);
    const removedCurrent = reconcileLibraryScan(found, oldTrack);
    showToast(removedCurrent ? 'Current song was removed from your music folder' : `${tracks.length} songs in your library`);
  } catch { showToast('Could not rescan that folder'); }
}
function stopPlaybackAtQueueEnd() {
  audio.pause();
  audio.currentTime = 0;
  setPlaying(false);
}
function moveTrack(direction) {
  if (!tracks.length) { showToast('Choose a music folder first'); return; }
  if (currentIndex < 0) return playTrack(0);
  if (direction > 0 && playNextPaths.length) {
    const nextPath = playNextPaths.find(path => tracks.some(track => track.path === path));
    if (nextPath) {
      playNextPaths = playNextPaths.filter(path => path !== nextPath);
      return playTrack(tracks.findIndex(track => track.path === nextPath), true, true);
    }
  }
  if (!playbackPaths) {
    const resumePath = playbackResumePath;
    const resumeActive = playbackResumeActive;
    setPlaybackPaths(sourceTrackPaths());
    playbackResumePath = resumePath;
    playbackResumeActive = resumeActive;
  }
  const sequence = playbackPaths?.filter(path => tracks.some(track => track.path === path)) || tracks.map(track => track.path);
  const anchor = playbackAnchorIndex(sequence);
  if (anchor < 0) return playTrack(0);
  const playAt = position => playTrack(tracks.findIndex(track => track.path === sequence[position]));
  // A one-off from another playlist: back returns to the song it interrupted,
  // forward continues with the playlist after it.
  if (playbackResumeActive) {
    playbackResumeActive = false;
    const position = direction < 0 ? anchor : anchor + 1;
    if (position < sequence.length) return playAt(position);
    if (repeatMode === 'all') return playAt(0);
    return stopPlaybackAtQueueEnd();
  }
  const position = anchor + direction;
  if (position >= sequence.length) {
    if (repeatMode === 'all') return playAt(0);
    // End of the playlist with repeat off: stop instead of wrapping back to
    // its first song. This is the one-song-playlist case too.
    return stopPlaybackAtQueueEnd();
  }
  if (position < 0) {
    if (repeatMode === 'all') return playAt(sequence.length - 1);
    // At the first song, Previous restarts it instead of jumping to the end.
    return playAt(anchor);
  }
  return playAt(position);
}

function queuePlayNext(index, row = null) {
  const track = tracks[index];
  if (!track) return false;
  if (index === currentIndex) { showToast('That song is already playing', 1400); return false; }
  if (currentIndex < 0 || !audio.getAttribute('src')) {
    showPlayer();
    void playTrack(index);
    return true;
  }
  playNextPaths = [track.path, ...playNextPaths.filter(path => path !== track.path)];
  if (row) { row.classList.add('queued-next'); row.dataset.canRemove = '1'; }
  updateQueueStatus();
  showToast(`Playing next: ${track.title || track.filename.replace(/\.[^.]+$/, '')}`, 1400);
  return true;
}
function removeTrackFromQueue(path, fromQueueView = homeView === 'queue', row = null) {
  playNextPaths = playNextPaths.filter(item => item !== path);
  if (playbackResumePath === path) playbackResumePath = '';
  if (fromQueueView) {
    // When no explicit playback queue exists yet, the visible queue is the
    // library order. Materialise it so a removed song does not reappear.
    const sequence = playbackPaths?.length ? playbackPaths : tracks.map(track => track.path);
    playbackPaths = sequence.filter(item => item !== path);
  }
  if (row) {
    row.classList.remove('queued-next');
    row.dataset.canRemove = fromQueueView || playNextPaths.includes(path) ? '1' : '0';
  }
  updateQueueStatus();
  if (fromQueueView && row?.isConnected) row.remove();
  if (fromQueueView && !ui.queueList.querySelector('.queue-item')) renderQueue();
  showToast('Removed from queue', 1400);
}
function collapseQueueRow(row, done) {
  if (!row?.isConnected) { done(); return; }
  row.style.height = `${row.offsetHeight}px`;
  void row.offsetHeight;
  row.classList.add('swipe-removing');
  const content = row.querySelector('.queue-item-content');
  if (content) {
    content.style.transition = 'transform .22s cubic-bezier(.32,.72,0,1),opacity .18s ease';
    content.style.transform = 'translate3d(-100%,0,0)';
    content.style.opacity = '0';
  }
  setTimeout(done, 220);
}

// Apple Music / Spotify style swipe: the song card follows your finger with a
// rubber-band, the action icon behind it grows as you pull, and releasing past
// the threshold plays the song next (right) or removes it (left).
const SWIPE_COMMIT = 46;
const SWIPE_MAX = 132;
const SWIPE_EDGE = 34;
const SWIPE_VELOCITY = 0.5;
const SWIPE_SETTLE_MS = 200;
const SWIPE_SETTLE_EASE = 'cubic-bezier(.22,1,.36,1)';
const WHEEL_IDLE_MS = 90;
const WHEEL_MAX_MS = 750;
let swipeState = null;
let wheelSwipe = null;
let swipeCooldownUntil = 0;
let lastHorizontalWheelAt = 0;
let lastWheelDirection = 0;

function swipeContent(row) {
  return row.querySelector('.queue-item-content');
}
function setSwipeRow(row, distance) {
  const content = swipeContent(row);
  if (!content) return 0;
  const canRemove = row.dataset.canRemove === '1';
  const limit = distance < 0 && !canRemove ? SWIPE_EDGE : SWIPE_MAX;
  const amount = Math.abs(distance);
  const dx = (distance < 0 ? -1 : 1) * (amount <= limit ? amount : limit + (amount - limit) * .12);
  row._swipeOffset = dx;
  content.style.transform = `translate3d(${dx}px,0,0)`;
  const progress = Math.min(1, Math.abs(dx) / SWIPE_COMMIT);
  row.style.setProperty('--swipe-p', progress.toFixed(3));
  row.style.setProperty('--swipe-next', dx > 0 ? progress.toFixed(3) : '0');
  row.style.setProperty('--swipe-remove', dx < 0 && canRemove ? progress.toFixed(3) : '0');
  row.style.setProperty('--swipe-next-w', `${dx > 0 ? Math.round(dx) : 0}px`);
  row.style.setProperty('--swipe-remove-w', `${dx < 0 && canRemove ? Math.round(-dx) : 0}px`);
  return dx;
}
function holdSwipeRow(row) {
  const content = swipeContent(row);
  if (!content) return;
  clearTimeout(row._swipeResetTimer);
  row.classList.remove('swipe-settling');
  content.style.transition = 'none';
  content.style.opacity = '1';
  row.classList.add('swiping');
}
function clearSwipeRow(row) {
  const content = swipeContent(row);
  row.classList.remove('swiping', 'swipe-settling');
  if (content) { content.style.transition = ''; content.style.transform = ''; content.style.opacity = ''; }
  for (const prop of ['--swipe-p', '--swipe-next', '--swipe-remove', '--swipe-next-w', '--swipe-remove-w']) row.style.removeProperty(prop);
  row._swipeOffset = 0;
  row.dataset.swipeLock = '0';
  if (row.dataset.dragRestore === '1') { row.draggable = true; delete row.dataset.dragRestore; }
}
// One crisp pass back to rest. The card always glides from where the finger
// left it straight to zero with a decelerating curve, so it never springs past
// its starting position and never bounces.
function resetSwipeRow(row) {
  const content = swipeContent(row);
  if (!content) return;
  const offset = row._swipeOffset || 0;
  row.classList.remove('swiping');
  row.dataset.swipeLock = '0';
  if (row.dataset.dragRestore === '1') { row.draggable = true; delete row.dataset.dragRestore; }
  clearTimeout(row._swipeResetTimer);
  content.style.transition = 'none';
  content.style.transform = `translate3d(${offset}px,0,0)`;
  void content.offsetWidth; // flush the held frame so the return starts from here
  row.classList.add('swipe-settling');
  content.style.transition = `transform ${SWIPE_SETTLE_MS}ms ${SWIPE_SETTLE_EASE}`;
  content.style.transform = 'translate3d(0,0,0)';
  row.style.setProperty('--swipe-p', '0');
  row.style.setProperty('--swipe-next', '0');
  row.style.setProperty('--swipe-remove', '0');
  row._swipeOffset = 0;
  row._swipeResetTimer = setTimeout(() => { if (row.isConnected) clearSwipeRow(row); }, SWIPE_SETTLE_MS + 60);
}
function finishSwipeRow(row, distance, velocity = 0) {
  const index = Number(row.dataset.index);
  const track = tracks[index];
  if (!track) { resetSwipeRow(row); return; }
  const canRemove = row.dataset.canRemove === '1';
  const right = distance >= SWIPE_COMMIT || (velocity > SWIPE_VELOCITY && distance > 14);
  const left = canRemove && (distance <= -SWIPE_COMMIT || (velocity < -SWIPE_VELOCITY && distance < -14));
  if (!right && !left) { resetSwipeRow(row); return; }
  row.classList.remove('swiping');
  swipeCooldownUntil = Date.now() + SWIPE_SETTLE_MS;
  const inMiniQueue = Boolean(row.closest('#miniQueueList'));
  if (right) {
    const queued = queuePlayNext(index, row);
    if (!inMiniQueue || !queued) resetSwipeRow(row);
    return;
  }
  if (inMiniQueue) {
    const wasQueuedNext = playNextPaths.includes(track.path);
    collapseQueueRow(row, () => removeTrackFromQueue(track.path, !wasQueuedNext, row));
    return;
  }
  if (homeView === 'playlist') {
    // Swipe left removes the song from the open playlist, mirroring the queue gesture.
    collapseQueueRow(row, () => removeTrackFromPlaylist(track.path));
    return;
  }
  if (homeView !== 'queue') {
    // In the library, left swipe only removes the song from the queue. The song
    // stays in the library, so it no longer vanishes and reappears.
    resetSwipeRow(row);
    setTimeout(() => removeTrackFromQueue(track.path, false, row), 140);
    return;
  }
  collapseQueueRow(row, () => removeTrackFromQueue(track.path, true, row));
}

function endWheelSwipe() {
  if (!wheelSwipe) return;
  const { row, distance } = wheelSwipe;
  clearTimeout(wheelSwipe.timer);
  wheelSwipe = null;
  finishSwipeRow(row, distance);
}
function handleQueueWheelSwipe(event) {
  const now = Date.now();
  if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
  const direction = Math.sign(event.deltaX);
  // While a swipe settles, trackpad momentum keeps arriving. Remember when the
  // last delta landed so leftover momentum cannot restart the swipe, but keep
  // the committed gesture's direction so a deliberate reverse swipe is still
  // recognised once the settle finishes.
  if (swipeState || now < swipeCooldownUntil) { lastHorizontalWheelAt = now; return; }
  const row = event.target instanceof Element ? event.target.closest('.queue-item') : null;
  if (!row) return;
  event.preventDefault();
  if (wheelSwipe && wheelSwipe.row !== row) endWheelSwipe();
  if (!wheelSwipe) {
    // A same-direction burst this close to the previous delta is momentum. A
    // reversal is the user asking for the opposite action, so let it start at
    // once instead of making them move the pointer away and back.
    const gap = now - lastHorizontalWheelAt;
    if (gap < 100 && direction === lastWheelDirection) { lastHorizontalWheelAt = now; return; }
    wheelSwipe = { row, raw: 0, distance: 0, timer: 0, startedAt: now, ema: 0, peakEma: 0, count: 0 };
    holdSwipeRow(row);
  }
  lastHorizontalWheelAt = now;
  lastWheelDirection = direction;
  const gesture = wheelSwipe;
  clearTimeout(gesture.timer);
  // Keep the raw finger distance and let setSwipeRow apply the resistance, so
  // reversing direction responds instantly instead of fighting a clamped value.
  gesture.raw -= event.deltaX;
  gesture.distance = setSwipeRow(row, gesture.raw);
  // A trackpad keeps gliding after the fingers lift and that glide decays
  // smoothly. Waiting for it to stop kept the card out for over a second, while
  // committing at the threshold snapped it back under the fingers. Follow the
  // gesture and settle the moment the deltas start coasting down.
  const magnitude = Math.abs(event.deltaX);
  gesture.count++;
  gesture.ema = gesture.count === 1 ? magnitude : gesture.ema * .62 + magnitude * .38;
  gesture.peakEma = Math.max(gesture.peakEma, gesture.ema);
  const coasting = gesture.count > 2
    && now - gesture.startedAt > 100
    && gesture.ema < gesture.peakEma * .55;
  if (coasting || now - gesture.startedAt > WHEEL_MAX_MS) { endWheelSwipe(); return; }
  // Fallback for deltas that simply stop without a decay tail.
  gesture.timer = setTimeout(() => {
    if (wheelSwipe !== gesture) return;
    wheelSwipe = null;
    finishSwipeRow(gesture.row, gesture.distance);
  }, WHEEL_IDLE_MS);
}
ui.queueList.addEventListener('wheel', handleQueueWheelSwipe, { passive: false });
ui.miniQueueList.addEventListener('wheel', handleQueueWheelSwipe, { passive: false });

function endPointerSwipe(event) {
  window.removeEventListener('pointermove', movePointerSwipe);
  window.removeEventListener('pointerup', endPointerSwipe);
  window.removeEventListener('pointercancel', endPointerSwipe);
  const state = swipeState;
  swipeState = null;
  if (!state) return;
  if (state.frame) { cancelAnimationFrame(state.frame); state.frame = 0; }
  if (!state.horizontal) return;
  if (event?.type === 'pointercancel') { resetSwipeRow(state.row); return; }
  const finalX = Number.isFinite(event?.clientX) ? event.clientX : state.pendingX;
  const distance = setSwipeRow(state.row, finalX - state.startX);
  finishSwipeRow(state.row, distance, state.velocity);
}
function movePointerSwipe(event) {
  const state = swipeState;
  if (!state || event.pointerId !== state.pointerId) return;
  const totalX = event.clientX - state.originX;
  const dy = event.clientY - state.startY;
  if (!state.horizontal) {
    if (Math.abs(totalX) < 5 && Math.abs(dy) < 5) return;
    // Vertical movement keeps the existing drag-to-reorder/scroll behaviour.
    if (Math.abs(totalX) <= Math.abs(dy) * 1.2) { endPointerSwipe(); return; }
    state.horizontal = true;
    // Pull from the point where the gesture locks in so the card starts moving
    // with the finger instead of jumping the dead-zone distance.
    state.startX = event.clientX;
    if (state.row.draggable) { state.row.draggable = false; state.row.dataset.dragRestore = '1'; }
    state.row.dataset.swipeLock = '1';
    holdSwipeRow(state.row);
  }
  event.preventDefault();
  // Track flick speed so a quick, short swipe still commits like it does in
  // Apple Music instead of snapping back.
  const now = performance.now();
  const dt = Math.max(8, now - state.lastTime);
  const instant = (event.clientX - state.lastX) / dt;
  state.velocity = state.velocity * .6 + instant * .4;
  state.lastX = event.clientX;
  state.lastTime = now;
  state.pendingX = event.clientX;
  suppressRowClick = true;
  clearTimeout(state.clickTimer);
  state.clickTimer = setTimeout(() => { suppressRowClick = false; }, 250);
  if (!state.frame) {
    // Paint at most once per frame so a fast drag stays smooth.
    state.frame = requestAnimationFrame(() => {
      state.frame = 0;
      if (swipeState !== state || !state.horizontal) return;
      setSwipeRow(state.row, state.pendingX - state.startX);
    });
  }
}
function startQueuePointerSwipe(event) {
  if (swipeState || wheelSwipe || Date.now() < swipeCooldownUntil || event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target || target.closest('.queue-add, .queue-favorite, .queue-remove')) return;
  const row = target.closest('.queue-item');
  if (!row) return;
  // Capture the pointer so a drag that ends outside the small mini-player
  // window still delivers pointerup instead of leaving the gesture stuck.
  try { target.setPointerCapture(event.pointerId); } catch {}
  swipeState = { row, originX: event.clientX, startX: event.clientX, startY: event.clientY, pendingX: event.clientX, pointerId: event.pointerId, horizontal: false, clickTimer: 0, lastX: event.clientX, lastTime: performance.now(), velocity: 0, frame: 0 };
  window.addEventListener('pointermove', movePointerSwipe);
  window.addEventListener('pointerup', endPointerSwipe);
  window.addEventListener('pointercancel', endPointerSwipe);
}
ui.queueList.addEventListener('pointerdown', startQueuePointerSwipe);
ui.miniQueueList.addEventListener('pointerdown', startQueuePointerSwipe);

function restartCurrentTrack() {
  if (currentIndex >= 0) return playTrack(currentIndex);
  return playTrack(0);
}

function handleTrackEnded() {
  recommender.finish(true, false, audio.duration);
  if (repeatMode === 'one') {
    if (currentIndex >= 0) void playTrack(currentIndex);
    return;
  }
  if (playNextPaths.length) { moveTrack(1); return; }
  const sequence = (playbackPaths || sourceTrackPaths()).filter(filePath => tracks.some(track => track.path === filePath));
  const anchor = playbackAnchorIndex(sequence);
  if (anchor >= 0 && anchor < sequence.length - 1) { moveTrack(1); return; }
  if (repeatMode === 'all' && sequence.length) { moveTrack(1); return; }
  stopPlaybackAtQueueEnd();
}
ui.settingsFolderButton.addEventListener('click', selectFolder);
ui.settingsRescanButton.addEventListener('click', rescan);
const refreshLibrary = () => { if (folder) void rescan(); else void selectFolder(); };
ui.refreshLibraryButton.addEventListener('click', refreshLibrary);
ui.homeRefreshButton.addEventListener('click', refreshLibrary);
ui.defaultAudioButton.addEventListener('click', async () => {
  if (!await window.player.openDefaultApps('audio')) showToast('Install MyPlayer to register MyMusic with Windows.');
});
ui.homeCloseButton.addEventListener('click', () => window.player.close());
ui.homeMinimizeButton.addEventListener('click', () => window.player.minimize());
ui.homeButton.addEventListener('click', () => showHome());
ui.playerBackButton.addEventListener('click', returnToPlayerEntry);
ui.homeHomeButton.addEventListener('click', () => showHome());
ui.homeSettingsButton.addEventListener('click', () => showHome('settings'));
ui.homeSearchButton.addEventListener('click', openSearch);
ui.allSongsCard.addEventListener('click', () => showHome('all'));
ui.favoritesCard.addEventListener('click', () => showHome('favorites'));
ui.recommendationsCard.addEventListener('click', () => showHome('recommendations'));
function syncRecommendationsHeight() {
  if (!ui.homeShortcuts.classList.contains('recommendations-revealed')) return;
  const card = ui.homeShortcuts.querySelector('.recommendations-card');
  if (card) card.style.maxHeight = `${card.scrollHeight}px`;
}
function setRecommendationsExpanded(expanded) {
  const revealed = Boolean(expanded) && homeView === 'home';
  const card = ui.homeShortcuts.querySelector('.recommendations-card');
  ui.homeShortcuts.classList.toggle('recommendations-revealed', revealed);
  ui.recommendationsToggle.setAttribute('aria-expanded', String(revealed));
  ui.recommendationsToggle.title = revealed ? 'Hide recommendations' : 'Show recommendations';
  ui.recommendationsToggle.setAttribute('aria-label', revealed ? 'Hide recommendations' : 'Show recommendations');
  if (!card) return;
  if (!revealed) {
    card.style.maxHeight = '0px';
    card.style.opacity = '0';
    card.style.transform = 'translateY(-10px)';
    card.style.marginBottom = '0px';
    card.setAttribute('aria-hidden', 'true');
    return;
  }
  card.style.maxHeight = `${card.scrollHeight}px`;
  card.style.opacity = '';
  card.style.transform = '';
  card.style.marginBottom = '14px';
  card.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => {
    if (!ui.homeShortcuts.classList.contains('recommendations-revealed')) return;
    for (const art of ui.recommendationPreview.querySelectorAll('.recommendation-song-art')) {
      const track = art.__musicTrack;
      if (track?.artwork) paintRecommendationArtwork(art, track);
      else if (track && !track.artworkLoaded) {
        recommendationArtworkObserver.unobserve(art);
        recommendationArtworkObserver.observe(art);
      }
    }
  });
}
ui.recommendationsToggle.addEventListener('click', () => {
  setRecommendationsExpanded(!ui.homeShortcuts.classList.contains('recommendations-revealed'));
});
ui.homeCreatePlaylistButton.addEventListener('click', () => { ui.playlistName.value = ''; ui.playlistDialog.showModal(); ui.playlistName.focus(); });
ui.cancelPlaylist.addEventListener('click', () => ui.playlistDialog.close());
ui.cancelAddPlaylist.addEventListener('click', () => ui.addPlaylistDialog.close());
ui.playlistForm.addEventListener('submit', event => {
  event.preventDefault(); const name = ui.playlistName.value.trim(); if (!name) return;
  const id = crypto.randomUUID();
  const playlist = { id, name, tracks: [], cover: defaultPlaylistCoverKey({ id, name }) }; playlists.push(playlist); savePlaylists(); ui.playlistDialog.close(); showHome('playlist', playlist.id);
});
ui.addPlaylistForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!trackToAdd) { ui.addPlaylistDialog.close(); return; }
  const added = [];
  const addedIds = [];
  const removed = [];
  for (const playlist of playlists) {
    const containsTrack = playlist.tracks.includes(trackToAdd);
    const shouldContainTrack = selectedPlaylistIds.has(playlist.id);
    if (shouldContainTrack && !containsTrack) {
      playlist.tracks.push(trackToAdd);
      added.push(playlist.name);
      addedIds.push(playlist.id);
    } else if (!shouldContainTrack && containsTrack) {
      playlist.tracks = playlist.tracks.filter(path => path !== trackToAdd);
      removed.push(playlist.name);
    }
  }
  // The active playlist may have gained or lost songs; keep its playback queue
  // in step without interrupting the current song.
  const activePlaylist = playbackSource?.type === 'playlist' ? playlists.find(playlist => playlist.id === playbackSource.id) : null;
  if (activePlaylist) syncPlaybackQueueFromPlaylist(activePlaylist);
  if (added.length || removed.length) {
    if (trackToPromote && addedIds.length) {
      const addedSet = new Set(addedIds);
      playlists = [...playlists.filter(playlist => addedSet.has(playlist.id)), ...playlists.filter(playlist => !addedSet.has(playlist.id))];
    }
    savePlaylists(); updatePlaybackHeader(); renderPlaylists(); renderQueue();
  }
  ui.addPlaylistDialog.close();
  if (added.length && removed.length) showToast(`Updated playlists: added ${added.length}, removed ${removed.length}`);
  else if (added.length) showToast(added.length === 1 ? `Added to ${added[0]}` : `Added to ${added.length} playlists`);
  else if (removed.length) showToast(removed.length === 1 ? `Removed from ${removed[0]}` : `Removed from ${removed.length} playlists`);
});
ui.nowPlayingBar.addEventListener('click', showPlayer);
ui.nowPlayingPlay.addEventListener('click', event => { event.stopPropagation(); ui.playButton.click(); });
function settleModeAnimation(animation, duration) {
  return new Promise(resolve => {
    let settled = false;
    let timer;
    const finish = force => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (force) { try { animation.finish(); } catch {} }
      resolve();
    };
    const onVisibilityChange = () => { if (document.hidden) finish(true); };
    animation.finished.then(() => finish(false), () => finish(false));
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.hidden || duration === 0) finish(true);
    else timer = setTimeout(() => finish(true), duration + 120);
  });
}
async function resizePlayer(mini, destination = 'player') {
  if (miniResizePending || miniModeSyncPending) return;
  miniResizePending = true;
  const shell = document.querySelector('.window-shell');
  const requestedMode = Boolean(mini);
  if (!requestedMode) closeMiniQueue();
  const previousMode = miniMode;
  let fadeOut;
  let fadeIn;
  let nativeModeApplied = false;
  const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
  const easing = 'cubic-bezier(0.42, 0, 0.58, 1)';
  try {
    if (mini) closePlaybackOptions();
    shell.classList.add('mode-switching');
    fadeOut = shell.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing, fill: 'forwards' });
    await settleModeAnimation(fadeOut, duration);
    shell.style.opacity = '0';
    fadeOut.cancel();
    shell.classList.toggle('mini-mode', requestedMode);
    const appliedMode = await window.player.setMiniMode(requestedMode);
    if (appliedMode !== requestedMode) throw new Error('The native window did not apply the requested player mode');
    nativeModeApplied = true;
    miniMode = appliedMode;
    shell.classList.toggle('mini-mode', miniMode);
    if (!audio.paused && analyser) drawVisualizer();
    if (miniMode) startMiniRiver();
    else stopMiniRiver();
    ui.modeToggle.title = miniMode ? 'Expand player' : 'Switch to mini player';
    ui.modeToggle.setAttribute('aria-label', ui.modeToggle.title);
    if (destination === 'home') showHome();
    else showPlayer();
    fadeIn = shell.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing, fill: 'forwards' });
    await settleModeAnimation(fadeIn, duration);
  } catch (error) {
    console.error('Music player resize failed:', error);
    miniMode = nativeModeApplied ? requestedMode : previousMode;
    shell.classList.toggle('mini-mode', miniMode);
    if (nativeModeApplied) showPlayer();
    else showToast('Could not resize the player');
  } finally {
    shell.style.opacity = '';
    fadeOut?.cancel();
    fadeIn?.cancel();
    shell.classList.remove('mode-switching');
    miniResizePending = false;
  }
}
ui.modeToggle.addEventListener('click', () => resizePlayer(!miniMode));
ui.artworkWrap.addEventListener('click', () => { if (miniMode) resizePlayer(false); });
ui.closeButton.addEventListener('click', () => window.player.close());
ui.minimizeButton.addEventListener('click', () => window.player.minimize());
ui.playButton.addEventListener('click', async () => {
  if (!tracks.length) return selectFolder();
  if (currentIndex < 0) return playTrack(0);
  if (audio.paused) { try { await audio.play(); } catch { showToast('This audio format could not be played by Windows'); } }
  else audio.pause();
});
function togglePlayerWithF() {
  if (miniResizePending || miniModeSyncPending) return;
  if (miniMode) { void resizePlayer(false); return; }
  const shell = document.querySelector('.window-shell');
  if (shell.classList.contains('player-open')) returnToPlayerEntry();
  else showPlayer();
}
async function returnHomeFromMini() {
  if (miniResizePending || miniModeSyncPending) return;
  await resizePlayer(false, 'home');
}
function seekSongToPercentage(percent) {
  if (currentIndex < 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) return false;
  const position = audio.duration * Math.max(0, Math.min(100, percent)) / 100;
  audio.currentTime = position;
  setSeekValue(percent * 10);
  ui.currentTime.textContent = formatTime(position);
  ui.seekBar.setAttribute('aria-valuetext', `${formatTime(position)} of ${formatTime(audio.duration)}`);
  return true;
}
// Mouse clicks should not leave controls as the keyboard's active target.
// This keeps global shortcuts (especially Space) from activating the last
// clicked button when the user switches from pointer to keyboard.
document.addEventListener('click', event => {
  if (event.detail <= 0) return;
  const clickedButton = event.target instanceof Element ? event.target.closest('button') : null;
  clickedButton?.blur();
}, true);
window.addEventListener('keydown', event => {
  if (document.documentElement.dataset.appMode !== 'music' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]')) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input:not([type="range"]), textarea, select, [contenteditable="true"]'))) return;
  if (event.code === 'Space') {
    event.preventDefault(); ui.playButton.click();
  } else if (event.code === 'ArrowUp' || event.code === 'ArrowDown') {
    event.preventDefault();
    ui.volumeBar.value = String(Math.max(0, Math.min(100, Number(ui.volumeBar.value) + (event.code === 'ArrowUp' ? 2 : -2))));
    ui.volumeBar.dispatchEvent(new Event('input', { bubbles: true }));
    showToast(`Volume ${ui.volumeBar.value}%`, 1400, true);
  } else if (event.code === 'ArrowLeft') {
    event.preventDefault(); ui.previousButton.click();
  } else if (event.code === 'ArrowRight') {
    event.preventDefault(); ui.nextButton.click();
  } else if (event.code === 'KeyH') {
    event.preventDefault();
    if (miniMode) void returnHomeFromMini();
    else showHome();
  } else if (event.code === 'KeyS' && !miniMode) {
    event.preventDefault(); openSearch();
  } else if (event.code === 'KeyM') {
    event.preventDefault();
    setMuted(!audio.muted);
    showToast(audio.muted ? 'Muted' : 'Unmuted', 1400, true);
  } else if (event.code === 'KeyF') {
    event.preventDefault();
    void togglePlayerWithF();
  } else if (event.code === 'KeyI') {
    event.preventDefault();
    if (miniResizePending || miniModeSyncPending) return;
    if (document.querySelector('.window-shell')?.classList.contains('player-open')) void resizePlayer(!miniMode);
    else void resizePlayer(true);
  } else if (/^(Digit|Numpad)[0-9]$/.test(event.code)) {
    const number = Number(event.code.at(-1));
    if (!seekSongToPercentage(number * 10)) return;
    event.preventDefault();
  }
});
ui.previousButton.addEventListener('click', event => {
  if (event.detail > 0) event.currentTarget.blur();
  if (repeatMode === 'one') { void restartCurrentTrack(); return; }
  if (audio.currentTime > 3 && currentIndex >= 0) { audio.currentTime = 0; return; }
  moveTrack(-1);
});
ui.nextButton.addEventListener('click', event => {
  if (event.detail > 0) event.currentTarget.blur();
  if (repeatMode === 'one') { void restartCurrentTrack(); return; }
  moveTrack(1);
});
ui.playbackOptionsButton.addEventListener('click', () => {
  ui.playbackOptionsMenu.hidden = !ui.playbackOptionsMenu.hidden;
  updatePlaybackOptions();
});
ui.miniPlaybackOptionsButton.addEventListener('click', () => ui.playbackOptionsButton.click());
ui.miniQueueButton.addEventListener('click', () => { if (miniMode) toggleMiniQueue(); });
ui.miniQueueClose.addEventListener('click', () => closeMiniQueue(true));
document.querySelector('.window-shell').addEventListener('wheel', event => {
  if (!miniMode || miniResizePending || miniModeSyncPending) return;
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const delta = wheelDeltaPixels(event);
  if (delta > 0) {
    // Fully open: let the queue list scroll natively with the same gesture.
    if (miniQueueReveal >= 1) return;
    if (performance.now() < miniQueueWheelLockUntil) return;
    event.preventDefault();
    revealMiniQueueBy(delta);
    return;
  }
  // Scrolling up at the top of the list slides the sheet back down.
  if (miniQueueReveal <= 0 || ui.miniQueueList.scrollTop > 0) return;
  event.preventDefault();
  event.stopPropagation();
  revealMiniQueueBy(delta);
}, { passive: false });
// The list itself is the scroll container, so wheel gestures over the header
// (outside the list) are forwarded to it instead of doing nothing.
ui.miniQueuePanel.addEventListener('wheel', event => {
  if (miniQueueReveal < 1) return;
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  if (ui.miniQueueList.contains(event.target)) return;
  event.preventDefault();
  ui.miniQueueList.scrollTop += wheelDeltaPixels(event);
}, { passive: false });
window.addEventListener('keydown', event => {
  if (!miniQueueOpen) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMiniQueue(true);
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  ui.miniQueueList.scrollBy({ top: event.key === 'ArrowDown' ? 30 : -30, behavior: reduceMotion ? 'auto' : 'smooth' });
}, true);
ui.shuffleOption.addEventListener('click', () => {
  shuffle = !shuffle;
  if (shuffle) repeatMode = 'off';
  localStorage.setItem('shuffle', String(shuffle));
  localStorage.setItem('repeatMode', repeatMode);
  if (playbackSource) refreshPlaybackContext();
  renderQueue();
  showToast(shuffle ? 'Shuffle is on' : 'Shuffle is off');
  updatePlaybackOptions();
});
ui.repeatOptions.forEach(option => option.addEventListener('click', () => {
  const nextRepeatMode = option.dataset.repeatMode;
  const restartEndedTrack = nextRepeatMode === 'one' && repeatMode !== 'one' && audio.ended;
  const wasShuffle = shuffle;
  repeatMode = repeatMode === nextRepeatMode ? 'off' : nextRepeatMode;
  shuffle = false;
  localStorage.setItem('shuffle', 'false');
  localStorage.setItem('repeatMode', repeatMode);
  if (wasShuffle && playbackSource) refreshPlaybackContext();
  if (wasShuffle) renderQueue();
  updatePlaybackOptions();
  if (restartEndedTrack && currentIndex >= 0) void playTrack(currentIndex);
  showToast(repeatMode === 'all' ? 'Repeat all is on' : repeatMode === 'one' ? 'Repeat one is on' : 'Repeat is off');
}));
document.addEventListener('pointerdown', event => {
  if (!ui.playbackOptions.contains(event.target) && !ui.miniPlaybackOptionsButton.contains(event.target)) closePlaybackOptions();
});
ui.playbackOptions.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || ui.playbackOptionsMenu.hidden) return;
  event.preventDefault();
  closePlaybackOptions();
  (miniMode ? ui.miniPlaybackOptionsButton : ui.playbackOptionsButton).focus();
});
ui.searchButton.addEventListener('click', openSearch);
ui.searchInput.addEventListener('input', () => {
  clearTimeout(searchRenderTimer);
  searchRenderTimer = setTimeout(renderQueue, 90);
  if (ui.searchInput.value.trim()) void indexSearchMetadata();
});
ui.playlistMenuButton.addEventListener('click', togglePlaylistMenu);
ui.playlistMenuName.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  renameCurrentPlaylist();
});
window.addEventListener('resize', () => { closePlaylistMenu(); syncRecommendationsHeight(); });
ui.playlistMenuSave.addEventListener('click', renameCurrentPlaylist);
ui.playlistMenuDelete.addEventListener('click', () => { void deleteCurrentPlaylist(); });
ui.playlistCoverGrid.addEventListener('click', event => {
  const swatch = event.target.closest('[data-cover]');
  const playlist = currentMenuPlaylist();
  if (!swatch || !playlist) return;
  const active = playlistCoverKey(playlist);
  if (active === swatch.dataset.cover) return;
  playlist.cover = swatch.dataset.cover;
  showToast('Cover updated', 1500);
  savePlaylists();
  syncPlaylistMenuCovers(playlist);
  renderPlaylists();
});
document.addEventListener('pointerdown', event => {
  if (ui.playlistMenu.hidden || ui.playlistMenuWrap.contains(event.target) || ui.playlistMenu.contains(event.target) || event.target.closest('dialog')) return;
  closePlaylistMenu();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || ui.playlistMenu.hidden) return;
  event.preventDefault();
  closePlaylistMenu();
  ui.playlistMenuButton.focus();
});
ui.sortPickerButton.addEventListener('click', () => {
  const open = ui.sortPickerOptions.hidden;
  ui.sortPickerOptions.hidden = !open;
  ui.sortPickerButton.setAttribute('aria-expanded', String(open));
  if (open) ui.sortPickerOptions.querySelector('[aria-selected="true"]')?.focus();
});
ui.sortPickerOptions.addEventListener('click', event => {
  const option = event.target.closest('[data-sort-value]');
  if (!option) return;
  ui.sortBy.value = option.dataset.sortValue;
  ui.sortBy.dispatchEvent(new Event('change', { bubbles: true }));
  closeSortPicker(true);
});
ui.sortPickerOptions.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeSortPicker(true); return; }
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  const options = [...ui.sortPickerOptions.querySelectorAll('[data-sort-value]')];
  const current = options.indexOf(document.activeElement);
  options[(current + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length]?.focus();
});
document.addEventListener('pointerdown', event => {
  if (!ui.sortToolbar.contains(event.target)) closeSortPicker();
});
ui.sortBy.addEventListener('change', () => {
  sortMode = ui.sortBy.value;
  syncSortPicker();
  localStorage.setItem('musicSortMode', sortMode);
  // With Shuffle off the queue follows the list's arrangement, so re-sort it
  // too without interrupting the current song.
  if (!shuffle && playbackSource) refreshPlaybackContext();
  renderQueue();
  if (sortMode === 'title') void indexSearchMetadata();
});
ui.queueButton.addEventListener('click', () => showHome('queue', null, true));
ui.playlistBackButton.addEventListener('click', () => {
  if (homeView === 'search') showHome(searchReturnView, searchReturnPlaylistId);
  else if (queueReturnToPlayer) showPlayer();
  else showHome();
});
ui.favoriteButton.addEventListener('click', toggleFavorite);
ui.miniFavoriteButton.addEventListener('click', toggleFavorite);
ui.playerAddPlaylistButton.addEventListener('click', () => {
  const path = tracks[currentIndex]?.path;
  if (!path) return showToast('Play a song before adding it to a playlist');
  addTrackToPlaylist(path, true);
});
let seekPointerActive = false;
function seekFromPointer(event) {
  const bounds = ui.seekBar.getBoundingClientRect();
  if (!Number.isFinite(audio.duration) || bounds.width <= 0) return;
  const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
  setSeekValue(ratio * 1000);
  audio.currentTime = audio.duration * ratio;
  ui.currentTime.textContent = formatTime(audio.currentTime);
  ui.seekBar.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} of ${formatTime(audio.duration)}`);
}
ui.seekBar.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  seekPointerActive = true;
  ui.seekBar.setPointerCapture(event.pointerId);
  seekFromPointer(event);
});
ui.seekBar.addEventListener('pointermove', event => { if (seekPointerActive) seekFromPointer(event); });
ui.seekBar.addEventListener('pointerup', event => {
  if (!seekPointerActive) return;
  seekFromPointer(event);
  seekPointerActive = false;
  if (ui.seekBar.hasPointerCapture(event.pointerId)) ui.seekBar.releasePointerCapture(event.pointerId);
});
ui.seekBar.addEventListener('pointercancel', () => { seekPointerActive = false; });
ui.seekBar.addEventListener('lostpointercapture', () => { seekPointerActive = false; });
ui.seekBar.addEventListener('keydown', event => {
  if (!Number.isFinite(audio.duration) || !['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  audio.currentTime = event.key === 'Home' ? 0 : audio.duration;
});
ui.volumeBar.addEventListener('input', () => {
  audio.volume = Number(ui.volumeBar.value) / 100; ui.volumeValue.textContent = ui.volumeBar.value; paintRange(ui.volumeBar, Number(ui.volumeBar.value));
  if (audio.muted) setMuted(false);
  localStorage.setItem('volume', ui.volumeBar.value);
});
ui.volumeMuteButton.addEventListener('click', () => setMuted(!audio.muted));
ui.miniMuteButton.addEventListener('click', () => {
  setMuted(!audio.muted);
  showToast(audio.muted ? 'Muted' : 'Unmuted', 1400, true);
});
setMuted(localStorage.getItem('muted') === 'true');
const savedVolume = Number(localStorage.getItem('volume'));
if (Number.isFinite(savedVolume) && localStorage.getItem('volume') !== null) {
  audio.volume = savedVolume / 100; ui.volumeBar.value = String(savedVolume); ui.volumeValue.textContent = String(savedVolume); paintRange(ui.volumeBar, savedVolume);
} else paintRange(ui.volumeBar, 75);
audio.addEventListener('play', () => {
  setPlaying(true); startVisualizer(); startMiniRiver(); renderQueue();
  const track = tracks[currentIndex];
  if (track) recommender.start(track.path);
  recommendationSessionPosition = audio.currentTime;
});
audio.addEventListener('pause', () => { savePlaybackPosition(true); recommender.flush(); setPlaying(false); stopVisualizer(); renderQueue(); });
audio.addEventListener('timeupdate', () => {
  if (seekPointerActive) return;
  savePlaybackPosition();
  const track = tracks[currentIndex];
  if (!audio.paused && track && recommender.isTracking(track.path)) {
    recommender.recordProgress(track.path, audio.currentTime - recommendationSessionPosition);
    recommendationSessionPosition = audio.currentTime;
  }
  if (!Number.isFinite(audio.duration)) return;
  const percent = audio.currentTime / audio.duration * 100;
  setSeekValue(percent * 10);
  ui.seekBar.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} of ${formatTime(audio.duration)}`);
  ui.currentTime.textContent = formatTime(audio.currentTime); ui.duration.textContent = formatTime(audio.duration);
});
audio.addEventListener('loadedmetadata', () => {
  if (Number.isFinite(audio.duration)) ui.duration.textContent = formatTime(audio.duration);
  if (!pendingResume) return;
  if (tracks[currentIndex]?.path.toLocaleLowerCase() !== pendingResume.path.toLocaleLowerCase()) { pendingResume = null; return; }
  const resumeAt = Number.isFinite(audio.duration) ? Math.min(pendingResume.time, Math.max(0, audio.duration - 0.25)) : pendingResume.time;
  pendingResume = null;
  if (resumeAt > 0) audio.currentTime = resumeAt;
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    setSeekValue(audio.currentTime / audio.duration * 1000);
    ui.currentTime.textContent = formatTime(audio.currentTime);
    ui.seekBar.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} of ${formatTime(audio.duration)}`);
  }
  savePlaybackPosition(true);
});
audio.addEventListener('ended', handleTrackEnded);
audio.addEventListener('error', () => {
  const failedTrack = tracks[currentIndex];
  if (audio.src && failedTrack) void handleTrackPlaybackError(failedTrack, trackRequest);
  else setPlaying(false);
});
window.addEventListener('pagehide', () => { savePlaybackPosition(true); recommender.flush(); });
const startupAudioPath = new URLSearchParams(location.search).get('filePath');
if (startupAudioPath) {
  const separator = Math.max(startupAudioPath.lastIndexOf('\\'), startupAudioPath.lastIndexOf('/'));
  const startupFolder = separator === 2 && startupAudioPath[1] === ':' ? startupAudioPath.slice(0, 3) : startupAudioPath.slice(0, separator);
  folder = startupFolder;
  localStorage.setItem('musicFolder', folder);
  window.player.scanFolder(startupFolder).then(found => {
    reconcileLibraryScan(found, null);
    const index = tracks.findIndex(track => track.path.toLocaleLowerCase() === startupAudioPath.toLocaleLowerCase());
    if (index >= 0) { playbackSource = { type: 'all' }; playbackPaths = null; void playTrack(index); }
    else showToast('Could not find that audio file in its folder');
  }).catch(() => showToast('Could not open that audio file'));
} else if (folder) {
  window.player.scanFolder(folder).then(found => {
    reconcileLibraryScan(found, null);
    if (!tracks.length) { ui.trackTitle.textContent = 'No music found'; ui.trackArtist.textContent = 'Choose a folder to get started'; }
    else {
      const lastPath = localStorage.getItem('lastPlayedTrack');
      const lastIndex = tracks.findIndex(track => track.path.toLocaleLowerCase() === lastPath?.toLocaleLowerCase());
      if (lastIndex >= 0) {
        try {
          const saved = JSON.parse(localStorage.getItem('lastPlayedPosition') || 'null');
          if (typeof saved?.path === 'string' && saved.path.toLocaleLowerCase() === tracks[lastIndex].path.toLocaleLowerCase() && Number.isFinite(saved.time) && saved.time >= 0) {
            pendingResume = { path: tracks[lastIndex].path, time: saved.time };
          }
        } catch {}
        playbackSource = loadPlaybackSource() || { type: 'all' };
        setPlaybackPaths(sourceTrackPaths(), tracks[lastIndex].path);
        void playTrack(lastIndex, false);
      }
    }
  }).catch(() => showToast('Your saved music folder is unavailable'));
}
showHome(); updateNowPlaying();
void window.player.getMiniMode().then(isMini => {
  miniMode = Boolean(isMini);
  const shell = document.querySelector('.window-shell');
  shell.classList.toggle('mini-mode', miniMode);
  ui.modeToggle.title = miniMode ? 'Expand player' : 'Switch to mini player';
  ui.modeToggle.setAttribute('aria-label', ui.modeToggle.title);
  if (miniMode) { showPlayer(); startMiniRiver(); }
}).catch(error => {
  console.error('Could not restore native player mode:', error);
}).finally(() => {
  miniModeSyncPending = false;
});
