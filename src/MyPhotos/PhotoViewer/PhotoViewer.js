import { createPhotoEditor } from './photoedit.js';
import { initAppSelects } from '../../utilities/Select.js';

const $ = id => document.getElementById(id);
const playerApi = window.player;

const player = $('photoPlayer');
const stage = $('viewerStage');
const imageWrap = $('viewerImageWrap');
const image = $('viewerImage');
const loading = $('viewerLoading');
const errorBox = $('viewerError');
const title = $('viewerTitle');
const subtitle = $('viewerSubtitle');
const infoButton = $('infoButton');
const editButton = $('editButton');
const rotateButton = $('rotateButton');
const infoPanel = $('viewerInfo');
const infoBody = $('infoBody');
const infoName = $('infoName');
const editPanel = $('viewerEdit');
const editView = $('editView');
const editCanvas = $('editCanvas');
const editPreparing = $('editPreparing');
const cropLayer = $('cropLayer');
const cropBox = $('cropBox');
const editTabs = $('editTabs');
const editFormat = $('editFormat');
const editSave = $('editSave');
const editHint = $('editHint');
const fullscreenButton = $('fullscreenButton');
const favoriteButton = $('favoriteButton');
const deleteButton = $('deleteButton');
const copyButton = $('copyButton');
const shareButton = $('shareButton');

const DIRECT_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg']);
const FAVORITES_KEY = 'photoFavorites';
const DISPLAY_MAX = 2048;
const PRELOAD_LIMIT = 3;
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const state = {
  paths: [],
  index: 0,
  current: null,
  displayedPath: '',
  loadToken: 0,
  slideshow: false,
  interval: 5000,
  slideTimer: null,
  infoOpen: false,
  infoToken: 0,
  metadata: null,
  metadataPath: '',
  zoom: 1,
  rotation: 0,
  panX: 0,
  panY: 0,
  panDrag: null,
  fullscreen: false,
  toastTimer: 0,
  infoText: ''
};

let editor = null;
let prefetchTimer = 0;
let loadingTimer = 0;
const preloadedImages = new Map();
const rotations = new Map();
// Editing over the original keeps the same path, so the viewer needs a fresh
// URL (and a fresh image cache entry) to show the rewritten pixels.
const fileVersions = new Map();
const isEditing = () => Boolean(editor && editor.isOpen());

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const stripTrailing = value => String(value || '').replace(/[\\/]+$/, '') || String(value || '');
const baseName = value => stripTrailing(String(value || '')).split(/[\\/]/).pop() || String(value || '');
const folderName = value => baseName(stripTrailing(String(value || '')).split(/[\\/]/).slice(0, -1).join('\\')) || stripTrailing(value);
const extensionOf = value => {
  const name = baseName(value);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};
const nameWithoutExtension = value => {
  const name = baseName(value);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
};
const appConfirmDialog = $('appConfirmDialog');
function confirmAction({ title = 'Are you sure?', message = '', confirmLabel = 'Delete' } = {}) {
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

function formatDate(value, withTime = false) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return (withTime ? dateTimeFormatter : dateFormatter).format(date);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatNumber(value, digits = 0) {
  if (!Number.isFinite(value)) return '';
  return digits > 0 ? value.toFixed(digits).replace(/\.0+$/, '') : String(Math.round(value));
}

function showToast(message) {
  const toast = $('viewerToast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
}

function hideToast() {
  clearTimeout(state.toastTimer);
  $('viewerToast').classList.remove('visible');
}

function formatLabel(path) {
  const ext = extensionOf(path).replace('.', '').toUpperCase();
  if (!ext) return 'Photo';
  if (['JPG', 'JPEG', 'JPE', 'JFIF'].includes(ext)) return 'JPEG';
  if (ext === 'HEIC' || ext === 'HEICS') return 'HEIC';
  if (ext === 'HEIF' || ext === 'HEIFS' || ext === 'HIF') return 'HEIF';
  if (ext === 'TIF' || ext === 'TIFF') return 'TIFF';
  return ext;
}

function displayUrl(path) {
  if (DIRECT_EXTENSIONS.has(extensionOf(path))) {
    const url = playerApi.photoFileUrl(path);
    const version = fileVersions.get(path);
    return Promise.resolve(version ? `${url}?v=${version}` : url);
  }
  return playerApi.getPhotoRendition(path, DISPLAY_MAX).then(result => result?.url || '');
}

function rememberPreloaded(url, probe) {
  preloadedImages.delete(url);
  preloadedImages.set(url, probe);
  while (preloadedImages.size > PRELOAD_LIMIT) {
    preloadedImages.delete(preloadedImages.keys().next().value);
  }
}

// Decode into a detached image first so the visible <img> swaps in a fully
// decoded bitmap. This avoids the blank flash between photos.
function preloadImage(url) {
  // A neighbour may already be decoded by prefetchPhoto(); reuse that bitmap
  // instead of decoding the same file a second time.
  const existing = preloadedImages.get(url);
  if (existing && existing.complete && existing.naturalWidth) {
    preloadedImages.delete(url);
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      if (typeof probe.decode === 'function') {
        probe.decode().then(() => resolve(true)).catch(() => resolve(true));
      } else {
        resolve(true);
      }
    };
    probe.onerror = () => resolve(false);
    probe.src = url;
  });
}

function prefetchPhoto(index) {
  if (index < 0 || index >= state.paths.length) return;
  const path = state.paths[index];
  const token = state.loadToken;
  void displayUrl(path).then(url => {
    if (!url || token !== state.loadToken || preloadedImages.has(url)) return;
    const probe = new Image();
    probe.decoding = 'async';
    probe.onerror = () => preloadedImages.delete(url);
    probe.src = url;
    rememberPreloaded(url, probe);
  }).catch(() => {});
}

function schedulePrefetch() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    if (!state.paths.length || isEditing()) return;
    prefetchPhoto(state.index + 1);
    prefetchPhoto(state.index - 1);
  }, 320);
}

function showLoadingSoon() {
  clearTimeout(loadingTimer);
  loadingTimer = setTimeout(() => {
    loadingTimer = 0;
    loading.classList.remove('hidden');
  }, 180);
}

function hideLoading() {
  clearTimeout(loadingTimer);
  loadingTimer = 0;
  loading.classList.add('hidden');
  image.classList.remove('loading');
}

function loadImage(url, target = new Image()) {
  return new Promise(resolve => {
    target.onload = () => resolve(true);
    target.onerror = () => resolve(false);
    target.src = url;
  });
}

/* ------------------------------------------------------------------ */
/* Opening the viewer                                                  */
/* ------------------------------------------------------------------ */

function openPayload(payload) {
  if (!payload || !Array.isArray(payload.paths) || !payload.paths.length) return;
  if (payload.interval >= 1000) state.interval = payload.interval;
  state.paths = payload.paths;
  const start = clamp(Math.round(payload.index) || 0, 0, payload.paths.length - 1);
  if (!payload.slideshow) setSlideshow(false);
  void showPhoto(start);
  if (payload.slideshow) setSlideshow(true);
}

async function showPhoto(index) {
  if (!state.paths.length) return;
  syncNavAvailability();
  if (isEditing()) editor.close();
  const total = state.paths.length;
  state.index = ((index % total) + total) % total;
  state.current = state.paths[state.index];
  state.displayedPath = '';
  updateFavoriteUi();
  state.loadToken++;
  const token = state.loadToken;
  state.metadata = null;
  state.metadataPath = '';
  state.infoText = '';
  resetZoom();

  const path = state.current;
  title.textContent = nameWithoutExtension(path);
  subtitle.textContent = `${formatLabel(path)} · ${folderName(path)}`;
  errorBox.classList.add('hidden');
  showLoadingSoon();

  let url = '';
  try { url = await displayUrl(path); } catch {}
  if (token !== state.loadToken) return;
  if (!url) { hideLoading(); showImageError(); return; }

  const ok = await preloadImage(url);
  if (token !== state.loadToken) return;
  if (!ok) { hideLoading(); showImageError(); return; }

  image.src = url;
  state.rotation = rotations.get(path) || 0;
  applyRotation();
  try { await image.decode(); } catch {}
  if (token !== state.loadToken) return;

  hideLoading();
  state.displayedPath = path;
  image.alt = nameWithoutExtension(path);
  void playerApi.getPhotoBasic(path).then(basic => {
    if (token !== state.loadToken || !basic) return;
    subtitle.textContent = [formatLabel(path), formatDate(basic.modifiedAt), folderName(path)].filter(Boolean).join(' · ');
  }).catch(() => {});

  if (state.infoOpen) void showInfoFor(path);
  schedulePrefetch();
}

function showImageError() {
  hideLoading();
  state.displayedPath = '';
  image.classList.add('loading');
  image.removeAttribute('src');
  errorBox.classList.remove('hidden');
  subtitle.textContent = 'Unsupported or damaged file';
}

async function loadMetadata(path) {
  if (state.metadata && state.metadataPath === path) return state.metadata;
  try {
    state.metadata = await playerApi.getPhotoMetadata(path);
    state.metadataPath = path;
    return state.metadata;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function syncNavAvailability() {
  const multiple = state.paths.length > 1;
  const prev = $('prevButton');
  const next = $('nextButton');
  if (prev) prev.disabled = !multiple;
  if (next) next.disabled = !multiple;
}

function go(delta) {
  if (state.paths.length < 2) return;
  if (isEditing()) editor.close();
  void showPhoto(state.index + delta);
  if (state.slideshow) restartSlideshow();
}

function setSlideshow(active, announce = false) {
  state.slideshow = Boolean(active);
  clearInterval(state.slideTimer);
  state.slideTimer = 0;
  if (state.slideshow) {
    state.slideTimer = setInterval(() => {
      if (isEditing()) return;
      if (state.paths.length < 2) return;
      void showPhoto(state.index + 1);
    }, state.interval);
  }
  if (announce) showToast(state.slideshow ? 'Slideshow started' : 'Slideshow paused');
}

function restartSlideshow() {
  if (state.slideshow) setSlideshow(true);
}

/* ------------------------------------------------------------------ */
/* Zoom + pan                                                          */
/* ------------------------------------------------------------------ */

function applyTransform() {
  imageWrap.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoom})`;
  $('viewerZoomLabel').textContent = `${Math.round(state.zoom * 100)}%`;
  stage.classList.toggle('zoomed', state.zoom > 1.001);
}

function imageFitSize() {
  if (!image.naturalWidth || !image.naturalHeight) return { width: 0, height: 0 };
  const width = image.offsetWidth;
  const height = image.offsetHeight;
  if (state.rotation === 90 || state.rotation === 270) return { width: height, height: width };
  return { width, height };
}

function clampPan() {
  const fit = imageFitSize();
  const maxX = Math.max(0, (fit.width * state.zoom - imageWrap.clientWidth) / 2);
  const maxY = Math.max(0, (fit.height * state.zoom - imageWrap.clientHeight) / 2);
  state.panX = clamp(state.panX, -maxX, maxX);
  state.panY = clamp(state.panY, -maxY, maxY);
}

// Keep the image point under the cursor fixed while the zoom changes, the way
// Windows Photos does. `anchor` is a client-space point (the wheel cursor).
function setZoom(value, keepPan = false, anchor = null) {
  const previous = state.zoom;
  let zoom = clamp(Number(value) || 1, 1, 8);
  if (zoom <= 1.001) zoom = 1;
  if (anchor && zoom !== previous && zoom !== 1) {
    // The image centre in screen space is the transform origin offset by pan.
    const rect = image.getBoundingClientRect();
    if (rect.width && rect.height) {
      const ratio = zoom / previous;
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      state.panX += (1 - ratio) * (anchor.x - centerX);
      state.panY += (1 - ratio) * (anchor.y - centerY);
    }
  }
  state.zoom = zoom;
  if (!keepPan || state.zoom === 1) { state.panX = 0; state.panY = 0; }
  clampPan();
  applyTransform();
}

function resetZoom() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  applyTransform();
}

/* ------------------------------------------------------------------ */
/* Rotation (view only, the editor saves it permanently)              */
/* ------------------------------------------------------------------ */

function limitFrom(styleValue, fallback) {
  const parsed = Number.parseFloat(styleValue);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// A 90°/270° turn swaps the visual width and height, so the fit limits the
// stylesheet gives the <img> have to be swapped as well. Reading them back
// from the computed style keeps the responsive margins intact.
function applyRotation() {
  const angle = ((state.rotation % 360) + 360) % 360;
  state.rotation = angle;
  image.style.transform = angle ? `rotate(${angle}deg)` : '';
  image.style.maxWidth = '';
  image.style.maxHeight = '';
  if (angle === 90 || angle === 270) {
    const computed = getComputedStyle(image);
    const narrow = window.matchMedia('(max-width: 640px)').matches;
    const widthLimit = limitFrom(computed.maxWidth, imageWrap.clientWidth - (narrow ? 28 : 92));
    const heightLimit = limitFrom(computed.maxHeight, imageWrap.clientHeight - 36);
    image.style.maxWidth = `${Math.max(1, heightLimit)}px`;
    image.style.maxHeight = `${Math.max(1, widthLimit)}px`;
  }
  if (rotateButton) {
    const rotated = angle !== 0;
    rotateButton.classList.toggle('active', rotated);
    rotateButton.setAttribute('aria-pressed', String(rotated));
  }
}

function rotatePhoto(direction = 'right') {
  if (!state.current || isEditing()) return;
  state.rotation = ((state.rotation + (direction === 'left' ? -90 : 90)) % 360 + 360) % 360;
  rotations.set(state.current, state.rotation);
  setZoom(1);
  applyRotation();
}

/* ------------------------------------------------------------------ */
/* Information panel                                                   */
/* ------------------------------------------------------------------ */

const EXIF_LABELS = {
  Make: 'Camera make', Model: 'Camera model', LensModel: 'Lens', LensMake: 'Lens make',
  Software: 'Software', Artist: 'Artist', Copyright: 'Copyright', ImageDescription: 'Description',
  DateTimeOriginal: 'Date taken', CreateDate: 'Created', ModifyDate: 'Modified', MediaCreateDate: 'Created',
  ExposureTime: 'Shutter speed', FNumber: 'Aperture', ISO: 'ISO', ISOSpeedRatings: 'ISO',
  FocalLength: 'Focal length', FocalLengthIn35mmFormat: 'Focal length (35 mm)', ExposureProgram: 'Exposure program',
  ExposureMode: 'Exposure mode', ExposureBiasValue: 'Exposure bias', WhiteBalance: 'White balance',
  Flash: 'Flash', MeteringMode: 'Metering mode', ColorSpace: 'Color space', Orientation: 'Orientation',
  ImageWidth: 'Width', ImageHeight: 'Height', ExifImageWidth: 'Width', ExifImageHeight: 'Height',
  GPSLatitude: 'Latitude', GPSLongitude: 'Longitude', GPSAltitude: 'Altitude',
  PixelXDimension: 'Width', PixelYDimension: 'Height', Compression: 'Compression',
  ResolutionUnit: 'Resolution unit', XResolution: 'Horizontal resolution', YResolution: 'Vertical resolution'
};

function humanizeKey(key) {
  const leaf = String(key).split('.').pop();
  if (EXIF_LABELS[leaf]) return EXIF_LABELS[leaf];
  const words = String(leaf)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.]+/g, ' ')
    .trim();
  return words.replace(/\b\w/g, character => character.toUpperCase());
}

function orientationLabel(value) {
  const labels = {
    1: 'Normal', 2: 'Mirrored horizontal', 3: 'Rotated 180°', 4: 'Mirrored vertical',
    5: 'Mirrored horizontal, rotated 270°', 6: 'Rotated 90° clockwise',
    7: 'Mirrored horizontal, rotated 90°', 8: 'Rotated 270° clockwise'
  };
  return labels[value] || `Orientation ${value}`;
}

function formatExifValue(key, value) {
  const leaf = String(key).split('.').pop();
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    if (/ExposureTime|ShutterSpeedValue/.test(leaf) && value > 0) {
      if (value >= 1) return `${formatNumber(value, 2)} s`;
      return `1/${Math.round(1 / value)} s`;
    }
    if (leaf === 'FNumber' || leaf === 'ApertureValue') return `ƒ/${formatNumber(value, 2)}`;
    if (/FocalLength/.test(leaf)) return `${formatNumber(value, 2)} mm`;
    if (/ISO/.test(leaf)) return formatNumber(value);
    if (/GPSLatitude|GPSLongitude/.test(leaf)) return `${formatNumber(value, 6)}°`;
    if (/GPSAltitude/.test(leaf)) return `${formatNumber(value, 2)} m`;
    if (leaf === 'Orientation') return orientationLabel(value);
    if (/ExposureBias/.test(leaf)) return `${value > 0 ? '+' : ''}${formatNumber(value, 2)} EV`;
    if (/FNumber|Aperture|FocalLength|Exposure/.test(leaf)) return formatNumber(value, 2);
    return Number.isInteger(value) ? String(value) : formatNumber(value, 4);
  }
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return formatDate(value, true) || value;
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(item => formatExifValue(key, item)).join(', ');
  return String(value);
}

function flattenMetadata(value, prefix = '', depth = 0, rows = []) {
  if (!value || typeof value !== 'object' || depth > 3) return rows;
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined || item === '') continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(item)) {
      rows.push({ key: path, label: humanizeKey(path), value: formatExifValue(path, item) });
    } else if (typeof item === 'object') {
      flattenMetadata(item, path, depth + 1, rows);
    } else {
      rows.push({ key: path, label: humanizeKey(path), value: formatExifValue(path, item) });
    }
  }
  return rows;
}

function makeSection(heading, rows) {
  const section = document.createElement('section');
  section.className = 'info-section';
  const titleElement = document.createElement('h4');
  titleElement.textContent = heading;
  section.append(titleElement);
  for (const row of rows) {
    if (row.value === '' || row.value === null || row.value === undefined) continue;
    const item = document.createElement('div');
    item.className = 'info-row';
    const term = document.createElement('dt');
    term.textContent = row.label;
    const definition = document.createElement('dd');
    definition.textContent = row.value;
    item.append(term, definition);
    section.append(item);
  }
  return section;
}

function buildInfoText(metadata) {
  const lines = [
    `File: ${metadata.filename}`,
    `Folder: ${metadata.folder}`,
    `Format: ${metadata.format || formatLabel(metadata.path)}`,
    `Size: ${formatBytes(metadata.size)}`,
    `Created: ${formatDate(metadata.createdAt, true)}`,
    `Modified: ${formatDate(metadata.modifiedAt, true)}`,
    `Accessed: ${formatDate(metadata.accessedAt, true)}`
  ];
  if (metadata.image?.width && metadata.image?.height) lines.push(`Dimensions: ${metadata.image.width} × ${metadata.image.height}`);
  for (const row of flattenMetadata(metadata.exif || {})) lines.push(`${row.label}: ${row.value}`);
  return lines.join('\n');
}

function renderInfo(metadata) {
  infoName.textContent = metadata.filename;
  infoBody.replaceChildren();
  if (!metadata) {
    infoBody.innerHTML = '<p class="info-empty">Information is unavailable for this file.</p>';
    return;
  }
  state.infoText = buildInfoText(metadata);

  const imageInfo = metadata.image || {};
  const fileRows = [
    { label: 'File name', value: metadata.filename },
    { label: 'Full path', value: metadata.path },
    { label: 'Folder', value: metadata.folder },
    { label: 'Format', value: metadata.format || formatLabel(metadata.path) },
    { label: 'File size', value: formatBytes(metadata.size) },
    { label: 'Created', value: formatDate(metadata.createdAt, true) },
    { label: 'Modified', value: formatDate(metadata.modifiedAt, true) },
    { label: 'Accessed', value: formatDate(metadata.accessedAt, true) }
  ];

  const imageRows = [];
  if (imageInfo.width && imageInfo.height) {
    imageRows.push({ label: 'Dimensions', value: `${imageInfo.width} × ${imageInfo.height} px` });
    imageRows.push({ label: 'Megapixels', value: `${formatNumber((imageInfo.width * imageInfo.height) / 1000000, 1)} MP` });
    imageRows.push({ label: 'Aspect ratio', value: simplifyRatio(imageInfo.width, imageInfo.height) });
  }
  if (imageInfo.format) imageRows.push({ label: 'Decoded format', value: String(imageInfo.format).toUpperCase() });
  if (imageInfo.space) imageRows.push({ label: 'Colour space', value: imageInfo.space });
  if (imageInfo.channels) imageRows.push({ label: 'Channels', value: String(imageInfo.channels) });
  imageRows.push({ label: 'Transparency', value: imageInfo.hasAlpha ? 'Yes' : 'No' });
  if (imageInfo.density) imageRows.push({ label: 'Density', value: `${imageInfo.density} DPI` });
  if (imageInfo.orientation) imageRows.push({ label: 'Orientation', value: orientationLabel(imageInfo.orientation) });
  if (imageInfo.pages && imageInfo.pages > 1) imageRows.push({ label: 'Frames', value: String(imageInfo.pages) });

  infoBody.append(makeSection('File', fileRows));
  infoBody.append(makeSection('Image', imageRows));

  const exifRows = flattenMetadata(metadata.exif || {});
  if (exifRows.length) {
    infoBody.append(makeSection('Camera & EXIF', exifRows));
  } else {
    const empty = document.createElement('p');
    empty.className = 'info-empty';
    empty.textContent = 'No camera EXIF metadata is stored in this file.';
    infoBody.append(empty);
  }
}

function simplifyRatio(width, height) {
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  const divisor = gcd(width, height) || 1;
  const left = width / divisor;
  const right = height / divisor;
  if (left <= 50 && right <= 50) return `${left}:${right}`;
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) < 0.02) return '16:9';
  if (Math.abs(ratio - 3 / 2) < 0.02) return '3:2';
  if (Math.abs(ratio - 4 / 3) < 0.02) return '4:3';
  if (Math.abs(ratio - 1) < 0.01) return '1:1';
  return `${formatNumber(ratio, 2)}:1`;
}

async function toggleInfo(force) {
  const open = typeof force === 'boolean' ? force : !state.infoOpen;
  if (open && isEditing()) editor.close();
  state.infoOpen = open;
  infoButton.classList.toggle('active', open);
  infoButton.setAttribute('aria-pressed', String(open));
  infoPanel.classList.toggle('hidden', !open);
  stage.classList.toggle('info-open', open);
  if (!open) return;
  if (!state.current) return;
  if (state.metadata && state.metadataPath === state.current) renderInfo(state.metadata);
  void showInfoFor(state.current);
}

async function showInfoFor(path) {
  const token = ++state.infoToken;
  infoBody.innerHTML = '<p class="info-loading">Reading image information…</p>';
  const metadata = await loadMetadata(path);
  if (token !== state.infoToken || !state.infoOpen) return;
  if (!metadata) {
    infoBody.innerHTML = '<p class="info-empty">Information is unavailable for this file.</p>';
    return;
  }
  renderInfo(metadata);
}

/* ------------------------------------------------------------------ */
/* Favourites                                                          */
/* ------------------------------------------------------------------ */

function readFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter(path => typeof path === 'string' && path) : [];
  } catch { return []; }
}

const favoriteKey = path => String(path || '').toLocaleLowerCase();

function isFavorite(path) {
  if (!path) return false;
  const key = favoriteKey(path);
  return readFavorites().some(item => favoriteKey(item) === key);
}

function updateFavoriteUi() {
  const favorite = isFavorite(state.current);
  favoriteButton.classList.toggle('active', favorite);
  favoriteButton.setAttribute('aria-pressed', String(favorite));
  favoriteButton.title = favorite ? 'Remove from favourites (H)' : 'Add to favourites (H)';
  favoriteButton.setAttribute('aria-label', favorite ? 'Remove from favourites' : 'Add to favourites');
}

function toggleFavorite() {
  if (!state.current) return;
  const favorites = readFavorites();
  const key = favoriteKey(state.current);
  const index = favorites.findIndex(item => favoriteKey(item) === key);
  if (index >= 0) {
    favorites.splice(index, 1);
    showToast('Removed from favourites');
  } else {
    favorites.push(state.current);
    showToast('Added to favourites');
  }
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); } catch {}
  updateFavoriteUi();
}

/* ------------------------------------------------------------------ */
/* Copying to another folder                                          */
/* ------------------------------------------------------------------ */

let copying = false;

async function copyCurrent() {
  if (!state.current || copying) return;
  if (isEditing()) {
    showToast('Save or discard your edit before copying');
    return;
  }
  const path = state.current;
  copying = true;
  copyButton.disabled = true;
  try {
    const destination = await playerApi.choosePhotoDestination();
    if (!destination) return;
    const scan = await playerApi.scanPhotoTransfer({ paths: [path], destination });
    if (!scan) {
      showToast('That folder cannot be used as a destination');
      return;
    }
    const ready = Array.isArray(scan.ready) ? scan.ready : [];
    const conflicts = Array.isArray(scan.conflicts) ? scan.conflicts : [];
    const blocked = Array.isArray(scan.blocked) ? scan.blocked : [];
    if (!ready.length && !conflicts.length) {
      showToast(blocked.length ? 'This photo is already in that folder' : 'Could not copy this photo');
      return;
    }
    showToast('Copying photo…');
    const result = await playerApi.transferPhotos({
      paths: [path],
      destination,
      mode: 'copy',
      onConflict: 'keep-both'
    });
    if (Array.isArray(result?.items) && result.items.length) {
      showToast(`Copied to ${baseName(destination)}`);
    } else {
      showToast('Could not copy this photo');
    }
  } catch {
    showToast('Could not copy this photo');
  } finally {
    copying = false;
    copyButton.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Sharing through the Windows share sheet                            */
/* ------------------------------------------------------------------ */

let sharing = false;

async function shareCurrent() {
  if (!state.current || sharing) return;
  if (isEditing()) {
    showToast('Save or discard your edit before sharing');
    return;
  }
  sharing = true;
  shareButton.disabled = true;
  showToast('Opening Windows share…');
  try {
    const result = await playerApi.sharePhotos([state.current]);
    if (result?.ok) hideToast();
    else if (!result?.count) showToast('This photo is no longer available');
    else if (result.copied) showToast('Share is unavailable · photo copied, press Ctrl+V in any app to paste');
    else showToast('Could not open Windows share');
  } catch {
    showToast('Could not open Windows share');
  } finally {
    sharing = false;
    shareButton.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Deleting to the Recycle Bin                                        */
/* ------------------------------------------------------------------ */

async function trashCurrent() {
  if (!state.current) return;
  if (isEditing()) {
    showToast('Finish editing before deleting this photo');
    return;
  }
  const path = state.current;
  const confirmed = await confirmAction({
    title: 'Delete photo?',
    message: `“${baseName(path)}” will be moved to the Recycle Bin. You can restore it from there.`,
    confirmLabel: 'Delete'
  });
  if (!confirmed) return;
  const result = await playerApi.trashPhotos([path]);
  if (!Array.isArray(result?.trashed) || !result.trashed.length) {
    showToast('Could not move this photo to the Recycle Bin');
    return;
  }
  const favorites = readFavorites().filter(item => favoriteKey(item) !== favoriteKey(path));
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); } catch {}
  const index = state.paths.indexOf(path);
  if (index >= 0) state.paths.splice(index, 1);
  showToast('Moved to the Recycle Bin');
  if (!state.paths.length) {
    playerApi.close();
    return;
  }
  if (state.current === path) await showPhoto(Math.max(0, Math.min(index, state.paths.length - 1)));
  else syncNavAvailability();
}

/* ------------------------------------------------------------------ */
/* Fullscreen + window controls                                        */
/* ------------------------------------------------------------------ */

function updateFullscreenUi(active) {
  state.fullscreen = Boolean(active);
  document.documentElement.classList.toggle('fullscreen-mode', state.fullscreen);
  fullscreenButton.title = state.fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)';
  fullscreenButton.setAttribute('aria-label', state.fullscreen ? 'Exit fullscreen' : 'Fullscreen');
  fullscreenButton.innerHTML = state.fullscreen
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M8.5 3.75a.75.75 0 0 0-1.5 0v2.5c0 .41-.34.75-.75.75h-2.5a.75.75 0 0 0 0 1.5h2.5c1.24 0 2.25-1 2.25-2.25v-2.5Zm0 16.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 0-.75-.75h-2.5a.75.75 0 0 1 0-1.5h2.5c1.24 0 2.25 1 2.25 2.25v2.5ZM16.25 3a.75.75 0 0 0-.75.75v2.5c0 1.24 1 2.25 2.25 2.25h2.5a.75.75 0 0 0 0-1.5h-2.5a.75.75 0 0 1-.75-.75v-2.5a.75.75 0 0 0-.75-.75Zm-.75 17.25a.75.75 0 0 0 1.5 0v-2.5c0-.41.34-.75.75-.75h2.5a.75.75 0 0 0 0-1.5h-2.5c-1.24 0-2.25 1-2.25 2.25v2.5Z"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M4.5 5.75c0-.69.56-1.25 1.25-1.25h2a.75.75 0 0 0 0-1.5h-2A2.75 2.75 0 0 0 3 5.75v2a.75.75 0 0 0 1.5 0v-2Zm0 12.5c0 .69.56 1.25 1.25 1.25h2a.75.75 0 0 1 0 1.5h-2A2.75 2.75 0 0 1 3 18.25v-2a.75.75 0 0 1 1.5 0v2ZM18.25 4.5c.69 0 1.25.56 1.25 1.25v2a.75.75 0 0 0 1.5 0v-2A2.75 2.75 0 0 0 18.25 3h-2a.75.75 0 0 0 0 1.5h2Zm1.25 13.75c0 .69-.56 1.25-1.25 1.25h-2a.75.75 0 0 0 0 1.5h2A2.75 2.75 0 0 0 21 18.25v-2a.75.75 0 0 0-1.5 0v2Z"/></svg>';
}

async function toggleFullscreen() {
  try {
    const active = await playerApi.setPhotoFullscreen(!state.fullscreen);
    updateFullscreenUi(Boolean(active));
  } catch {}
}

/* ------------------------------------------------------------------ */
/* Wiring                                                             */
/* ------------------------------------------------------------------ */

function wireEvents() {
  $('prevButton').addEventListener('click', () => go(-1));
  $('nextButton').addEventListener('click', () => go(1));
  $('closeButton').addEventListener('click', () => playerApi.close());
  $('minimizeButton').addEventListener('click', () => playerApi.minimize());
  fullscreenButton.addEventListener('click', toggleFullscreen);
  favoriteButton.addEventListener('click', toggleFavorite);
  deleteButton.addEventListener('click', () => void trashCurrent());
  copyButton.addEventListener('click', () => void copyCurrent());
  shareButton.addEventListener('click', () => void shareCurrent());
  infoButton.addEventListener('click', () => toggleInfo());
  editButton.addEventListener('click', () => editor?.toggle());
  rotateButton.addEventListener('click', event => rotatePhoto(event.shiftKey ? 'left' : 'right'));
  $('infoClose').addEventListener('click', () => toggleInfo(false));
  $('infoReveal').addEventListener('click', () => { if (state.current) playerApi.revealPhoto(state.current); });
  $('infoCopy').addEventListener('click', async () => {
    const text = state.infoText || infoBody.innerText;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Image information copied');
    } catch {
      showToast('Could not copy to the clipboard');
    }
  });

  $('viewerZoom').addEventListener('click', event => {
    const button = event.target.closest('[data-zoom]');
    if (!button) return;
    if (button.dataset.zoom === 'in') setZoom(state.zoom * 1.25, true);
    else if (button.dataset.zoom === 'out') setZoom(state.zoom / 1.25, true);
    else setZoom(1);
  });

  stage.addEventListener('wheel', event => {
    if (isEditing()) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.003);
    setZoom(state.zoom * factor, true, { x: event.clientX, y: event.clientY });
  }, { passive: false });

  stage.addEventListener('pointerdown', event => {
    if (isEditing() || state.zoom <= 1.001 || event.button !== 0) return;
    if (event.target.closest('button')) return;
    state.panDrag = { x: event.clientX, y: event.clientY, panX: state.panX, panY: state.panY };
    stage.classList.add('panning');
    try { stage.setPointerCapture(event.pointerId); } catch {}
  });

  stage.addEventListener('pointermove', event => {
    if (!state.panDrag) return;
    state.panX = state.panDrag.panX + (event.clientX - state.panDrag.x);
    state.panY = state.panDrag.panY + (event.clientY - state.panDrag.y);
    clampPan();
    applyTransform();
  });

  const endPan = () => {
    state.panDrag = null;
    stage.classList.remove('panning');
  };
  stage.addEventListener('pointerup', endPan);
  stage.addEventListener('pointercancel', endPan);

  stage.addEventListener('dblclick', event => {
    if (isEditing() || event.target.closest('button')) return;
    setZoom(state.zoom > 1.001 ? 1 : 2.2, true, { x: event.clientX, y: event.clientY });
  });

  document.addEventListener('keydown', event => {
    if (appConfirmDialog.open) return;
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable);
    if (typing) {
      if (event.key === 'Escape') target.blur();
      return;
    }
    if (isEditing()) {
      if (event.key === 'Escape') { event.preventDefault(); editor.close(); }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      void shareCurrent();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'c' || event.key === 'C')) {
      event.preventDefault();
      void copyCurrent();
      return;
    }
    switch (event.key) {
      case 'ArrowLeft':
      case 'PageUp': event.preventDefault(); go(-1); break;
      case 'ArrowRight':
      case 'PageDown': event.preventDefault(); go(1); break;
      case 'Home': event.preventDefault(); void showPhoto(0); break;
      case 'End': event.preventDefault(); void showPhoto(state.paths.length - 1); break;
      case ' ':
      case 'Spacebar': event.preventDefault(); setSlideshow(!state.slideshow, true); break;
      case 'i':
      case 'I': event.preventDefault(); void toggleInfo(); break;
      case 'e':
      case 'E': event.preventDefault(); editor?.toggle(); break;
      case 'r':
      case 'R': event.preventDefault(); rotatePhoto(event.shiftKey ? 'left' : 'right'); break;
      case 'f':
      case 'F': event.preventDefault(); void toggleFullscreen(); break;
      case 'h':
      case 'H': event.preventDefault(); toggleFavorite(); break;
      case 'Delete': event.preventDefault(); void trashCurrent(); break;
      case '+':
      case '=': event.preventDefault(); setZoom(state.zoom * 1.25, true); break;
      case '-':
      case '_': event.preventDefault(); setZoom(state.zoom / 1.25, true); break;
      case '0': event.preventDefault(); setZoom(1); break;
      case 'Escape':
        event.preventDefault();
        if (state.infoOpen) { void toggleInfo(false); break; }
        if (state.zoom > 1.001) { setZoom(1); break; }
        if (state.fullscreen) { void toggleFullscreen(); break; }
        playerApi.close();
        break;
      default: break;
    }
  });

  document.addEventListener('click', event => {
    if (state.infoOpen && !event.target.closest('#viewerInfo, #infoButton')) void toggleInfo(false);
  });

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (state.rotation === 90 || state.rotation === 270) applyRotation();
    }).observe(imageWrap);
  }
}

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */

async function handleSaved(savedPath, replaced = false) {
  if (!savedPath) return;
  if (replaced) {
    fileVersions.set(savedPath, Date.now());
    const index = state.paths.indexOf(savedPath);
    await showPhoto(index >= 0 ? index : state.index);
    return;
  }
  state.paths.splice(state.index + 1, 0, savedPath);
  await showPhoto(state.index + 1);
}

editor = createPhotoEditor({
  playerApi,
  viewerRoot: player,
  viewerImage: image,
  editButton,
  editPanel,
  editView,
  editCanvas,
  editPreparing,
  cropLayer,
  cropBox,
  editTabs,
  editFormat,
  editSave,
  editHint,
  getCurrentPath: () => state.current,
  isImageReady: () => Boolean(state.displayedPath) && state.displayedPath === state.current,
  getDisplayUrl: displayUrl,
  loadImage,
  closeInfo: () => { void toggleInfo(false); },
  stopSlideshow: () => setSlideshow(false),
  showToast,
  onSaved: handleSaved
});

async function boot() {
  wireEvents();
  initAppSelects();
  syncNavAvailability();
  image.decoding = 'async';
  playerApi.onPhotoOpen(openPayload);
  playerApi.onPhotoFullscreenChanged(updateFullscreenUi);
  window.addEventListener('storage', event => {
    if (!event.key || event.key === FAVORITES_KEY) updateFavoriteUi();
  });
  window.addEventListener('focus', updateFavoriteUi);
  let payload = null;
  try { payload = await playerApi.getPhotoPayload(); } catch {}
  if (payload) openPayload(payload);
  else {
    subtitle.textContent = 'No photo selected';
    loading.classList.add('hidden');
  }
}

boot();
