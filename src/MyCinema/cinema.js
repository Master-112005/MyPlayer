import { CAPTION_MODES, LiveCaptions, normalizeCaptionSettings } from './CinemaPlayer/captions.js';

const $ = id => document.getElementById(id);
window.addEventListener('unhandledrejection', event => { event.preventDefault(); console.warn('MyCinema:', event.reason); });
const shell = document.querySelector('.window-shell');
const cinemaView = $('cinemaView');
const videoGrid = $('videoGrid');
const cinemaSettingsPanel = $('cinemaSettingsPanel');
// Live captions settings shared with the player window through localStorage.
const captionSettingsKey = 'mycinema-caption-settings';
const FALLBACK_CAPTION_MODELS = [
  { id: 'whisper-base', label: 'Fast', approxMb: 150, installed: false },
  { id: 'whisper-small', label: 'Accurate', approxMb: 370, installed: false }
];
function loadCaptionSettings() {
  try { return normalizeCaptionSettings(JSON.parse(localStorage.getItem(captionSettingsKey) || '{}')); }
  catch { return { mode: 'off', model: 'whisper-base' }; }
}
let captionSettings = loadCaptionSettings();
const captionDom = {
  state: $('settingsCaptionState'),
  modeOptions: $('settingsCaptionModeOptions'),
  modelOptions: $('settingsCaptionModelOptions'),
  hint: $('settingsCaptionHint'),
  downloadRow: $('settingsCaptionDownloadRow'),
  downloadText: $('settingsCaptionDownloadText'),
  download: $('settingsCaptionDownload'),
  progress: $('settingsCaptionProgress'),
  progressTrack: $('settingsCaptionProgressTrack')
};
// The library only manages caption settings (mode, model download); playback
// owns its own LiveCaptions session. A no-op subtitle track keeps the shared
// controller happy because this instance never starts a session.
const liveCaptions = new LiveCaptions({
  subtitles: {
    source: '',
    cues: [],
    beginLive() {},
    unload() {},
    merge() {},
    update() {}
  },
  getConfig: () => captionSettings,
  onChange: () => renderCaptionStatusSettings()
});
let videos = [];
let videoFolders = [];
const folderKey = folder => folder.replace(/[\\/]+$/, '').toLocaleLowerCase();
function loadVideoFolders() {
  try {
    const saved = JSON.parse(localStorage.getItem('videoFolders') || '[]');
    videoFolders = Array.isArray(saved) ? [...new Set(saved.filter(folder => typeof folder === 'string' && folder))] : [];
  } catch { videoFolders = []; }
  if (!videoFolders.length) {
    const legacyFolder = localStorage.getItem('videoFolder');
    if (legacyFolder) videoFolders = [legacyFolder];
  }
}
function saveVideoFolders() {
  localStorage.setItem('videoFolders', JSON.stringify(videoFolders));
  localStorage.removeItem('videoFolder');
}
const LAST_SEEN_KEY = 'cinemaLastSeen';
const LAST_SEEN_LIMIT = 5;
function loadLastSeen() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_SEEN_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter(item => typeof item === 'string' && item).slice(0, LAST_SEEN_LIMIT) : [];
  } catch { return []; }
}
let lastSeen = loadLastSeen();
function rememberSeen(item) {
  if (!item?.path) return;
  const key = folderKey(item.path);
  lastSeen = [item.path, ...lastSeen.filter(path => folderKey(path) !== key)].slice(0, LAST_SEEN_LIMIT);
  try { localStorage.setItem(LAST_SEEN_KEY, JSON.stringify(lastSeen)); } catch {}
}
function lastSeenItems() {
  const byPath = new Map(videos.map(item => [folderKey(item.path), item]));
  return lastSeen.map(path => byPath.get(folderKey(path))).filter(Boolean);
}
const appConfirmDialog = $('appConfirmDialog');
function confirmAction({ title = 'Are you sure?', message = '', confirmLabel = 'Remove' } = {}) {
  if (!appConfirmDialog) return Promise.resolve(false);
  if (appConfirmDialog.open) appConfirmDialog.close('cancel');
  $('appConfirmTitle').textContent = title;
  $('appConfirmMessage').textContent = message;
  const confirmButton = appConfirmDialog.querySelector('button[value="confirm"]');
  if (confirmButton) confirmButton.textContent = confirmLabel;
  appConfirmDialog.returnValue = '';
  return new Promise(resolve => {
    appConfirmDialog.addEventListener('close', () => resolve(appConfirmDialog.returnValue === 'confirm'), { once: true });
    appConfirmDialog.showModal();
  });
}
const posterCache = new Map();
const posterTargets = new WeakMap();
const posterJobs = [];
let activePosterJobs = 0;
const posterConcurrency = 2;
const posterKey = (item, large) => (large ? 'L|' : '') + item.path;
let posterSuspended = false;
// Files the built-in decoder cannot open (HEVC/AC3 MKVs, odd containers) are
// remembered so scrolling or searching never retries the same slow failure.
const posterFailed = new Set();
let renderToken = 0;

function generatePoster(path, large = false) {
  return new Promise(resolve => {
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    let settled = false;
    let seeking = false;
    const timeout = setTimeout(() => finish(null), 10000);
    const finish = dataUrl => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      video.removeAttribute('src');
      video.load();
      video.remove();
      resolve(dataUrl);
    };
    const capture = () => {
      if (!video.videoWidth || !video.videoHeight || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      try {
        const width = canvas.width = large ? 960 : 480;
        const height = canvas.height = large ? 540 : 270;
        const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
        const sourceWidth = width / scale;
        const sourceHeight = height / scale;
        context.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2, sourceWidth, sourceHeight, 0, 0, width, height);
        finish(canvas.toDataURL('image/jpeg', large ? 0.82 : 0.78));
      } catch { finish(null); }
    };
    video.muted = true;
    video.volume = 0;
    video.preload = 'metadata';
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0;pointer-events:none';
    video.addEventListener('error', () => finish(null), { once: true });
    video.addEventListener('loadeddata', () => { if (!seeking) capture(); }, { once: true });
    video.addEventListener('seeked', () => { seeking = false; capture(); }, { once: true });
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        seeking = true;
        try { video.currentTime = Math.min(30, Math.max(0.1, video.duration * 0.12)); }
        catch { seeking = false; capture(); }
      }
    }, { once: true });
    document.body.append(video);
    video.src = window.player.videoFileUrl(path);
    video.load();
  });
}

function startPosterJobs() {
  // Poster extraction spins up hidden <video> decoders. Pause new jobs while
  // MyCinema is in the background (for example while a movie is playing) so
  // they never compete with the cinema player for decode/GPU time.
  if (posterSuspended) return;
  while (activePosterJobs < posterConcurrency && posterJobs.length) {
    const { item, image, poster, large } = posterJobs.shift();
    if (!poster.isConnected) continue;
    const cacheKey = posterKey(item, large);
    if (posterFailed.has(cacheKey)) continue;
    activePosterJobs++;
    generatePoster(item.path, large).catch(() => null).then(dataUrl => {
      if (!dataUrl) { posterFailed.add(cacheKey); return; }
      posterCache.delete(cacheKey);
      posterCache.set(cacheKey, dataUrl);
      while (posterCache.size > 64) posterCache.delete(posterCache.keys().next().value);
      if (poster.isConnected) {
        image.src = dataUrl;
        poster.classList.add('has-thumbnail');
      }
    }).finally(() => {
      activePosterJobs--;
      startPosterJobs();
    });
  }
}

const posterObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    posterObserver.unobserve(entry.target);
    const target = posterTargets.get(entry.target);
    if (target && !posterCache.has(posterKey(target.item, target.large)) && !posterFailed.has(posterKey(target.item, target.large))) posterJobs.push(target);
  }
  startPosterJobs();
}, { root: videoGrid, rootMargin: '160px 0px' });

function setStatus(message) { $('cinemaStatus').textContent = message; }
function updateShelfFades(rail, row) {
  rail.classList.toggle('fade-left', row.scrollLeft > 2);
  rail.classList.toggle('fade-right', row.scrollLeft + row.clientWidth < row.scrollWidth - 2);
}

// ---- Home screen -----------------------------------------------------------
let activeFolder = 'all';
const folderOf = item => item.folder || item.path.slice(0, Math.max(item.path.lastIndexOf('\\'), item.path.lastIndexOf('/')));
const folderLabel = folder => folder.split(/[\\/]/).filter(Boolean).at(-1) || folder;
const extensionOf = item => (/\.([a-z0-9]+)$/i.exec(item.filename || item.path) || [])[1]?.toUpperCase() || 'VIDEO';
const toneOf = item => { let hash = 0; for (const char of item.path) hash = (hash * 31 + char.charCodeAt(0)) >>> 0; return String(hash % 8); };
const playItem = item => {
  rememberSeen(item);
  renderVideos();
  window.player.openVideoWindow(item.path, item.title);
};
const playIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.9c0-1.2 1.3-1.95 2.35-1.35l10.2 6.1a1.6 1.6 0 0 1 0 2.7l-10.2 6.1C8.3 19.05 7 18.3 7 17.1V4.9Z"/></svg>';
const arrowIcon = direction => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${direction < 0 ? 'm14.5 6-6 6 6 6' : 'm9.5 6 6 6-6 6'}"/></svg>`;

// Large libraries (thousands of files) must not build every card in one long
// task. The first batch is created immediately; the rest follow in idle slices
// and are abandoned if a newer render starts.
function appendCardsInChunks(container, items, token, first = 36, chunk = 60, cardOptions = {}) {
  let index = 0;
  const step = count => {
    if (token !== renderToken) return;
    const fragment = document.createDocumentFragment();
    const end = Math.min(items.length, index + count);
    for (; index < end; index++) fragment.append(createVideoCard(items[index], index, cardOptions));
    container.append(fragment);
    if (index < items.length) {
      const next = () => step(chunk);
      if (window.requestIdleCallback) requestIdleCallback(next, { timeout: 200 });
      else setTimeout(next, 16);
    }
  };
  step(first);
}

function createVideoCard(item, index = 0, options = {}) {
  const card = document.createElement('button');
  card.className = 'video-card';
  card.dataset.tone = String(index % 8);
  card.setAttribute('aria-label', `Play ${item.title}`);
  const poster = document.createElement('span');
  poster.className = 'video-poster';
  const thumbnail = document.createElement('img');
  thumbnail.className = 'video-poster-image';
  thumbnail.alt = `Video preview: ${item.title}`;
  const cachedPoster = posterCache.get(posterKey(item, false));
  if (cachedPoster) {
    thumbnail.src = cachedPoster;
    poster.classList.add('has-thumbnail');
  } else {
    posterTargets.set(poster, { item, image: thumbnail, poster, large: false });
    posterObserver.observe(poster);
  }
  poster.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M5 5.27c0-1.7 1.83-2.79 3.33-1.97l12.36 6.72a2.25 2.25 0 0 1 0 3.96L8.33 20.7A2.25 2.25 0 0 1 5 18.73V5.27Z"/></svg>';
  poster.prepend(thumbnail);
  const details = document.createElement('span');
  details.className = 'video-card-details';
  const title = document.createElement('strong');
  title.textContent = item.title;
  details.append(title);
  // Small file-type tag (MP4, MKV...) in the top-right corner of the card.
  const format = document.createElement('span');
  format.className = 'video-format';
  format.textContent = extensionOf(item);
  format.setAttribute('aria-hidden', 'true');
  card.append(poster, details, format);
  if (options.showProgress) {
    const progress = document.createElement('span');
    progress.className = 'video-progress';
    progress.dataset.resumePath = item.path;
    progress.setAttribute('aria-hidden', 'true');
    progress.hidden = true;
    progress.innerHTML = '<span></span>';
    card.append(progress);
  }
  card.addEventListener('click', () => playItem(item));
  return card;
}
async function refreshProgressBars(container = videoGrid) {
  const bars = [...container.querySelectorAll('.video-progress')];
  await Promise.all(bars.map(async bar => {
    let saved = null;
    try { saved = await window.player.getVideoResume(bar.dataset.resumePath); } catch {}
    if (!bar.isConnected) return;
    const duration = Number(saved?.duration);
    const position = Number(saved?.position);
    const ratio = duration > 0 && position >= 10 && position < duration - 10 ? Math.min(1, position / duration) : 0;
    if (ratio > 0) {
      bar.style.setProperty('--video-progress', `${(ratio * 100).toFixed(2)}%`);
      bar.hidden = false;
    } else {
      bar.hidden = true;
      bar.style.removeProperty('--video-progress');
    }
  }));
}

function createFilterBar(folderMap, visibleCount) {
  const bar = document.createElement('div');
  bar.className = 'cx-bar';
  const chips = document.createElement('div');
  chips.className = 'cx-chips';
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Filter by folder');
  const addChip = (key, label, count) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'cx-chip';
    chip.setAttribute('aria-pressed', String(activeFolder === key));
    const name = document.createElement('span');
    name.textContent = label;
    const total = document.createElement('small');
    total.textContent = String(count);
    chip.append(name, total);
    chip.addEventListener('click', () => { activeFolder = key; renderVideos(); videoGrid.scrollTop = 0; });
    chips.append(chip);
  };
  const all = [...folderMap.values()].reduce((sum, items) => sum + items.length, 0);
  addChip('all', 'All', all);
  for (const [folder, items] of folderMap) addChip(folder, folderLabel(folder), items.length);
  const stats = document.createElement('span');
  stats.className = 'cx-stats';
  stats.textContent = `${visibleCount} ${visibleCount === 1 ? 'video' : 'videos'} · ${folderMap.size} ${folderMap.size === 1 ? 'folder' : 'folders'}`;
  bar.append(chips, stats);
  return bar;
}

function createShelf(folder, items, token, options = {}) {
  const shelf = document.createElement('section');
  shelf.className = 'cx-shelf';
  const head = document.createElement('div');
  head.className = 'cx-shelf-head';
  const titles = document.createElement('div');
  titles.className = 'cx-shelf-title';
  const name = document.createElement('h2');
  name.textContent = options.title || folderLabel(folder);
  const location = document.createElement('p');
  location.textContent = options.subtitle ?? folder;
  if (!options.subtitle) location.title = folder;
  titles.append(name, location);
  const tools = document.createElement('div');
  tools.className = 'cx-shelf-tools';
  const count = document.createElement('span');
  count.className = 'cx-count';
  count.textContent = `${items.length} ${items.length === 1 ? 'video' : 'videos'}`;
  const wrap = document.createElement('div');
  wrap.className = 'cx-rail-wrap';
  const rail = document.createElement('div');
  rail.className = 'cx-rail';
  rail.tabIndex = 0;
  rail.setAttribute('aria-label', options.ariaLabel || `Videos in ${folder}`);
  const arrows = [-1, 1].map(direction => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cx-arrow';
    button.setAttribute('aria-label', direction < 0 ? 'Scroll left' : 'Scroll right');
    button.innerHTML = arrowIcon(direction);
    button.addEventListener('click', () => rail.scrollBy({ left: direction * rail.clientWidth * 0.85, behavior: 'smooth' }));
    return button;
  });
  tools.append(count, ...arrows);
  head.append(titles, tools);
  const refresh = () => {
    wrap.classList.toggle('fade-left', rail.scrollLeft > 2);
    wrap.classList.toggle('fade-right', rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 2);
    arrows[0].disabled = rail.scrollLeft <= 2;
    arrows[1].disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 2;
    tools.classList.toggle('no-scroll', rail.scrollWidth <= rail.clientWidth + 2);
  };
  rail.addEventListener('scroll', refresh, { passive: true });
  appendCardsInChunks(rail, items, token, 36, 60, { showProgress: Boolean(options.showProgress) });
  wrap.append(rail);
  shelf.append(head, wrap);
  requestAnimationFrame(refresh);
  setTimeout(refresh, 400);
  return shelf;
}

function renderVideos() {
  const token = ++renderToken;
  // Drop work queued for cards that are about to be replaced.
  posterJobs.length = 0;
  posterObserver.disconnect();
  const query = $('cinemaSearch').value.trim().toLocaleLowerCase();
  const matches = videos.filter(item => item.title.toLocaleLowerCase().includes(query) || (item.folder || '').toLocaleLowerCase().includes(query));
  videoGrid.replaceChildren();
  const folderMap = new Map();
  for (const item of matches) {
    const folder = folderOf(item);
    if (!folderMap.has(folder)) folderMap.set(folder, []);
    folderMap.get(folder).push(item);
  }
  const sortedFolders = new Map([...folderMap].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })));
  if (activeFolder !== 'all' && !sortedFolders.has(activeFolder)) activeFolder = 'all';
  const visible = activeFolder === 'all' ? matches : sortedFolders.get(activeFolder);
  const browsing = Boolean(query) || activeFolder !== 'all';
  if (visible.length) {
    if (sortedFolders.size > 1 || query) videoGrid.append(createFilterBar(sortedFolders, visible.length));
    if (browsing) {
      const section = document.createElement('section');
      section.className = 'cx-results';
      const heading = document.createElement('h2');
      heading.className = 'cx-results-title';
      heading.textContent = query ? `Results for “${$('cinemaSearch').value.trim()}”` : folderLabel(activeFolder);
      const grid = document.createElement('div');
      grid.className = 'cx-grid';
      appendCardsInChunks(grid, visible, token);
      section.append(heading, grid);
      videoGrid.append(section);
    } else {
      const recent = lastSeenItems();
      if (recent.length) {
        const shelf = createShelf('last-seen', recent, token, {
          title: 'Last seen',
          subtitle: 'Recently watched',
          ariaLabel: 'Last seen videos',
          showProgress: true
        });
        videoGrid.append(shelf);
        void refreshProgressBars(shelf);
      }
      for (const [folder, items] of sortedFolders) videoGrid.append(createShelf(folder, items, token));
    }
  }
  videoGrid.classList.toggle('hidden', visible.length === 0);
  $('cinemaEmpty').classList.toggle('hidden', videos.length > 0 && visible.length > 0);
  const emptyAction = $('cinemaEmptyAdd');
  if (emptyAction) emptyAction.hidden = videos.length > 0;
  if (videos.length > 0 && visible.length === 0) {
    $('cinemaEmpty').querySelector('strong').textContent = 'No videos match your search';
    $('cinemaEmpty').querySelector('small').textContent = 'Try a different title.';
  } else {
    $('cinemaEmpty').querySelector('strong').textContent = videos.length ? 'No videos found' : 'Your movie library starts here';
    $('cinemaEmpty').querySelector('small').textContent = videos.length ? 'Choose another folder or check its video files.' : 'Add a folder with your videos and MyCinema will build the library for you.';
  }
}

let scanGeneration = 0;
async function scanConfiguredFolders() {
  const generation = ++scanGeneration;
  if (!videoFolders.length) {
    videos = [];
    renderVideos();
    setStatus('Add a video folder in Settings to start your library.');
    return;
  }
  setStatus(`Scanning ${videoFolders.length} selected folder${videoFolders.length === 1 ? '' : 's'}…`);
  try {
    // Scan folders one at a time so a huge drive never starves the main process.
    const results = [];
    for (const folder of videoFolders) {
      results.push(await window.player.scanVideoFolder(folder).catch(() => []));
      // A newer scan (refresh, folder added or removed) supersedes this one.
      if (generation !== scanGeneration) return;
    }
    if (generation !== scanGeneration) return;
    videos = [...new Map(results.flat().map(item => [folderKey(item.path), item])).values()];
    renderVideos();
    setStatus(`${videos.length} videos in ${new Set(videos.map(item => item.folder)).size} folders`);
  } catch (error) {
    if (generation === scanGeneration) setStatus(`Could not scan selected folders: ${error.message || error}`);
  }
}

function renderVideoFolderSettings() {
  const list = $('videoFolderList');
  $('videoFolderCount').textContent = String(videoFolders.length);
  list.replaceChildren();
  list.hidden = videoFolders.length === 0;
  for (const folder of videoFolders) {
    const row = document.createElement('div');
    row.className = 'video-folder-row';
    const label = document.createElement('span');
    label.className = 'video-folder-path';
    label.textContent = folder;
    label.title = folder;
    const remove = document.createElement('button');
    remove.className = 'video-folder-remove';
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${folder} from MyCinema`);
    remove.addEventListener('click', async () => {
      const confirmed = await confirmAction({
        title: 'Remove folder?',
        message: `Remove “${folder}” from MyCinema? The video files will stay on your device.`,
        confirmLabel: 'Remove'
      });
      if (!confirmed) return;
      videoFolders = videoFolders.filter(item => folderKey(item) !== folderKey(folder));
      saveVideoFolders();
      renderVideoFolderSettings();
      await scanConfiguredFolders();
    });
    row.append(label, remove);
    list.append(row);
  }
}

function formatMegabytes(bytes) {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}
function patchCaptions(patch) {
  captionSettings = normalizeCaptionSettings({ ...captionSettings, ...patch });
  try { localStorage.setItem(captionSettingsKey, JSON.stringify(captionSettings)); } catch {}
}
function captionModels() {
  const models = liveCaptions.status?.models;
  return Array.isArray(models) && models.length ? models : FALLBACK_CAPTION_MODELS;
}
function selectedCaptionModel() {
  const models = captionModels();
  return liveCaptions.modelInfo(captionSettings.model)
    || models.find(model => model.id === captionSettings.model)
    || models[0]
    || null;
}
function captionStateText() {
  if (captionSettings.mode === 'off') return 'Off';
  const info = liveCaptions.status;
  if (!info) return 'Checking…';
  if (!info.available) return info.reason || 'Unavailable right now';
  const mode = CAPTION_MODES.find(entry => entry.value === captionSettings.mode)?.label || 'On';
  const model = liveCaptions.modelInfo(captionSettings.model);
  if (model && !model.installed) return `${mode} · model needs download`;
  return `${mode} · starts with videos`;
}
function renderCaptionStatusSettings() {
  if (!captionDom.state) return;
  const config = captionSettings;
  captionDom.state.textContent = captionStateText();
  const info = liveCaptions.status;
  const model = selectedCaptionModel();
  const download = liveCaptions.download;
  // The model (and the speech engine on the first download) can be fetched
  // before a mode is selected; only the bridge itself has to be there.
  const needsModel = liveCaptions.supported && model
    && (!model.installed || Boolean(info && !info.available));

  let hint = '';
  if (!liveCaptions.supported) hint = 'Live captions need the desktop player.';
  else if (info && !info.available) hint = info.reason || '';
  else if (config.mode === 'ja' || config.mode === 'ko') {
    hint = 'Tip: the Accurate model is much better at Japanese and Korean.';
  }
  captionDom.hint.textContent = hint;
  captionDom.hint.hidden = !hint;

  captionDom.downloadRow.hidden = !(needsModel || download);
  if (download) {
    const percent = download.total > 0 ? Math.min(100, (download.received / download.total) * 100) : 0;
    captionDom.downloadText.textContent = download.total
      ? `Downloading ${formatMegabytes(download.received)} of ${formatMegabytes(download.total)}`
      : 'Downloading…';
    captionDom.progress.style.width = `${percent}%`;
    captionDom.download.textContent = 'Cancel';
  } else if (needsModel) {
    captionDom.downloadText.textContent = `One-time download of about ${model.approxMb} MB. Captions then work offline.`;
    captionDom.progress.style.width = '0%';
    captionDom.download.textContent = 'Download';
  }
  captionDom.progressTrack.hidden = !download;
}
function captionOptionButton({ value, label, selected, meta = '', title = '' }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cinema-caption-option';
  button.setAttribute('role', 'radio');
  button.setAttribute('aria-checked', String(selected));
  button.dataset.value = value;
  if (title) button.title = title;
  const name = document.createElement('span');
  name.className = 'cinema-caption-option-label';
  name.textContent = label;
  button.append(name);
  if (meta) {
    const note = document.createElement('small');
    note.className = 'cinema-caption-option-meta';
    note.textContent = meta;
    button.append(note);
  }
  return button;
}
function renderCaptionSettings() {
  if (!captionDom.modeOptions) return;
  captionDom.modeOptions.replaceChildren(...CAPTION_MODES.map(({ value, label }) =>
    captionOptionButton({ value, label, selected: value === captionSettings.mode })
  ));
  const models = captionModels();
  captionDom.modelOptions.hidden = models.length === 0;
  captionDom.modelOptions.replaceChildren(...models.map(model => captionOptionButton({
    value: model.id,
    label: model.label,
    selected: model.id === captionSettings.model,
    meta: model.installed ? 'Installed' : `~${model.approxMb} MB`,
    title: model.note || ''
  })));
  renderCaptionStatusSettings();
}
function refreshCaptionSettings() {
  captionSettings = loadCaptionSettings();
  renderCaptionSettings();
  if (!liveCaptions.download) void liveCaptions.refresh().then(() => renderCaptionSettings());
}

async function chooseVideoFolder() {
  const result = await window.player.chooseVideoFolder();
  if (!result) return;
  if (videoFolders.some(folder => folderKey(folder) === folderKey(result.folder))) {
    setStatus('That folder is already in your library.');
    return;
  }
  videoFolders.push(result.folder);
  saveVideoFolders();
  renderVideoFolderSettings();
  cinemaSettingsPanel.classList.add('hidden');
  $('cinemaSettings').setAttribute('aria-expanded', 'false');
  await scanConfiguredFolders();
}

async function refreshVideoLibrary() {
  posterFailed.clear();
  await scanConfiguredFolders();
}

$('videoFolderButton').addEventListener('click', chooseVideoFolder);
$('cinemaEmptyAdd')?.addEventListener('click', chooseVideoFolder);
$('refreshVideoLibrary').addEventListener('click', refreshVideoLibrary);
$('defaultVideoButton').addEventListener('click', async () => {
  if (await window.player.openDefaultApps('video')) setStatus('In Windows Settings, choose another app for .mp4 and any other video formats assigned to MyCinema.');
  else setStatus('Windows Default Apps settings could not be opened.');
});
let searchTimer;
$('cinemaSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderVideos, 160);
});
$('cinemaMinimize').addEventListener('click', () => window.player.minimize());
$('cinemaClose').addEventListener('click', () => window.player.close());
$('cinemaSettings').addEventListener('click', () => {
  const open = cinemaSettingsPanel.classList.toggle('hidden');
  $('cinemaSettings').setAttribute('aria-expanded', String(!open));
  if (!open) refreshCaptionSettings();
});
$('cinemaSettingsClose').addEventListener('click', () => {
  cinemaSettingsPanel.classList.add('hidden');
  $('cinemaSettings').setAttribute('aria-expanded', 'false');
  $('cinemaSettings').focus();
});
captionDom.modeOptions?.addEventListener('click', event => {
  const button = event.target.closest('.cinema-caption-option');
  if (!button) return;
  patchCaptions({ mode: button.dataset.value });
  renderCaptionSettings();
  if (captionSettings.mode !== 'off' && !liveCaptions.status) {
    void liveCaptions.refresh().then(() => renderCaptionSettings());
  }
});
captionDom.modelOptions?.addEventListener('click', event => {
  const button = event.target.closest('.cinema-caption-option');
  if (!button) return;
  patchCaptions({ model: button.dataset.value });
  renderCaptionSettings();
});
captionDom.download?.addEventListener('click', async () => {
  if (liveCaptions.download) {
    void liveCaptions.cancelDownload();
    return;
  }
  const ok = await liveCaptions.downloadModel(captionSettings.model);
  renderCaptionSettings();
  if (ok) setStatus('Caption model ready.', 2200);
  else if (liveCaptions.state.message) setStatus(liveCaptions.state.message, 3600);
});
window.addEventListener('storage', event => {
  if (event.key !== captionSettingsKey) return;
  captionSettings = loadCaptionSettings();
  renderCaptionSettings();
});
const cinemaTapToggle = $('cinemaTapToggle');
cinemaTapToggle.addEventListener('change', async () => {
  const enabled = cinemaTapToggle.checked;
  if (await window.player.setCinemaTapToggle(enabled)) return;
  cinemaTapToggle.checked = !enabled;
  setStatus('Could not save the video tap setting. Try again.');
});
document.addEventListener('click', event => {
  if (!event.target.closest('#cinemaSettingsPanel, #cinemaSettings')) {
    cinemaSettingsPanel.classList.add('hidden');
    $('cinemaSettings').setAttribute('aria-expanded', 'false');
  }
});

const cinemaFullscreenButton = $('cinemaFullscreen');
const fullscreenEnterIcon = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M4.5 5.75c0-.69.56-1.25 1.25-1.25h2a.75.75 0 0 0 0-1.5h-2A2.75 2.75 0 0 0 3 5.75v2a.75.75 0 0 0 1.5 0v-2Zm0 12.5c0 .69.56 1.25 1.25 1.25h2a.75.75 0 0 1 0 1.5h-2A2.75 2.75 0 0 1 3 18.25v-2a.75.75 0 0 1 1.5 0v2ZM18.25 4.5c.69 0 1.25.56 1.25 1.25v2a.75.75 0 0 0 1.5 0v-2A2.75 2.75 0 0 0 18.25 3h-2a.75.75 0 0 0 0 1.5h2Zm1.25 13.75c0 .69-.56 1.25-1.25 1.25h-2a.75.75 0 0 0 0 1.5h2A2.75 2.75 0 0 0 21 18.25v-2a.75.75 0 0 0-1.5 0v2Z"/></svg>';
const fullscreenExitIcon = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M8.5 3.75a.75.75 0 0 0-1.5 0v2.5c0 .41-.34.75-.75.75h-2.5a.75.75 0 0 0 0 1.5h2.5c1.24 0 2.25-1 2.25-2.25v-2.5Zm0 16.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 0-.75-.75h-2.5a.75.75 0 0 1 0-1.5h2.5c1.24 0 2.25 1 2.25 2.25v2.5ZM16.25 3a.75.75 0 0 0-.75.75v2.5c0 1.24 1 2.25 2.25 2.25h2.5a.75.75 0 0 0 0-1.5h-2.5a.75.75 0 0 1-.75-.75v-2.5a.75.75 0 0 0-.75-.75Zm-.75 17.25a.75.75 0 0 0 1.5 0v-2.5c0-.41.34-.75.75-.75h2.5a.75.75 0 0 0 0-1.5h-2.5c-1.24 0-2.25 1-2.25 2.25v2.5Z"/></svg>';
let cinemaFullscreen = null;
let cinemaFullscreenChanging = false;
const fullscreenShade = $('fullscreenShade');
function applyCinemaFullscreen(active) {
  cinemaFullscreen = Boolean(active);
  shell.classList.toggle('app-fullscreen', cinemaFullscreen);
  document.documentElement.classList.toggle('app-fullscreen', cinemaFullscreen);
  cinemaFullscreenButton.setAttribute('aria-pressed', String(cinemaFullscreen));
  cinemaFullscreenButton.setAttribute('aria-label', cinemaFullscreen ? 'Exit fullscreen' : 'Fullscreen');
  cinemaFullscreenButton.title = cinemaFullscreen ? 'Exit fullscreen' : 'Fullscreen';
  cinemaFullscreenButton.innerHTML = cinemaFullscreen ? fullscreenExitIcon : fullscreenEnterIcon;
}
// Mirrors the cinema player: fade the screen out, resize while it is covered,
// then fade back in, so the window jump itself is never visible.
function fadeCinemaFullscreenShade(visible) {
  const targetOpacity = visible ? 1 : 0;
  const currentOpacity = Number(getComputedStyle(fullscreenShade).opacity);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(currentOpacity - targetOpacity) < 0.01) {
    fullscreenShade.classList.toggle('visible', visible);
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let fallback;
    const finish = event => {
      if (event && (event.target !== fullscreenShade || event.propertyName !== 'opacity')) return;
      clearTimeout(fallback);
      fullscreenShade.removeEventListener('transitionend', finish);
      fullscreenShade.removeEventListener('transitioncancel', finish);
      resolve();
    };
    fullscreenShade.addEventListener('transitionend', finish);
    fullscreenShade.addEventListener('transitioncancel', finish);
    fallback = setTimeout(finish, 1500);
    fullscreenShade.classList.toggle('visible', visible);
  });
}
async function toggleCinemaFullscreen(next = !cinemaFullscreen) {
  const target = Boolean(next);
  if (cinemaFullscreenChanging || target === cinemaFullscreen) return;
  cinemaFullscreenChanging = true;
  try {
    await fadeCinemaFullscreenShade(true);
    applyCinemaFullscreen(await window.player.setWindowFullscreen(target));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  } catch {
    setStatus('Could not change the window size. Try again.');
  } finally {
    await fadeCinemaFullscreenShade(false);
    cinemaFullscreenChanging = false;
  }
}
cinemaFullscreenButton.addEventListener('click', () => void toggleCinemaFullscreen());
window.player.onWindowFullscreenChanged(applyCinemaFullscreen);
window.player.getWindowFullscreen().then(applyCinemaFullscreen).catch(() => {});

document.addEventListener('keydown', event => {
  if (appConfirmDialog.open) return;
  if (event.key === 'F11') {
    event.preventDefault();
    void toggleCinemaFullscreen();
    return;
  }
  if (event.key !== 'Escape') return;
  if (!cinemaSettingsPanel.classList.contains('hidden')) {
    cinemaSettingsPanel.classList.add('hidden');
    $('cinemaSettings').setAttribute('aria-expanded', 'false');
    return;
  }
  if (cinemaFullscreen) void toggleCinemaFullscreen(false);
});
window.addEventListener('blur', () => {
  cinemaView.classList.add('cinema-idle');
  posterSuspended = true;
});
window.addEventListener('focus', () => {
  cinemaView.classList.remove('cinema-idle');
  posterSuspended = false;
  startPosterJobs();
  void refreshProgressBars();
});

const mode = new URLSearchParams(location.search).get('app') === 'cinema' ? 'cinema' : 'music';
document.title = mode === 'cinema' ? 'MyCinema' : 'MyMusic';
const splash = document.querySelector('.startup-splash');
splash.setAttribute('aria-label', mode === 'cinema' ? 'MyCinema' : 'MyMusic');
shell.classList.toggle('cinema-mode', mode === 'cinema');
shell.classList.remove('launcher-mode');
cinemaView.classList.toggle('hidden', mode !== 'cinema');
if (mode === 'cinema') {
  window.player.getCinemaTapToggle().then(enabled => { cinemaTapToggle.checked = Boolean(enabled); }).catch(() => {
    setStatus('Could not load the video tap setting.');
  });
}

if (mode === 'cinema') {
  loadVideoFolders();
  renderVideoFolderSettings();
  renderCaptionSettings();
  void liveCaptions.refresh().then(() => renderCaptionSettings());
  void scanConfiguredFolders();
}
