const { app, BrowserWindow, crashReporter, dialog, ipcMain, nativeTheme, screen, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const crypto = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const { shareFiles, cancelActiveShare, copyFilesToClipboard, readClipboardFiles } = require('./share.cjs');
const { CaptionEngine } = require('./captions.cjs');
const sourceRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(sourceRoot, '..');
const audioExtensions = new Set(['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.wma', '.aiff', '.aif']);
const videoExtensions = new Set(['.3g2', '.3gp', '.3gpp', '.amv', '.asf', '.avi', '.bik', '.cam', '.cine', '.divx', '.drc', '.dsm', '.dv', '.dat', '.evo', '.f4v', '.fli', '.flc', '.flv', '.gvi', '.h264', '.h265', '.hevc', '.m1v', '.m2p', '.m2t', '.m2ts', '.m2v', '.m4v', '.mjpeg', '.mjpg', '.mkv', '.mks', '.mod', '.mov', '.mp2', '.mp4', '.mpe', '.mpeg', '.mpeg1', '.mpeg2', '.mpeg4', '.mpg', '.mpv', '.mpv2', '.mts', '.mxf', '.nsv', '.nut', '.nuv', '.ogm', '.ogv', '.ogx', '.pva', '.qt', '.rec', '.rm', '.rmvb', '.roq', '.rv', '.smk', '.str', '.tp', '.trp', '.ts', '.vob', '.webm', '.wmv', '.wtv', '.xvid', '.y4m', '.yuv']);
const NATIVE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.jpe', '.jfif',
  '.png', '.gif', '.webp', '.avif',
  '.bmp', '.ico', '.svg'
]);
const HEIC_EXTENSIONS = new Set(['.heic', '.heif', '.hif', '.heics', '.heifs']);
const RAW_EXTENSIONS = new Set([
  '.dng', '.raw', '.rwl', '.rwz',
  '.cr2', '.cr3', '.crw',
  '.nef', '.nrw',
  '.arw', '.srf', '.sr2',
  '.orf',
  '.rw2',
  '.raf',
  '.pef',
  '.srw',
  '.3fr', '.erf', '.mef', '.mos', '.mrw', '.x3f', '.dcr', '.kdc'
]);

const TIFF_EXTENSIONS = new Set(['.tif', '.tiff']);

const IMAGE_EXTENSIONS = new Set([
  ...NATIVE_EXTENSIONS,
  ...HEIC_EXTENSIONS,
  ...RAW_EXTENSIONS,
  ...TIFF_EXTENSIONS
]);

// Bump when the decode pipeline changes so cached renditions are rebuilt.
const DECODER_VERSION = 1;

const JPEG_SOI = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const MIN_PREVIEW_BYTES = 8 * 1024;

let sharpModule;
let heicModule;
let exifrModule;

async function loadSharp() {
  if (!sharpModule) sharpModule = import('sharp').then(module => module.default || module);
  return sharpModule;
}

async function loadHeicDecode() {
  if (!heicModule) heicModule = import('heic-decode').then(module => module.default || module);
  return heicModule;
}

async function loadExifr() {
  if (!exifrModule) exifrModule = import('exifr').then(module => module.default || module);
  return exifrModule;
}

function extensionOf(filePath) {
  return path.extname(String(filePath || '')).toLowerCase();
}

function isPhotoPath(filePath) {
  return typeof filePath === 'string' && IMAGE_EXTENSIONS.has(extensionOf(filePath));
}

function isNativePhotoPath(filePath) {
  return typeof filePath === 'string' && NATIVE_EXTENSIONS.has(extensionOf(filePath));
}

function formatLabel(extension) {
  const ext = String(extension || '').replace(/^\./, '').toUpperCase();
  if (!ext) return 'Photo';
  if (ext === 'JPEG' || ext === 'JPG' || ext === 'JPE' || ext === 'JFIF') return 'JPEG';
  if (ext === 'HEIC' || ext === 'HEICS') return 'HEIC';
  if (ext === 'HEIF' || ext === 'HEIFS' || ext === 'HIF') return 'HEIF';
  if (ext === 'TIF' || ext === 'TIFF') return 'TIFF';
  if (ext === 'DNG') return 'DNG';
  if (ext === 'RAW' || ext === 'RWL' || ext === 'RWZ') return 'RAW';
  return ext;
}

async function encodeJpeg(image, maxSize, quality) {
  return image
    .resize({ width: maxSize, height: maxSize, fit: 'inside', withoutEnlargement: true })
    // mozjpeg buys a few percent at a large CPU cost; thumbnails do not need it.
    .jpeg({ quality, mozjpeg: maxSize >= 1024, chromaSubsampling: '4:2:0' })
    .toBuffer({ resolveWithObject: true });
}

async function renderHeic(filePath, maxSize, quality) {
  const decode = await loadHeicDecode();
  const sharp = await loadSharp();
  const buffer = await fs.readFile(filePath);
  const decoded = await decode({ buffer });
  if (!decoded?.width || !decoded?.height || !decoded?.data) throw new Error('HEIC decoder returned no pixels');
  // libheif applies the container's own rotation/mirror transforms, so applying
  // the EXIF orientation as well would rotate Apple photos twice.
  const raw = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
  const image = sharp(raw, { raw: { width: decoded.width, height: decoded.height, channels: 4 } });
  const { data, info } = await encodeJpeg(image, maxSize, quality);
  return { data, width: info.width, height: info.height, sourceWidth: decoded.width, sourceHeight: decoded.height };
}

async function renderWithSharp(filePath, maxSize, quality) {
  const sharp = await loadSharp();
  const extension = extensionOf(filePath);
  const options = { failOn: 'none', animated: false, limitInputPixels: 268402689 };
  if (extension === '.svg') options.density = Math.max(96, Math.min(600, Math.round(maxSize / 2)));
  // Decode from a buffer rather than the path: libvips keeps a path input's
  // file handle open, which makes the file impossible to move to the Recycle
  // Bin until the process exits. The read is closed immediately after.
  const input = await fs.readFile(filePath);
  const { data, info } = await encodeJpeg(sharp(input, options).rotate(), maxSize, quality);
  return { data, width: info.width, height: info.height, sourceWidth: info.width, sourceHeight: info.height };
}

function findJpegCandidates(buffer) {
  const candidates = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const start = buffer.indexOf(JPEG_SOI, cursor);
    if (start < 0) break;
    const end = buffer.indexOf(JPEG_EOI, start + JPEG_SOI.length);
    if (end < 0) break;
    const length = end + JPEG_EOI.length - start;
    if (length >= MIN_PREVIEW_BYTES) candidates.push({ start, end: end + JPEG_EOI.length, length });
    cursor = start + JPEG_SOI.length;
  }
  return candidates.sort((left, right) => right.length - left.length);
}

// RAW files (including CR3 and ProRAW DNG) embed one or more complete JPEG
// previews. Extracting the largest valid one avoids a full RAW demosaic while
// preserving the camera's own colour rendering.
async function extractEmbeddedJpeg(filePath) {
  const stat = await fs.stat(filePath);
  if (stat.size > 512 * 1024 * 1024) throw new Error('RAW file is too large to scan');
  const buffer = await fs.readFile(filePath);
  const candidates = findJpegCandidates(buffer);
  for (const candidate of candidates.slice(0, 4)) {
    const preview = buffer.subarray(candidate.start, candidate.end);
    try {
      const sharp = await loadSharp();
      const metadata = await sharp(preview, { failOn: 'none' }).metadata();
      if (metadata?.width && metadata?.height) return preview;
    } catch {}
  }
  return null;
}

async function renderRaw(filePath, maxSize, quality) {
  const sharp = await loadSharp();
  const preview = await extractEmbeddedJpeg(filePath);
  if (preview) {
    const { data, info } = await encodeJpeg(sharp(preview, { failOn: 'none' }).rotate(), maxSize, quality);
    return { data, width: info.width, height: info.height, preview: true };
  }
  // Some DNG/TIFF-based files have no JPEG preview. Let libvips try the
  // container before giving up; malformed RAW data simply fails safely.
  const input = await fs.readFile(filePath);
  const { data, info } = await encodeJpeg(sharp(input, { failOn: 'none', limitInputPixels: 268402689 }).rotate(), maxSize, quality);
  return { data, width: info.width, height: info.height, preview: false };
}

async function renderPhotoJpeg(filePath, { maxSize = 2048, quality = 84 } = {}) {
  const extension = extensionOf(filePath);
  if (!IMAGE_EXTENSIONS.has(extension)) throw new Error(`Unsupported photo format: ${extension || 'unknown'}`);
  if (HEIC_EXTENSIONS.has(extension)) {
    try {
      return await renderHeic(filePath, maxSize, quality);
    } catch {
      // A few HEIF files use an AVIF/JPEG brand instead of HEVC. libvips can
      // still decode them even though the HEIC decoder correctly refuses.
      return renderWithSharp(filePath, maxSize, quality);
    }
  }
  if (RAW_EXTENSIONS.has(extension)) return renderRaw(filePath, maxSize, quality);
  if (TIFF_EXTENSIONS.has(extension)) {
    try {
      return await renderWithSharp(filePath, maxSize, quality);
    } catch {
      return renderRaw(filePath, maxSize, quality);
    }
  }
  return renderWithSharp(filePath, maxSize, quality);
}

const SKIPPED_EXIF_KEYS = /^(MakerNote|Thumbnail|PreviewImage|ImageData|ICC_Profile|PrintIM|ApplicationNotes|Padding|StripOffsets|StripByteCounts|JPEGInterchangeFormat|JPEGInterchangeFormatLength|XPTitle|XPComment|XPAuthor|XPKeywords|XPSubject)$/i;

const photoMetadataCache = new Map();
const PHOTO_METADATA_CACHE_LIMIT = 160;

function cachePhotoMetadata(key, value) {
  photoMetadataCache.delete(key);
  photoMetadataCache.set(key, value);
  while (photoMetadataCache.size > PHOTO_METADATA_CACHE_LIMIT) {
    photoMetadataCache.delete(photoMetadataCache.keys().next().value);
  }
  return value;
}

function sanitizeExifValue(value, depth = 0) {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return value.length > 4000 ? `${value.slice(0, 4000)}…` : value;
  if (typeof value === 'boolean') return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  if (Array.isArray(value)) {
    if (depth > 2) return undefined;
    const items = value.slice(0, 64).map(item => sanitizeExifValue(item, depth + 1)).filter(item => item !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object') {
    if (depth > 2) return undefined;
    const clean = {};
    for (const [key, item] of Object.entries(value)) {
      if (SKIPPED_EXIF_KEYS.test(key)) continue;
      const next = sanitizeExifValue(item, depth + 1);
      if (next !== undefined) clean[key] = next;
    }
    return Object.keys(clean).length ? clean : undefined;
  }
  return undefined;
}

async function readPhotoMetadata(filePath) {
  const stat = await fs.stat(filePath);
  const cacheKey = `${filePath}|${stat.mtimeMs}|${stat.size}`;
  const cached = photoMetadataCache.get(cacheKey);
  if (cached) {
    photoMetadataCache.delete(cacheKey);
    photoMetadataCache.set(cacheKey, cached);
    return cached;
  }
  let exif = {};
  try {
    const exifr = await loadExifr();
    const parsed = await exifr.parse(filePath, {
      translateValues: true,
      reviveValues: true,
      silentErrors: true
    }) || {};
    for (const [key, value] of Object.entries(parsed)) {
      if (SKIPPED_EXIF_KEYS.test(key)) continue;
      const clean = sanitizeExifValue(value);
      if (clean !== undefined) exif[key] = clean;
    }
  } catch {}
  let image = {};
  try {
    const sharp = await loadSharp();
    const input = await fs.readFile(filePath);
    const metadata = await sharp(input, { failOn: 'none' }).metadata();
    image = {
      width: metadata.width || null,
      height: metadata.height || null,
      format: metadata.format || '',
      space: metadata.space || '',
      channels: metadata.channels || null,
      hasAlpha: metadata.hasAlpha === true,
      density: metadata.density || null,
      orientation: metadata.orientation || null,
      pages: metadata.pages || 1
    };
  } catch {}
  const extension = extensionOf(filePath);
  return cachePhotoMetadata(cacheKey, {
    path: filePath,
    filename: path.basename(filePath),
    folder: path.dirname(filePath),
    extension,
    format: formatLabel(extension),
    size: stat.size,
    createdAt: stat.birthtime.toISOString(),
    modifiedAt: stat.mtime.toISOString(),
    accessedAt: stat.atime.toISOString(),
    image,
    exif
  });
}

const imageExtensions = IMAGE_EXTENSIONS;
const startupFilePath = process.argv.slice(1).find(argument => {
  const extension = path.extname(argument).toLowerCase();
  if (!path.isAbsolute(argument) || (!audioExtensions.has(extension) && !videoExtensions.has(extension) && !imageExtensions.has(extension))) return false;
  try { return fsSync.statSync(argument).isFile(); } catch { return false; }
}) || null;
const startupFileType = startupFilePath && (videoExtensions.has(path.extname(startupFilePath).toLowerCase()) ? 'video' : imageExtensions.has(path.extname(startupFilePath).toLowerCase()) ? 'image' : 'audio');
const launchMode = startupFileType ? (startupFileType === 'video' ? 'cinema' : startupFileType === 'image' ? 'photos' : 'music') : process.argv.includes('--player=cinema') ? 'cinema' : process.argv.includes('--player=photos') ? 'photos' : 'music';
const windowIconPath = mode => app.isPackaged
  ? path.join(process.resourcesPath, mode === 'cinema' ? 'mycinema.ico' : mode === 'photos' ? 'myphotos.ico' : 'mymusicplayer.ico')
  : path.join(projectRoot, 'assets', mode === 'cinema' ? 'mycinema.ico' : mode === 'photos' ? 'myphotos.ico' : 'mymusicplayer.ico');

function setWindowTaskbarIdentity(window, mode) {
  if (process.platform !== 'win32') return;
  window.setAppDetails({
    appId: `com.myplayer.${mode}`,
    appIconPath: windowIconPath(mode)
  });
}

if (launchMode === 'cinema') {
  const sessionDataPath = path.join(app.getPath('userData'), 'MyCinemaSession');
  fsSync.mkdirSync(sessionDataPath, { recursive: true });
  app.setPath('sessionData', sessionDataPath);
} else if (launchMode === 'photos') {
  const sessionDataPath = path.join(app.getPath('userData'), 'MyPhotosSession');
  fsSync.mkdirSync(sessionDataPath, { recursive: true });
  app.setPath('sessionData', sessionDataPath);
}

let mainWindow;
let mainWindowMiniMode = false;
// Compact mini player. Width/height are in CSS pixels (the web contents run at
// zoom 1 in mini mode); the queue drops down below the player by growing the
// window, so the 88px control strip never changes.
const MINI_WINDOW = { width: 340, height: 88, queueExtra: 176 };
let miniQueueShift = 0;
let mainWindowFullscreen = false;
let mainWindowRestoreBounds = null;
let mainWindowRestoreMaxSize = null;
let musicFolderWatcher;
let musicFolderWatchPath = '';
let musicFolderWatchTimer;
let mpvMain;
let videoWindow;
let videoWindowRestoreBounds;
let videoWindowRestoreMaxSize;
let videoWindowFullscreen = false;
let videoWindowShrunk = false;
let videoWindowPreShrinkBounds = null;
let activeVideoItem = null;
let videoRendererRecoveryPending = false;
let videoRendererRecoveryAttempts = 0;
let videoStableTimer;
let videoWindowClosing = false;
let videoReopenRequest = null;
let photoWindow;
let photoWindowReady = false;
let pendingPhotoPayload = null;
let activePhotoPayload = null;
let photoWindowFullscreen = false;
let photoWindowRestoreBounds;
let photoWindowRestoreMaxSize;
const readyVideoWindows = new WeakSet();
const pendingVideos = new WeakMap();
let videoResumeEntries;
let videoResumeLoad;
let videoResumeWrite = Promise.resolve();
let cinemaVolumeBoostEnabled = false;
let cinemaTapToggleEnabled = false;
let cinemaSettings = {};
let cinemaSettingsLoad;

function logStabilityEvent(kind, details = {}) {
  try {
    const logPath = path.join(app.getPath('userData'), 'stability.log');
    if (fsSync.existsSync(logPath) && fsSync.statSync(logPath).size > 2 * 1024 * 1024) {
      fsSync.writeFileSync(logPath, '', 'utf8');
    }
    fsSync.appendFileSync(logPath, `${JSON.stringify({
      time: new Date().toISOString(),
      kind,
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      platform: process.platform,
      ...details
    })}\n`, 'utf8');
  } catch (error) {
    console.error('Could not write MyPlayer stability log:', error);
  }
}

process.on('uncaughtExceptionMonitor', error => {
  logStabilityEvent('uncaught-exception', { message: error?.message || String(error), stack: error?.stack || '' });
});
app.on('child-process-gone', (_event, details) => {
  logStabilityEvent('child-process-gone', {
    type: details?.type || 'unknown',
    reason: details?.reason || 'unknown',
    exitCode: details?.exitCode,
    serviceName: details?.serviceName || ''
  });
});

// Keep native/renderer crash dumps on this device for diagnosis; never upload them.
crashReporter.start({
  productName: 'MyPlayer',
  uploadToServer: false
});

// Write JSON to a temp file and rename it into place so a crash or power loss
// mid-write can never leave a truncated settings/resume file behind.
async function writeJsonAtomic(filePath, value) {
  const temp = `${filePath}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(temp, JSON.stringify(value), 'utf8');
  try { await fs.rename(temp, filePath); }
  catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
const MAX_RESUME_ENTRIES = 400;

async function loadCinemaSettings() {
  if (!cinemaSettingsLoad) cinemaSettingsLoad = (async () => {
    try {
      cinemaSettings = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'mycinema-settings.json'), 'utf8')) || {};
      cinemaVolumeBoostEnabled = cinemaSettings.allowVolumeBoost === true;
      cinemaTapToggleEnabled = cinemaSettings.tapToToggle === true;
    } catch { cinemaSettings = {}; cinemaVolumeBoostEnabled = false; cinemaTapToggleEnabled = false; }
  })();
  await cinemaSettingsLoad;
}

async function saveCinemaSettings(patch) {
  await loadCinemaSettings();
  const updated = { ...cinemaSettings, ...patch };
  try {
    await writeJsonAtomic(path.join(app.getPath('userData'), 'mycinema-settings.json'), updated);
    cinemaSettings = updated;
    return true;
  } catch (error) {
    console.error('Could not save MyCinema settings:', error);
    return false;
  }
}

// Live captions engine: created on first use so its directories are only
// touched once the app is ready.
let captionEngine = null;
function getCaptionEngine() {
  if (!captionEngine) captionEngine = new CaptionEngine({ app });
  return captionEngine;
}
function captionEventAllowed(event) {
  const sender = event?.sender;
  if (!sender) return false;
  return Boolean(
    (mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents)
    || (videoWindow && !videoWindow.isDestroyed() && sender === videoWindow.webContents)
  );
}
function captionVideoAllowed(event) {
  return Boolean(videoWindow && !videoWindow.isDestroyed() && event?.sender === videoWindow.webContents);
}

function validVideoPath(filePath) {
  return typeof filePath === 'string' && path.isAbsolute(filePath) && videoExtensions.has(path.extname(filePath).toLowerCase());
}

async function getVideoResumeEntries() {
  if (!videoResumeLoad) videoResumeLoad = (async () => {
    try {
      const saved = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'mycinema-resume.json'), 'utf8'));
      videoResumeEntries = new Map(Object.entries(saved).filter(([, value]) => value && Number.isFinite(value.position) && value.position > 0));
    } catch { videoResumeEntries = new Map(); }
  })();
  await videoResumeLoad;
  return videoResumeEntries;
}

async function saveVideoResumePosition(filePath, position, duration) {
  const entries = await getVideoResumeEntries();
  const key = path.resolve(filePath).toLocaleLowerCase();
  if (position < 10 || duration > 0 && position >= duration - 10) {
    if (!entries.delete(key)) return true;
  } else if (position >= 10 && Number.isFinite(duration) && duration > 0) {
    // Re-insert so the Map stays ordered by most recently watched.
    entries.delete(key);
    entries.set(key, { position, duration });
    while (entries.size > MAX_RESUME_ENTRIES) entries.delete(entries.keys().next().value);
  } else return true;
  const storePath = path.join(app.getPath('userData'), 'mycinema-resume.json');
  const write = videoResumeWrite.then(() => writeJsonAtomic(storePath, Object.fromEntries(entries)));
  videoResumeWrite = write.catch(error => console.error('Could not save MyCinema playback position:', error));
  await videoResumeWrite;
  return true;
}

function attachMpvWindow(window) {
  if (!mpvMain) return;
  mpvMain.attachWindow(window);
  let closeAllowed = false;
  let detaching = false;
  window.on('close', event => {
    if (closeAllowed) return;
    event.preventDefault();
    if (detaching) return;
    detaching = true;
    void mpvMain.detachWindow(window).catch(error => console.error('MPV window cleanup failed:', error)).finally(() => {
      closeAllowed = true;
      if (!window.isDestroyed()) window.close();
    });
  });
}

// Why fullscreen used to "jump": every window in MyPlayer is frameless and
// transparent, and fullscreen is a manual resize of that window. Windows moves
// and resizes such a window in one go, but the page inside it repaints a frame
// or more later, so for a moment the old, smaller picture is drawn at the new
// position (shifted left), then the page catches up and fills the screen. The
// in-page fade only covers the page content, never the window rectangle, so it
// could not hide that.
//
// The fix is to hide the window itself (opacity) for the instant it changes
// geometry: fade out, resize while invisible, wait until the OS has applied the
// bounds and the page has repainted at the new size, then fade back in. If
// setOpacity is ever unavailable the code simply falls back to a direct resize.
const MASK_GEOMETRY_CHANGES = process.platform === 'win32';
const geometryBusy = new WeakSet();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Pure fade through the cinema mini-player geometry change: fade the window
// out, apply the new bounds once while invisible, then fade it back in. This
// avoids per-frame resizing, which makes the video surface shake on Windows.
async function transitionWindowWithFade(window, target, fadeOutMs = 120, fadeInMs = 170, beforeResize) {
  if (!window || window.isDestroyed()) return false;
  const apply = () => {
    if (beforeResize) beforeResize();
    window.setBounds(target);
  };
  if (nativeTheme.shouldUseReducedMotion) {
    try { window.setOpacity(1); } catch {}
    apply();
    return !window.isDestroyed();
  }
  await fadeWindowOpacity(window, 1, 0, fadeOutMs);
  if (window.isDestroyed()) return false;
  apply();
  // Let Chromium finish repainting at the new size while still invisible.
  await settleWindowGeometry(window, target);
  if (window.isDestroyed()) return false;
  await fadeWindowOpacity(window, 0, 1, fadeInMs);
  if (!window.isDestroyed()) {
    try { window.setOpacity(1); } catch {}
    window.setBounds(target);
  }
  return !window.isDestroyed();
}

async function fadeWindowOpacity(window, from, to, ms) {
  const steps = Math.max(1, Math.round(ms / 16));
  for (let step = 1; step <= steps; step++) {
    if (window.isDestroyed()) return;
    try { window.setOpacity(from + (to - from) * (step / steps)); } catch { return; }
    await sleep(16);
  }
}

async function settleWindowGeometry(window, target) {
  const deadline = Date.now() + 400;
  while (target && !window.isDestroyed() && Date.now() < deadline) {
    const bounds = window.getBounds();
    if (Math.abs(bounds.x - target.x) <= 2 && Math.abs(bounds.y - target.y) <= 2
      && Math.abs(bounds.width - target.width) <= 2 && Math.abs(bounds.height - target.height) <= 2) break;
    await sleep(16);
  }
  if (window.isDestroyed()) return;
  try { window.webContents.invalidate?.(); } catch {}
  // Give Chromium a few frames to resize its surface and repaint at the new
  // size while the window is still invisible.
  await sleep(110);
}

// Runs `apply` (the native move/resize/fullscreen calls) while the window is hidden.
async function changeWindowGeometry(window, apply, target) {
  if (!MASK_GEOMETRY_CHANGES) { apply(); return; }
  let masked = false;
  try {
    await fadeWindowOpacity(window, 1, 0, 80);
    masked = true;
    if (window.isDestroyed()) return;
    apply();
    await settleWindowGeometry(window, target);
  } finally {
    if (masked && !window.isDestroyed()) {
      await fadeWindowOpacity(window, 0, 1, 120);
      try { window.setOpacity(1); } catch {}
    }
  }
}

// Fullscreen for the MyCinema and MyPhotos home screens fills the whole work
// area, leaving the Windows taskbar visible. Raising the maximum size first is
// required because those windows are capped at 1500x1100, and the OS will not
// grow a window past its maximum size. When leaving fullscreen the bounds are
// restored first and the smaller maximum size second, otherwise the window would
// be clamped to 1500x1100 in the top-left corner on the way back.
async function setMainWindowFullscreen(fullscreen) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const window = mainWindow;
  if (fullscreen === mainWindowFullscreen || geometryBusy.has(window)) return mainWindowFullscreen;
  geometryBusy.add(window);
  try {
    if (fullscreen) {
      mainWindowRestoreBounds = window.getBounds();
      mainWindowRestoreMaxSize = window.getMaximumSize();
      const area = screen.getDisplayMatching(window.getBounds()).workArea;
      await changeWindowGeometry(window, () => {
        window.setMaximumSize(area.width, area.height);
        window.setBounds(area);
      }, area);
    } else {
      const bounds = mainWindowRestoreBounds;
      const maxSize = mainWindowRestoreMaxSize;
      await changeWindowGeometry(window, () => {
        if (bounds) window.setBounds(bounds);
        if (maxSize) window.setMaximumSize(maxSize[0], maxSize[1]);
      }, bounds);
      mainWindowRestoreBounds = null;
      mainWindowRestoreMaxSize = null;
    }
    if (window.isDestroyed()) return false;
    mainWindowFullscreen = fullscreen;
    if (window.webContents.getURL()) window.webContents.send('window-fullscreen-changed', mainWindowFullscreen);
    return mainWindowFullscreen;
  } finally {
    geometryBusy.delete(window);
  }
}

// The MyMusic interface renders 10% larger than its design baseline. Browser
// zoom scales the whole UI (text, icons, spacing and artwork) and the window
// bounds scale by the same factor so the layout keeps its designed proportions.
const MUSIC_UI_SCALE = 1.10;
const scaleMusicBounds = (width, height, minWidth, minHeight, maxWidth, maxHeight) => ({
  width: Math.round(width * MUSIC_UI_SCALE),
  height: Math.round(height * MUSIC_UI_SCALE),
  minWidth: Math.round(minWidth * MUSIC_UI_SCALE),
  minHeight: Math.round(minHeight * MUSIC_UI_SCALE),
  maxWidth: Math.round(maxWidth * MUSIC_UI_SCALE),
  maxHeight: Math.round(maxHeight * MUSIC_UI_SCALE)
});
const MUSIC_WINDOW_PRESET = scaleMusicBounds(350, 600, 320, 550, 430, 740);

function createWindow(mode) {
  const cinema = mode === 'cinema';
  const photos = mode === 'photos';
  const music = !cinema && !photos;
  const dimensions = cinema
    ? { width: 1000, height: 720, minWidth: 640, minHeight: 520, maxWidth: 1500, maxHeight: 1100 }
    : photos
      ? { width: 1000, height: 720, minWidth: 640, minHeight: 520, maxWidth: 1500, maxHeight: 1100 }
      : { ...MUSIC_WINDOW_PRESET };
  mainWindowMiniMode = false;
  const windowIcon = windowIconPath(mode);
  mainWindow = new BrowserWindow({
    width: dimensions.width, height: dimensions.height, minWidth: dimensions.minWidth, minHeight: dimensions.minHeight,
    maxWidth: dimensions.maxWidth, maxHeight: dimensions.maxHeight, show: false, frame: false, roundedCorners: true, hasShadow: false,
    transparent: true, backgroundColor: '#00000000', resizable: true,
    title: cinema ? 'MyCinema' : photos ? 'MyPhotos' : 'MyMusic',
    icon: windowIcon,
    appId: `com.myplayer.${mode}`,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  setWindowTaskbarIdentity(mainWindow, mode);
  const window = mainWindow;
  if (music) window.webContents.on('dom-ready', () => window.webContents.setZoomFactor(MUSIC_UI_SCALE));
  let rendererRecoveryAttempted = false;
  window.webContents.on('render-process-gone', (_event, details) => {
    logStabilityEvent('renderer-gone', {
      player: photos ? 'photos' : cinema ? 'cinema' : 'music',
      reason: details.reason,
      exitCode: details.exitCode
    });
  });
  {
    window.webContents.on('render-process-gone', (_event, details) => {
      console.error(`${cinema ? 'MyCinema' : photos ? 'MyPhotos' : 'MyMusic'} renderer exited: ${details.reason} (code ${details.exitCode})`);
      if (details.reason === 'clean-exit' || rendererRecoveryAttempted) return;
      rendererRecoveryAttempted = true;
      setTimeout(() => {
        if (mainWindow === window && !window.isDestroyed() && window.webContents.isCrashed()) window.webContents.reload();
      }, 350);
    });
  }
  window.once('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
      mainWindowMiniMode = false;
      mainWindowFullscreen = false;
      mainWindowRestoreBounds = null;
      mainWindowRestoreMaxSize = null;
      if (photoWindow && !photoWindow.isDestroyed()) photoWindow.close();
    }
  });
  attachMpvWindow(mainWindow);
  const homePage = photos
    ? path.join(sourceRoot, 'MyPhotos', 'photos.html')
    : path.join(sourceRoot, cinema ? 'MyCinema' : 'MyMusic', cinema ? 'cinema.html' : 'music.html');
  // The home screens open as normal windows; the fullscreen button fills the
  // work area when the user asks for it.
  mainWindow.loadFile(homePage, { query: { app: mode, ...(startupFileType === 'audio' && mode === 'music' ? { filePath: startupFilePath } : {}), ...(startupFileType === 'image' && mode === 'photos' ? { filePath: startupFilePath } : {}) } });
  mainWindow.once('ready-to-show', () => {
    positionMainWindow('normal');
    mainWindow.show();
  });
}

function positionMainWindow(mode, width, height) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
  const [currentWidth, currentHeight] = mainWindow.getSize();
  width ??= currentWidth; height ??= currentHeight;
  const x = area.x + Math.round((area.width - width) / 2);
  const y = mode === 'mini' ? area.y + 18 : area.y + Math.round((area.height - height) / 2);
  mainWindow.setPosition(x, y);
}

function createVideoWindow(filePath, title) {
  const video = { filePath, title };
  activeVideoItem = video;
  videoRendererRecoveryAttempts = 0;
  if (videoWindow && !videoWindow.isDestroyed() && videoWindowClosing) {
    // The previous player is still shutting down; start the new video as soon
    // as it is gone instead of sending it to a renderer that is being torn down.
    videoReopenRequest = video;
    return true;
  }
  if (videoWindow && !videoWindow.isDestroyed()) {
    if (readyVideoWindows.has(videoWindow)) videoWindow.webContents.send('video-open', video);
    else pendingVideos.set(videoWindow, video);
    videoWindow.show();
    videoWindow.focus();
    return true;
  }

  const display = mainWindow && !mainWindow.isDestroyed()
    ? screen.getDisplayMatching(mainWindow.getBounds())
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(1100, area.width - 32);
  const height = Math.round(width * 9 / 16);
  videoWindowFullscreen = false;
  videoWindowShrunk = false;
  videoWindowPreShrinkBounds = null;
  videoWindowClosing = false;
  videoWindowRestoreBounds = null;
  videoWindowRestoreMaxSize = null;
  videoWindow = new BrowserWindow({
    width, height, minWidth: 320, minHeight: 180,
    maxWidth: area.width, maxHeight: area.height,
    x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2),
    frame: false, show: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: true,
    title, icon: windowIconPath('cinema'), appId: 'com.myplayer.cinema',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  setWindowTaskbarIdentity(videoWindow, 'cinema');
  const window = videoWindow;
  window.webContents.on('render-process-gone', (_event, details) => {
    logStabilityEvent('renderer-gone', {
      player: 'cinema-video',
      reason: details.reason,
      exitCode: details.exitCode
    });
    if (details.reason === 'clean-exit' || videoRendererRecoveryPending || window.isDestroyed()) return;
    if (videoRendererRecoveryAttempts >= 2) return;
    videoRendererRecoveryPending = true;
    videoRendererRecoveryAttempts++;
    readyVideoWindows.delete(window);
    const recoveryVideo = activeVideoItem;
    setTimeout(() => {
      if (window.isDestroyed() || videoWindow !== window) {
        videoRendererRecoveryPending = false;
        return;
      }
      const target = recoveryVideo && validVideoPath(recoveryVideo.filePath) ? recoveryVideo : activeVideoItem;
      if (!target || !validVideoPath(target.filePath)) {
        videoRendererRecoveryPending = false;
        return;
      }
      // `recovered` tells the player to continue from the last saved position
      // instead of asking, so a renderer crash costs the viewer a second or two.
      window.loadFile(path.join(sourceRoot, 'MyCinema', 'CinemaPlayer', 'CinemaPlayer.html'), { query: { ...target, recovered: '1' } })
        .catch(() => { videoRendererRecoveryPending = false; });
    }, 300);
  });
  window.setAspectRatio(16 / 9);
  attachMpvWindow(window);
  window.on('enter-full-screen', () => {
    if (!window.isDestroyed()) window.webContents.send('video-fullscreen-changed', videoWindowFullscreen);
  });
  window.on('leave-full-screen', () => {
    if (!window.isDestroyed()) window.webContents.send('video-fullscreen-changed', videoWindowFullscreen);
  });
  // A fullscreen player pinned above every window would trap the user if they
  // Alt+Tab away (or another app needs attention), so only hold the top-most
  // level while the player itself has focus.
  window.on('blur', () => {
    if (!window.isDestroyed() && videoWindowFullscreen) window.setAlwaysOnTop(false);
  });
  window.on('focus', () => {
    if (!window.isDestroyed() && videoWindowFullscreen) {
      window.setAlwaysOnTop(true, 'screen-saver');
      window.moveTop();
    }
  });
  window.webContents.on('did-finish-load', () => {
    if (window.isDestroyed()) return;
    videoRendererRecoveryPending = false;
    clearTimeout(videoStableTimer);
    videoStableTimer = setTimeout(() => { videoRendererRecoveryAttempts = 0; }, 15000);
    readyVideoWindows.add(window);
    const queuedVideo = pendingVideos.get(window);
    if (queuedVideo) {
      window.webContents.send('video-open', queuedVideo);
      pendingVideos.delete(window);
    }
  });
  window.once('ready-to-show', () => {
    if (window.isDestroyed()) return;
    window.show();
    // Start the renderer's opening fade only once the window is visible.
    window.webContents.send('video-window-shown');
  });
  window.once('closed', () => {
    const wasCurrent = videoWindow === window;
    if (wasCurrent) {
      videoWindow = null;
      activeVideoItem = null;
      videoWindowClosing = false;
      captionEngine?.stop();
    }
    clearTimeout(videoStableTimer);
    videoRendererRecoveryPending = false;
    videoWindowRestoreBounds = null;
    videoWindowRestoreMaxSize = null;
    videoWindowFullscreen = false;
    videoWindowShrunk = false;
    videoWindowPreShrinkBounds = null;
    readyVideoWindows.delete(window);
    pendingVideos.delete(window);
    const reopen = wasCurrent ? videoReopenRequest : null;
    videoReopenRequest = null;
    if (reopen && validVideoPath(reopen.filePath)) {
      setTimeout(() => { if (!videoWindow) createVideoWindow(reopen.filePath, reopen.title); }, 50);
    }
  });
  window.loadFile(path.join(sourceRoot, 'MyCinema', 'CinemaPlayer', 'CinemaPlayer.html'), { query: video });
  return true;
}

function normalizePhotoPayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.paths)) return null;
  const unique = new Map();
  for (const filePath of payload.paths) {
    if (!validPhotoPath(filePath)) continue;
    unique.set(path.resolve(filePath).toLocaleLowerCase(), path.resolve(filePath));
  }
  const paths = [...unique.values()].slice(0, 20000);
  if (!paths.length) return null;
  let index = Math.round(Number(payload.index));
  if (!Number.isFinite(index)) index = 0;
  index = Math.max(0, Math.min(paths.length - 1, index));
  const interval = Math.max(1000, Math.min(60000, Math.round(Number(payload.interval)) || 5000));
  return { paths, index, slideshow: payload.slideshow === true, interval };
}

// Opening a single file acts like Windows Photo Viewer: the viewer queues every
// photo in that file's folder (sorted by name) with the opened file selected.
async function photoOpenPayload(filePath) {
  const target = path.resolve(filePath);
  const folder = path.dirname(target);
  let names = [];
  try {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    names = entries
      .filter(entry => entry.isFile() && isPhotoPath(entry.name))
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }));
  } catch {}
  let paths = names.map(name => path.join(folder, name));
  let index = paths.findIndex(candidate => candidate.toLocaleLowerCase() === target.toLocaleLowerCase());
  if (index < 0) {
    paths = [target, ...paths];
    index = 0;
  }
  // normalizePhotoPayload caps the queue at 20000 entries; keep the opened
  // photo inside that window when a folder holds more.
  const limit = 20000;
  if (paths.length > limit) {
    const start = Math.max(0, Math.min(index - Math.floor(limit / 2), paths.length - limit));
    paths = paths.slice(start, start + limit);
    index -= start;
  }
  return { paths, index };
}

function createPhotoWindow(payload) {
  const data = normalizePhotoPayload(payload);
  if (!data) return false;
  activePhotoPayload = data;
  if (photoWindow && !photoWindow.isDestroyed()) {
    if (photoWindowReady) photoWindow.webContents.send('photo-open', data);
    else pendingPhotoPayload = data;
    if (photoWindow.isMinimized()) photoWindow.restore();
    photoWindow.show();
    photoWindow.focus();
    return true;
  }

  const display = mainWindow && !mainWindow.isDestroyed()
    ? screen.getDisplayMatching(mainWindow.getBounds())
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.max(560, Math.min(1000, area.width - 48));
  const height = Math.max(420, Math.min(720, area.height - 80));
  photoWindowReady = false;
  pendingPhotoPayload = data;
  photoWindowFullscreen = false;
  const window = new BrowserWindow({
    width, height, minWidth: 520, minHeight: 380,
    maxWidth: area.width, maxHeight: area.height,
    x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2),
    frame: false, show: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    title: 'MyPhotos', icon: windowIconPath('photos'), appId: 'com.myplayer.photos',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  photoWindow = window;
  setWindowTaskbarIdentity(window, 'photos');
  window.webContents.on('render-process-gone', (_event, details) => {
    logStabilityEvent('renderer-gone', {
      player: 'photos-viewer',
      reason: details.reason,
      exitCode: details.exitCode
    });
  });
  window.webContents.once('did-finish-load', () => {
    if (window.isDestroyed()) return;
    photoWindowReady = true;
    if (pendingPhotoPayload) {
      window.webContents.send('photo-open', pendingPhotoPayload);
      pendingPhotoPayload = null;
    }
  });
  window.once('ready-to-show', () => window.show());
  window.on('enter-full-screen', () => { if (!window.isDestroyed()) window.webContents.send('photo-fullscreen-changed', photoWindowFullscreen); });
  window.on('leave-full-screen', () => { if (!window.isDestroyed()) window.webContents.send('photo-fullscreen-changed', photoWindowFullscreen); });
  window.once('closed', () => {
    if (photoWindow === window) {
      photoWindow = null;
      photoWindowReady = false;
      pendingPhotoPayload = null;
      activePhotoPayload = null;
      photoWindowFullscreen = false;
    }
  });
  window.loadFile(path.join(sourceRoot, 'MyPhotos', 'PhotoViewer', 'PhotoViewer.html'), { query: { app: 'photos' } });
  return true;
}

async function scanFolder(folder) {
  const tracks = [];
  const pending = [folder];
  while (pending.length) {
    const current = pending.pop();
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) pending.push(fullPath);
      else if (entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase())) {
        tracks.push({ path: fullPath, url: pathToFileURL(fullPath).href, filename: entry.name });
      }
    }
  }
  return tracks.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' }));
}

function watchMusicFolder(folder) {
  const resolved = path.resolve(folder);
  if (musicFolderWatcher && musicFolderWatchPath === resolved) return;
  musicFolderWatcher?.close();
  clearTimeout(musicFolderWatchTimer);
  musicFolderWatchPath = resolved;
  try {
    const watcher = fsSync.watch(resolved, { recursive: true }, () => {
      clearTimeout(musicFolderWatchTimer);
      musicFolderWatchTimer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('music-folder-changed');
      }, 350);
    });
    musicFolderWatcher = watcher;
    watcher.on('error', error => {
      console.warn('MyMusic folder watcher stopped:', error.message);
      watcher.close();
      if (musicFolderWatcher === watcher) {
        musicFolderWatcher = null;
        musicFolderWatchPath = '';
      }
      clearTimeout(musicFolderWatchTimer);
      musicFolderWatchTimer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('music-folder-changed');
      }, 350);
    });
  } catch (error) {
    musicFolderWatcher = null;
    musicFolderWatchPath = '';
    console.warn('Could not watch MyMusic folder:', error.message);
  }
}

ipcMain.handle('choose-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose your music folder', properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return null;
  const folder = result.filePaths[0];
  const tracks = await scanFolder(folder);
  watchMusicFolder(folder);
  return { folder, tracks };
});
ipcMain.handle('scan-folder', async (_event, folder) => {
  if (typeof folder !== 'string') return [];
  const tracks = await scanFolder(folder);
  watchMusicFolder(folder);
  return tracks;
});
ipcMain.handle('track-search-info', async (_event, filePath, includeLyrics = true) => {
  if (typeof filePath !== 'string') return null;
  try {
    const { parseFile } = await import('music-metadata');
    const { common } = await parseFile(filePath, { skipCovers: true, duration: false });
    return {
      title: common.title || '', artist: common.artist || common.albumartist || '', album: common.album || '',
      genre: Array.isArray(common.genre) ? common.genre.join(' ') : '', composer: Array.isArray(common.composer) ? common.composer.join(' ') : common.composer || '',
      year: common.year || '',
      lyrics: includeLyrics === false ? '' : Array.isArray(common.lyrics) ? common.lyrics.map(item => typeof item === 'string' ? item : item?.text || '').join(' ') : ''
    };
  } catch { return null; }
});
// Extensions that Windows associates with video but that, in a media folder,
// are almost always something else (data files, tracker music, raw dumps).
// They stay openable through file association; they are just not indexed.
const libraryExcludedVideoExtensions = new Set(['.dat', '.mod', '.mp2', '.str', '.rec', '.cam', '.tp', '.rv', '.yuv', '.cine', '.drc', '.dsm', '.mpv', '.mpv2', '.nut', '.bik', '.smk', '.roq', '.fli', '.flc']);
const skippedScanFolders = new Set(['node_modules', '$recycle.bin', 'system volume information', '$windows.~bt']);
const MAX_LIBRARY_VIDEOS = 20000;

async function scanVideoFolder(folder) {
  const videos = [];
  const pending = [folder];
  let visited = 0;
  while (pending.length && videos.length < MAX_LIBRARY_VIDEOS) {
    const current = pending.pop();
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { continue; }
    // Give the event loop (and so the UI and any playing video) a turn on
    // very large trees instead of hogging the main process.
    if (++visited % 40 === 0) await new Promise(resolve => setImmediate(resolve));
    for (const entry of entries) {
      const name = entry.name;
      const fullPath = path.join(current, name);
      if (entry.isDirectory()) {
        if (!name.startsWith('.') && !skippedScanFolders.has(name.toLowerCase())) pending.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const extension = path.extname(name).toLowerCase();
      if (!videoExtensions.has(extension) || libraryExcludedVideoExtensions.has(extension)) continue;
      // `.ts` is also TypeScript; real transport streams are never tiny.
      if (extension === '.ts') {
        try { if ((await fs.stat(fullPath)).size < 1024 * 1024) continue; } catch { continue; }
      }
      videos.push({ path: fullPath, folder: current, title: path.basename(name, path.extname(name)), filename: name });
      if (videos.length >= MAX_LIBRARY_VIDEOS) break;
    }
  }
  return videos.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
}

function getPhotoCacheDir() {
  return path.join(app.getPath('userData'), 'photo-cache');
}

const skippedPhotoFolders = new Set(['node_modules', '$recycle.bin', 'system volume information']);
const photoRenditionJobs = new Map();
let activePhotoRenders = 0;
const photoRenderWaiters = [];

function withPhotoRenderSlot(task) {
  if (activePhotoRenders >= 2) {
    // Wait for a slot, then run with the slot that was handed over.
    return new Promise(resolve => photoRenderWaiters.push(resolve)).then(() => runPhotoRender(task));
  }
  activePhotoRenders++;
  return runPhotoRender(task);
}

function runPhotoRender(task) {
  return Promise.resolve().then(task).finally(() => {
    // Hand the slot directly to the next waiter instead of releasing it,
    // otherwise new callers could race in and exceed the limit.
    const next = photoRenderWaiters.shift();
    if (next) next();
    else activePhotoRenders--;
  });
}

async function prunePhotoCache() {
  const directory = getPhotoCacheDir();
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const cutoff = Date.now() - 45 * 24 * 60 * 60 * 1000;
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jpg')) continue;
      try {
        const stat = await fs.stat(path.join(directory, entry.name));
        files.push({ name: entry.name, atime: stat.atimeMs, size: stat.size });
      } catch {}
    }
    const sorted = files.sort((left, right) => left.atime - right.atime);
    let remaining = sorted.length;
    for (const file of sorted) {
      const expired = file.atime < cutoff;
      const overLimit = remaining > 1200;
      if (!expired && !overLimit) break;
      try { await fs.rm(path.join(directory, file.name), { force: true }); remaining--; } catch {}
    }
  } catch {}
}

async function getPhotoRendition(filePath, maxSize, { allowRender = true } = {}) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error('Photo is not a file');
  const key = crypto.createHash('sha1')
    .update(`${filePath.toLocaleLowerCase()}|${Math.round(stat.mtimeMs)}|${stat.size}|${maxSize}|${DECODER_VERSION}`)
    .digest('hex');
  const directory = getPhotoCacheDir();
  const target = path.join(directory, `${key}.jpg`);
  try {
    const existing = await fs.stat(target);
    if (existing.size > 0) return target;
  } catch {}
  // While the gallery is scrolling, only serve renditions that already exist.
  // Decoding a fresh image competes with the compositor and shows up as
  // dropped frames; the renderer asks again once the scroll settles.
  if (!allowRender) return null;
  if (photoRenditionJobs.has(target)) return photoRenditionJobs.get(target);
  const job = withPhotoRenderSlot(async () => {
    try {
      const existing = await fs.stat(target);
      if (existing.size > 0) return target;
    } catch {}
    const { data } = await renderPhotoJpeg(filePath, { maxSize, quality: maxSize <= 640 ? 80 : 84 });
    await fs.mkdir(directory, { recursive: true });
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, data);
    try {
      await fs.rename(temporary, target);
    } catch (error) {
      await fs.rm(temporary, { force: true });
      try { await fs.access(target); } catch { throw error; }
    }
    return target;
  }).finally(() => photoRenditionJobs.delete(target));
  photoRenditionJobs.set(target, job);
  return job;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function scanPhotoFolder(folder) {
  const root = path.resolve(folder);
  const library = /\.photoslibrary$/i.test(root);
  const roots = [root];
  if (library) {
    try {
      const original = path.join(root, 'originals');
      if ((await fs.stat(original)).isDirectory()) roots[0] = original;
    } catch {}
  }
  const found = [];
  const pending = [...roots];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !skippedPhotoFolders.has(entry.name.toLowerCase())) pending.push(path.join(current, entry.name));
      } else if (entry.isFile() && isPhotoPath(entry.name)) {
        const fullPath = path.join(current, entry.name);
        found.push({ fullPath, current, entry });
      }
    }
  }
  const photos = await mapWithConcurrency(found, 32, async ({ fullPath, current, entry }) => {
    try {
      const stat = await fs.stat(fullPath);
      if (!stat.isFile()) return null;
      const extension = path.extname(entry.name).toLowerCase();
      return {
        path: fullPath,
        folder: library ? root : current,
        filename: entry.name,
        title: path.basename(entry.name, extension),
        extension,
        format: formatLabel(extension),
        size: stat.size,
        modifiedAt: stat.mtimeMs
      };
    } catch { return null; }
  });
  const unique = new Map();
  for (const photo of photos) if (photo) unique.set(photo.path.toLocaleLowerCase(), photo);
  return [...unique.values()].sort((left, right) => {
    const folderOrder = left.folder.localeCompare(right.folder, undefined, { numeric: true, sensitivity: 'base' });
    if (folderOrder) return folderOrder;
    if (library) return left.modifiedAt - right.modifiedAt || left.filename.localeCompare(right.filename, undefined, { numeric: true, sensitivity: 'base' });
    return left.filename.localeCompare(right.filename, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function validPhotoPath(filePath) {
  return typeof filePath === 'string' && path.isAbsolute(filePath) && isPhotoPath(filePath);
}

async function photoFileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function samePhotoDirectory(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  return path.resolve(left).toLocaleLowerCase() === path.resolve(right).toLocaleLowerCase();
}

async function uniquePhotoDestination(directory, filename) {
  const extension = path.extname(filename);
  const stem = path.basename(filename, extension);
  let candidate = path.join(directory, filename);
  for (let index = 2; index < 10000; index++) {
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
    candidate = path.join(directory, `${stem} (${index})${extension}`);
  }
  throw new Error('No available file name in the destination folder');
}

async function movePhotoFile(source, destination, overwrite = false) {
  try {
    await fs.rename(source, destination);
  } catch (error) {
    // A move across drives fails with EXDEV; copy first, then remove the source.
    if (error?.code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination, overwrite ? 0 : fsSync.constants.COPYFILE_EXCL);
    await fs.unlink(source);
  }
}

const photoFolderWatchers = new Map();
let photoFolderWatchTimer;

function watchPhotoFolders(folders) {
  const resolved = new Set(
    (Array.isArray(folders) ? folders : [])
      .filter(folder => typeof folder === 'string' && path.isAbsolute(folder))
      .map(folder => path.resolve(folder))
  );
  for (const [folder, watcher] of photoFolderWatchers) {
    if (resolved.has(folder)) continue;
    try { watcher.close(); } catch {}
    photoFolderWatchers.delete(folder);
  }
  for (const folder of resolved) {
    if (photoFolderWatchers.has(folder)) continue;
    try {
      const watcher = fsSync.watch(folder, { recursive: true }, () => {
        clearTimeout(photoFolderWatchTimer);
        photoFolderWatchTimer = setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('photos-changed');
        }, 500);
      });
      watcher.on('error', () => {
        try { watcher.close(); } catch {}
        if (photoFolderWatchers.get(folder) === watcher) photoFolderWatchers.delete(folder);
      });
      photoFolderWatchers.set(folder, watcher);
    } catch (error) {
      console.warn('Could not watch MyPhotos folder:', error.message);
    }
  }
}

function closePhotoFolderWatchers() {
  clearTimeout(photoFolderWatchTimer);
  for (const watcher of photoFolderWatchers.values()) {
    try { watcher.close(); } catch {}
  }
  photoFolderWatchers.clear();
}

ipcMain.handle('choose-photo-folder', async event => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose your photo folders',
    buttonLabel: 'Add folders',
    properties: ['openDirectory', 'multiSelections']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return { folders: result.filePaths };
});
ipcMain.handle('scan-photo-folder', async (event, folder) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof folder !== 'string' || !path.isAbsolute(folder)) return [];
  try { if (!(await fs.stat(folder)).isDirectory()) return []; } catch { return []; }
  return scanPhotoFolder(folder);
});
ipcMain.handle('watch-photo-folders', (event, folders) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  watchPhotoFolders(folders);
  return true;
});
ipcMain.handle('photo-rendition', async (event, filePath, maxSize, options) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== photoWindow?.webContents) return null;
  if (!validPhotoPath(filePath)) return null;
  const size = Number.isFinite(maxSize) ? Math.max(128, Math.min(4096, Math.round(maxSize))) : 2048;
  try {
    const target = await getPhotoRendition(filePath, size, { allowRender: options?.allowRender !== false });
    if (!target) return null;
    return { url: pathToFileURL(target).href, size };
  } catch (error) {
    console.warn('Could not render photo:', error.message);
    return null;
  }
});
ipcMain.handle('photo-metadata', async (event, filePath) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== photoWindow?.webContents) return null;
  if (!validPhotoPath(filePath)) return null;
  try { return await readPhotoMetadata(filePath); } catch { return null; }
});
ipcMain.handle('photo-basic', async (event, filePath) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== photoWindow?.webContents) return null;
  if (!validPhotoPath(filePath)) return null;
  try {
    const stat = await fs.stat(filePath);
    return { size: stat.size, modifiedAt: stat.mtimeMs };
  } catch { return null; }
});
ipcMain.handle('photo-reveal', (event, filePath) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== photoWindow?.webContents) return false;
  if (!validPhotoPath(filePath)) return false;
  try { shell.showItemInFolder(filePath); return true; } catch { return false; }
});
ipcMain.handle('photo-copy', async (event, paths) => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromViewer = photoWindow && !photoWindow.isDestroyed() && event.sender === photoWindow.webContents;
  if (!fromMain && !fromViewer) return { ok: false, count: 0, reason: 'denied' };
  if (process.platform !== 'win32') return { ok: false, count: 0, reason: 'unsupported' };
  const requested = [...new Set((Array.isArray(paths) ? paths : [paths]).filter(validPhotoPath))];
  const files = [];
  for (const filePath of requested) {
    if (await photoFileExists(filePath)) files.push(filePath);
  }
  if (!files.length) return { ok: false, count: 0, reason: 'no-files' };
  const copied = await copyFilesToClipboard(files);
  return copied
    ? { ok: true, count: files.length }
    : { ok: false, count: files.length, reason: 'clipboard-failed' };
});

ipcMain.handle('photo-clipboard-files', async event => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromViewer = photoWindow && !photoWindow.isDestroyed() && event.sender === photoWindow.webContents;
  if (!fromMain && !fromViewer) return [];
  if (process.platform !== 'win32') return [];
  const files = await readClipboardFiles();
  const photos = [];
  for (const filePath of files) {
    if (!validPhotoPath(filePath)) continue;
    if (await photoFileExists(filePath)) photos.push(filePath);
  }
  return photos;
});

ipcMain.handle('photo-share', async (event, paths) => {
  const fromMain = event.sender === mainWindow?.webContents;
  const fromViewer = event.sender === photoWindow?.webContents;
  if (!fromMain && !fromViewer) return { ok: false, count: 0, reason: 'denied' };
  if (process.platform !== 'win32') return { ok: false, count: 0, reason: 'unsupported' };
  const requested = [...new Set((Array.isArray(paths) ? paths : [paths]).filter(validPhotoPath))];
  const files = [];
  for (const filePath of requested) {
    if (await photoFileExists(filePath)) files.push(filePath);
  }
  if (!files.length) return { ok: false, count: 0, reason: 'no-files' };
  const owner = BrowserWindow.fromWebContents(event.sender);
  let anchor = { x: 200, y: 200 };
  if (owner && !owner.isDestroyed()) {
    const bounds = owner.getBounds();
    anchor = screen.dipToScreenPoint({
      x: Math.round(bounds.x + bounds.width / 2),
      y: Math.round(bounds.y + bounds.height / 3)
    });
  }
  const title = files.length === 1 ? path.basename(files[0]) : `${files.length} photos`;
  const result = await shareFiles({ files, anchor, title });
  return { ...result, count: files.length, missing: requested.length - files.length };
});
ipcMain.handle('photo-trash', async (event, paths) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== photoWindow?.webContents) {
    return { trashed: [], failed: [] };
  }
  const list = [...new Set((Array.isArray(paths) ? paths : [paths]).filter(validPhotoPath))];
  const trashed = [];
  const failed = [];
  for (const filePath of list) {
    try {
      await shell.trashItem(filePath);
      trashed.push(filePath);
      for (const key of photoMetadataCache.keys()) {
        if (key.startsWith(`${filePath}|`)) photoMetadataCache.delete(key);
      }
    } catch (error) {
      console.warn('Could not move photo to the Recycle Bin:', error.message);
      failed.push(filePath);
    }
  }
  if (trashed.length && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('photos-changed');
  return { trashed, failed };
});
ipcMain.handle('choose-photo-destination', async event => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromViewer = photoWindow && !photoWindow.isDestroyed() && event.sender === photoWindow.webContents;
  if (!fromMain && !fromViewer) return null;
  const parent = fromViewer ? photoWindow : mainWindow;
  const result = await dialog.showOpenDialog(parent, {
    title: 'Choose a destination folder',
    buttonLabel: 'Choose folder',
    properties: ['openDirectory']
  });
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
});
ipcMain.handle('photo-transfer-scan', async (event, payload) => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromViewer = photoWindow && !photoWindow.isDestroyed() && event.sender === photoWindow.webContents;
  if (!fromMain && !fromViewer) return null;
  const destination = typeof payload?.destination === 'string' && path.isAbsolute(payload.destination)
    ? path.resolve(payload.destination)
    : '';
  if (!destination) return null;
  try { if (!(await fs.stat(destination)).isDirectory()) return null; } catch { return null; }
  const list = [...new Set((Array.isArray(payload?.paths) ? payload.paths : []).filter(validPhotoPath))];
  const ready = [];
  const conflicts = [];
  const blocked = [];
  const claimed = new Map();
  for (const source of list) {
    if (samePhotoDirectory(path.dirname(source), destination)) {
      blocked.push({ source, reason: 'same-folder' });
      continue;
    }
    let stat;
    try { stat = await fs.stat(source); } catch {
      blocked.push({ source, reason: 'missing' });
      continue;
    }
    if (!stat.isFile()) {
      blocked.push({ source, reason: 'missing' });
      continue;
    }
    const name = path.basename(source);
    const target = path.join(destination, name);
    const nameKey = name.toLocaleLowerCase();
    let existing = null;
    try {
      const targetStat = await fs.stat(target);
      existing = { path: target, size: targetStat.size, modifiedAt: targetStat.mtimeMs, duplicate: false };
    } catch {
      // Another selected photo already claims this file name, so moving both
      // would silently overwrite one of them. Treat it as a conflict too.
      if (claimed.has(nameKey)) {
        existing = { path: target, size: 0, modifiedAt: 0, duplicate: true, source: claimed.get(nameKey) };
      }
    }
    if (existing) {
      conflicts.push({ source, name, target, existing });
      continue;
    }
    claimed.set(nameKey, source);
    ready.push({ source, name, target });
  }
  return { destination, ready, conflicts, blocked };
});
ipcMain.handle('photo-transfer', async (event, payload) => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromViewer = photoWindow && !photoWindow.isDestroyed() && event.sender === photoWindow.webContents;
  if (!fromMain && !fromViewer) return null;
  const mode = payload?.mode === 'copy' ? 'copy' : 'move';
  const onConflict = payload?.onConflict === 'replace' || payload?.onConflict === 'skip'
    ? payload.onConflict
    : 'keep-both';
  const destination = typeof payload?.destination === 'string' && path.isAbsolute(payload.destination)
    ? path.resolve(payload.destination)
    : '';
  if (!destination) return null;
  try { if (!(await fs.stat(destination)).isDirectory()) return null; } catch { return null; }
  const list = [...new Set((Array.isArray(payload?.paths) ? payload.paths : []).filter(validPhotoPath))];
  const items = [];
  const failed = [];
  const skipped = [];
  const total = list.length;
  let done = 0;
  const report = name => {
    done++;
    if (!event.sender.isDestroyed()) event.sender.send('photo-transfer-progress', { done, total, name });
  };
  if (!event.sender.isDestroyed()) event.sender.send('photo-transfer-progress', { done: 0, total, name: '' });
  for (const source of list) {
    const name = path.basename(source);
    try {
      if (samePhotoDirectory(path.dirname(source), destination)) {
        failed.push({ source, reason: 'same-folder' });
        report(name);
        continue;
      }
      const targetPath = path.join(destination, name);
      const exists = await photoFileExists(targetPath);
      if (exists && onConflict === 'skip') {
        skipped.push({ source, target: targetPath });
        report(name);
        continue;
      }
      let target = targetPath;
      if (exists && onConflict === 'keep-both') target = await uniquePhotoDestination(destination, name);
      if (mode === 'move') await movePhotoFile(source, target, exists && onConflict === 'replace');
      else await fs.copyFile(source, target, exists && onConflict === 'replace' ? 0 : fsSync.constants.COPYFILE_EXCL);
      items.push({ source, target, replaced: exists && onConflict === 'replace' });
      for (const key of photoMetadataCache.keys()) {
        if (key.startsWith(`${source}|`)) photoMetadataCache.delete(key);
      }
    } catch (error) {
      console.warn(`Could not ${mode} photo:`, error.message);
      failed.push({ source, reason: error?.code || 'failed' });
    }
    report(name);
  }
  if (items.length && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('photos-changed');
  return { mode, destination, items, failed, skipped };
});
ipcMain.handle('open-photo-window', (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  return createPhotoWindow(payload);
});
ipcMain.handle('photo-window-payload', event => {
  if (!photoWindow || photoWindow.isDestroyed() || event.sender !== photoWindow.webContents) return null;
  return activePhotoPayload;
});
ipcMain.handle('photo-data', async (event, filePath, maxSize) => {
  if (!photoWindow || photoWindow.isDestroyed() || event.sender !== photoWindow.webContents) return null;
  if (!validPhotoPath(filePath)) return null;
  const size = Number.isFinite(maxSize) ? Math.max(512, Math.min(4096, Math.round(maxSize))) : 4096;
  try {
    const target = await getPhotoRendition(filePath, size);
    return await fs.readFile(target);
  } catch (error) {
    console.warn('Could not read photo for editing:', error.message);
    return null;
  }
});
ipcMain.handle('set-photo-fullscreen', async (event, fullscreen) => {
  if (!photoWindow || photoWindow.isDestroyed() || event.sender !== photoWindow.webContents || typeof fullscreen !== 'boolean') return false;
  const window = photoWindow;
  if (fullscreen === photoWindowFullscreen || geometryBusy.has(window)) return photoWindowFullscreen;
  geometryBusy.add(window);
  try {
    if (process.platform === 'win32') {
      if (fullscreen) {
        photoWindowRestoreBounds = window.getBounds();
        photoWindowRestoreMaxSize = window.getMaximumSize();
        // The photo viewer fills the work area instead of covering the Windows
        // taskbar. Only the cinema player hides the taskbar.
        const area = screen.getDisplayMatching(window.getBounds()).workArea;
        await changeWindowGeometry(window, () => {
          window.setMaximumSize(area.width, area.height);
          window.setBounds(area);
        }, area);
      } else {
        const bounds = photoWindowRestoreBounds;
        const maxSize = photoWindowRestoreMaxSize;
        await changeWindowGeometry(window, () => {
          if (bounds) window.setBounds(bounds);
          if (maxSize) window.setMaximumSize(maxSize[0], maxSize[1]);
        }, bounds);
        photoWindowRestoreBounds = null;
        photoWindowRestoreMaxSize = null;
      }
    } else {
      window.setFullScreen(fullscreen);
    }
    if (window.isDestroyed()) return false;
    photoWindowFullscreen = fullscreen;
    window.webContents.send('photo-fullscreen-changed', photoWindowFullscreen);
    return photoWindowFullscreen;
  } finally {
    geometryBusy.delete(window);
  }
});
async function savePhotoEditToDisk(event, filePath, data, format, mode) {
  if (!photoWindow || event.sender !== photoWindow.webContents || !validPhotoPath(filePath)) return null;
  if (format !== 'jpeg' && format !== 'png' && format !== 'webp') return null;
  let buffer = null;
  if (Buffer.isBuffer(data)) buffer = data;
  else if (data instanceof ArrayBuffer) buffer = Buffer.from(data);
  else if (ArrayBuffer.isView(data)) buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (!buffer || buffer.length < 128 || buffer.length > 120 * 1024 * 1024) return null;
  const jpegValid = format === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const pngValid = format === 'png' && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webpValid = format === 'webp' && buffer.length > 16
    && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (!jpegValid && !pngValid && !webpValid) return null;
  const directory = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const extension = format === 'png' ? 'png' : format === 'webp' ? 'webp' : 'jpg';
  if (mode === 'overwrite') {
    // Only rewrite the original when the container we encoded matches the file
    // that is already on disk, so a .jpg never ends up holding PNG bytes.
    const originalExtension = path.extname(filePath).toLowerCase();
    const originalFormat = originalExtension === '.png' ? 'png'
      : originalExtension === '.webp' ? 'webp'
      : ['.jpg', '.jpeg', '.jpe', '.jfif'].includes(originalExtension) ? 'jpeg' : '';
    if (!originalFormat || originalFormat !== format) return null;
    const temp = path.join(directory, `.${base}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fs.writeFile(temp, buffer);
      await fs.rename(temp, filePath);
      return filePath;
    } catch (error) {
      console.warn('Could not replace photo:', error.message);
      try { await fs.unlink(temp); } catch {}
      return null;
    }
  }
  try {
    for (let attempt = 1; attempt < 1000; attempt++) {
      const candidate = path.join(directory, `${base}-edited${attempt === 1 ? '' : `-${attempt}`}.${extension}`);
      try { await fs.access(candidate); continue; } catch {}
      await fs.writeFile(candidate, buffer);
      return candidate;
    }
  } catch (error) {
    console.warn('Could not save edited photo:', error.message);
  }
  return null;
}
ipcMain.handle('save-photo-edit', async (event, filePath, data, format, mode) => {
  const saved = await savePhotoEditToDisk(event, filePath, data, format, mode);
  // Tell the gallery right away; waiting for the folder watcher is slow and
  // not reliable, which left edited photos missing until a manual refresh.
  if (saved && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('photos-changed', { paths: [saved], replaced: mode === 'overwrite' });
  }
  return saved;
});
ipcMain.handle('choose-video-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose your video folder', properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return null;
  const folder = result.filePaths[0];
  return { folder };
});
ipcMain.handle('scan-video-folder', async (_event, folder) => typeof folder === 'string' ? scanVideoFolder(folder) : []);
ipcMain.handle('open-default-apps', async (event, kind) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !['audio', 'video', 'image'].includes(kind)) return false;
  const expectedMode = kind === 'video' ? 'cinema' : kind === 'image' ? 'photos' : 'music';
  if (launchMode !== expectedMode) return false;
  if (!app.isPackaged || process.platform !== 'win32') return false;
  const registeredAppUser = kind === 'audio' ? 'MyMusic' : kind === 'video' ? 'MyCinema' : 'MyPhotos';
  try {
    await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${registeredAppUser}`);
    return true;
  } catch { return false; }
});
ipcMain.handle('open-video-window', async (event, filePath, title) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof filePath !== 'string' || !path.isAbsolute(filePath) || !videoExtensions.has(path.extname(filePath).toLowerCase())) return false;
  try { if (!(await fs.stat(filePath)).isFile()) return false; } catch { return false; }
  return createVideoWindow(filePath, typeof title === 'string' ? title.slice(0, 180) : path.basename(filePath));
});
ipcMain.handle('video-resume-get', async (event, filePath) => {
  const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
  const fromVideo = videoWindow && !videoWindow.isDestroyed() && event.sender === videoWindow.webContents;
  if ((!fromMain && !fromVideo) || !validVideoPath(filePath)) return null;
  const entries = await getVideoResumeEntries();
  return entries.get(path.resolve(filePath).toLocaleLowerCase()) || null;
});
ipcMain.handle('video-resume-save', async (event, filePath, position, duration) => {
  if (!videoWindow || event.sender !== videoWindow.webContents || !validVideoPath(filePath) || !Number.isFinite(position) || !Number.isFinite(duration) || position < 0 || duration <= 0 || duration > 604800 || position > duration) return false;
  return saveVideoResumePosition(filePath, position, duration);
});
ipcMain.handle('cinema-volume-boost-get', async event => {
  if (event.sender !== mainWindow?.webContents && event.sender !== videoWindow?.webContents) return false;
  await loadCinemaSettings();
  return cinemaVolumeBoostEnabled;
});
ipcMain.handle('cinema-volume-boost-set', async (event, enabled) => {
  const fromMain = mainWindow && event.sender === mainWindow.webContents;
  const fromPlayer = videoWindow && !videoWindow.isDestroyed() && event.sender === videoWindow.webContents;
  if ((!fromMain && !fromPlayer) || typeof enabled !== 'boolean') return false;
  if (!await saveCinemaSettings({ allowVolumeBoost: enabled })) return false;
  cinemaVolumeBoostEnabled = enabled;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cinema-volume-boost-changed', enabled);
  if (videoWindow && !videoWindow.isDestroyed()) videoWindow.webContents.send('cinema-volume-boost-changed', enabled);
  return true;
});
ipcMain.handle('cinema-tap-toggle-get', async event => {
  if (event.sender !== mainWindow?.webContents && event.sender !== videoWindow?.webContents) return false;
  await loadCinemaSettings();
  return cinemaTapToggleEnabled;
});
ipcMain.handle('cinema-tap-toggle-set', async (event, enabled) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof enabled !== 'boolean') return false;
  if (!await saveCinemaSettings({ tapToToggle: enabled })) return false;
  cinemaTapToggleEnabled = enabled;
  if (videoWindow && !videoWindow.isDestroyed()) videoWindow.webContents.send('cinema-tap-toggle-changed', enabled);
  return true;
});
ipcMain.handle('caption-status', event => {
  if (!captionEventAllowed(event)) return { available: false, reason: 'Live captions are unavailable right now.', models: [] };
  return getCaptionEngine().status();
});
ipcMain.handle('caption-model-download', async (event, params) => {
  if (!captionEventAllowed(event)) throw new Error('Live captions are unavailable right now.');
  return getCaptionEngine().downloadModel(params?.model, event.sender);
});
ipcMain.handle('caption-model-cancel', event => {
  if (!captionEventAllowed(event)) return false;
  return getCaptionEngine().cancelDownload();
});
ipcMain.handle('caption-model-delete', async (event, params) => {
  if (!captionEventAllowed(event)) throw new Error('Live captions are unavailable right now.');
  return getCaptionEngine().deleteModel(params?.model);
});
ipcMain.handle('captions-start', (event, params) => {
  if (!captionVideoAllowed(event)) throw new Error('Live captions only run while a video is playing.');
  return getCaptionEngine().start(params || {}, event.sender);
});
ipcMain.handle('captions-playhead', (event, params) => {
  if (!captionVideoAllowed(event)) return false;
  return getCaptionEngine().updatePlayhead(params || {});
});
ipcMain.handle('captions-stop', event => {
  if (!captionEventAllowed(event)) return false;
  return getCaptionEngine().stop();
});
ipcMain.handle('set-video-aspect', (event, width, height) => {
  if (!videoWindow || videoWindow.isDestroyed() || event.sender !== videoWindow.webContents || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 10000 || height > 10000) return false;
  const aspect = width / height;
  if (aspect < 0.5 || aspect > 3) return false;
  if (videoWindowFullscreen) return true;
  const bounds = videoWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const maxWidth = Math.max(320, Math.min(area.width - 32, 1440));
  const maxHeight = Math.max(180, Math.min(area.height - 64, 900));
  // Keep the player at its current size and only fit the new aspect ratio
  // inside it; opening a video must never grow the small player window.
  const fitWidth = Math.min(bounds.width, maxWidth);
  const fitHeight = Math.min(bounds.height, maxHeight);
  let newWidth = fitWidth;
  let newHeight = newWidth / aspect;
  if (newHeight > fitHeight) { newHeight = fitHeight; newWidth = newHeight * aspect; }
  videoWindow.setAspectRatio(aspect);
  const resized = Math.abs(newWidth - bounds.width) >= 1 || Math.abs(newHeight - bounds.height) >= 1;
  if (resized) {
    // One call: resizing and then repositioning separately makes the window
    // visibly slide sideways when a video of a different shape opens.
    const nextWidth = Math.round(newWidth);
    const nextHeight = Math.round(newHeight);
    let x = area.x + Math.round((area.width - nextWidth) / 2);
    let y = area.y + Math.round((area.height - nextHeight) / 2);
    if (videoWindowShrunk) {
      // The mini player keeps its place instead of jumping to screen center.
      x = Math.round(bounds.x + (bounds.width - nextWidth) / 2);
      y = Math.round(bounds.y + (bounds.height - nextHeight) / 2);
      x = Math.max(area.x, Math.min(area.x + area.width - nextWidth, x));
      y = Math.max(area.y, Math.min(area.y + area.height - nextHeight, y));
    }
    videoWindow.setBounds({ x, y, width: nextWidth, height: nextHeight });
  }
  return true;
});
ipcMain.handle('get-video-shrunk', event => Boolean(videoWindow && !videoWindow.isDestroyed() && event.sender === videoWindow.webContents && videoWindowShrunk));
ipcMain.handle('set-video-shrunk', async (event, shrunk) => {
  if (!videoWindow || videoWindow.isDestroyed() || event.sender !== videoWindow.webContents || typeof shrunk !== 'boolean') return false;
  if (geometryBusy.has(videoWindow)) return videoWindowShrunk;
  if (shrunk === videoWindowShrunk) return videoWindowShrunk;
  const window = videoWindow;
  geometryBusy.add(window);
  try {
    if (shrunk) {
      const fromFullscreen = videoWindowFullscreen;
      // In fullscreen the current bounds are the display; the normal-player
      // bounds saved when fullscreen started are the ones to restore later.
      const bounds = fromFullscreen ? (videoWindowRestoreBounds || window.getBounds()) : window.getBounds();
      const fullscreenMaxSize = videoWindowRestoreMaxSize;
      const area = screen.getDisplayMatching(bounds).workArea;
      const aspect = bounds.width / bounds.height;
      // A compact mini player (another 10% larger), keeping the video's shape.
      let width = Math.max(320, Math.round(area.width * 0.2735));
      let height = Math.round(width / aspect);
      if (height < 180) {
        height = 180;
        width = Math.round(height * aspect);
      }
      if (width > area.width) {
        width = area.width;
        height = Math.round(width / aspect);
      }
      if (height > area.height) {
        height = area.height;
        width = Math.round(height * aspect);
      }
      const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(bounds.x + (bounds.width - width) / 2)));
      const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(bounds.y + (bounds.height - height) / 2)));
      videoWindowPreShrinkBounds = bounds;
      // Leaving fullscreen happens inside the fade, so I goes straight from
      // fullscreen to the mini player without a normal-player stop in between.
      const animated = await transitionWindowWithFade(window, { x, y, width, height }, 120, 170, fromFullscreen ? () => {
        if (process.platform === 'win32') {
          window.setAlwaysOnTop(false);
          window.setFullScreen(false);
          window.setKiosk(false);
          if (fullscreenMaxSize) window.setMaximumSize(fullscreenMaxSize[0], fullscreenMaxSize[1]);
        } else {
          window.setFullScreen(false);
          window.setAlwaysOnTop(false);
        }
        videoWindowFullscreen = false;
        videoWindowRestoreBounds = null;
        videoWindowRestoreMaxSize = null;
        if (!window.isDestroyed()) window.webContents.send('video-fullscreen-changed', false);
      } : null);
      if (!animated) return videoWindowShrunk;
      videoWindowShrunk = true;
      // A mini player floats above other windows until it is restored.
      window.setAlwaysOnTop(true, 'floating');
      window.moveTop();
    } else {
      const restore = videoWindowPreShrinkBounds;
      window.setAlwaysOnTop(false);
      if (restore) {
        const area = screen.getDisplayMatching(restore).workArea;
        const width = Math.min(restore.width, area.width);
        const height = Math.min(restore.height, area.height);
        const x = Math.max(area.x, Math.min(area.x + area.width - width, restore.x));
        const y = Math.max(area.y, Math.min(area.y + area.height - height, restore.y));
        const animated = await transitionWindowWithFade(window, { x, y, width, height });
        if (!animated) return videoWindowShrunk;
      }
      videoWindowPreShrinkBounds = null;
      videoWindowShrunk = false;
    }
    return videoWindowShrunk;
  } finally {
    geometryBusy.delete(window);
  }
});
ipcMain.handle('set-video-fullscreen', async (event, fullscreen) => {
  if (!videoWindow || videoWindow.isDestroyed() || event.sender !== videoWindow.webContents || typeof fullscreen !== 'boolean') return false;
  const window = videoWindow;
  if (fullscreen === videoWindowFullscreen || geometryBusy.has(window)) return videoWindowFullscreen;
  geometryBusy.add(window);
  try {
    // Entering fullscreen from the mini player goes straight to the display:
    // no intermediate restore to the normal player window on the way.
    const fromShrunk = fullscreen && videoWindowShrunk;
    if (process.platform === 'win32') {
      if (fullscreen) {
        videoWindowRestoreBounds = fromShrunk ? (videoWindowPreShrinkBounds || window.getBounds()) : window.getBounds();
        videoWindowRestoreMaxSize = window.getMaximumSize();
        const displayBounds = screen.getDisplayMatching(window.getBounds()).bounds;
        await changeWindowGeometry(window, () => {
          if (fromShrunk) {
            videoWindowShrunk = false;
            videoWindowPreShrinkBounds = null;
          }
          window.setMaximumSize(displayBounds.width, displayBounds.height);
          videoWindowFullscreen = true;
          window.setKiosk(true);
          window.setFullScreen(true);
          window.setAlwaysOnTop(true, 'screen-saver');
          window.moveTop();
        }, displayBounds);
      } else {
        const bounds = videoWindowRestoreBounds;
        const maxSize = videoWindowRestoreMaxSize;
        await changeWindowGeometry(window, () => {
          videoWindowFullscreen = false;
          window.setAlwaysOnTop(videoWindowShrunk, videoWindowShrunk ? 'floating' : 'normal');
          window.setFullScreen(false);
          window.setKiosk(false);
          // Bounds first, smaller maximum size second (see setMainWindowFullscreen).
          if (bounds) window.setBounds(bounds);
          if (maxSize) window.setMaximumSize(maxSize[0], maxSize[1]);
        }, bounds);
        videoWindowRestoreBounds = null;
        videoWindowRestoreMaxSize = null;
      }
    } else {
      if (fromShrunk) {
        videoWindowShrunk = false;
        videoWindowPreShrinkBounds = null;
      }
      videoWindowFullscreen = fullscreen;
      window.setFullScreen(fullscreen);
      if (fullscreen) {
        window.setBounds(screen.getDisplayMatching(window.getBounds()).bounds);
        window.setAlwaysOnTop(true, 'screen-saver');
        window.moveTop();
      } else window.setAlwaysOnTop(videoWindowShrunk, videoWindowShrunk ? 'floating' : 'normal');
    }
    if (window.isDestroyed()) return false;
    if (fromShrunk) window.webContents.send('video-shrunk-changed', false);
    window.webContents.send('video-fullscreen-changed', videoWindowFullscreen);
    return videoWindowFullscreen;
  } finally {
    geometryBusy.delete(window);
  }
});
ipcMain.handle('set-window-fullscreen', async (event, fullscreen) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || typeof fullscreen !== 'boolean') return false;
  return setMainWindowFullscreen(fullscreen);
});
ipcMain.handle('get-window-fullscreen', event => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && mainWindowFullscreen));
ipcMain.handle('set-app-mode', (_event, mode) => {  const presets = {
    music: { ...MUSIC_WINDOW_PRESET, title: 'MyMusic' },
    cinema: { width: 1000, height: 720, minWidth: 640, minHeight: 520, maxWidth: 1500, maxHeight: 1100, title: 'MyCinema' },
    photos: { width: 1000, height: 720, minWidth: 640, minHeight: 520, maxWidth: 1500, maxHeight: 1100, title: 'MyPhotos' }
  };
  const preset = presets[mode];
  if (!mainWindow || !preset) return false;
  mainWindowMiniMode = false;
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
  const [x, y] = mainWindow.getPosition();
  mainWindow.setAlwaysOnTop(false);
  mainWindow.setMaximizable(true);
  mainWindow.setResizable(true);
  mainWindow.webContents.setZoomFactor(mode === 'music' ? MUSIC_UI_SCALE : 1);
  mainWindow.setMinimumSize(preset.minWidth, preset.minHeight);
  mainWindow.setMaximumSize(preset.maxWidth, preset.maxHeight);
  mainWindow.setSize(preset.width, preset.height);
  mainWindow.setPosition(Math.max(area.x, Math.min(x, area.x + area.width - preset.width)), Math.max(area.y, Math.min(y, area.y + area.height - preset.height)));
  mainWindow.setTitle(preset.title);
  return true;
});
ipcMain.handle('track-info', async (_event, filePath) => {
  if (typeof filePath !== 'string') return null;
  let metadata;
  try {
    const { parseFile } = await import('music-metadata');
    metadata = await parseFile(filePath, { skipCovers: false, duration: true });
  } catch {}
  const picture = metadata?.common.picture?.[0];
  let artwork = picture?.data?.length
    ? `data:${picture.format?.startsWith('image/') ? picture.format : 'image/jpeg'};base64,${Buffer.from(picture.data).toString('base64')}`
    : null;
  if (!artwork) {
    try {
      const directory = path.dirname(filePath);
      const imageTypes = new Map([['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp'], ['.avif', 'image/avif']]);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const cover = entries.find(entry => entry.isFile() && /^(cover|folder|album|front)\.(jpg|jpeg|png|webp|avif)$/i.test(entry.name));
      if (cover) artwork = `data:${imageTypes.get(path.extname(cover.name).toLowerCase())};base64,${(await fs.readFile(path.join(directory, cover.name))).toString('base64')}`;
    } catch {}
  }
  return {
    title: metadata?.common.title || path.basename(filePath, path.extname(filePath)),
    artist: metadata?.common.artist || metadata?.common.albumartist || 'Unknown artist',
    album: metadata?.common.album || '', duration: metadata?.format.duration || 0,
    artwork
  };
});
ipcMain.handle('get-mini-mode', event => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && mainWindowMiniMode));
ipcMain.handle('set-mini-mode', (event, mini) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || typeof mini !== 'boolean') return false;
  miniQueueShift = 0;
  const width = mini ? MINI_WINDOW.width : MUSIC_WINDOW_PRESET.width;
  const height = mini ? MINI_WINDOW.height : MUSIC_WINDOW_PRESET.height;
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
  const target = {
    x: area.x + Math.round((area.width - width) / 2),
    y: mini ? area.y + 18 : area.y + Math.round((area.height - height) / 2),
    width,
    height
  };
  const matchesTargetSize = bounds => Math.abs(bounds.width - width) <= 8 && Math.abs(bounds.height - height) <= 8;
  try {
    mainWindow.setAlwaysOnTop(mini);
    mainWindow.setMaximizable(!mini);
    mainWindow.setResizable(false);
    mainWindow.setMinimumSize(200, 60);
    mainWindow.setMaximumSize(area.width, area.height);
    mainWindow.webContents.setZoomFactor(mini ? 1 : MUSIC_UI_SCALE);
    mainWindow.setBounds(target);
    mainWindow.setResizable(!mini);
    mainWindow.setMinimumSize(mini ? MINI_WINDOW.width : MUSIC_WINDOW_PRESET.minWidth, mini ? MINI_WINDOW.height : MUSIC_WINDOW_PRESET.minHeight);
    mainWindow.setMaximumSize(mini ? MINI_WINDOW.width : MUSIC_WINDOW_PRESET.maxWidth, mini ? MINI_WINDOW.height + MINI_WINDOW.queueExtra : MUSIC_WINDOW_PRESET.maxHeight);
    const bounds = mainWindow.getBounds();
    if (!matchesTargetSize(bounds)) throw new Error(`Unexpected window size ${bounds.width}x${bounds.height}; expected about ${width}x${height}`);
    mainWindowMiniMode = mini;
  } catch (error) {
    const bounds = mainWindow.getBounds();
    if (!matchesTargetSize(bounds)) {
      console.error('Could not apply MyMusic window mode:', error);
      throw error;
    }
    mainWindowMiniMode = mini;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return mini;
});
ipcMain.handle('set-mini-queue', (event, open) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !mainWindowMiniMode) return false;
  const bounds = mainWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const height = MINI_WINDOW.height + (open ? MINI_WINDOW.queueExtra : 0);
  let y = bounds.y;
  if (open) {
    // Near the bottom of the screen, slide the window up so the queue stays visible.
    miniQueueShift = Math.max(0, bounds.y + height - (area.y + area.height));
    y = bounds.y - miniQueueShift;
  } else {
    y = bounds.y + miniQueueShift;
    miniQueueShift = 0;
  }
  mainWindow.setBounds({ x: bounds.x, y, width: MINI_WINDOW.width, height });
  return true;
});
ipcMain.on('window-close', event => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return;
  // Keep the reference until 'closed' fires so late IPC (resume saves) from the
  // closing player is still accepted and a quick re-open is queued, not lost.
  if (window === videoWindow) videoWindowClosing = true;
  if (window === photoWindow) photoWindow = null;
  window.close();
});
ipcMain.on('window-minimize', event => BrowserWindow.fromWebContents(event.sender)?.minimize());

// In-app updates. Only packaged (installed) builds can update themselves; a
// development run from source simply skips this.
let updateDialogOpen = false;
let manualUpdateCheck = false;
let checkingForUpdate = false;
let updateReadyVersion = '';
let updateStatus = { state: 'idle' };
let pendingUpdatePrompt = null;
let updatePromptCounter = 0;
let updateDownloading = false;
let updateDownloadPercent = 0;

function sendUpdateStatus(status) {
  updateStatus = status;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-status', status);
}

// Updates ask through a small in-app window instead of a native Windows
// dialog. The renderer answers over IPC with "download", "install" or "later";
// a closed window or five minutes of silence is treated as "later".
function promptInAppUpdate(payload) {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents) return Promise.resolve('later');
  if (pendingUpdatePrompt) pendingUpdatePrompt.finish('later');
  const host = mainWindow;
  const id = ++updatePromptCounter;
  if (host.isMinimized()) host.restore();
  host.show();
  host.focus();
  return new Promise(resolve => {
    let timer;
    const finish = action => {
      if (pendingUpdatePrompt?.id === id) pendingUpdatePrompt = null;
      clearTimeout(timer);
      if (!host.isDestroyed()) host.removeListener('closed', onClosed);
      resolve(action);
    };
    const onClosed = () => finish('later');
    host.once('closed', onClosed);
    timer = setTimeout(() => finish('later'), 5 * 60 * 1000);
    pendingUpdatePrompt = { id, finish };
    try {
      host.webContents.send('update-prompt', { id, ...payload });
    } catch {
      finish('later');
    }
  });
}

async function promptToDownloadUpdate(info) {
  if (updateDialogOpen) return;
  updateDialogOpen = true;
  try {
    const action = await promptInAppUpdate({
      kind: 'available',
      version: info.version,
      currentVersion: app.getVersion()
    });
    if (action !== 'download') return;
    // Do not await the download here: the restart prompt must be free to open
    // as soon as `update-downloaded` fires.
    sendUpdateStatus({ state: 'downloading', version: info.version, percent: 0 });
    updateDownloading = true;
    updateDownloadPercent = 0;
    autoUpdater.downloadUpdate().catch(error => {
      updateDownloading = false;
      sendUpdateStatus({ state: 'error', message: error?.message || String(error) });
      logStabilityEvent('update-download-error', { message: error?.message || String(error) });
    });
  } finally {
    updateDialogOpen = false;
  }
}

async function promptToRestartForUpdate(info) {
  if (updateDialogOpen) return;
  updateDialogOpen = true;
  try {
    const action = await promptInAppUpdate({
      kind: 'downloaded',
      version: info.version,
      currentVersion: app.getVersion()
    });
    if (action === 'install') setImmediate(() => autoUpdater.quitAndInstall(true, true));
  } finally {
    updateDialogOpen = false;
  }
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => {
    if (manualUpdateCheck) sendUpdateStatus({ state: 'checking' });
  });
  autoUpdater.on('update-available', info => {
    checkingForUpdate = false;
    // Already downloaded this exact version (the user picked Later), so there
    // is nothing to fetch again.
    if (updateReadyVersion && info.version === updateReadyVersion) {
      if (manualUpdateCheck) {
        manualUpdateCheck = false;
        sendUpdateStatus({ state: 'ready', version: info.version });
      }
      return;
    }
    updateReadyVersion = '';
    if (manualUpdateCheck) {
      sendUpdateStatus({ state: 'downloading', version: info.version, percent: 0 });
      updateDownloading = true;
      updateDownloadPercent = 0;
      autoUpdater.downloadUpdate().catch(error => {
        manualUpdateCheck = false;
        updateDownloading = false;
        sendUpdateStatus({ state: 'error', message: error?.message || String(error) });
        logStabilityEvent('update-download-error', { message: error?.message || String(error) });
      });
      return;
    }
    void promptToDownloadUpdate(info);
  });
  autoUpdater.on('update-not-available', info => {
    checkingForUpdate = false;
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      sendUpdateStatus({ state: 'current', version: info?.version || app.getVersion() });
    }
  });
  autoUpdater.on('download-progress', progress => {
    updateDownloadPercent = progress.percent;
    sendUpdateStatus({
      state: 'downloading',
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total
    });
  });
  autoUpdater.on('update-downloaded', info => {
    updateReadyVersion = info.version;
    updateDownloading = false;
    manualUpdateCheck = false;
    sendUpdateStatus({ state: 'ready', version: info.version });
    void promptToRestartForUpdate(info);
  });
  autoUpdater.on('error', error => {
    checkingForUpdate = false;
    updateDownloading = false;
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      sendUpdateStatus({ state: 'error', message: error?.message || String(error) });
    }
    logStabilityEvent('update-error', { message: error?.message || String(error) });
  });

  // Check after the window opens so a slow network never delays startup.
  setTimeout(() => {
    if (checkingForUpdate || manualUpdateCheck || updateStatus.state === 'ready') return;
    checkingForUpdate = true;
    autoUpdater.checkForUpdates()
      .catch(error => logStabilityEvent('update-check-error', { message: error?.message || String(error) }))
      .finally(() => { checkingForUpdate = false; });
  }, 4000);
}

ipcMain.handle('app-info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  platform: process.platform,
  arch: process.arch,
  packaged: app.isPackaged
}));
ipcMain.handle('get-update-status', () => updateStatus);
ipcMain.handle('check-for-updates', async event => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, reason: 'window' };
  if (!app.isPackaged) {
    sendUpdateStatus({ state: 'dev' });
    return { ok: false, reason: 'dev' };
  }
  if (updateReadyVersion) {
    sendUpdateStatus({ state: 'ready', version: updateReadyVersion });
    return { ok: true, ready: true };
  }
  if (updateDownloading) {
    sendUpdateStatus({
      state: 'downloading',
      version: updateStatus.version || updateReadyVersion,
      percent: updateDownloadPercent
    });
    return { ok: true, downloading: true };
  }
  if (checkingForUpdate) {
    manualUpdateCheck = true;
    sendUpdateStatus({ state: 'checking' });
    return { ok: true, alreadyChecking: true };
  }
  manualUpdateCheck = true;
  checkingForUpdate = true;
  sendUpdateStatus({ state: 'checking' });
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (error) {
    checkingForUpdate = false;
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      sendUpdateStatus({ state: 'error', message: error?.message || String(error) });
    }
    return { ok: false, reason: 'error' };
  }
});
ipcMain.handle('update-prompt-response', (event, id, action) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const prompt = pendingUpdatePrompt;
  if (!prompt || prompt.id !== id) return false;
  prompt.finish(action === 'download' || action === 'install' ? action : 'later');
  return true;
});
ipcMain.handle('install-update', event => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
  return true;
});

app.whenReady().then(async () => {
  logStabilityEvent('startup', { crashDumpDirectory: app.getPath('crashDumps') });
  void prunePhotoCache();
  try { const { createMpvMain } = await import('electron-mpv-video/main'); mpvMain = createMpvMain(); } catch (error) { console.error('MPV initialization failed:', error); }
  if (startupFileType === 'video') createVideoWindow(startupFilePath, path.basename(startupFilePath));
  else if (startupFileType === 'image') createPhotoWindow(await photoOpenPayload(startupFilePath));
  else createWindow(launchMode);
  setupAutoUpdater();
});
app.on('before-quit', () => {
  cancelActiveShare();
  captionEngine?.shutdown();
  musicFolderWatcher?.close();
  clearTimeout(musicFolderWatchTimer);
  closePhotoFolderWatchers();
  void mpvMain?.dispose().catch(error => console.error('MPV shutdown failed:', error));
});
app.on('window-all-closed', () => app.quit());

