const $ = id => document.getElementById(id);
const playerApi = window.player;

const shell = $('photosShell');
const photoGrid = $('photoGrid');
const photosLibrary = $('photosLibrary');
const photosEmpty = $('photosEmpty');
const photosSettingsPanel = $('photosSettingsPanel');
const photoSearch = $('photoSearch');
const photoSort = $('photoSort');
const photoSummary = $('photoSummary');
const photoFolderChips = $('photoFolderChips');
const photoFolderList = $('photoFolderList');
const photoResume = $('photoResume');
const photoSlideshowTop = $('photosSlideshowTop');

const FOLDER_KEY = 'photoFolders';
const SORT_KEY = 'photosSort';
const LAST_PATH_KEY = 'photosLastPath';
const SLIDE_SECONDS_KEY = 'photosSlideshowSeconds';
const DIRECT_THUMBNAIL_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg']);
const BADGE_EXTENSIONS = new Set(['.heic', '.heif', '.hif', '.dng', '.raw', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.raf', '.pef', '.srw', '.tif', '.tiff']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

const state = {
  folders: [],
  photos: [],
  filtered: [],
  folderFilter: 'all',
  query: '',
  sort: 'newest',
  scanning: false,
  rescanQueued: false,
  renderQueue: [],
  rendered: 0,
  startupPath: null,
  lastPath: null,
  slideSeconds: 5
};

const thumbCache = new Map();
const thumbJobs = [];
const thumbTargets = new WeakMap();
let activeThumbJobs = 0;
const thumbConcurrency = 4;
let toastTimer;
let searchTimer;

/* ---------- Small helpers ---------- */

const stripTrailing = value => String(value || '').replace(/[\\/]+$/, '') || String(value || '');
const baseName = value => stripTrailing(value).split(/[\\/]/).pop() || stripTrailing(value);
const folderKey = value => stripTrailing(value).toLocaleLowerCase();
const extensionOf = value => {
  const name = baseName(value);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLocaleLowerCase() : '';
};
const isDirectThumbnail = photo => DIRECT_THUMBNAIL_EXTENSIONS.has(photo.extension || extensionOf(photo.path));
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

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

function photoDate(photo) {
  const value = photo.modifiedAt;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateLabel(photo) {
  const date = photoDate(photo);
  return date ? formatDate(date) : '';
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
}

function saveFolders() {
  localStorage.setItem(FOLDER_KEY, JSON.stringify(state.folders));
}

function rememberPath(path) {
  state.lastPath = path;
  try { localStorage.setItem(LAST_PATH_KEY, path); } catch {}
  updateResumeButton();
}

function updateResumeButton() {
  const resumePhoto = state.lastPath ? state.photos.find(photo => photo.path === state.lastPath) : null;
  if (!resumePhoto) {
    photoResume.classList.add('hidden');
    return;
  }
  photoResume.textContent = `Continue · ${resumePhoto.title || resumePhoto.filename}`;
  photoResume.classList.remove('hidden');
  photoResume.title = `Continue with ${resumePhoto.filename}`;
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
  const scrollTop = photosLibrary.scrollTop;
  if (!silent) photoSummary.textContent = 'Scanning photos…';
  try {
    state.photos = state.folders.length ? await scanFolders(state.folders) : [];
    playerApi.watchPhotoFolders(state.folders);
    state.filtered = computeFiltered();
    renderFolders();
    renderGrid();
    updateSummary();
    updateResumeButton();
    if (keepScroll) requestAnimationFrame(() => { photosLibrary.scrollTop = scrollTop; });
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
  state.filtered = computeFiltered();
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

function photoHaystacks(photo) {
  const date = photoDate(photo);
  return {
    name: `${photo.title || ''} ${photo.filename || ''}`.toLocaleLowerCase(),
    folder: `${photo.library || ''} ${photo.folder || ''}`.toLocaleLowerCase(),
    format: `${photo.format || ''} ${photo.extension || ''}`.toLocaleLowerCase(),
    date: `${date ? formatDate(date) : ''} ${date ? date.getFullYear() : ''}`.toLocaleLowerCase()
  };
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
  const leftTime = photoDate(left)?.getTime() ?? 0;
  const rightTime = photoDate(right)?.getTime() ?? 0;
  return state.sort === 'oldest' ? leftTime - rightTime : rightTime - leftTime;
}

function computeFiltered() {
  let list = state.photos;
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
  state.query = photoSearch.value;
  state.filtered = computeFiltered();
  renderGrid();
  updateSummary();
}

/* ---------- Thumbnails ---------- */

function startThumbJobs() {
  while (activeThumbJobs < thumbConcurrency && thumbJobs.length) {
    const job = thumbJobs.shift();
    if (!job.card.isConnected) continue;
    activeThumbJobs++;
    loadThumbnail(job.card, job.photo).finally(() => {
      activeThumbJobs--;
      startThumbJobs();
    });
  }
}

async function loadThumbnail(card, photo) {
  if (thumbCache.has(photo.path)) {
    applyThumbnail(card, thumbCache.get(photo.path));
    return;
  }
  let url = '';
  if (isDirectThumbnail(photo)) {
    url = playerApi.photoFileUrl(photo.path);
  } else {
    const rendition = await playerApi.getPhotoRendition(photo.path, 480);
    url = rendition?.url || '';
  }
  if (!url) {
    card.classList.add('thumb-error');
    return;
  }
  thumbCache.set(photo.path, url);
  while (thumbCache.size > 1600) thumbCache.delete(thumbCache.keys().next().value);
  if (card.isConnected) applyThumbnail(card, url);
}

function applyThumbnail(card, url) {
  const image = card.querySelector('img');
  if (!image) return;
  image.onload = () => card.classList.add('thumb-loaded');
  image.onerror = () => card.classList.add('thumb-error');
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
}, { root: photosLibrary, rootMargin: '320px 0px' });

/* ---------- Library rendering ---------- */

function createPhotoCard(photo, index) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'photo-card';
  card.dataset.path = photo.path;
  card.dataset.index = String(index);
  if (state.lastPath === photo.path) card.classList.add('last-viewed');

  const image = document.createElement('img');
  image.alt = photo.title || photo.filename;
  image.decoding = 'async';
  image.loading = 'lazy';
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

  card.addEventListener('click', () => openViewerAt(Number(card.dataset.index), false));
  thumbTargets.set(card, { card, photo });
  thumbObserver.observe(card);
  return card;
}

function renderGrid() {
  state.filtered = computeFiltered();
  state.renderQueue = state.filtered;
  state.rendered = 0;
  photoGrid.replaceChildren();
  photosEmpty.classList.toggle('hidden', state.photos.length > 0);
  photosLibrary.classList.toggle('empty-library', state.photos.length === 0);
  renderNextChunk();
}

function renderNextChunk() {
  if (state.rendered >= state.renderQueue.length) return;
  const end = Math.min(state.rendered + 260, state.renderQueue.length);
  const fragment = document.createDocumentFragment();
  for (let index = state.rendered; index < end; index++) {
    fragment.append(createPhotoCard(state.renderQueue[index], index));
  }
  photoGrid.append(fragment);
  state.rendered = end;
}

photosLibrary.addEventListener('scroll', () => {
  if (photosLibrary.scrollTop + photosLibrary.clientHeight >= photosLibrary.scrollHeight - 900) renderNextChunk();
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
  allChip.className = `photo-chip${state.folderFilter === 'all' ? ' active' : ''}`;
  allChip.setAttribute('role', 'tab');
  allChip.setAttribute('aria-selected', String(state.folderFilter === 'all'));
  allChip.innerHTML = `<span>All photos</span><em>${state.photos.length}</em>`;
  allChip.addEventListener('click', () => selectFolderFilter('all'));
  photoFolderChips.append(allChip);

  for (const [folder, count] of [...counts.entries()].sort((left, right) => collator.compare(left[0], right[0]))) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `photo-chip${state.folderFilter === folder ? ' active' : ''}`;
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', String(state.folderFilter === folder));
    chip.title = folder;
    chip.innerHTML = `<span>${escapeHtml(folderLabel(folder))}</span><em>${count}</em>`;
    chip.addEventListener('click', () => selectFolderFilter(folder));
    photoFolderChips.append(chip);
  }

  photoFolderList.replaceChildren();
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
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>';
    remove.addEventListener('click', () => removeFolder(folder));
    row.append(name, remove);
    photoFolderList.append(row);
  }
}

function selectFolderFilter(folder) {
  state.folderFilter = folder;
  renderFolders();
  renderGrid();
  updateSummary();
}

function updateSummary() {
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
  if (state.folderFilter !== 'all' || state.query.trim()) {
    photoSummary.textContent = `${state.filtered.length.toLocaleString()} of ${total} photos`;
  } else {
    photoSummary.textContent = `${total} ${state.photos.length === 1 ? 'photo' : 'photos'} · ${folderCount} ${folderCount === 1 ? 'folder' : 'folders'}`;
  }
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

photoResume.addEventListener('click', () => {
  if (!state.lastPath) return;
  state.query = '';
  photoSearch.value = '';
  state.folderFilter = 'all';
  state.filtered = computeFiltered();
  renderFolders();
  renderGrid();
  const index = state.filtered.findIndex(photo => photo.path === state.lastPath);
  if (index >= 0) openViewerAt(index, false);
});

document.addEventListener('click', event => {
  if (photosSettingsPanel.classList.contains('hidden')) return;
  if (photosSettingsPanel.contains(event.target) || $('photosSettingsButton').contains(event.target)) return;
  toggleSettings(false);
});

document.addEventListener('keydown', event => {
  const typing = event.target instanceof HTMLElement && event.target.matches('input, select, textarea');
  if (event.key === '/' && !typing) {
    event.preventDefault();
    photoSearch.focus();
    photoSearch.select();
  } else if (event.key === 'Escape') {
    if (typing) photoSearch.blur();
    else if (!photosSettingsPanel.classList.contains('hidden')) toggleSettings(false);
  }
});

/* ---------- Boot ---------- */

async function boot() {
  loadSettings();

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
    playerApi.onPhotosChanged(() => {
      clearTimeout(timer);
      timer = setTimeout(() => refreshLibrary({ silent: true, keepScroll: true }), 400);
    });
  }
}

function applyResponsiveState() {
  shell.classList.toggle('has-photos', state.photos.length > 0);
}

window.addEventListener('resize', applyResponsiveState);
boot();
