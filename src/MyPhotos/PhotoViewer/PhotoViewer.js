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
const infoPanel = $('viewerInfo');
const infoBody = $('infoBody');
const infoName = $('infoName');
const editPanel = $('viewerEdit');
const editView = $('editView');
const editCanvas = $('editCanvas');
const editCanvasWrap = $('editCanvasWrap');
const editPreparing = $('editPreparing');
const cropLayer = $('cropLayer');
const cropBox = $('cropBox');
const editTabs = $('editTabs');
const editFormat = $('editFormat');
const editSave = $('editSave');
const editHint = $('editHint');
const fullscreenButton = $('fullscreenButton');

const DIRECT_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg']);
const PREVIEW_MAX = 1600;
const EXPORT_MAX = 4096;
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const FILTER_PRESETS = {
  original: { exposure: 0, contrast: 0, saturation: 0, warmth: 0, fade: 0 },
  vivid: { exposure: 4, contrast: 12, saturation: 26, warmth: 4, fade: 0 },
  warm: { exposure: 3, contrast: 4, saturation: 10, warmth: 34, fade: 0 },
  cool: { exposure: 0, contrast: 5, saturation: 4, warmth: -34, fade: 0 },
  mono: { exposure: 0, contrast: 4, saturation: -100, warmth: 0, fade: 0 },
  fade: { exposure: 4, contrast: -10, saturation: -12, warmth: 8, fade: 34 },
  noir: { exposure: -3, contrast: 24, saturation: -100, warmth: 0, fade: 8 },
  pop: { exposure: 2, contrast: 16, saturation: 38, warmth: 2, fade: 0 }
};

const SLIDERS = ['exposure', 'contrast', 'saturation', 'warmth', 'fade'];

const state = {
  paths: [],
  index: 0,
  current: null,
  loadToken: 0,
  slideshow: false,
  interval: 5000,
  slideTimer: null,
  infoOpen: false,
  infoToken: 0,
  metadata: null,
  metadataPath: '',
  editOpen: false,
  editToken: 0,
  edit: null,
  editTool: 'adjust',
  cropDraft: { x: 0, y: 0, w: 1, h: 1 },
  cropAspect: 'free',
  cropDrag: null,
  zoom: 1,
  panX: 0,
  panY: 0,
  panDrag: null,
  fullscreen: false,
  saving: false,
  toastTimer: 0,
  previewFrame: 0,
  infoText: ''
};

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
  if (DIRECT_EXTENSIONS.has(extensionOf(path))) return Promise.resolve(playerApi.photoFileUrl(path));
  return playerApi.getPhotoRendition(path, 4096).then(result => result?.url || '');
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
  if (state.editOpen) closeEdit();
  const total = state.paths.length;
  state.index = ((index % total) + total) % total;
  state.current = state.paths[state.index];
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
  loading.classList.remove('hidden');
  image.classList.add('loading');
  image.removeAttribute('src');

  let url = '';
  try { url = await displayUrl(path); } catch {}
  if (token !== state.loadToken) return;
  if (!url) { showImageError(); return; }

  const ok = await loadImage(url, image);
  if (token !== state.loadToken) return;
  if (!ok) { showImageError(); return; }

  loading.classList.add('hidden');
  image.classList.remove('loading');
  image.alt = nameWithoutExtension(path);

  if (image.naturalWidth && image.naturalHeight) {
    void playerApi.setPhotoAspect(image.naturalWidth, image.naturalHeight).catch(() => {});
  }

  const metadata = await loadMetadata(path);
  if (token !== state.loadToken || !metadata) return;
  title.textContent = nameWithoutExtension(path);
  subtitle.textContent = [metadata.format || formatLabel(path), formatDate(metadata.modifiedAt), folderName(path)].filter(Boolean).join(' · ');
  if (state.infoOpen) renderInfo(metadata);
}

function showImageError() {
  loading.classList.add('hidden');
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

function go(delta) {
  if (state.paths.length < 2) return;
  if (state.editOpen) closeEdit();
  void showPhoto(state.index + delta);
  if (state.slideshow) restartSlideshow();
}

function setSlideshow(active, announce = false) {
  state.slideshow = Boolean(active);
  clearInterval(state.slideTimer);
  state.slideTimer = 0;
  if (state.slideshow) {
    state.slideTimer = setInterval(() => {
      if (state.editOpen) return;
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

function clampPan() {
  const maxX = Math.max(0, (state.zoom - 1) * stage.clientWidth / 2);
  const maxY = Math.max(0, (state.zoom - 1) * stage.clientHeight / 2);
  state.panX = clamp(state.panX, -maxX, maxX);
  state.panY = clamp(state.panY, -maxY, maxY);
}

function setZoom(value, keepPan = false) {
  state.zoom = clamp(Number(value) || 1, 1, 8);
  if (state.zoom <= 1.001) state.zoom = 1;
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
  if (open && state.editOpen) closeEdit();
  state.infoOpen = open;
  infoButton.classList.toggle('active', open);
  infoButton.setAttribute('aria-pressed', String(open));
  infoPanel.classList.toggle('hidden', !open);
  stage.classList.toggle('info-open', open);
  if (!open) return;
  if (!state.current) return;
  renderInfo(state.metadata && state.metadataPath === state.current ? state.metadata : null);
  infoBody.innerHTML = '<p class="info-loading">Reading image information…</p>';
  const token = ++state.infoToken;
  const metadata = await loadMetadata(state.current);
  if (token !== state.infoToken || !state.infoOpen) return;
  if (!metadata) {
    infoBody.innerHTML = '<p class="info-empty">Information is unavailable for this file.</p>';
    return;
  }
  renderInfo(metadata);
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

function defaultSettings() {
  return {
    rotation: 0,
    flipH: false,
    flipV: false,
    crop: null,
    exposure: 0,
    contrast: 0,
    saturation: 0,
    warmth: 0,
    fade: 0,
    filter: 'original'
  };
}

function geometryFor(settings) {
  const rotation = ((settings.rotation % 360) + 360) % 360;
  const swap = rotation === 90 || rotation === 270;
  const rotatedW = swap ? state.edit.image.naturalHeight : state.edit.image.naturalWidth;
  const rotatedH = swap ? state.edit.image.naturalWidth : state.edit.image.naturalHeight;
  return { rotation, rotatedW, rotatedH };
}

function normalizeCrop(crop) {
  const x = clamp(Number(crop?.x) || 0, 0, 1);
  const y = clamp(Number(crop?.y) || 0, 0, 1);
  const w = clamp(Number(crop?.w) || 1, 0.01, 1 - x);
  const h = clamp(Number(crop?.h) || 1, 0.01, 1 - y);
  return { x, y, w, h };
}

function applyRotation(ctx, rotation, rotatedW, rotatedH) {
  if (rotation === 90) {
    ctx.translate(rotatedW, 0);
    ctx.rotate(Math.PI / 2);
  } else if (rotation === 180) {
    ctx.translate(rotatedW, rotatedH);
    ctx.rotate(Math.PI);
  } else if (rotation === 270) {
    ctx.translate(0, rotatedH);
    ctx.rotate(-Math.PI / 2);
  }
}

function drawEditedImage(canvas, imageElement, settings, { maxDim = PREVIEW_MAX, showFull = false } = {}) {
  const { rotation, rotatedW, rotatedH } = geometryFor(settings);
  const crop = showFull ? { x: 0, y: 0, w: 1, h: 1 } : normalizeCrop(settings.crop || { x: 0, y: 0, w: 1, h: 1 });
  const cropX = crop.x * rotatedW;
  const cropY = crop.y * rotatedH;
  const outW = Math.max(1, Math.round(crop.w * rotatedW));
  const outH = Math.max(1, Math.round(crop.h * rotatedH));
  const scale = Math.min(1, maxDim / Math.max(outW, outH));

  canvas.width = Math.max(1, Math.round(outW * scale));
  canvas.height = Math.max(1, Math.round(outH * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(-cropX * scale, -cropY * scale);
  ctx.scale(scale, scale);
  applyRotation(ctx, rotation, rotatedW, rotatedH);
  if (settings.flipH) {
    ctx.translate(rotatedW, 0);
    ctx.scale(-1, 1);
  }
  if (settings.flipV) {
    ctx.translate(0, rotatedH);
    ctx.scale(1, -1);
  }
  ctx.filter = buildFilter(settings);
  ctx.drawImage(imageElement, 0, 0);
  ctx.restore();
  applyPixelGrade(ctx, canvas.width, canvas.height, settings);
}

function buildFilter(settings) {
  const brightness = clamp(1 + settings.exposure / 200, 0.4, 1.8);
  const contrast = clamp(1 + settings.contrast / 100, 0.2, 2.2);
  const saturation = clamp(1 + settings.saturation / 100, 0, 2.2);
  return `brightness(${brightness}) contrast(${contrast}) saturate(${saturation})`;
}

function applyPixelGrade(ctx, width, height, settings) {
  const warmth = clamp(settings.warmth / 100, -1, 1);
  const fade = clamp(settings.fade / 100, 0, 1);
  if (!warmth && !fade) return;
  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height); } catch { return; }
  const data = pixels.data;
  const warmShift = warmth * 26;
  const fadeAmount = fade * 0.34;
  const fadeTarget = 128;
  for (let index = 0; index < data.length; index += 4) {
    let red = data[index];
    let green = data[index + 1];
    let blue = data[index + 2];
    if (warmth) {
      red += warmShift;
      green += warmShift * 0.25;
      blue -= warmShift * 0.9;
    }
    if (fade) {
      red = red * (1 - fadeAmount) + fadeTarget * fadeAmount;
      green = green * (1 - fadeAmount) + fadeTarget * fadeAmount;
      blue = blue * (1 - fadeAmount) + fadeTarget * fadeAmount;
    }
    data[index] = clamp(red, 0, 255);
    data[index + 1] = clamp(green, 0, 255);
    data[index + 2] = clamp(blue, 0, 255);
  }
  ctx.putImageData(pixels, 0, 0);
}

function fitCanvasToView() {
  const bounds = editView.getBoundingClientRect();
  const maxWidth = Math.max(80, bounds.width - 34);
  const maxHeight = Math.max(60, bounds.height - 18);
  const ratio = editCanvas.width / editCanvas.height;
  let width = maxWidth;
  let height = width / ratio;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * ratio;
  }
  editCanvas.style.width = `${Math.round(width)}px`;
  editCanvas.style.height = `${Math.round(height)}px`;
  updateCropBox();
}

function renderEditPreview() {
  if (!state.edit) return;
  const showFull = state.editTool === 'crop';
  drawEditedImage(editCanvas, state.edit.image, state.edit.settings, { maxDim: PREVIEW_MAX, showFull });
  fitCanvasToView();
  syncFilterButtons();
}

function schedulePreview() {
  cancelAnimationFrame(state.previewFrame);
  state.previewFrame = requestAnimationFrame(renderEditPreview);
}

function syncSliders() {
  if (!state.edit) return;
  for (const key of SLIDERS) {
    const input = $(`edit${key[0].toUpperCase()}${key.slice(1)}`);
    const output = $(`edit${key[0].toUpperCase()}${key.slice(1)}Value`);
    if (input) input.value = String(state.edit.settings[key]);
    if (output) output.textContent = String(state.edit.settings[key]);
  }
}

function syncFilterButtons() {
  if (!state.edit) return;
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.classList.toggle('active', button.dataset.filter === state.edit.settings.filter);
  }
}

function setTool(tool) {
  if (!state.edit) return;
  const leavingCrop = state.editTool === 'crop' && tool !== 'crop';
  state.editTool = tool;
  for (const button of editTabs.querySelectorAll('button')) button.classList.toggle('active', button.dataset.tool === tool);
  for (const panel of document.querySelectorAll('[data-panel]')) panel.classList.toggle('hidden', panel.dataset.panel !== tool);
  if (tool === 'crop') {
    startCropMode();
  } else {
    cropLayer.classList.add('hidden');
    state.cropDrag = null;
    if (leavingCrop) renderEditPreview();
  }
}

function startCropMode() {
  const settings = state.edit.settings;
  state.cropDraft = normalizeCrop(settings.crop || { x: 0, y: 0, w: 1, h: 1 });
  state.cropAspect = 'free';
  for (const button of document.querySelectorAll('.edit-aspect')) button.classList.toggle('active', button.dataset.aspect === 'free');
  cropLayer.classList.remove('hidden');
  renderEditPreview();
  updateCropBox();
}

function updateCropBox() {
  const draft = state.cropDraft;
  cropBox.style.left = `${draft.x * 100}%`;
  cropBox.style.top = `${draft.y * 100}%`;
  cropBox.style.width = `${draft.w * 100}%`;
  cropBox.style.height = `${draft.h * 100}%`;
}

function cropAspectValue() {
  if (state.cropAspect === 'free') return 0;
  const { rotatedW, rotatedH } = geometryFor(state.edit.settings);
  const imageAspect = rotatedW / rotatedH;
  const target = state.cropAspect === 'original' ? imageAspect : Number(state.cropAspect);
  return target > 0 ? target / imageAspect : 0;
}

function applyAspectToDraft(aspect) {
  if (!aspect) return;
  const draft = { ...state.cropDraft };
  let width = draft.w;
  let height = width / aspect;
  if (height > 1) { height = 1; width = height * aspect; }
  if (width > 1) { width = 1; height = width / aspect; }
  const centerX = draft.x + draft.w / 2;
  const centerY = draft.y + draft.h / 2;
  state.cropDraft = {
    x: clamp(centerX - width / 2, 0, 1 - width),
    y: clamp(centerY - height / 2, 0, 1 - height),
    w: width,
    h: height
  };
  updateCropBox();
}

function onCropPointerDown(event) {
  if (event.button !== 0) return;
  const handle = event.target instanceof HTMLElement ? event.target.dataset.handle || 'move' : 'move';
  const rect = editCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  state.cropDrag = {
    handle,
    startX: event.clientX,
    startY: event.clientY,
    bounds: rect,
    rect: { ...state.cropDraft }
  };
  event.preventDefault();
  event.stopPropagation();
  if (typeof cropBox.setPointerCapture === 'function') {
    try { cropBox.setPointerCapture(event.pointerId); } catch {}
  }
}

function onCropPointerMove(event) {
  const drag = state.cropDrag;
  if (!drag) return;
  const dx = (event.clientX - drag.startX) / drag.bounds.width;
  const dy = (event.clientY - drag.startY) / drag.bounds.height;
  const start = drag.rect;
  const min = 0.06;
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;

  if (drag.handle === 'move') {
    state.cropDraft = {
      x: clamp(start.x + dx, 0, 1 - start.w),
      y: clamp(start.y + dy, 0, 1 - start.h),
      w: start.w,
      h: start.h
    };
    updateCropBox();
    return;
  }

  if (drag.handle.includes('w')) left = clamp(left + dx, 0, right - min);
  if (drag.handle.includes('e')) right = clamp(right + dx, left + min, 1);
  if (drag.handle.includes('n')) top = clamp(top + dy, 0, bottom - min);
  if (drag.handle.includes('s')) bottom = clamp(bottom + dy, top + min, 1);

  const aspect = cropAspectValue();
  const corner = drag.handle.length === 2;
  if (aspect && corner) {
    const fixedLeft = start.x;
    const fixedRight = start.x + start.w;
    const fixedTop = start.y;
    const fixedBottom = start.y + start.h;
    let width = right - left;
    let height = width / aspect;
    if (height > 1) { height = 1; width = height * aspect; }
    if (drag.handle.includes('e')) {
      left = fixedLeft;
      right = clamp(fixedLeft + width, 0, 1);
    } else {
      right = fixedRight;
      left = clamp(fixedRight - width, 0, 1);
    }
    width = right - left;
    height = width / aspect;
    if (drag.handle.includes('s')) {
      top = fixedTop;
      bottom = clamp(fixedTop + height, 0, 1);
    } else {
      bottom = fixedBottom;
      top = clamp(fixedBottom - height, 0, 1);
    }
    width = right - left;
    height = bottom - top;
    if (width / height > aspect) {
      width = height * aspect;
      if (drag.handle.includes('e')) right = left + width; else left = right - width;
    } else if (width / height < aspect) {
      height = width / aspect;
      if (drag.handle.includes('s')) bottom = top + height; else top = bottom - height;
    }
  } else if (aspect) {
    if (drag.handle === 'n' || drag.handle === 's') {
      const height = bottom - top;
      const width = clamp(height * aspect, min, 1);
      const centerX = (start.x + start.w / 2);
      left = clamp(centerX - width / 2, 0, 1 - width);
      right = left + width;
      if (drag.handle === 'n') top = clamp(bottom - (right - left) / aspect, 0, 1);
      else bottom = clamp(top + (right - left) / aspect, 0, 1);
    } else if (drag.handle === 'e' || drag.handle === 'w') {
      const width = right - left;
      const height = clamp(width / aspect, min, 1);
      const centerY = (start.y + start.h / 2);
      top = clamp(centerY - height / 2, 0, 1 - height);
      bottom = top + height;
    }
  }

  state.cropDraft = {
    x: clamp(Math.min(left, right - min), 0, 1 - min),
    y: clamp(Math.min(top, bottom - min), 0, 1 - min),
    w: clamp(right - left, min, 1),
    h: clamp(bottom - top, min, 1)
  };
  updateCropBox();
}

function onCropPointerUp() {
  state.cropDrag = null;
}

function applyCrop() {
  if (!state.edit) return;
  const draft = normalizeCrop(state.cropDraft);
  const isFull = draft.x <= 0.001 && draft.y <= 0.001 && draft.w >= 0.999 && draft.h >= 0.999;
  state.edit.settings.crop = isFull ? null : draft;
  state.cropDraft = normalizeCrop(state.edit.settings.crop || { x: 0, y: 0, w: 1, h: 1 });
  setTool('adjust');
  showToast(isFull ? 'Crop cleared' : 'Crop applied');
}

function clearCrop() {
  if (!state.edit) return;
  state.edit.settings.crop = null;
  state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
  updateCropBox();
  renderEditPreview();
  showToast('Crop cleared');
}

function rotateEdit(direction) {
  if (!state.edit) return;
  const settings = state.edit.settings;
  settings.rotation = ((settings.rotation + (direction === 'left' ? -90 : 90)) % 360 + 360) % 360;
  settings.crop = null;
  state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
  renderEditPreview();
  if (state.editTool === 'crop') updateCropBox();
}

function flipEdit(axis) {
  if (!state.edit) return;
  const settings = state.edit.settings;
  if (axis === 'h') settings.flipH = !settings.flipH;
  else settings.flipV = !settings.flipV;
  settings.crop = null;
  state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
  renderEditPreview();
  if (state.editTool === 'crop') updateCropBox();
}

function applyFilter(name) {
  if (!state.edit) return;
  const preset = FILTER_PRESETS[name] || FILTER_PRESETS.original;
  Object.assign(state.edit.settings, preset, { filter: name });
  syncSliders();
  syncFilterButtons();
  renderEditPreview();
}

function resetEdit() {
  if (!state.edit) return;
  state.edit.settings = defaultSettings();
  state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
  state.cropAspect = 'free';
  syncSliders();
  syncFilterButtons();
  for (const button of document.querySelectorAll('.edit-aspect')) button.classList.toggle('active', button.dataset.aspect === 'free');
  if (state.editTool === 'crop') renderEditPreview(); else renderEditPreview();
  showToast('Edits reset');
}

async function openEdit() {
  if (state.editOpen) return;
  if (!state.current) return;
  if (!image.naturalWidth) {
    showToast('Wait for the photo to finish loading');
    return;
  }
  if (state.slideshow) setSlideshow(false);
  await toggleInfo(false);
  state.editOpen = true;
  editButton.classList.add('active');
  editButton.setAttribute('aria-pressed', 'true');
  player.classList.add('editing');
  editPanel.classList.remove('hidden');
  editView.classList.remove('hidden');
  editCanvas.width = 1;
  editCanvas.height = 1;
  editCanvas.style.width = '0px';
  editCanvas.style.height = '0px';
  editPreparing.classList.remove('hidden');
  state.editTool = 'adjust';
  editSave.disabled = true;
  const token = ++state.editToken;
  state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
  state.cropAspect = 'free';

  let sourceUrl = '';
  let owned = false;
  try {
    const data = await playerApi.getPhotoData(state.current, 4096);
    if (token !== state.editToken) return;
    if (data && data.byteLength) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      sourceUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      owned = true;
    }
  } catch {}

  if (!sourceUrl) {
    try { sourceUrl = await displayUrl(state.current); } catch {}
  }
  if (token !== state.editToken) {
    if (owned && sourceUrl) URL.revokeObjectURL(sourceUrl);
    return;
  }
  if (!sourceUrl) {
    closeEdit();
    showToast('Could not prepare this photo for editing');
    return;
  }

  const editImage = new Image();
  const loaded = await loadImage(sourceUrl, editImage);
  if (token !== state.editToken) {
    if (owned) URL.revokeObjectURL(sourceUrl);
    return;
  }
  if (!loaded) {
    if (owned) URL.revokeObjectURL(sourceUrl);
    closeEdit();
    showToast('Could not decode this photo for editing');
    return;
  }

  state.edit = { image: editImage, objectUrl: owned ? sourceUrl : '', settings: defaultSettings() };
  editPreparing.classList.add('hidden');
  editView.classList.remove('hidden');
  editSave.disabled = false;
  setTool('adjust');
  syncSliders();
  syncFilterButtons();
  renderEditPreview();
  editHint.textContent = `Up to ${EXPORT_MAX} px on the long edge`;
}

function closeEdit() {
  state.editToken++;
  if (state.edit?.objectUrl) URL.revokeObjectURL(state.edit.objectUrl);
  state.edit = null;
  state.editOpen = false;
  state.cropDrag = null;
  cancelAnimationFrame(state.previewFrame);
  editButton.classList.remove('active');
  editButton.setAttribute('aria-pressed', 'false');
  player.classList.remove('editing');
  editPanel.classList.add('hidden');
  editView.classList.add('hidden');
  editPreparing.classList.add('hidden');
  cropLayer.classList.add('hidden');
  editSave.disabled = false;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(blob => resolve(blob), type, quality);
    } else {
      resolve(null);
    }
  });
}

async function saveEdit() {
  if (!state.edit || !state.editOpen || state.saving) return;
  const source = state.current;
  const format = editFormat.value === 'png' ? 'png' : 'jpeg';
  state.saving = true;
  editSave.disabled = true;
  editHint.textContent = 'Rendering your edit…';
  try {
    const output = document.createElement('canvas');
    drawEditedImage(output, state.edit.image, state.edit.settings, { maxDim: EXPORT_MAX, showFull: false });
    const blob = await canvasToBlob(output, format === 'png' ? 'image/png' : 'image/jpeg', 0.92);
    if (!blob || !blob.size) throw new Error('The edited image could not be encoded.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const savedPath = await playerApi.savePhotoEdit(source, bytes, format);
    if (!savedPath) throw new Error('The edited copy could not be saved.');
    closeEdit();
    state.paths.splice(state.index + 1, 0, savedPath);
    await showPhoto(state.index + 1);
    showToast(`Saved ${baseName(savedPath)}`);
  } catch (error) {
    showToast(error.message || 'Could not save the edited photo');
    editHint.textContent = 'Nothing was changed on the original file';
    editSave.disabled = false;
  } finally {
    state.saving = false;
  }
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
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4m11-5v5h5M4 15h5v5m11-5h-5v5"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/></svg>';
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
  infoButton.addEventListener('click', () => toggleInfo());
  editButton.addEventListener('click', () => { if (state.editOpen) closeEdit(); else void openEdit(); });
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
    if (state.editOpen) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    setZoom(state.zoom * factor, true);
  }, { passive: false });

  stage.addEventListener('pointerdown', event => {
    if (state.editOpen || state.zoom <= 1.001 || event.button !== 0) return;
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
    if (state.editOpen || event.target.closest('button')) return;
    setZoom(state.zoom > 1.001 ? 1 : 2.2);
  });

  // Editor wiring
  editTabs.addEventListener('click', event => {
    const button = event.target.closest('[data-tool]');
    if (button) setTool(button.dataset.tool);
  });

  for (const key of SLIDERS) {
    const input = $(`edit${key[0].toUpperCase()}${key.slice(1)}`);
    const output = $(`edit${key[0].toUpperCase()}${key.slice(1)}Value`);
    input.addEventListener('input', () => {
      if (!state.edit) return;
      state.edit.settings[key] = Number(input.value);
      state.edit.settings.filter = 'original';
      output.textContent = input.value;
      schedulePreview();
    });
  }

  for (const button of document.querySelectorAll('[data-filter]')) {
    button.addEventListener('click', () => applyFilter(button.dataset.filter));
  }

  for (const button of document.querySelectorAll('.edit-aspect')) {
    button.addEventListener('click', () => {
      state.cropAspect = button.dataset.aspect;
      for (const other of document.querySelectorAll('.edit-aspect')) other.classList.toggle('active', other === button);
      applyAspectToDraft(cropAspectValue());
    });
  }

  $('editCropApply').addEventListener('click', applyCrop);
  $('editCropClear').addEventListener('click', clearCrop);

  for (const button of document.querySelectorAll('[data-rotate]')) {
    button.addEventListener('click', () => {
      const action = button.dataset.rotate;
      if (action === 'flip-h' || action === 'flip-v') flipEdit(action === 'flip-h' ? 'h' : 'v');
      else rotateEdit(action);
    });
  }

  $('editReset').addEventListener('click', resetEdit);
  $('editSave').addEventListener('click', saveEdit);
  $('editClose').addEventListener('click', closeEdit);

  cropBox.addEventListener('pointerdown', onCropPointerDown);
  window.addEventListener('pointermove', onCropPointerMove);
  window.addEventListener('pointerup', onCropPointerUp);
  window.addEventListener('pointercancel', onCropPointerUp);

  window.addEventListener('resize', () => {
    if (state.editOpen && state.edit) {
      fitCanvasToView();
      if (state.editTool === 'crop') updateCropBox();
    }
  });

  document.addEventListener('keydown', event => {
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable);
    if (typing) {
      if (event.key === 'Escape') target.blur();
      return;
    }
    if (state.editOpen) {
      if (event.key === 'Escape') { event.preventDefault(); closeEdit(); }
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
      case 'E': event.preventDefault(); void openEdit(); break;
      case 'f':
      case 'F': event.preventDefault(); void toggleFullscreen(); break;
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
}

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */

async function boot() {
  wireEvents();
  playerApi.onPhotoOpen(openPayload);
  playerApi.onPhotoFullscreenChanged(updateFullscreenUi);
  let payload = null;
  try { payload = await playerApi.getPhotoPayload(); } catch {}
  if (payload) openPayload(payload);
  else {
    subtitle.textContent = 'No photo selected';
    loading.classList.add('hidden');
  }
}

boot();
