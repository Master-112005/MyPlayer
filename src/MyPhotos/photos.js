import { initAppSelects } from '../utilities/Select.js';

const $ = id => document.getElementById(id);
const playerApi = window.player;

const shell = $('photosShell');
const photoGrid = $('photoGrid');
const photosLibrary = $('photosLibrary');
const photosEmpty = $('photosEmpty');
const photosFavoritesEmpty = $('photosFavoritesEmpty');
const photosSettingsPanel = $('photosSettingsPanel');
const photoSearch = $('photoSearch');
const photoSort = $('photoSort');
const photoSummary = $('photoSummary');
const photoFolderChips = $('photoFolderChips');
const photoFolderList = $('photoFolderList');
const photoSlideshowTop = $('photosSlideshowTop');
const photosSelectButton = $('photosSelectButton');
const photosSelectActions = $('photosSelectActions');
const photosAddButton = $('photosAddButton');
const photosAddMenu = $('photosAddMenu');
const photosDeleteButton = $('photosDeleteButton');
const photosCopyButton = $('photosCopyButton');
const photosShareButton = $('photosShareButton');
const photosTransferModal = $('photosTransferModal');
const photosTransferTitle = $('photosTransferTitle');
const photosTransferCount = $('photosTransferCount');
const photosTransferTrack = $('photosTransferTrack');
const photosTransferBar = $('photosTransferBar');
const photosTransferName = $('photosTransferName');
const photosConflictModal = $('photosConflictModal');
const photosConflictTitle = $('photosConflictTitle');
const photosConflictText = $('photosConflictText');
const photosConflictStrip = $('photosConflictStrip');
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

const FOLDER_KEY = 'photoFolders';
const SORT_KEY = 'photosSort';
const LAST_PATH_KEY = 'photosLastPath';
const SLIDE_SECONDS_KEY = 'photosSlideshowSeconds';
const FAVORITES_KEY = 'photoFavorites';
const BADGE_EXTENSIONS = new Set(['.heic', '.heif', '.hif', '.dng', '.raw', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.raf', '.pef', '.srw', '.tif', '.tiff']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const PRE_RENDER_LIMIT = 480;

const state = {
  folders: [],
  photos: [],
  filtered: [],
  favorites: new Set(),
  folderFilter: 'all',
  favoritesOnly: false,
  query: '',
  sort: 'newest',
  scanning: false,
  rescanQueued: false,
  renderQueue: [],
  rendered: 0,
  renderScheduled: false,
  pendingScrollTop: 0,
  startupPath: null,
  lastPath: null,
  slideSeconds: 5,
  selectMode: false,
  selected: new Map(),
  busy: false,
  transferShownAt: 0,
  transferTotal: 0
};

const thumbCache = new Map();
const thumbMisses = new Set();
const thumbJobs = [];
const deferredThumbJobs = [];
const thumbTargets = new WeakMap();
let activeThumbJobs = 0;
const THUMB_IDLE = 5;
let toastTimer;
let sharingPhotos = false;
let copyingPhotos = false;
let searchTimer;
let scrollIdleTimer = 0;
let scrolling = false;
let photoOpenTimer = null;

/* ---------- Small helpers ---------- */

const stripTrailing = value => String(value || '').replace(/[\\/]+$/, '') || String(value || '');
const baseName = value => stripTrailing(value).split(/[\\/]/).pop() || stripTrailing(value);
const folderKey = value => stripTrailing(value).toLocaleLowerCase();
const extensionOf = value => {
  const name = baseName(value);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLocaleLowerCase() : '';
};
// Thumbnails are decoded by the renderer, so a full-resolution JPEG/PNG would
// block the main thread for every tile that scrolls into view. Only formats the
// browser cannot meaningfully downscale (vectors, animations, icons) bypass the
// small rendition cache; everything else is decoded once by sharp off-thread.
const DIRECT_THUMBNAIL_ONLY = new Set(['.svg', '.gif', '.ico']);
const isDirectThumbnail = photo => DIRECT_THUMBNAIL_ONLY.has(photo.extension || extensionOf(photo.path));
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

const favoriteKey = value => String(value || '').toLocaleLowerCase();
const selectionKey = value => String(value || '').toLocaleLowerCase();
const pluralize = (count, singular) => `${count} ${count === 1 ? singular : `${singular}s`}`;
const isFavorite = photo => state.favorites.has(favoriteKey(photo.path));
const favoriteCount = () => state.photos.reduce((count, photo) => count + (isFavorite(photo) ? 1 : 0), 0);

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    state.favorites = new Set(Array.isArray(saved) ? saved.filter(path => typeof path === 'string' && path).map(favoriteKey) : []);
  } catch { state.favorites = new Set(); }
}

function sameFavorites(left, right) {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function refreshFavorites() {
  const previous = state.favorites;
  loadFavorites();
  if (sameFavorites(previous, state.favorites)) return;
  refreshFavoriteToggles();
  renderFolders();
  if (state.favoritesOnly) renderGrid({ preserveScroll: true });
  updateSummary();
}

function toggleFavorite(photo) {
  if (!photo) return;
  const key = favoriteKey(photo.path);
  const wasFavorite = state.favorites.has(key);
  if (wasFavorite) state.favorites.delete(key);
  else state.favorites.add(key);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...state.favorites])); } catch {}
  refreshFavoriteToggles();
  renderFolders();
  updateSummary();
  if (state.favoritesOnly) renderGrid({ preserveScroll: true });
  showToast(wasFavorite ? 'Removed from favourites' : 'Added to favourites');
}

function formatDate(value) {
  if (value === undefined || value === null || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dateFormatter.format(date);
}

function folderLabel(folder) {
  const name = baseName(folder);
  return name || folder;
}

function showToast(message) {
  const toast = $('photosToast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function hideToast() {
  clearTimeout(toastTimer);
  $('photosToast').classList.remove('visible');
}

function photoDate(photo) {
  const value = photo.modifiedAt;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const photoTimeCache = new WeakMap();
function photoTime(photo) {
  const cached = photoTimeCache.get(photo);
  if (cached !== undefined) return cached;
  const time = photoDate(photo)?.getTime() ?? 0;
  photoTimeCache.set(photo, time);
  return time;
}

const photoDateLabelCache = new WeakMap();
function dateLabel(photo) {
  const cached = photoDateLabelCache.get(photo);
  if (cached !== undefined) return cached;
  const label = formatDate(photo.modifiedAt);
  photoDateLabelCache.set(photo, label);
  return label;
}

/* ---------- Settings and folder persistence ---------- */

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(FOLDER_KEY) || '[]');
    state.folders = Array.isArray(saved)
      ? [...new Map(saved.filter(folder => typeof folder === 'string' && folder.trim()).map(folder => [folderKey(folder), stripTrailing(folder)])).values()]
      : [];
  } catch { state.folders = []; }

  const sort = localStorage.getItem(SORT_KEY);
  state.sort = ['newest', 'oldest', 'name'].includes(sort) ? sort : 'newest';
  photoSort.value = state.sort;

  const seconds = Number(localStorage.getItem(SLIDE_SECONDS_KEY));
  state.slideSeconds = [3, 5, 8, 12].includes(seconds) ? seconds : 5;
  $('photoSlideInterval').value = String(state.slideSeconds * 1000);

  state.lastPath = localStorage.getItem(LAST_PATH_KEY) || null;

  loadFavorites();
}

function saveFolders() {
  localStorage.setItem(FOLDER_KEY, JSON.stringify(state.folders));
}

function rememberPath(path) {
  state.lastPath = path;
  try { localStorage.setItem(LAST_PATH_KEY, path); } catch {}
}

/* ---------- Scanning ---------- */

function libraryRootForFile(filePath) {
  const parts = String(filePath).split(/[\\/]/);
  const libraryIndex = parts.findIndex(part => /\.photoslibrary$/i.test(part));
  if (libraryIndex >= 0) return parts.slice(0, libraryIndex + 1).join('\\');
  return parts.slice(0, -1).join('\\');
}

async function scanFolders(folders) {
  const results = await Promise.all(folders.map(async folder => {
    try {
      const list = await playerApi.scanPhotoFolder(folder);
      return Array.isArray(list) ? list.map(photo => ({ ...photo, library: stripTrailing(folder) })) : [];
    } catch (error) {
      console.warn('Could not scan photo folder:', folder, error);
      return [];
    }
  }));
  const merged = new Map();
  for (const photo of results.flat()) if (photo?.path) merged.set(photo.path.toLocaleLowerCase(), photo);
  return [...merged.values()];
}

async function refreshLibrary({ silent = false, keepScroll = false } = {}) {
  if (state.scanning) {
    state.rescanQueued = true;
    return;
  }
  state.scanning = true;
  if (!silent) photoSummary.textContent = 'Scanning photos…';
  try {
    state.photos = state.folders.length ? await scanFolders(state.folders) : [];
    playerApi.watchPhotoFolders(state.folders);
    renderFolders();
    renderGrid({ preserveScroll: keepScroll });
    updateSummary();
    syncSelectionUi();
  } finally {
    state.scanning = false;
    updateSummary();
    if (state.rescanQueued) {
      state.rescanQueued = false;
      void refreshLibrary({ silent: true, keepScroll: true });
    }
  }
}

function openStartupPath(path) {
  const photo = state.photos.find(item => item.path.toLocaleLowerCase() === path.toLocaleLowerCase());
  if (!photo) {
    showToast('This photo is not inside an added folder');
    return;
  }
  state.query = '';
  photoSearch.value = '';
  state.folderFilter = 'all';
  state.favoritesOnly = false;
  renderFolders();
  renderGrid();
  const index = state.filtered.findIndex(item => item.path === photo.path);
  if (index >= 0) openViewerAt(index, false);
}

/* ---------- Search ---------- */

function parseSearchTokens(raw) {
  return (String(raw).match(/(?:[^\s"]+|"[^"]*")+/g) || [])
    .map(token => token.replace(/^"|"$/g, ''))
    .filter(Boolean);
}

const SEARCH_FIELDS = {
  name: 'name', title: 'name', file: 'name', filename: 'name',
  folder: 'folder', path: 'folder', library: 'folder',
  format: 'format', type: 'format', ext: 'format', extension: 'format',
  year: 'date', date: 'date'
};

const photoHaystackCache = new WeakMap();

function photoHaystacks(photo) {
  const cached = photoHaystackCache.get(photo);
  if (cached) return cached;
  const date = photoDate(photo);
  const fields = {
    name: `${photo.title || ''} ${photo.filename || ''}`.toLocaleLowerCase(),
    folder: `${photo.library || ''} ${photo.folder || ''}`.toLocaleLowerCase(),
    format: `${photo.format || ''} ${photo.extension || ''}`.toLocaleLowerCase(),
    date: `${date ? formatDate(date) : ''} ${date ? date.getFullYear() : ''}`.toLocaleLowerCase()
  };
  photoHaystackCache.set(photo, fields);
  return fields;
}

function scorePhoto(photo, tokens) {
  const fields = photoHaystacks(photo);
  let score = 0;
  for (const rawToken of tokens) {
    const excluded = rawToken.startsWith('-');
    const token = excluded ? rawToken.slice(1) : rawToken;
    if (!token) continue;
    const fieldMatch = token.match(/^([a-z]+):(.*)$/i);
    let matched = false;
    let tokenScore = 0;
    if (fieldMatch && SEARCH_FIELDS[fieldMatch[1].toLowerCase()]) {
      const field = SEARCH_FIELDS[fieldMatch[1].toLowerCase()];
      const value = fieldMatch[2].toLocaleLowerCase();
      if (!value) return null;
      const haystack = fields[field];
      matched = haystack.includes(value);
      tokenScore = matched ? (haystack.startsWith(value) ? 5 : 3) : 0;
    } else {
      const value = token.toLocaleLowerCase();
      if (fields.name.includes(value)) { matched = true; tokenScore = fields.name.startsWith(value) ? 6 : 4; }
      else if (fields.format.includes(value)) { matched = true; tokenScore = 3; }
      else if (fields.folder.includes(value)) { matched = true; tokenScore = 2; }
      else if (fields.date.includes(value)) { matched = true; tokenScore = 1; }
    }
    if (excluded) {
      if (matched) return null;
      continue;
    }
    if (!matched) return null;
    score += tokenScore;
  }
  return score;
}

function comparePhotos(left, right) {
  if (state.sort === 'name') return collator.compare(left.filename, right.filename);
  const leftTime = photoTime(left);
  const rightTime = photoTime(right);
  return state.sort === 'oldest' ? leftTime - rightTime : rightTime - leftTime;
}

function computeFiltered() {
  let list = state.photos;
  if (state.favoritesOnly) list = list.filter(isFavorite);
  if (state.folderFilter !== 'all') list = list.filter(photo => (photo.library || photo.folder) === state.folderFilter);
  const tokens = parseSearchTokens(state.query);
  if (!tokens.length) return [...list].sort(comparePhotos);
  const scored = [];
  for (const photo of list) {
    const score = scorePhoto(photo, tokens);
    if (score !== null) scored.push({ photo, score });
  }
  scored.sort((left, right) => right.score - left.score || comparePhotos(left.photo, right.photo));
  return scored.map(entry => entry.photo);
}

function applySearch() {
  const nextQuery = photoSearch.value;
  if (nextQuery === state.query) return;
  state.query = nextQuery;
  renderGrid();
  updateSummary();
}

/* ---------- Thumbnails ---------- */

function thumbDistance(card) {
  const center = photosLibrary.scrollTop + photosLibrary.clientHeight / 2;
  return Math.abs((card.offsetTop + card.offsetHeight / 2) - center);
}

function startThumbJobs() {
  // While the grid is moving, do no thumbnail work at all: no sharp jobs, no
  // file reads, no image swaps. Native Chromium scrolling runs on the
  // compositor, so the moment the main thread starts decoding images the
  // scroll loses its smoothness. Everything is picked up when the scroll
  // settles, nearest tile first.
  if (scrolling) {
    if (thumbJobs.length) deferredThumbJobs.push(...thumbJobs.splice(0));
    return;
  }
  const limit = THUMB_IDLE;
  while (activeThumbJobs < limit && thumbJobs.length) {
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (let index = 0; index < thumbJobs.length; index++) {
      const card = thumbJobs[index].card;
      if (!card.isConnected) { thumbJobs.splice(index, 1); index--; continue; }
      const distance = thumbDistance(card);
      if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
    }
    if (bestIndex < 0) return;
    const job = thumbJobs.splice(bestIndex, 1)[0];
    activeThumbJobs++;
    loadThumbnail(job.card, job.photo).finally(() => {
      activeThumbJobs--;
      startThumbJobs();
    });
  }
}

// Thumbnails are keyed by file version, not just path, so an edited photo that
// was saved over the original never shows its old thumbnail.
const thumbKey = photo => `${photo.path}|${photo.modifiedAt || 0}|${photo.size || 0}`;

async function loadThumbnail(card, photo) {
  const cacheKey = thumbKey(photo);
  if (thumbCache.has(cacheKey)) {
    applyThumbnail(card, thumbCache.get(cacheKey));
    return;
  }
  let url = '';
  if (isDirectThumbnail(photo)) {
    url = `${playerApi.photoFileUrl(photo.path)}?v=${Math.round(photo.modifiedAt || 0)}-${photo.size || 0}`;
  } else if (scrolling && thumbMisses.has(photo.path)) {
    // Already known to need a fresh rendition; do not even ask the main
    // process while the grid is moving.
    deferredThumbJobs.push({ card, photo });
    return;
  } else {
    try {
      const rendition = await playerApi.getPhotoRendition(photo.path, 360, { allowRender: !scrolling });
      url = rendition?.url || '';
    } catch {
      url = '';
    }
  }
  if (!url) {
    if (scrolling) {
      // Cache miss while the grid is moving: retry when the scroll stops.
      thumbMisses.add(photo.path);
      deferredThumbJobs.push({ card, photo });
      return;
    }
    if (card.isConnected) card.classList.add('thumb-error');
    return;
  }
  if (scrolling) {
    if (card.isConnected) deferredThumbJobs.push({ card, photo });
    return;
  }
  thumbMisses.delete(photo.path);
  thumbCache.set(cacheKey, url);
  while (thumbCache.size > 1600) thumbCache.delete(thumbCache.keys().next().value);
  if (card.isConnected) applyThumbnail(card, url);
}

function applyThumbnail(card, url) {
  const image = card.querySelector('img');
  if (!image) return;
  if (image.getAttribute('src') === url) return;
  image.onerror = () => card.classList.add('thumb-error');
  // The rendition is already only a few hundred pixels wide, so Chromium's
  // async decoder handles it without a main-thread stall. Waiting for
  // decode() made tiles appear noticeably later than they were ready.
  image.onload = () => { if (card.isConnected) card.classList.add('thumb-loaded'); };
  image.src = url;
}

const thumbObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    thumbObserver.unobserve(entry.target);
    const target = thumbTargets.get(entry.target);
    if (target) thumbJobs.push(target);
  }
  startThumbJobs();
}, { root: photosLibrary, rootMargin: '640px 0px' });

/* ---------- Library rendering ---------- */

function createFavoriteToggle(photo) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'photo-fav-toggle';
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
  syncFavoriteToggle(button, photo);
  button.addEventListener('click', event => {
    // The card behind opens the viewer; the heart must only toggle favourites.
    event.preventDefault();
    event.stopPropagation();
    toggleFavorite(photo);
  });
  return button;
}

function syncFavoriteToggle(button, photo) {
  const favorite = Boolean(photo) && isFavorite(photo);
  button.classList.toggle('is-favorite', favorite);
  button.setAttribute('aria-pressed', String(favorite));
  button.title = favorite ? 'Remove from favourites' : 'Add to favourites';
  button.setAttribute('aria-label', button.title);
}

function refreshFavoriteToggles() {
  for (const cell of photoGrid.querySelectorAll('.photo-cell')) {
    const photo = state.renderQueue[Number(cell.dataset.index)];
    const button = cell.querySelector('.photo-fav-toggle');
    if (button) syncFavoriteToggle(button, photo);
  }
}

function createPhotoCard(photo, index) {
  const cell = document.createElement('div');
  cell.className = 'photo-cell';
  cell.dataset.path = photo.path;
  cell.dataset.index = String(index);

  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'photo-card';
  card.dataset.path = photo.path;
  card.dataset.index = String(index);
  card.setAttribute('aria-pressed', String(state.selectMode && isPhotoSelected(photo)));
  if (state.lastPath === photo.path) card.classList.add('last-viewed');
  if (state.selectMode && isPhotoSelected(photo)) cell.classList.add('is-selected');

  const image = document.createElement('img');
  image.alt = photo.title || photo.filename;
  image.decoding = 'async';
  image.loading = 'eager';
  image.draggable = false;

  const shade = document.createElement('span');
  shade.className = 'photo-card-shade';

  const caption = document.createElement('span');
  caption.className = 'photo-card-caption';
  const captionTitle = document.createElement('strong');
  captionTitle.textContent = photo.title || photo.filename;
  const captionDate = document.createElement('span');
  captionDate.textContent = dateLabel(photo);
  caption.append(captionTitle, captionDate);

  card.append(image, shade, caption);
  if (BADGE_EXTENSIONS.has(photo.extension)) {
    const badge = document.createElement('span');
    badge.className = 'photo-badge';
    badge.textContent = photo.format || photo.extension.replace('.', '').toUpperCase();
    card.append(badge);
  }
  const selectMark = document.createElement('span');
  selectMark.className = 'photo-select-check';
  selectMark.setAttribute('aria-hidden', 'true');
  selectMark.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>';
  cell.append(card, createFavoriteToggle(photo), selectMark);
  let lastTapAt = 0;
  card.addEventListener('click', event => {
    const now = performance.now();
    const doubleTap = event.detail > 1 || (lastTapAt > 0 && now - lastTapAt < 300);
    lastTapAt = now;
    if (state.selectMode) {
      if (doubleTap) return;
      togglePhotoSelection(photo);
      return;
    }
    clearTimeout(photoOpenTimer);
    if (doubleTap) {
      // Double-click/double-tap a photo to jump straight into selection mode.
      setSelectMode(true);
      if (!isPhotoSelected(photo)) togglePhotoSelection(photo);
      return;
    }
    if (event.detail === 0) {
      openViewerAt(Number(card.dataset.index), false);
      return;
    }
    // Wait briefly so a second click can be recognised before opening the viewer.
    photoOpenTimer = setTimeout(() => {
      photoOpenTimer = null;
      if (!state.selectMode && card.isConnected) openViewerAt(Number(card.dataset.index), false);
    }, 260);
  });
  thumbTargets.set(card, { card, photo });
  thumbObserver.observe(card);
  return cell;
}

function samePhotoPaths(left, right) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index].path !== right[index].path) return false;
    // An edited photo keeps its path but gets a new size / modified time.
    if (left[index].modifiedAt !== right[index].modifiedAt || left[index].size !== right[index].size) return false;
  }
  return true;
}

function renderGrid({ preserveScroll = false } = {}) {
  const previousScrollTop = preserveScroll ? photosLibrary.scrollTop : 0;
  const next = computeFiltered();
  const complete = state.rendered >= state.filtered.length;
  state.filtered = next;
  photosEmpty.classList.toggle('hidden', state.photos.length > 0);
  photosFavoritesEmpty.classList.toggle('hidden', !(state.photos.length > 0 && state.favoritesOnly && !state.query.trim() && next.length === 0));
  photosLibrary.classList.toggle('empty-library', state.photos.length === 0);
  if (complete && samePhotoPaths(next, state.renderQueue)) {
    return;
  }
  state.renderQueue = next;
  state.rendered = 0;
  state.pendingScrollTop = previousScrollTop;
  photoGrid.replaceChildren();
  renderNextChunk();
}

function renderNextChunk() {
  state.renderScheduled = false;
  if (state.rendered >= state.renderQueue.length) return;
  const end = Math.min(state.rendered + 60, state.renderQueue.length);
  const fragment = document.createDocumentFragment();
  for (let index = state.rendered; index < end; index++) {
    fragment.append(createPhotoCard(state.renderQueue[index], index));
  }
  photoGrid.append(fragment);
  state.rendered = end;
  // Chunked rendering briefly shortens the grid, so a refresh would clamp the
  // old scroll offset to the first batch. Re-apply it as later batches arrive.
  if (state.pendingScrollTop) {
    const max = photosLibrary.scrollHeight - photosLibrary.clientHeight;
    if (max >= state.pendingScrollTop || state.rendered >= state.renderQueue.length) {
      photosLibrary.scrollTop = Math.max(0, Math.min(state.pendingScrollTop, max));
      state.pendingScrollTop = 0;
    }
  }
  // Build the rest of the grid during idle time so scrolling never has to
  // create a batch of cards. Very large libraries still append on demand.
  if (!scrolling && state.rendered < state.renderQueue.length && state.rendered < PRE_RENDER_LIMIT) scheduleIdleChunk();
}

let idleChunkHandle = 0;

function scheduleIdleChunk() {
  if (idleChunkHandle) return;
  const run = () => {
    idleChunkHandle = 0;
    if (scrolling || state.renderScheduled) return;
    if (state.rendered >= state.renderQueue.length) return;
    queueNextChunk();
  };
  idleChunkHandle = 'requestIdleCallback' in window
    ? requestIdleCallback(run, { timeout: 250 })
    : setTimeout(run, 80);
}

function queueNextChunk() {
  if (state.renderScheduled) return;
  state.renderScheduled = true;
  requestAnimationFrame(renderNextChunk);
}

photosLibrary.addEventListener('scroll', () => {
  scrolling = true;
  clearTimeout(scrollIdleTimer);
  scrollIdleTimer = setTimeout(() => {
    scrolling = false;
    if (state.rendered < state.renderQueue.length) queueNextChunk();
    if (deferredThumbJobs.length) {
      thumbJobs.push(...deferredThumbJobs.splice(0));
    }
    startThumbJobs();
  }, 150);
  if (photosLibrary.scrollTop + photosLibrary.clientHeight >= photosLibrary.scrollHeight - 900) queueNextChunk();
}, { passive: true });

function renderFolders() {
  photoFolderChips.replaceChildren();
  const counts = new Map();
  for (const photo of state.photos) {
    const key = photo.library || photo.folder;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (state.folderFilter !== 'all' && !counts.has(state.folderFilter)) state.folderFilter = 'all';

  const allChip = document.createElement('button');
  allChip.type = 'button';
  allChip.className = `photo-chip${state.folderFilter === 'all' && !state.favoritesOnly ? ' active' : ''}`;
  allChip.setAttribute('role', 'tab');
  allChip.setAttribute('aria-selected', String(state.folderFilter === 'all' && !state.favoritesOnly));
  allChip.innerHTML = `<span>All photos</span><em>${state.photos.length}</em>`;
  allChip.addEventListener('click', () => selectFolderFilter('all'));
  photoFolderChips.append(allChip);

  const favoritesChip = document.createElement('button');
  favoritesChip.type = 'button';
  favoritesChip.className = `photo-chip favorites-chip${state.favoritesOnly ? ' active' : ''}`;
  favoritesChip.setAttribute('role', 'tab');
  favoritesChip.setAttribute('aria-selected', String(state.favoritesOnly));
  favoritesChip.title = 'Show favourite photos only';
  favoritesChip.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg><span>Favourites</span><em>${favoriteCount()}</em>`;
  favoritesChip.addEventListener('click', selectFavoritesFilter);
  photoFolderChips.append(favoritesChip);

  for (const [folder, count] of [...counts.entries()].sort((left, right) => collator.compare(left[0], right[0]))) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `photo-chip${state.folderFilter === folder && !state.favoritesOnly ? ' active' : ''}`;
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', String(state.folderFilter === folder && !state.favoritesOnly));
    chip.title = folder;
    chip.innerHTML = `<span>${escapeHtml(folderLabel(folder))}</span><em>${count}</em>`;
    chip.addEventListener('click', () => selectFolderFilter(folder));
    photoFolderChips.append(chip);
  }

  photoFolderList.replaceChildren();
  $('photoFolderCount').textContent = String(state.folders.length);
  photoFolderList.hidden = state.folders.length === 0;
  for (const folder of state.folders) {
    const row = document.createElement('div');
    row.className = 'photo-folder-item';
    const name = document.createElement('span');
    name.textContent = folder;
    name.title = folder;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.title = 'Remove folder';
    remove.setAttribute('aria-label', `Remove ${folder}`);
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="m4.4 4.55.07-.08a.75.75 0 0 1 .98-.07l.08.07L12 10.94l6.47-6.47a.75.75 0 1 1 1.06 1.06L13.06 12l6.47 6.47c.27.27.3.68.07.98l-.07.08a.75.75 0 0 1-.98.07l-.08-.07L12 13.06l-6.47 6.47a.75.75 0 0 1-1.06-1.06L10.94 12 4.47 5.53a.75.75 0 0 1-.07-.98l.07-.08-.07.08Z"/></svg>';
    remove.addEventListener('click', () => removeFolder(folder));
    row.append(name, remove);
    photoFolderList.append(row);
  }
}

function selectFolderFilter(folder) {
  state.folderFilter = folder;
  state.favoritesOnly = false;
  renderFolders();
  renderGrid();
  updateSummary();
}

function selectFavoritesFilter() {
  state.favoritesOnly = true;
  state.folderFilter = 'all';
  renderFolders();
  renderGrid();
  updateSummary();
}

function updateSummary() {
  if (state.selectMode) {
    const count = state.selected.size;
    photoSummary.textContent = count
      ? `${count} ${count === 1 ? 'photo' : 'photos'} selected · ${state.filtered.length.toLocaleString()} shown`
      : 'Select photos to favourite, move, copy or delete';
    return;
  }
  if (!state.folders.length) {
    photoSummary.textContent = 'No photos yet';
    return;
  }
  if (state.scanning) {
    photoSummary.textContent = 'Scanning photos…';
    return;
  }
  const total = state.photos.length.toLocaleString();
  const folderCount = state.folders.length;
  if (state.favoritesOnly) {
    const shown = state.filtered.length.toLocaleString();
    photoSummary.textContent = `${shown} ${state.filtered.length === 1 ? 'favourite' : 'favourites'} · ${total} photos`;
  } else if (state.folderFilter !== 'all' || state.query.trim()) {
    photoSummary.textContent = `${state.filtered.length.toLocaleString()} of ${total} photos`;
  } else {
    photoSummary.textContent = `${total} ${state.photos.length === 1 ? 'photo' : 'photos'} · ${folderCount} ${folderCount === 1 ? 'folder' : 'folders'}`;
  }
}

/* ---------- Selection, move and delete ---------- */

function isPhotoSelected(photo) {
  return state.selected.has(selectionKey(photo.path));
}

function selectedPaths() {
  return [...state.selected.values()];
}

function syncSelectionUi() {
  const count = state.selected.size;
  photosAddButton.disabled = state.busy || count === 0;
  photosDeleteButton.disabled = state.busy || count === 0;
  photosCopyButton.disabled = state.busy || copyingPhotos || count === 0;
  photosShareButton.disabled = state.busy || count === 0;
  const shareLabel = count
    ? `Share ${count} selected ${count === 1 ? 'photo' : 'photos'}`
    : 'Share selected photos';
  photosShareButton.title = shareLabel;
  photosShareButton.setAttribute('aria-label', shareLabel);
  photosSelectButton.disabled = state.busy;
  const deleteLabel = count
    ? `Move ${count} selected ${count === 1 ? 'photo' : 'photos'} to the Recycle Bin`
    : 'Move selected photos to the Recycle Bin';
  photosDeleteButton.title = deleteLabel;
  photosDeleteButton.setAttribute('aria-label', deleteLabel);
  const copyLabel = count
    ? `Copy ${count} selected ${count === 1 ? 'photo' : 'photos'} to the clipboard`
    : 'Copy selected photos to the clipboard';
  photosCopyButton.title = copyLabel;
  photosCopyButton.setAttribute('aria-label', copyLabel);
  for (const cell of photoGrid.querySelectorAll('.photo-cell')) {
    const selected = state.selected.has(selectionKey(cell.dataset.path));
    cell.classList.toggle('is-selected', selected);
    const card = cell.querySelector('.photo-card');
    if (card) card.setAttribute('aria-pressed', String(selected));
  }
  updateSummary();
}

function hideAddMenu() {
  photosAddMenu.classList.add('hidden');
  photosAddButton.setAttribute('aria-expanded', 'false');
}

function setSelectMode(active) {
  const next = Boolean(active);
  if (state.busy || state.selectMode === next) return;
  clearTimeout(photoOpenTimer);
  state.selectMode = next;
  if (!next) {
    state.selected.clear();
    hideAddMenu();
  } else {
    toggleSettings(false);
  }
  shell.classList.toggle('select-mode', next);
  photosSelectButton.classList.toggle('active', next);
  photosSelectButton.setAttribute('aria-pressed', String(next));
  photosSelectButton.querySelector('span').textContent = next ? 'Done' : 'Select';
  photosSelectButton.title = next ? 'Finish selecting photos' : 'Select photos';
  photosSelectActions.classList.toggle('hidden', !next);
  syncSelectionUi();
}

function togglePhotoSelection(photo) {
  if (!photo || state.busy) return;
  const key = selectionKey(photo.path);
  if (state.selected.has(key)) state.selected.delete(key);
  else state.selected.set(key, photo.path);
  syncSelectionUi();
}

function remapFavoritePaths(items) {
  let changed = false;
  for (const item of items) {
    const key = favoriteKey(item.source);
    if (!state.favorites.has(key)) continue;
    state.favorites.delete(key);
    state.favorites.add(favoriteKey(item.target));
    changed = true;
  }
  if (changed) {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...state.favorites])); } catch {}
  }
}

/* ---------- Move guard rails ---------- */

function isPhotoDialogOpen() {
  return !photosTransferModal.classList.contains('hidden')
    || !photosConflictModal.classList.contains('hidden');
}

function showTransferProgress(title, total) {
  state.transferShownAt = performance.now();
  state.transferTotal = Math.max(1, total);
  photosTransferTitle.textContent = title;
  photosTransferCount.textContent = `0 of ${total}`;
  photosTransferName.textContent = 'Preparing…';
  photosTransferBar.style.width = '0%';
  photosTransferTrack.setAttribute('aria-valuenow', '0');
  photosTransferModal.classList.remove('hidden');
}

function updateTransferProgress(progress) {
  const total = Math.max(1, Number(progress?.total) || state.transferTotal);
  const done = Math.max(0, Math.min(Number(progress?.done) || 0, total));
  const percent = Math.round((done / total) * 100);
  photosTransferCount.textContent = `${done} of ${total}`;
  photosTransferName.textContent = progress?.name || 'Preparing…';
  photosTransferBar.style.width = `${percent}%`;
  photosTransferTrack.setAttribute('aria-valuenow', String(percent));
}

async function hideTransferProgress() {
  if (photosTransferModal.classList.contains('hidden')) return;
  // File moves can finish in a few milliseconds; keep the popup visible long
  // enough that the work is actually perceptible, then close it.
  const elapsed = performance.now() - state.transferShownAt;
  if (elapsed < 500) await new Promise(resolve => setTimeout(resolve, 500 - elapsed));
  photosTransferModal.classList.add('hidden');
}

async function loadConflictThumb(tile) {
  if (!tile || tile.dataset.loading) return;
  const image = tile.querySelector('img');
  const filePath = tile.dataset.path;
  if (!image || !filePath) {
    tile.classList.add('is-missing');
    return;
  }
  tile.dataset.loading = '1';
  try {
    const rendition = await playerApi.getPhotoRendition(filePath, 220, { allowRender: true });
    if (rendition?.url && image.isConnected) image.src = rendition.url;
    else tile.classList.add('is-missing');
  } catch {
    tile.classList.add('is-missing');
  }
}

const conflictThumbObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        conflictThumbObserver.unobserve(entry.target);
        void loadConflictThumb(entry.target);
      }
    }, { root: photosConflictStrip, rootMargin: '280px' })
  : null;

function renderConflictPhotos(conflicts) {
  photosConflictStrip.replaceChildren();
  for (const conflict of conflicts) {
    const tile = document.createElement('figure');
    tile.className = 'photos-conflict-thumb';
    const frame = document.createElement('span');
    frame.className = 'photos-conflict-frame';
    const image = document.createElement('img');
    image.alt = conflict.name;
    image.decoding = 'async';
    frame.append(image);
    const caption = document.createElement('figcaption');
    caption.textContent = conflict.name;
    caption.title = conflict.name;
    tile.append(frame, caption);
    const existingPath = conflict.existing?.path;
    if (existingPath) {
      tile.dataset.path = existingPath;
      if (conflictThumbObserver) conflictThumbObserver.observe(tile);
      else void loadConflictThumb(tile);
    } else {
      tile.classList.add('is-missing');
    }
    photosConflictStrip.append(tile);
  }
  photosConflictStrip.scrollLeft = 0;
}

function askTransferConflict({ conflicts, completedCount, destination, mode = 'move' }) {
  return new Promise(resolve => {
    const folder = folderLabel(destination);
    const copying = mode === 'copy';
    const completedVerb = copying ? 'copied' : 'moved';
    const completedText = completedCount ? `${pluralize(completedCount, 'photo')} ${completedVerb} to ${folder}. ` : '';
    const existsText = conflicts.length === 1 ? '1 photo already exists' : `${conflicts.length} photos already exist`;
    photosConflictTitle.textContent = conflicts.length === 1 ? 'This photo already exists' : 'Some photos already exist';
    photosConflictText.textContent = `${completedText}${existsText} in ${folder}. Choose what to do with the existing ${conflicts.length === 1 ? 'file' : 'files'}.`;
    renderConflictPhotos(conflicts);
    photosConflictModal.classList.remove('hidden');
    const primary = photosConflictModal.querySelector('[data-conflict-choice="keep-both"]');
    primary?.focus({ preventScroll: true });

    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish('ignore');
    };
    const onClick = event => {
      const button = event.target.closest('[data-conflict-choice]');
      if (!button) return;
      finish(button.dataset.conflictChoice);
    };
    function finish(choice) {
      document.removeEventListener('keydown', onKey, true);
      photosConflictModal.removeEventListener('click', onClick);
      photosConflictModal.classList.add('hidden');
      photosConflictStrip.replaceChildren();
      resolve(choice);
    }
    document.addEventListener('keydown', onKey, true);
    photosConflictModal.addEventListener('click', onClick);
  });
}

function addSelectedToFavorites() {
  if (state.busy) return;
  const paths = selectedPaths();
  if (!paths.length) {
    showToast('Select photos first');
    return;
  }
  hideAddMenu();
  let added = 0;
  for (const filePath of paths) {
    const key = favoriteKey(filePath);
    if (state.favorites.has(key)) continue;
    state.favorites.add(key);
    added++;
  }
  if (!added) {
    showToast(paths.length === 1 ? 'This photo is already in favourites' : 'All selected photos are already in favourites');
    return;
  }
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...state.favorites])); } catch {}
  refreshFavoriteToggles();
  renderFolders();
  updateSummary();
  if (state.favoritesOnly) renderGrid({ preserveScroll: true });
  showToast(`Added ${pluralize(added, 'photo')} to favourites`);
}

function applyTransferResults({ destination, items, mode = 'move' }) {
  if (mode === 'move') {
    const moved = new Set(items.map(item => selectionKey(item.source)));
    state.photos = state.photos.filter(photo => !moved.has(selectionKey(photo.path)));
    remapFavoritePaths(items);
    if (state.lastPath && moved.has(selectionKey(state.lastPath))) {
      const next = items.find(item => selectionKey(item.source) === selectionKey(state.lastPath))?.target;
      state.lastPath = next || null;
      try {
        if (next) localStorage.setItem(LAST_PATH_KEY, next);
        else localStorage.removeItem(LAST_PATH_KEY);
      } catch {}
    }
    // Keep anything that was not moved selected so the user can retry it.
    for (const key of moved) state.selected.delete(key);
  }
  if (!state.folders.some(folder => folderKey(folder) === folderKey(destination))) {
    state.folders.push(stripTrailing(destination));
    saveFolders();
  }
  renderFolders();
  renderGrid({ preserveScroll: true });
  syncSelectionUi();
}

async function shareSelectedPhotos() {
  if (sharingPhotos) return;
  const paths = selectedPaths();
  if (!paths.length) {
    showToast('Select photos first');
    return;
  }
  sharingPhotos = true;
  photosShareButton.disabled = true;
  showToast(paths.length === 1 ? 'Opening Windows share…' : `Sharing ${pluralize(paths.length, 'photo')}…`);
  try {
    const result = await playerApi.sharePhotos(paths);
    if (result?.ok) {
      if (result.missing) showToast(`${result.missing} ${result.missing === 1 ? 'photo was' : 'photos were'} no longer found and left out`);
      else hideToast();
    } else if (!result?.count) {
      showToast(paths.length === 1 ? 'That photo is no longer available' : 'Those photos are no longer available');
    } else if (result.copied) {
      showToast(`Share is unavailable · ${pluralize(result.count, 'photo')} copied, press Ctrl+V in any app to paste`);
    } else {
      showToast('Could not open Windows share');
    }
  } catch {
    showToast('Could not open Windows share');
  } finally {
    sharingPhotos = false;
    syncSelectionUi();
  }
}

async function copySelectedPhotos() {
  if (state.busy || copyingPhotos) return;
  const paths = selectedPaths();
  if (!paths.length) {
    showToast('Select photos first');
    return;
  }
  copyingPhotos = true;
  syncSelectionUi();
  try {
    const result = await playerApi.copyPhotos(paths);
    if (result?.ok) {
      const missing = paths.length - result.count;
      showToast(`Copied ${pluralize(result.count, 'photo')}${missing ? ` · ${missing} no longer available` : ''} · press Ctrl+V to paste`);
    } else if (!result?.count) {
      showToast(paths.length === 1 ? 'That photo is no longer available' : 'Those photos are no longer available');
    } else {
      showToast('Could not copy the selected photos');
    }
  } catch {
    showToast('Could not copy the selected photos');
  } finally {
    copyingPhotos = false;
    syncSelectionUi();
  }
}

async function deleteSelectedPhotos() {
  if (state.busy) return;
  const paths = selectedPaths();
  if (!paths.length) {
    showToast('Select photos first');
    return;
  }
  const confirmed = await confirmAction({
    title: paths.length === 1 ? 'Delete photo?' : `Delete ${paths.length} photos?`,
    message: paths.length === 1
      ? 'This photo will be moved to the Recycle Bin. You can restore it from there.'
      : `These ${paths.length} photos will be moved to the Recycle Bin. You can restore them from there.`,
    confirmLabel: 'Delete'
  });
  if (!confirmed) return;
  state.busy = true;
  syncSelectionUi();
  try {
    const result = await playerApi.trashPhotos(paths);
    const trashedPaths = Array.isArray(result?.trashed) ? result.trashed : [];
    if (!trashedPaths.length) {
      showToast('Could not move the photos to the Recycle Bin');
      return;
    }
    const trashed = new Set(trashedPaths.map(selectionKey));
    state.photos = state.photos.filter(photo => !trashed.has(selectionKey(photo.path)));
    let favoritesChanged = false;
    for (const key of [...state.favorites]) {
      if (!trashed.has(key)) continue;
      state.favorites.delete(key);
      favoritesChanged = true;
    }
    if (favoritesChanged) {
      try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...state.favorites])); } catch {}
    }
    if (state.lastPath && trashed.has(selectionKey(state.lastPath))) {
      state.lastPath = null;
      try { localStorage.removeItem(LAST_PATH_KEY); } catch {}
    }
    state.selected.clear();
    renderFolders();
    renderGrid({ preserveScroll: true });
    const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
    showToast(`Moved ${pluralize(trashedPaths.length, 'photo')} to the Recycle Bin${failed ? ` · ${failed} could not be moved` : ''}`);
  } finally {
    state.busy = false;
    syncSelectionUi();
  }
}

async function runPhotoTransfer({ paths, destination, mode = 'move' }) {
  const copying = mode === 'copy';
  const actionIng = copying ? 'Copying' : 'Moving';
  const actionPast = copying ? 'Copied' : 'Moved';
  const actionVerb = copying ? 'copy' : 'move';
  const actionPastLower = copying ? 'copied' : 'moved';
  state.busy = true;
  syncSelectionUi();
  try {
    const scan = await playerApi.scanPhotoTransfer({ paths, destination });
    if (!scan) {
      showToast('That folder cannot be used as a destination');
      return;
    }
    const ready = Array.isArray(scan.ready) ? scan.ready : [];
    const conflicts = Array.isArray(scan.conflicts) ? scan.conflicts : [];
    const blocked = Array.isArray(scan.blocked) ? scan.blocked : [];
    if (!ready.length && !conflicts.length) {
      showToast(blocked.length ? 'Those photos are already in that folder' : `No photos were ${actionPastLower}`);
      return;
    }

    const moved = [];
    const skipped = [];
    const failed = [];
    let replaced = 0;

    // Move/copy every photo that has a free destination name first. The user
    // only gets asked about the collisions once the rest of the work is done.
    if (ready.length) {
      showTransferProgress(`${actionIng} ${pluralize(ready.length, 'photo')}`, ready.length);
      const result = await playerApi.transferPhotos({
        paths: ready.map(item => item.source),
        destination,
        mode,
        onConflict: 'keep-both'
      });
      if (result) {
        moved.push(...(Array.isArray(result.items) ? result.items : []));
        failed.push(...(Array.isArray(result.failed) ? result.failed : []));
        skipped.push(...(Array.isArray(result.skipped) ? result.skipped : []));
      }
    }

    if (conflicts.length) {
      // The conflict-free batch is finished; close its progress card before
      // asking about the files that are already in the destination.
      photosTransferModal.classList.add('hidden');
      const choice = await askTransferConflict({ conflicts, completedCount: moved.length, destination, mode });
      if (choice === 'ignore') {
        skipped.push(...conflicts);
      } else {
        showTransferProgress(`${actionIng} ${pluralize(conflicts.length, 'photo')}`, conflicts.length);
        const result = await playerApi.transferPhotos({
          paths: conflicts.map(item => item.source),
          destination,
          mode,
          onConflict: choice
        });
        if (result) {
          moved.push(...(Array.isArray(result.items) ? result.items : []));
          failed.push(...(Array.isArray(result.failed) ? result.failed : []));
          skipped.push(...(Array.isArray(result.skipped) ? result.skipped : []));
          if (choice === 'replace') replaced = Array.isArray(result.items) ? result.items.length : 0;
        }
      }
    }

    if (!moved.length) {
      if (blocked.length) showToast('Those photos are already in that folder');
      else if (skipped.length) showToast(`No photos were ${actionPastLower} · ${pluralize(skipped.length, 'photo')} left in place`);
      else showToast(`Could not ${actionVerb} the photos`);
      return;
    }

    applyTransferResults({ destination, items: moved, mode });
    const folder = folderLabel(destination);
    const leftovers = skipped.length + failed.length + blocked.length;
    const details = [
      `${actionPast} ${pluralize(moved.length, 'photo')} to ${folder}`,
      replaced ? `${pluralize(replaced, 'photo')} replaced` : '',
      leftovers ? `${pluralize(leftovers, 'photo')} left in place` : ''
    ].filter(Boolean);
    showToast(details.join(' · '));
    await refreshLibrary({ silent: true, keepScroll: true });
  } catch (error) {
    console.warn(`Could not ${actionVerb} photos:`, error);
    showToast(`Could not ${actionVerb} the photos`);
  } finally {
    await hideTransferProgress();
    state.busy = false;
    syncSelectionUi();
  }
}

async function transferSelected(mode) {
  if (state.busy) return;
  const paths = selectedPaths();
  if (!paths.length) {
    showToast('Select photos first');
    return;
  }
  hideAddMenu();
  const destination = await playerApi.choosePhotoDestination();
  if (!destination) return;
  await runPhotoTransfer({ paths, destination, mode });
}

async function pasteClipboardPhotos() {
  if (state.busy) return;
  const destination = state.folderFilter !== 'all'
    ? state.folderFilter
    : state.folders.length === 1 ? state.folders[0] : '';
  if (!destination) {
    showToast('Open a folder first, then press Ctrl+V to paste');
    return;
  }
  let files = [];
  try {
    files = await playerApi.getClipboardPhotos();
  } catch {
    files = [];
  }
  const paths = Array.isArray(files) ? files : [];
  if (!paths.length) {
    showToast('Nothing to paste · copy a photo first');
    return;
  }
  await runPhotoTransfer({ paths, destination, mode: 'copy' });
}

/* ---------- Folder actions ---------- */

async function addFolders() {
  const result = await playerApi.choosePhotoFolder();
  if (!result?.folders?.length) return;
  const existing = new Set(state.folders.map(folderKey));
  let added = 0;
  for (const folder of result.folders) {
    const key = folderKey(folder);
    if (!key || existing.has(key)) continue;
    existing.add(key);
    state.folders.push(stripTrailing(folder));
    added++;
  }
  if (!added) {
    showToast('Those folders are already in your library');
    return;
  }
  saveFolders();
  await refreshLibrary();
  showToast(`Added ${added} ${added === 1 ? 'folder' : 'folders'}`);
}

async function removeFolder(folder) {
  const confirmed = await confirmAction({
    title: 'Remove folder?',
    message: `Remove “${folder}” from MyPhotos? Your photo files will stay on your device.`,
    confirmLabel: 'Remove'
  });
  if (!confirmed) return;
  state.folders = state.folders.filter(item => folderKey(item) !== folderKey(folder));
  saveFolders();
  if (state.folderFilter === folder) state.folderFilter = 'all';
  await refreshLibrary();
  playerApi.watchPhotoFolders(state.folders);
  showToast('Folder removed');
}

/* ---------- Dedicated photo viewer window ---------- */

function viewerPathsAround(index) {
  const list = state.filtered;
  if (list.length <= 6000) return { paths: list.map(photo => photo.path), index };
  const start = Math.max(0, index - 3000);
  const end = Math.min(list.length, index + 3000);
  return { paths: list.slice(start, end).map(photo => photo.path), index: index - start };
}

function openViewerAt(index, slideshow = false) {
  if (!state.filtered.length) return;
  const count = state.filtered.length;
  const safeIndex = ((index % count) + count) % count;
  const photo = state.filtered[safeIndex];
  if (!photo) return;
  const payload = viewerPathsAround(safeIndex);
  rememberPath(photo.path);
  highlightLastViewed(photo.path);
  playerApi.openPhotoWindow({
    ...payload,
    slideshow,
    interval: state.slideSeconds * 1000
  });
}

function openSlideshow() {
  if (!state.filtered.length) {
    showToast('Add photos first');
    return;
  }
  const resumeIndex = state.lastPath ? state.filtered.findIndex(photo => photo.path === state.lastPath) : -1;
  openViewerAt(resumeIndex >= 0 ? resumeIndex : 0, true);
}

function highlightLastViewed(path) {
  for (const card of photoGrid.querySelectorAll('.photo-card.last-viewed')) card.classList.remove('last-viewed');
  const card = [...photoGrid.querySelectorAll('.photo-card')].find(item => item.dataset.path === path);
  card?.classList.add('last-viewed');
}

/* ---------- Settings panel ---------- */

function toggleSettings(force) {
  const open = typeof force === 'boolean' ? force : photosSettingsPanel.classList.contains('hidden');
  photosSettingsPanel.classList.toggle('hidden', !open);
  $('photosSettingsButton').setAttribute('aria-expanded', String(open));
}

/* ---------- Wiring ---------- */

photoSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, 90);
});
photoSearch.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.stopPropagation();
    photoSearch.value = '';
    applySearch();
    photoSearch.blur();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (state.filtered.length) openViewerAt(0, false);
  }
});

photoSort.addEventListener('change', () => {
  state.sort = photoSort.value;
  localStorage.setItem(SORT_KEY, state.sort);
  renderGrid();
  updateSummary();
});

$('photoSlideInterval').addEventListener('change', event => {
  state.slideSeconds = Math.max(1, Math.round(Number(event.target.value) / 1000)) || 5;
  localStorage.setItem(SLIDE_SECONDS_KEY, String(state.slideSeconds));
});

$('photosSettingsButton').addEventListener('click', () => toggleSettings());
$('photosMinimize').addEventListener('click', () => playerApi.minimize());
$('photosClose').addEventListener('click', () => playerApi.close());

const photosFullscreenButton = $('photosFullscreen');
const fullscreenEnterIcon = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M4.5 5.75c0-.69.56-1.25 1.25-1.25h2a.75.75 0 0 0 0-1.5h-2A2.75 2.75 0 0 0 3 5.75v2a.75.75 0 0 0 1.5 0v-2Zm0 12.5c0 .69.56 1.25 1.25 1.25h2a.75.75 0 0 1 0 1.5h-2A2.75 2.75 0 0 1 3 18.25v-2a.75.75 0 0 1 1.5 0v2ZM18.25 4.5c.69 0 1.25.56 1.25 1.25v2a.75.75 0 0 0 1.5 0v-2A2.75 2.75 0 0 0 18.25 3h-2a.75.75 0 0 0 0 1.5h2Zm1.25 13.75c0 .69-.56 1.25-1.25 1.25h-2a.75.75 0 0 0 0 1.5h2A2.75 2.75 0 0 0 21 18.25v-2a.75.75 0 0 0-1.5 0v2Z"/></svg>';
const fullscreenExitIcon = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M8.5 3.75a.75.75 0 0 0-1.5 0v2.5c0 .41-.34.75-.75.75h-2.5a.75.75 0 0 0 0 1.5h2.5c1.24 0 2.25-1 2.25-2.25v-2.5Zm0 16.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 0-.75-.75h-2.5a.75.75 0 0 1 0-1.5h2.5c1.24 0 2.25 1 2.25 2.25v2.5ZM16.25 3a.75.75 0 0 0-.75.75v2.5c0 1.24 1 2.25 2.25 2.25h2.5a.75.75 0 0 0 0-1.5h-2.5a.75.75 0 0 1-.75-.75v-2.5a.75.75 0 0 0-.75-.75Zm-.75 17.25a.75.75 0 0 0 1.5 0v-2.5c0-.41.34-.75.75-.75h2.5a.75.75 0 0 0 0-1.5h-2.5c-1.24 0-2.25 1-2.25 2.25v2.5Z"/></svg>';
let photosFullscreen = null;
let photosFullscreenChanging = false;
const fullscreenShade = $('fullscreenShade');
function applyPhotosFullscreen(active) {
  photosFullscreen = Boolean(active);
  shell.classList.toggle('app-fullscreen', photosFullscreen);
  document.documentElement.classList.toggle('app-fullscreen', photosFullscreen);
  photosFullscreenButton.setAttribute('aria-pressed', String(photosFullscreen));
  photosFullscreenButton.setAttribute('aria-label', photosFullscreen ? 'Exit fullscreen' : 'Fullscreen');
  photosFullscreenButton.title = photosFullscreen ? 'Exit fullscreen' : 'Fullscreen';
  photosFullscreenButton.innerHTML = photosFullscreen ? fullscreenExitIcon : fullscreenEnterIcon;
}
// Mirrors the cinema player: fade the screen out, resize while it is covered,
// then fade back in, so the window jump itself is never visible.
function fadePhotosFullscreenShade(visible) {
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
async function togglePhotosFullscreen(next = !photosFullscreen) {
  const target = Boolean(next);
  if (photosFullscreenChanging || target === photosFullscreen) return;
  photosFullscreenChanging = true;
  try {
    await fadePhotosFullscreenShade(true);
    applyPhotosFullscreen(await playerApi.setWindowFullscreen(target));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  } catch {
    showToast('Could not change the window size. Try again.');
  } finally {
    await fadePhotosFullscreenShade(false);
    photosFullscreenChanging = false;
  }
}
photosFullscreenButton.addEventListener('click', () => void togglePhotosFullscreen());
playerApi.onWindowFullscreenChanged(applyPhotosFullscreen);
playerApi.getWindowFullscreen().then(applyPhotosFullscreen).catch(() => {});
$('photoFolderButton').addEventListener('click', addFolders);
$('photosEmptyAdd').addEventListener('click', addFolders);
$('refreshPhotoLibrary').addEventListener('click', () => {
  refreshLibrary({ keepScroll: true });
  showToast('Rescanning your photo folders');
});
$('photoDefaultApps').addEventListener('click', async () => {
  const opened = await playerApi.openDefaultApps('image');
  if (!opened) showToast('Default apps are available in the installed app');
});
photoSlideshowTop.addEventListener('click', openSlideshow);
photosSelectButton.addEventListener('click', () => setSelectMode(!state.selectMode));
photosDeleteButton.addEventListener('click', () => void deleteSelectedPhotos());
photosCopyButton.addEventListener('click', () => void copySelectedPhotos());
photosShareButton.addEventListener('click', () => void shareSelectedPhotos());
photosAddButton.addEventListener('click', event => {
  event.stopPropagation();
  const open = photosAddMenu.classList.contains('hidden');
  photosAddMenu.classList.toggle('hidden', !open);
  photosAddButton.setAttribute('aria-expanded', String(open));
});
photosAddMenu.addEventListener('click', event => {
  const action = event.target.closest('[data-select-action]');
  if (!action) return;
  if (action.dataset.selectAction === 'favorite') addSelectedToFavorites();
  else void transferSelected('move');
});
if (playerApi.onPhotoTransferProgress) {
  playerApi.onPhotoTransferProgress(progress => {
    if (!photosTransferModal.classList.contains('hidden')) updateTransferProgress(progress);
  });
}

window.addEventListener('storage', event => {
  if (!event.key || event.key === FAVORITES_KEY) refreshFavorites();
});
window.addEventListener('focus', refreshFavorites);

document.addEventListener('click', event => {
  if (!photosAddMenu.classList.contains('hidden')
    && !photosAddMenu.contains(event.target)
    && !photosAddButton.contains(event.target)) {
    hideAddMenu();
  }
  if (photosSettingsPanel.classList.contains('hidden')) return;
  if (photosSettingsPanel.contains(event.target) || $('photosSettingsButton').contains(event.target)) return;
  toggleSettings(false);
});

document.addEventListener('keydown', event => {
  if (appConfirmDialog.open) return;
  if (isPhotoDialogOpen() || state.busy) return;
  if (event.key === 'F11') {
    event.preventDefault();
    void togglePhotosFullscreen();
    return;
  }
  const typing = event.target instanceof HTMLElement && event.target.matches('input, select, textarea');
  if ((event.key === 'v' || event.key === 'V') && (event.ctrlKey || event.metaKey) && !typing) {
    event.preventDefault();
    void pasteClipboardPhotos();
    return;
  }
  if (state.selectMode && !typing) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!photosAddMenu.classList.contains('hidden')) hideAddMenu();
      else setSelectMode(false);
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.selected.size) {
      event.preventDefault();
      void deleteSelectedPhotos();
      return;
    }
    if ((event.key === 'a' || event.key === 'A') && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      for (const photo of state.filtered) state.selected.set(selectionKey(photo.path), photo.path);
      syncSelectionUi();
      return;
    }
  }
  if (event.key === '/' && !typing) {
    event.preventDefault();
    photoSearch.focus();
    photoSearch.select();
  } else if (event.key === 'Escape') {
    if (typing) photoSearch.blur();
    else if (!photosSettingsPanel.classList.contains('hidden')) toggleSettings(false);
    else if (photosFullscreen) void togglePhotosFullscreen(false);
  }
});

/* ---------- Boot ---------- */

async function boot() {
  loadSettings();
  initAppSelects();

  const params = new URLSearchParams(location.search);
  const startupPath = params.get('filePath');
  if (startupPath) {
    state.startupPath = startupPath;
    const root = libraryRootForFile(startupPath);
    if (root && !state.folders.some(folder => folderKey(folder) === folderKey(root))) {
      state.folders.push(root);
      saveFolders();
    }
  }

  renderFolders();
  await refreshLibrary();
  applyResponsiveState();

  if (state.startupPath) {
    openStartupPath(state.startupPath);
    state.startupPath = null;
  }

  if (playerApi.onPhotosChanged) {
    let timer;
    const refreshSoon = (delay = 400) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Do not drop the refresh while a copy/delete is running; retry.
        if (state.busy) { refreshSoon(600); return; }
        refreshLibrary({ silent: true, keepScroll: true });
      }, delay);
    };
    playerApi.onPhotosChanged(payload => {
      refreshSoon(payload?.paths?.length ? 60 : 400);
    });
  }
}

function applyResponsiveState() {
  shell.classList.toggle('has-photos', state.photos.length > 0);
}

window.addEventListener('resize', applyResponsiveState);
boot();
