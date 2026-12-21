// Photo editor for MyPhotos.
//
// PhotoViewer.js owns the viewer shell and talks to this module through the
// small API returned by createPhotoEditor(): open(), close(), toggle() and
// isOpen(). Everything else - the render pipeline, caching, history, compare,
// crop and export - lives here.

import {
  GEOMETRY_KEYS,
  PRESETS,
  RenderCache,
  analyzeImage,
  autoSettingsFrom,
  clamp,
  curveSampler,
  defaultSettings,
  drawHistogramCanvas,
  paintHistogram,
  renderAdjusted
} from './photocore.js';

const PREVIEW_MAX = 900;
const DRAFT_MAX = 560;
// Snapshot of the neutral settings, used to mark adjusted sliders and to let a
// double-click put a single control back to its default.
const SLIDER_DEFAULTS = defaultSettings();
const PREVIEW_IDLE = 160;
const EXPORT_MAX = 4096;
const CURVE_PAD = 10;
const HISTORY_LIMIT = 40;

const DIRECT_SOURCE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg']);

function isDirectSource(path) {
  const name = String(path || '');
  const dot = name.lastIndexOf('.');
  return dot > 0 && DIRECT_SOURCE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

// Files we can safely write back over: the encoder must be able to produce the
// same container that the original file already uses.
const OVERWRITE_FORMATS = new Map([
  ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.jpe', 'jpeg'], ['.jfif', 'jpeg'],
  ['.png', 'png'], ['.webp', 'webp']
]);

function overwriteFormatFor(path) {
  const name = String(path || '');
  const dot = name.lastIndexOf('.');
  return dot > 0 ? OVERWRITE_FORMATS.get(name.slice(dot).toLowerCase()) || '' : '';
}

const baseName = value => String(value || '').split(/[\\/]/).pop() || String(value || '');
const fullCrop = () => ({ x: 0, y: 0, w: 1, h: 1 });

export function createPhotoEditor({
  playerApi,
  viewerRoot,
  viewerImage,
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
  getCurrentPath,
  isImageReady,
  getDisplayUrl,
  loadImage,
  closeInfo,
  stopSlideshow,
  showToast,
  onSaved
}) {
  const byId = id => document.getElementById(id);
  const renderCache = new RenderCache();
  const state = {
    open: false,
    token: 0,
    image: null,
    objectUrl: '',
    settings: defaultSettings(),
    tool: 'light',
    cropMode: false,
    cropDraft: fullCrop(),
    cropAspect: 'free',
    cropDrag: null,
    curveDrag: null,
    saving: false,
    previewFrame: 0,
    idleTimer: 0,
    thumbTimer: 0,
    draft: false,
    sourceMax: 0,
    sourceDirect: false,
    viewZoom: 1,
    panX: 0,
    panY: 0,
    panDrag: null,
    compareOn: false,
    comparePercent: 50,
    compareDrag: null,
    fitW: 0,
    fitH: 0,
    base: { key: '', image: null, canvas: null },
    history: [],
    historyIndex: -1,
    histogram: null,
    autoSuggested: null,
    lastRenderMs: 0
  };

  let viewPadding = null;
  const draftCanvas = document.createElement('canvas');

  /* ------------------------------------------------------------------ */
  /* Geometry + base rendering                                           */
  /* ------------------------------------------------------------------ */

  function measureViewPadding() {
    const styles = getComputedStyle(editView);
    viewPadding = {
      x: (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0),
      y: (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0)
    };
  }

  function geometryFor(settings, source = state.image) {
    const rotation = ((settings.rotation % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const sourceW = source?.naturalWidth || source?.width || 1;
    const sourceH = source?.naturalHeight || source?.height || 1;
    const rotatedW = swap ? sourceH : sourceW;
    const rotatedH = swap ? sourceW : sourceH;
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

  function outputSize(image, settings, maxDim, showFull) {
    const { rotation, rotatedW, rotatedH } = geometryFor(settings, image);
    const crop = showFull ? fullCrop() : normalizeCrop(settings.crop || fullCrop());
    const cropW = Math.max(1, crop.w * rotatedW);
    const cropH = Math.max(1, crop.h * rotatedH);
    const scale = Math.min(1, maxDim / Math.max(cropW, cropH));
    return {
      width: Math.max(1, Math.round(cropW * scale)),
      height: Math.max(1, Math.round(cropH * scale)),
      cropX: crop.x * rotatedW,
      cropY: crop.y * rotatedH,
      scale,
      rotation,
      rotatedW,
      rotatedH
    };
  }

  // Renders rotation / flip / straighten / perspective / crop / scale into a
  // canvas. No colour work happens here, which is what makes caching possible:
  // moving a tonal slider reuses this bitmap untouched.
  function drawBase(canvas, image, settings, { maxDim = PREVIEW_MAX, showFull = false } = {}) {
    const geometry = outputSize(image, settings, maxDim, showFull);
    const { width, height, cropX, cropY, scale, rotatedW, rotatedH } = geometry;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(-cropX * scale, -cropY * scale);
    ctx.scale(scale, scale);
    applyRotation(ctx, geometry.rotation, rotatedW, rotatedH);
    if (settings.flipH) {
      ctx.translate(rotatedW, 0);
      ctx.scale(-1, 1);
    }
    if (settings.flipV) {
      ctx.translate(0, rotatedH);
      ctx.scale(1, -1);
    }
    ctx.translate(rotatedW / 2, rotatedH / 2);
    const straighten = clamp(Number(settings.straighten) || 0, -45, 45);
    if (straighten) ctx.rotate(straighten * Math.PI / 180);
    const cover = straighten ? 1 + Math.abs(straighten) * 0.02 : 1;
    const zoom = clamp((Number(settings.scale) || 100) / 100, 0.2, 3);
    ctx.scale(cover * zoom, cover * zoom);
    const shearX = clamp((Number(settings.perspectiveH) || 0) / 100, -1, 1) * 0.35;
    const shearY = clamp((Number(settings.perspectiveV) || 0) / 100, -1, 1) * 0.35;
    if (shearX || shearY) ctx.transform(1, shearY, shearX, 1, 0, 0);
    ctx.translate(-rotatedW / 2, -rotatedH / 2);
    ctx.drawImage(image, 0, 0);
    ctx.restore();
    return geometry;
  }

  function baseKey(image, settings, maxDim, showFull) {
    return [
      maxDim, showFull ? 1 : 0, image ? 'img' : 'none',
      settings.rotation, settings.flipH ? 1 : 0, settings.flipV ? 1 : 0,
      settings.straighten, settings.scale, settings.perspectiveH, settings.perspectiveV,
      showFull ? 'full' : JSON.stringify(normalizeCrop(settings.crop || fullCrop()))
    ].join('|');
  }

  function getBaseCanvas(image, settings, maxDim, showFull) {
    const key = baseKey(image, settings, maxDim, showFull);
    if (state.base.image === image && state.base.key === key && state.base.canvas) {
      return state.base.canvas;
    }
    const canvas = state.base.canvas || document.createElement('canvas');
    drawBase(canvas, image, settings, { maxDim, showFull });
    // The canvas object is reused, so any cached analysis of its old pixels
    // (the dehaze transmission map) has to be dropped.
    renderCache.clear();
    state.base = { key, image, canvas };
    return canvas;
  }

  /* ------------------------------------------------------------------ */
  /* Preview rendering                                                   */
  /* ------------------------------------------------------------------ */

  const ZOOM_MIN = 1;
  const ZOOM_MAX = 8;
  const ZOOM_STEP = 1.5;

  function fitCanvasToView() {
    if (!viewPadding) measureViewPadding();
    const maxWidth = Math.max(80, editView.clientWidth - viewPadding.x);
    const maxHeight = Math.max(60, editView.clientHeight - viewPadding.y);
    const ratio = editCanvas.width / editCanvas.height || 1;
    let width = maxWidth;
    let height = width / ratio;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }
    const finalWidth = Math.max(1, Math.floor(width));
    const finalHeight = Math.max(1, Math.floor(finalWidth / ratio));
    state.fitW = finalWidth;
    state.fitH = finalHeight;
    const cssWidth = `${finalWidth}px`;
    const cssHeight = `${finalHeight}px`;
    if (editCanvas.style.width !== cssWidth) editCanvas.style.width = cssWidth;
    if (editCanvas.style.height !== cssHeight) editCanvas.style.height = cssHeight;
    applyViewTransform();
    updateCropBox();
  }

  function applyViewTransform() {
    const wrap = byId('editCanvasWrap');
    if (!wrap) return;
    const zoom = state.viewZoom;
    if (zoom <= 1.001) {
      state.panX = 0;
      state.panY = 0;
    } else {
      const innerW = Math.max(1, editView.clientWidth - (viewPadding?.x || 0));
      const innerH = Math.max(1, editView.clientHeight - (viewPadding?.y || 0));
      const maxX = Math.max(0, (state.fitW * zoom - innerW) / 2);
      const maxY = Math.max(0, (state.fitH * zoom - innerH) / 2);
      state.panX = clamp(state.panX, -maxX, maxX);
      state.panY = clamp(state.panY, -maxY, maxY);
    }
    const active = zoom > 1.001;
    const transform = active
      ? `translate(${state.panX.toFixed(2)}px, ${state.panY.toFixed(2)}px) scale(${zoom.toFixed(3)})`
      : '';
    if (wrap.style.transform !== transform) wrap.style.transform = transform;
    wrap.classList.toggle('zoomed', active);
    const label = byId('editZoomLabel');
    const text = `${Math.round(zoom * 100)}%`;
    if (label && label.textContent !== text) label.textContent = text;
  }

  function setViewZoom(next, anchor) {
    if (!state.open || state.cropMode) return;
    const previous = state.viewZoom;
    const zoom = clamp(next, ZOOM_MIN, ZOOM_MAX);
    if (Math.abs(zoom - previous) < 0.0001) return;
    if (anchor) {
      const rect = editView.getBoundingClientRect();
      const dx = anchor.x - (rect.left + rect.width / 2);
      const dy = anchor.y - (rect.top + rect.height / 2);
      const ratio = zoom / previous;
      state.panX = dx - (dx - state.panX) * ratio;
      state.panY = dy - (dy - state.panY) * ratio;
    }
    state.viewZoom = zoom;
    applyViewTransform();
  }

  function resetViewZoom() {
    state.viewZoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.panDrag = null;
    byId('editCanvasWrap')?.classList.remove('panning');
    applyViewTransform();
  }

  function renderPreview() {
    if (!state.image) return;
    const draft = state.draft;
    // The preview canvas keeps a stable size in both modes so the photo never
    // jumps while a slider is being dragged. Drafts simply do the colour work
    // on a smaller bitmap and scale it up.
    const base = getBaseCanvas(state.image, state.settings, PREVIEW_MAX, state.cropMode);
    if (editCanvas.width !== base.width || editCanvas.height !== base.height) {
      editCanvas.width = base.width;
      editCanvas.height = base.height;
    }
    const ctx = editCanvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const pixelScale = Math.max(1, Math.max(base.width, base.height) / PREVIEW_MAX);
    const started = performance.now();
    if (draft) {
      const scale = Math.min(1, DRAFT_MAX / Math.max(base.width, base.height));
      const draftWidth = Math.max(2, Math.round(base.width * scale));
      const draftHeight = Math.max(2, Math.round(base.height * scale));
      if (draftCanvas.width !== draftWidth || draftCanvas.height !== draftHeight) {
        draftCanvas.width = draftWidth;
        draftCanvas.height = draftHeight;
      }
      const draftCtx = draftCanvas.getContext('2d', { willReadFrequently: true });
      draftCtx.setTransform(1, 0, 0, 1, 0, 0);
      draftCtx.imageSmoothingEnabled = true;
      draftCtx.imageSmoothingQuality = 'high';
      draftCtx.clearRect(0, 0, draftWidth, draftHeight);
      draftCtx.drawImage(base, 0, 0, draftWidth, draftHeight);
      renderAdjusted(draftCanvas, state.settings, {
        draft: true,
        pixelScale,
        cache: renderCache,
        baseCanvas: base
      });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, editCanvas.width, editCanvas.height);
      ctx.drawImage(draftCanvas, 0, 0, editCanvas.width, editCanvas.height);
    } else {
      ctx.clearRect(0, 0, editCanvas.width, editCanvas.height);
      ctx.drawImage(base, 0, 0);
      renderAdjusted(editCanvas, state.settings, {
        draft: false,
        pixelScale,
        cache: renderCache,
        baseCanvas: base
      });
    }
    state.lastRenderMs = performance.now() - started;
    fitCanvasToView();
    if (!draft) updateHistogram();
  }

  function schedulePreview({ draft = false } = {}) {
    if (state.compareOn) showCompare(false);
    state.draft = draft;
    cancelAnimationFrame(state.previewFrame);
    state.previewFrame = requestAnimationFrame(renderPreview);
    clearTimeout(state.idleTimer);
    state.idleTimer = 0;
    if (draft) {
      state.idleTimer = setTimeout(() => {
        state.idleTimer = 0;
        if (!state.open) return;
        state.draft = false;
        renderPreview();
      }, PREVIEW_IDLE);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Histogram + presets thumbnails                                      */
  /* ------------------------------------------------------------------ */

  function updateHistogram() {
    if (!state.open) return;
    const step = Math.max(3, Math.round(Math.max(editCanvas.width, editCanvas.height) / 380));
    const hist = analyzeImage(editCanvas, step);
    if (!hist) return;
    state.histogram = hist.hist;
    drawHistogramCanvas(byId('editHistogram'), hist.hist);
    if (state.tool === 'curve') drawCurveEditor();
  }

  function analyzeCurrent() {
    if (!state.image) return null;
    const canvas = document.createElement('canvas');
    drawBase(canvas, state.image, state.settings, { maxDim: 360, showFull: false });
    return analyzeImage(canvas, 2);
  }

  function autoValues() {
    const values = autoSettingsFrom(analyzeCurrent());
    state.autoSuggested = values;
    return values;
  }

  function presetSettings(name) {
    const settings = defaultSettings();
    for (const key of GEOMETRY_KEYS) {
      settings[key] = state.settings[key] ? JSON.parse(JSON.stringify(state.settings[key])) : state.settings[key];
    }
    if (name === 'auto') {
      Object.assign(settings, state.autoSuggested || autoValues());
    } else {
      Object.assign(settings, PRESETS[name] || {});
    }
    settings.filter = name;
    return settings;
  }

  function scheduleThumbnails() {
    clearTimeout(state.thumbTimer);
    state.thumbTimer = setTimeout(buildPresetThumbnails, 220);
  }

  // Real thumbnails make the preset grid readable at a glance. Each one is a
  // tiny draft render of the actual photo, which costs only a few milliseconds.
  function buildPresetThumbnails() {
    if (!state.open || !state.image) return;
    const buttons = [...document.querySelectorAll('[data-filter]')];
    if (!buttons.length) return;
    const analysis = analyzeCurrent();
    if (analysis) state.autoSuggested = autoSettingsFrom(analysis);
    const thumbSize = 150;
    const canvas = document.createElement('canvas');
    for (const button of buttons) {
      const name = button.dataset.filter;
      if (!name) continue;
      const settings = presetSettings(name);
      drawBase(canvas, state.image, settings, { maxDim: thumbSize, showFull: false });
      renderAdjusted(canvas, settings, { draft: true, pixelScale: 1, cache: null, baseCanvas: canvas });
      let url = '';
      try { url = canvas.toDataURL('image/jpeg', 0.72); } catch { continue; }
      if (!url) continue;
      button.style.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,.06), rgba(0,0,0,.62)), url("${url}")`;
      button.classList.add('has-thumb');
    }
  }

  /* ------------------------------------------------------------------ */
  /* History                                                             */
  /* ------------------------------------------------------------------ */

  function snapshot() {
    return JSON.parse(JSON.stringify(state.settings));
  }

  function syncHistoryButtons() {
    const undo = byId('editUndo');
    const redo = byId('editRedo');
    if (undo) undo.disabled = state.historyIndex <= 0;
    if (redo) redo.disabled = state.historyIndex >= state.history.length - 1;
  }

  function pushHistory() {
    if (!state.open) return;
    const next = snapshot();
    const current = state.history[state.historyIndex];
    if (current && JSON.stringify(current) === JSON.stringify(next)) return;
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(next);
    if (state.history.length > HISTORY_LIMIT) state.history.shift();
    state.historyIndex = state.history.length - 1;
    syncHistoryButtons();
  }

  function restoreHistory(index) {
    if (!state.open) return;
    const target = state.history[index];
    if (!target) return;
    state.historyIndex = index;
    state.settings = JSON.parse(JSON.stringify(target));
    state.cropDraft = normalizeCrop(state.settings.crop || fullCrop());
    if (state.tool === 'geometry') updateCropBox();
    syncAll();
    schedulePreview();
    syncHistoryButtons();
  }

  function undo() {
    if (state.historyIndex > 0) restoreHistory(state.historyIndex - 1);
  }

  function redo() {
    if (state.historyIndex < state.history.length - 1) restoreHistory(state.historyIndex + 1);
  }

  /* ------------------------------------------------------------------ */
  /* UI sync                                                             */
  /* ------------------------------------------------------------------ */

  function formatAdjust(input, value) {
    const suffix = input.dataset.suffix || '';
    if (input.dataset.decimals) {
      const decimals = Number(input.dataset.decimals) || 0;
      return `${Number(value).toFixed(decimals)}${suffix}`;
    }
    return `${Math.round(Number(value))}${suffix}`;
  }

  function syncSliders() {
    for (const input of document.querySelectorAll('[data-adjust]')) {
      const value = state.settings[input.dataset.adjust];
      if (value === undefined) continue;
      input.value = String(value);
      const output = input.parentElement.querySelector('output');
      if (output) output.textContent = formatAdjust(input, value);
      refreshSlider(input);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Slider chrome                                                       */
  /* ------------------------------------------------------------------ */

  // Filled track: sliders grow a bright segment between the default position
  // and the thumb, so a glance tells you what was pushed up or pulled down.
  function updateSliderFill(input) {
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
    const percent = (clamp(value, min, max) - min) / (max - min) * 100;
    const bipolar = min < 0 && max > 0;
    const zero = bipolar ? (0 - min) / (max - min) * 100 : 0;
    input.style.setProperty('--fill-a', `${bipolar ? Math.min(zero, percent) : 0}%`);
    input.style.setProperty('--fill-b', `${bipolar ? Math.max(zero, percent) : percent}%`);
  }

  // Neutral value for any slider row: regular adjustments come from the plugin
  // defaults, mixer sliders are always centred on zero.
  function sliderDefault(input) {
    const key = input.dataset.adjust;
    if (key && SLIDER_DEFAULTS[key] !== undefined) return SLIDER_DEFAULTS[key];
    if (input.dataset.mixerAdjust) return 0;
    return undefined;
  }

  function refreshSlider(input) {
    updateSliderFill(input);
    const label = input.closest('.edit-slider');
    if (!label) return;
    const fallback = sliderDefault(input);
    if (fallback === undefined) return;
    label.classList.toggle('is-modified', Number(input.value) !== Number(fallback));
  }

  // Double-clicking any slider row puts that one control back to neutral.
  function resetSlider(input) {
    const fallback = sliderDefault(input);
    if (fallback === undefined || Number(input.value) === Number(fallback)) return;
    input.value = String(fallback);
    const adjustKey = input.dataset.adjust;
    if (adjustKey) state.settings[adjustKey] = fallback;
    const mixerKey = input.dataset.mixerAdjust;
    if (mixerKey) state.settings.mixer[state.settings.mixerChannel][mixerKey] = fallback;
    state.settings.filter = 'original';
    const output = input.parentElement.querySelector('output');
    if (output) output.textContent = formatAdjust(input, fallback);
    refreshSlider(input);
    syncFilterButtons();
    schedulePreview();
    pushHistory();
  }

  function syncMixer() {
    const channel = state.settings.mixerChannel;
    for (const button of document.querySelectorAll('[data-mixer-channel]')) {
      button.classList.toggle('active', button.dataset.mixerChannel === channel);
    }
    for (const button of document.querySelectorAll('[data-mixer-mode]')) {
      button.classList.toggle('active', button.dataset.mixerMode === state.settings.mixerMode);
    }
    const values = state.settings.mixer[channel] || { hue: 0, sat: 0, lum: 0 };
    for (const input of document.querySelectorAll('[data-mixer-adjust]')) {
      const value = values[input.dataset.mixerAdjust] || 0;
      input.value = String(value);
      const output = input.parentElement.querySelector('output');
      if (output) output.textContent = String(value);
      refreshSlider(input);
    }
  }

  function syncGrading() {
    for (const input of document.querySelectorAll('[data-grade]')) {
      input.value = state.settings[input.dataset.grade] || '#808080';
    }
  }

  function syncMaskTypes() {
    for (const button of document.querySelectorAll('[data-mask-type]')) {
      button.classList.toggle('active', button.dataset.maskType === state.settings.maskType);
    }
    for (const button of document.querySelectorAll('[data-mask-invert]')) {
      button.classList.toggle('active', button.dataset.maskInvert === String(Boolean(state.settings.maskInvert)));
    }
    // The shape and adjustment controls do nothing until a mask exists, so they
    // are visibly disabled instead of quietly ignoring every drag.
    const active = Boolean(state.settings.maskType) && state.settings.maskType !== 'none';
    for (const id of ['maskControls', 'maskAdjust']) {
      byId(id)?.classList.toggle('is-disabled', !active);
    }
    for (const input of document.querySelectorAll('[data-adjust^="mask"]')) {
      input.disabled = !active;
    }
  }

  function syncCurveChannels() {
    for (const button of document.querySelectorAll('[data-curve-channel]')) {
      button.classList.toggle('active', button.dataset.curveChannel === state.settings.curveChannel);
    }
  }

  function syncFilterButtons() {
    for (const button of document.querySelectorAll('[data-filter]')) {
      button.classList.toggle('active', button.dataset.filter === state.settings.filter);
    }
  }

  function syncAll() {
    syncSliders();
    syncMixer();
    syncGrading();
    syncMaskTypes();
    syncCurveChannels();
    syncFilterButtons();
    syncHistoryButtons();
    if (state.tool === 'curve') drawCurveEditor();
  }

  /* ------------------------------------------------------------------ */
  /* Tone curve editor                                                   */
  /* ------------------------------------------------------------------ */

  function curvePoints() {
    return state.settings.curves[state.settings.curveChannel] || [[0, 0], [1, 1]];
  }

  function drawCurveEditor() {
    const canvas = byId('curveCanvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cssWidth = Math.max(160, Math.round(rect.width || 320));
    const cssHeight = Math.max(90, Math.round(rect.height || 130));
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const pad = CURVE_PAD;
    const width = cssWidth - pad * 2;
    const height = cssHeight - pad * 2;

    ctx.fillStyle = 'rgba(0, 0, 0, .30)';
    ctx.fillRect(pad, pad, width, height);
    if (state.histogram) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      paintHistogram(ctx, state.histogram, pad, pad, width, height, { rgb: false });
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, .07)';
    ctx.lineWidth = 1;
    for (let index = 0; index <= 4; index++) {
      const x = pad + width * index / 4;
      const y = pad + height * index / 4;
      ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, pad + height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(pad + width, y); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, .10)';
    ctx.beginPath();
    ctx.moveTo(pad, pad + height);
    ctx.lineTo(pad + width, pad);
    ctx.stroke();

    const points = curvePoints();
    const sample = curveSampler(points);
    const channel = state.settings.curveChannel;
    ctx.strokeStyle = channel === 'r' ? '#ff8a8a' : channel === 'g' ? '#8dffab' : channel === 'b' ? '#8fb5ff' : '#ffffff';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    for (let index = 0; index <= 160; index++) {
      const x = index / 160;
      const y = sample(x);
      const px = pad + x * width;
      const py = pad + (1 - y) * height;
      if (!index) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    for (const point of points) {
      const px = pad + point[0] * width;
      const py = pad + (1 - point[1]) * height;
      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 0, 0, .55)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function curvePosition(event) {
    const canvas = byId('curveCanvas');
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left - CURVE_PAD) / (rect.width - CURVE_PAD * 2), 0, 1),
      y: clamp(1 - (event.clientY - rect.top - CURVE_PAD) / (rect.height - CURVE_PAD * 2), 0, 1)
    };
  }

  function nearestCurvePoint(points, position) {
    let nearest = -1;
    let best = 0.06;
    for (let index = 0; index < points.length; index++) {
      const distance = Math.hypot(points[index][0] - position.x, points[index][1] - position.y);
      if (distance < best) { best = distance; nearest = index; }
    }
    return nearest;
  }

  function onCurvePointerDown(event) {
    if (!state.open || event.button !== 0) return;
    const points = curvePoints();
    const position = curvePosition(event);
    let index = nearestCurvePoint(points, position);
    if (index < 0) {
      points.push([position.x, position.y]);
      points.sort((left, right) => left[0] - right[0]);
      index = points.findIndex(point => point[0] === position.x && point[1] === position.y);
      if (index < 0) index = points.length - 1;
    }
    state.curveDrag = index;
    drawCurveEditor();
    event.preventDefault();
    try { byId('curveCanvas').setPointerCapture(event.pointerId); } catch {}
  }

  function onCurvePointerMove(event) {
    if (!state.open || state.curveDrag === null) return;
    const points = curvePoints();
    const index = state.curveDrag;
    if (!points[index]) return;
    const position = curvePosition(event);
    const first = index === 0;
    const last = index === points.length - 1;
    const minX = first ? 0 : points[index - 1][0] + 0.01;
    const maxX = last ? 1 : points[index + 1][0] - 0.01;
    points[index][0] = first ? 0 : last ? 1 : clamp(position.x, minX, maxX);
    points[index][1] = position.y;
    drawCurveEditor();
    schedulePreview({ draft: true });
  }

  function onCurvePointerUp() {
    if (state.curveDrag === null) return;
    state.curveDrag = null;
    pushHistory();
  }

  function onCurveDoubleClick(event) {
    if (!state.open) return;
    const points = curvePoints();
    if (points.length <= 2) return;
    const index = nearestCurvePoint(points, curvePosition(event));
    if (index <= 0 || index >= points.length - 1) return;
    points.splice(index, 1);
    drawCurveEditor();
    schedulePreview();
    pushHistory();
    event.preventDefault();
  }

  function resetCurve() {
    if (!state.open) return;
    state.settings.curves[state.settings.curveChannel] = [[0, 0], [1, 1]];
    drawCurveEditor();
    schedulePreview();
    pushHistory();
  }

  /* ------------------------------------------------------------------ */
  /* Compare (draggable split)                                           */
  /* ------------------------------------------------------------------ */

  function applyCompareClip() {
    const canvas = byId('editCompareCanvas');
    const divider = byId('editCompareDivider');
    const percent = clamp(state.comparePercent, 3, 97);
    if (canvas) canvas.style.clipPath = `inset(0 ${100 - percent}% 0 0)`;
    if (divider) {
      divider.style.left = `${percent}%`;
      divider.setAttribute('aria-valuenow', String(Math.round(percent)));
    }
  }

  function drawCompare() {
    const canvas = byId('editCompareCanvas');
    if (!canvas || !state.compareOn || !state.image) return;
    const width = editCanvas.width;
    const height = editCanvas.height;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const base = getBaseCanvas(state.image, state.settings, PREVIEW_MAX, state.cropMode);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(base, 0, 0, width, height);
    applyCompareClip();
  }

  function showCompare(on) {
    if (!state.open) return;
    if (on && !state.image) return;
    const canvas = byId('editCompareCanvas');
    const divider = byId('editCompareDivider');
    if (!canvas || !divider) return;
    state.compareOn = on;
    const button = byId('editCompare');
    button?.classList.toggle('active', on);
    button?.setAttribute('aria-pressed', String(on));
    byId('editView')?.classList.toggle('comparing', on);
    if (!on) {
      canvas.classList.remove('visible');
      divider.classList.add('hidden');
      state.compareDrag = null;
      return;
    }
    drawCompare();
    canvas.classList.add('visible');
    divider.classList.remove('hidden');
    applyCompareClip();
  }

  function onComparePointerDown(event) {
    if (!state.open || !state.compareOn || event.button !== 0) return;
    state.compareDrag = true;
    const divider = byId('editCompareDivider');
    divider?.classList.add('dragging');
    event.preventDefault();
    event.stopPropagation();
    try { divider?.setPointerCapture(event.pointerId); } catch {}
  }

  function onComparePointerMove(event) {
    if (!state.compareDrag) return;
    const wrap = byId('editCanvasWrap');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    if (!rect.width) return;
    state.comparePercent = clamp((event.clientX - rect.left) / rect.width * 100, 3, 97);
    applyCompareClip();
  }

  function onComparePointerUp() {
    if (!state.compareDrag) return;
    state.compareDrag = false;
    byId('editCompareDivider')?.classList.remove('dragging');
  }

  function resetCompare(event) {
    if (!state.open) return;
    state.comparePercent = 50;
    applyCompareClip();
    event?.preventDefault();
  }

  /* ------------------------------------------------------------------ */
  /* View zoom / pan                                                     */
  /* ------------------------------------------------------------------ */

  function onViewPointerDown(event) {
    if (!state.open || state.cropMode || event.button !== 0) return;
    if (state.viewZoom <= 1.001) return;
    if (event.target instanceof Element && event.target.closest('button, .edit-compare-divider')) return;
    state.panDrag = { x: event.clientX, y: event.clientY, panX: state.panX, panY: state.panY };
    byId('editCanvasWrap')?.classList.add('panning');
    event.preventDefault();
  }

  function onViewPointerMove(event) {
    if (!state.panDrag) return;
    state.panX = state.panDrag.panX + (event.clientX - state.panDrag.x);
    state.panY = state.panDrag.panY + (event.clientY - state.panDrag.y);
    applyViewTransform();
  }

  function onViewPointerUp() {
    if (!state.panDrag) return;
    state.panDrag = null;
    byId('editCanvasWrap')?.classList.remove('panning');
  }

  function onViewWheel(event) {
    if (!state.open || state.cropMode) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.003);
    setViewZoom(state.viewZoom * factor, { x: event.clientX, y: event.clientY });
  }

  function onViewDoubleClick(event) {
    if (!state.open || state.cropMode) return;
    if (event.target instanceof Element && event.target.closest('button, .edit-compare-divider')) return;
    if (state.viewZoom > 1.001) resetViewZoom();
    else setViewZoom(2.2, { x: event.clientX, y: event.clientY });
  }

  /* ------------------------------------------------------------------ */
  /* Crop + transform                                                    */
  /* ------------------------------------------------------------------ */

  function updateCropBox() {
    if (!cropBox) return;
    const draft = state.cropDraft;
    cropBox.style.left = `${draft.x * 100}%`;
    cropBox.style.top = `${draft.y * 100}%`;
    cropBox.style.width = `${draft.w * 100}%`;
    cropBox.style.height = `${draft.h * 100}%`;
  }

  function enterCropMode() {
    if (!state.open) return;
    if (state.compareOn) showCompare(false);
    resetViewZoom();
    state.cropMode = true;
    state.cropDraft = normalizeCrop(state.settings.crop || fullCrop());
    state.cropAspect = 'free';
    for (const button of document.querySelectorAll('.edit-aspect')) button.classList.toggle('active', button.dataset.aspect === 'free');
    cropLayer.classList.remove('hidden');
    renderPreview();
    updateCropBox();
  }

  function exitCropMode(render = true) {
    state.cropMode = false;
    state.cropDrag = null;
    cropLayer.classList.add('hidden');
    if (render) renderPreview();
  }

  function cropAspectValue() {
    if (state.cropAspect === 'free') return 0;
    const { rotatedW, rotatedH } = geometryFor(state.settings);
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
    if (!state.open) return;
    const draft = normalizeCrop(state.cropDraft);
    const isFull = draft.x <= 0.001 && draft.y <= 0.001 && draft.w >= 0.999 && draft.h >= 0.999;
    showCompare(false);
    state.settings.crop = isFull ? null : draft;
    state.cropDraft = normalizeCrop(state.settings.crop || fullCrop());
    exitCropMode();
    pushHistory();
    scheduleThumbnails();
    showToast(isFull ? 'Crop cleared' : 'Crop applied');
  }

  function clearCrop() {
    if (!state.open) return;
    state.settings.crop = null;
    state.cropDraft = fullCrop();
    updateCropBox();
    schedulePreview();
    pushHistory();
    scheduleThumbnails();
    showToast('Crop cleared');
  }

  function rotateEdit(direction) {
    if (!state.open) return;
    const crop = state.settings.crop ? normalizeCrop(state.settings.crop) : null;
    state.settings.rotation = ((state.settings.rotation + (direction === 'left' ? -90 : 90)) % 360 + 360) % 360;
    // Rotating the image would otherwise move the kept area, so the crop rect
    // is rotated with it. Geometry is never silently lost.
    if (crop) {
      state.settings.crop = direction === 'left'
        ? { x: crop.y, y: 1 - (crop.x + crop.w), w: crop.h, h: crop.w }
        : { x: 1 - (crop.y + crop.h), y: crop.x, w: crop.h, h: crop.w };
    }
    state.cropDraft = normalizeCrop(state.settings.crop || fullCrop());
    schedulePreview();
    pushHistory();
    scheduleThumbnails();
    if (state.cropMode) updateCropBox();
  }

  function flipEdit(axis) {
    if (!state.open) return;
    const crop = state.settings.crop ? normalizeCrop(state.settings.crop) : null;
    if (axis === 'h') state.settings.flipH = !state.settings.flipH;
    else state.settings.flipV = !state.settings.flipV;
    // Mirror the crop rect so the same part of the photo stays visible.
    if (crop) {
      state.settings.crop = axis === 'h'
        ? { x: 1 - (crop.x + crop.w), y: crop.y, w: crop.w, h: crop.h }
        : { x: crop.x, y: 1 - (crop.y + crop.h), w: crop.w, h: crop.h };
    }
    state.cropDraft = normalizeCrop(state.settings.crop || fullCrop());
    schedulePreview();
    pushHistory();
    scheduleThumbnails();
    if (state.cropMode) updateCropBox();
  }

  /* ------------------------------------------------------------------ */
  /* Presets, auto and reset                                             */
  /* ------------------------------------------------------------------ */

  function setTool(tool) {
    if (!state.open) return;
    const wasCropping = state.cropMode;
    if (wasCropping && tool !== 'geometry') exitCropMode(false);
    state.tool = tool;
    for (const button of editTabs.querySelectorAll('button')) button.classList.toggle('active', button.dataset.tool === tool);
    for (const panel of document.querySelectorAll('[data-panel]')) panel.classList.toggle('hidden', panel.dataset.panel !== tool);
    if (tool === 'mixer') syncMixer();
    if (tool === 'curve') { syncCurveChannels(); drawCurveEditor(); }
    if (tool === 'geometry' && state.cropMode) {
      cropLayer.classList.remove('hidden');
      renderPreview();
      updateCropBox();
      return;
    }
    cropLayer.classList.add('hidden');
    // Changing tabs does not change the photo, so only re-render when the
    // geometry actually changed (leaving crop mode). The histogram canvas is
    // redrawn because it was display:none while another panel was open.
    if (wasCropping) renderPreview();
    else if (tool === 'light' && state.histogram) {
      drawHistogramCanvas(byId('editHistogram'), state.histogram);
    }
  }

  function applyFilter(name) {
    if (!state.open) return;
    state.settings = presetSettings(name);
    syncAll();
    schedulePreview();
    pushHistory();
    if (name === 'auto') showToast('Auto enhance applied');
  }

  function applyAutoTone() {
    if (!state.open) return;
    const values = autoValues();
    for (const key of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']) {
      if (values[key] !== undefined) state.settings[key] = values[key];
    }
    state.settings.filter = 'original';
    syncAll();
    schedulePreview();
    pushHistory();
    showToast('Auto tone applied');
  }

  function applyAutoWhite() {
    if (!state.open) return;
    const values = autoValues();
    state.settings.temperature = values.temperature ?? state.settings.temperature;
    state.settings.tint = values.tint ?? state.settings.tint;
    state.settings.filter = 'original';
    syncAll();
    schedulePreview();
    pushHistory();
    showToast('Auto white balance applied');
  }

  function resetEdit() {
    if (!state.open) return;
    state.settings = defaultSettings();
    state.cropDraft = fullCrop();
    state.cropAspect = 'free';
    state.cropMode = false;
    cropLayer.classList.add('hidden');
    for (const button of document.querySelectorAll('.edit-aspect')) button.classList.toggle('active', button.dataset.aspect === 'free');
    syncAll();
    schedulePreview();
    pushHistory();
    showToast('Edits reset');
  }

  /* ------------------------------------------------------------------ */
  /* Open / close / save                                                 */
  /* ------------------------------------------------------------------ */

  async function open() {
    if (state.open) return;
    const path = getCurrentPath();
    if (!path) return;
    if (!isImageReady() || !viewerImage.naturalWidth) {
      showToast('Wait for the photo to finish loading');
      return;
    }
    stopSlideshow();
    closeInfo();
    state.open = true;
    viewerRoot?.classList.add('editing');
    editButton.classList.add('active');
    editButton.setAttribute('aria-pressed', 'true');
    editPanel.classList.remove('hidden');
    editView.classList.remove('hidden');
    editCanvas.width = 1;
    editCanvas.height = 1;
    editCanvas.style.width = '0px';
    editCanvas.style.height = '0px';
    editPreparing.classList.remove('hidden');
    state.tool = 'light';
    state.cropMode = false;
    state.curveDrag = null;
    state.compareOn = false;
    state.comparePercent = 50;
    state.base = { key: '', image: null, canvas: null };
    state.histogram = null;
    state.autoSuggested = null;
    state.history = [];
    state.historyIndex = -1;
    syncHistoryButtons();
    editSave.disabled = true;
    const token = ++state.token;
    state.cropDraft = fullCrop();
    state.cropAspect = 'free';
    resetViewZoom();
    showCompare(false);

    // The viewer has already decoded the current photo, so reuse that bitmap
    // instead of fetching and decoding a second copy. This makes opening the
    // editor near-instant and halves the memory used by the photo.
    let editImage = null;
    let sourceUrl = '';
    let owned = false;

    if (isImageReady() && viewerImage.complete && viewerImage.naturalWidth && viewerImage.naturalHeight) {
      const naturalMax = Math.max(viewerImage.naturalWidth, viewerImage.naturalHeight);
      if (naturalMax <= EXPORT_MAX) {
        editImage = viewerImage;
      } else {
        // Cap very large originals so every preview frame samples a sane
        // bitmap instead of a 50-megapixel source.
        const scale = EXPORT_MAX / naturalMax;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewerImage.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(viewerImage.naturalHeight * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(viewerImage, 0, 0, canvas.width, canvas.height);
        editImage = canvas;
      }
    } else {
      try {
        const data = await playerApi.getPhotoData(path, EXPORT_MAX);
        if (token !== state.token) return;
        if (data && data.byteLength) {
          const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
          sourceUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
          owned = true;
        }
      } catch {}

      if (!sourceUrl) {
        try { sourceUrl = await getDisplayUrl(path); } catch {}
      }
      if (token !== state.token) {
        if (owned && sourceUrl) URL.revokeObjectURL(sourceUrl);
        return;
      }
      if (!sourceUrl) {
        close();
        showToast('Could not prepare this photo for editing');
        return;
      }

      editImage = new Image();
      const loaded = await loadImage(sourceUrl, editImage);
      if (token !== state.token) {
        if (owned) URL.revokeObjectURL(sourceUrl);
        return;
      }
      if (!loaded) {
        if (owned) URL.revokeObjectURL(sourceUrl);
        close();
        showToast('Could not decode this photo for editing');
        return;
      }
    }

    state.image = editImage;
    state.objectUrl = owned ? sourceUrl : '';
    state.sourceMax = Math.max(editImage.naturalWidth || editImage.width, editImage.naturalHeight || editImage.height);
    state.sourceDirect = isDirectSource(path);
    state.settings = defaultSettings();
    state.draft = false;
    editPreparing.classList.add('hidden');
    editView.classList.remove('hidden');
    editSave.disabled = false;
    setTool('light');
    syncAll();
    renderPreview();
    pushHistory();
    editHint.textContent = `Up to ${EXPORT_MAX} px on the long edge`;
    setTimeout(() => { if (state.open) buildPresetThumbnails(); }, 90);
  }

  function close() {
    state.token++;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.image = null;
    state.objectUrl = '';
    state.sourceMax = 0;
    state.sourceDirect = false;
    state.open = false;
    viewerRoot?.classList.remove('editing');
    state.cropMode = false;
    state.cropDrag = null;
    state.curveDrag = null;
    state.compareDrag = null;
    cancelAnimationFrame(state.previewFrame);
    clearTimeout(state.idleTimer);
    clearTimeout(state.thumbTimer);
    state.idleTimer = 0;
    state.draft = false;
    state.compareOn = false;
    state.panDrag = null;
    state.history = [];
    state.historyIndex = -1;
    state.histogram = null;
    state.base = { key: '', image: null, canvas: null };
    byId('editCompare')?.classList.remove('active');
    byId('editCompare')?.setAttribute('aria-pressed', 'false');
    byId('editCompareCanvas')?.classList.remove('visible');
    byId('editCompareDivider')?.classList.add('hidden');
    setSaveMenu(false);
    editView.classList.remove('comparing');
    resetViewZoom();
    editButton.classList.remove('active');
    editButton.setAttribute('aria-pressed', 'false');
    editPanel.classList.add('hidden');
    editView.classList.add('hidden');
    editPreparing.classList.add('hidden');
    cropLayer.classList.add('hidden');
    editSave.disabled = false;
    editHint.textContent = `Up to ${EXPORT_MAX} px on the long edge`;
    syncHistoryButtons();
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

  /* ------------------------------------------------------------------ */
  /* Save As menu                                                        */
  /* ------------------------------------------------------------------ */

  const saveMenu = () => byId('editSaveMenu');
  const saveReplaceItem = () => byId('editSaveReplace');

  function canReplaceOriginal() {
    return Boolean(state.sourceDirect && overwriteFormatFor(getCurrentPath()));
  }

  function setSaveMenu(open) {
    const menu = saveMenu();
    if (!menu) return;
    menu.classList.toggle('hidden', !open);
    editSave.setAttribute('aria-expanded', String(Boolean(open)));
    if (!open) return;
    // Overwriting only makes sense when we can re-encode the original's own
    // container; everything else (HEIC, RAW, GIF…) has to stay a copy.
    const replace = saveReplaceItem();
    if (!replace) return;
    const allowed = canReplaceOriginal();
    replace.disabled = !allowed;
    const note = replace.querySelector('small');
    if (note) {
      const format = overwriteFormatFor(getCurrentPath());
      note.textContent = allowed
        ? `Replace the original (${format.toUpperCase()})`
        : 'Not available for this file type';
    }
  }

  async function save(mode = 'copy') {
    if (!state.open || !state.image || state.saving) return;
    setSaveMenu(false);
    // A crop that is still being adjusted (Apply not pressed) must not be
    // lost: commit the draft so the saved file matches what the user framed.
    if (state.cropMode) {
      const draft = normalizeCrop(state.cropDraft);
      const isFull = draft.x <= 0.001 && draft.y <= 0.001 && draft.w >= 0.999 && draft.h >= 0.999;
      state.settings.crop = isFull ? null : draft;
      exitCropMode(false);
    }
    const replace = mode === 'replace';
    const source = getCurrentPath();
    const format = replace
      ? overwriteFormatFor(source)
      : editFormat.value === 'png' ? 'png' : editFormat.value === 'webp' ? 'webp' : 'jpeg';
    if (replace && !format) {
      showToast('This photo can’t be overwritten – save a copy instead');
      return;
    }
    state.saving = true;
    editSave.disabled = true;
    editHint.textContent = replace ? 'Replacing the original…' : 'Rendering your edit…';
    try {
      // Rendition-backed previews (HEIC/RAW/TIFF) may only be 2048px. Fetch a
      // larger source at save time so the exported copy keeps full quality.
      let exportImage = state.image;
      let exportUrl = '';
      if (!state.sourceDirect && state.sourceMax < EXPORT_MAX) {
        try {
          const data = await playerApi.getPhotoData(source, EXPORT_MAX);
          if (data && data.byteLength) {
            const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
            exportUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
            const hiRes = new Image();
            if (await loadImage(exportUrl, hiRes)) exportImage = hiRes;
          }
        } catch {}
      }

      const output = document.createElement('canvas');
      try {
        drawBase(output, exportImage, state.settings, { maxDim: EXPORT_MAX, showFull: false });
        // The export canvas is brand new, so use a throwaway cache: sharing the
        // preview cache could hand back an analysis of different pixels.
        renderAdjusted(output, state.settings, {
          draft: false,
          pixelScale: Math.max(1, Math.max(output.width, output.height) / PREVIEW_MAX),
          cache: new RenderCache(),
          baseCanvas: output
        });
      } finally {
        if (exportUrl) URL.revokeObjectURL(exportUrl);
      }
      const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg';
      const blob = await canvasToBlob(output, mime, format === 'png' ? undefined : format === 'webp' ? 0.95 : 0.93);
      if (!blob || !blob.size) throw new Error('The edited image could not be encoded.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const savedPath = await playerApi.savePhotoEdit(source, bytes, format, replace ? 'overwrite' : 'copy');
      if (!savedPath) throw new Error(replace ? 'The original photo could not be updated.' : 'The edited copy could not be saved.');
      close();
      await onSaved(savedPath, replace);
      showToast(replace ? `Updated ${baseName(savedPath)}` : `Saved ${baseName(savedPath)}`);
    } catch (error) {
      showToast(error.message || 'Could not save the edited photo');
      editHint.textContent = 'Nothing was changed on the original file';
      editSave.disabled = false;
      if (state.open) { renderPreview(); scheduleThumbnails(); }
    } finally {
      state.saving = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */

  function wireEvents() {
    editTabs.addEventListener('click', event => {
      const button = event.target.closest('[data-tool]');
      if (button) setTool(button.dataset.tool);
    });

    for (const input of document.querySelectorAll('[data-adjust]')) {
      input.addEventListener('input', () => {
        if (!state.open) return;
        state.settings[input.dataset.adjust] = Number(input.value);
        state.settings.filter = 'original';
        const output = input.parentElement.querySelector('output');
        if (output) output.textContent = formatAdjust(input, Number(input.value));
        refreshSlider(input);
        syncFilterButtons();
        schedulePreview({ draft: true });
      });
      input.addEventListener('change', () => {
        if (state.open) pushHistory();
      });
      // Double-clicking a slider row snaps just that control back to neutral.
      input.closest('.edit-slider')?.addEventListener('dblclick', event => {
        event.preventDefault();
        if (state.open) resetSlider(input);
      });
    }

    for (const button of document.querySelectorAll('[data-mixer-channel]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.mixerChannel = button.dataset.mixerChannel;
        syncMixer();
      });
    }

    for (const button of document.querySelectorAll('[data-mixer-mode]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.mixerMode = button.dataset.mixerMode;
        state.settings.filter = 'original';
        syncAll();
        schedulePreview();
        pushHistory();
      });
    }

    for (const input of document.querySelectorAll('[data-mixer-adjust]')) {
      input.addEventListener('input', () => {
        if (!state.open) return;
        const channel = state.settings.mixerChannel;
        state.settings.mixer[channel][input.dataset.mixerAdjust] = Number(input.value);
        state.settings.filter = 'original';
        const output = input.parentElement.querySelector('output');
        if (output) output.textContent = String(input.value);
        refreshSlider(input);
        syncFilterButtons();
        schedulePreview({ draft: true });
      });
      input.addEventListener('change', () => {
        if (state.open) pushHistory();
      });
      input.closest('.edit-slider')?.addEventListener('dblclick', event => {
        event.preventDefault();
        if (state.open) resetSlider(input);
      });
    }

    for (const input of document.querySelectorAll('[data-grade]')) {
      input.addEventListener('input', () => {
        if (!state.open) return;
        state.settings[input.dataset.grade] = input.value;
        state.settings.filter = 'original';
        syncFilterButtons();
        schedulePreview({ draft: true });
      });
      input.addEventListener('change', () => {
        if (state.open) pushHistory();
      });
    }

    for (const button of document.querySelectorAll('[data-mask-type]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.maskType = button.dataset.maskType;
        state.settings.filter = 'original';
        syncMaskTypes();
        syncFilterButtons();
        schedulePreview();
        pushHistory();
      });
    }

    for (const button of document.querySelectorAll('[data-mask-invert]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.maskInvert = button.dataset.maskInvert === 'true';
        state.settings.filter = 'original';
        syncMaskTypes();
        syncFilterButtons();
        schedulePreview();
        pushHistory();
      });
    }

    for (const button of document.querySelectorAll('[data-curve-channel]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.curveChannel = button.dataset.curveChannel;
        syncCurveChannels();
        drawCurveEditor();
      });
    }

    byId('curveReset')?.addEventListener('click', resetCurve);
    const curveCanvas = byId('curveCanvas');
    if (curveCanvas) {
      curveCanvas.addEventListener('pointerdown', onCurvePointerDown);
      curveCanvas.addEventListener('dblclick', onCurveDoubleClick);
    }

    for (const button of document.querySelectorAll('[data-filter]')) {
      button.addEventListener('click', () => applyFilter(button.dataset.filter));
    }

    byId('editAuto')?.addEventListener('click', () => applyFilter('auto'));
    byId('editAutoTone')?.addEventListener('click', applyAutoTone);
    byId('editAutoWhite')?.addEventListener('click', applyAutoWhite);
    byId('editUndo')?.addEventListener('click', undo);
    byId('editRedo')?.addEventListener('click', redo);

    for (const button of document.querySelectorAll('.edit-aspect')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        if (!state.cropMode) enterCropMode();
        state.cropAspect = button.dataset.aspect;
        for (const other of document.querySelectorAll('.edit-aspect')) other.classList.toggle('active', other === button);
        applyAspectToDraft(cropAspectValue());
      });
    }

    byId('editCropToggle')?.addEventListener('click', () => {
      if (!state.open) return;
      if (state.cropMode) exitCropMode(); else enterCropMode();
    });
    byId('editCropApply')?.addEventListener('click', applyCrop);
    byId('editCropClear')?.addEventListener('click', clearCrop);

    for (const button of document.querySelectorAll('[data-rotate]')) {
      button.addEventListener('click', () => {
        const action = button.dataset.rotate;
        if (action === 'flip-h' || action === 'flip-v') flipEdit(action === 'flip-h' ? 'h' : 'v');
        else rotateEdit(action);
      });
    }

    byId('editReset')?.addEventListener('click', resetEdit);
    editSave.addEventListener('click', () => {
      if (!state.open || state.saving) return;
      setSaveMenu(saveMenu()?.classList.contains('hidden') ?? false);
    });
    for (const item of document.querySelectorAll('[data-save-mode]')) {
      item.addEventListener('click', () => {
        if (!state.open || state.saving) return;
        void save(item.dataset.saveMode === 'replace' ? 'replace' : 'copy');
      });
    }
    // Clicking anywhere outside the menu closes it without stealing the click.
    document.addEventListener('pointerdown', event => {
      if (!state.open) return;
      if (event.target.closest?.('.edit-save-wrap')) return;
      setSaveMenu(false);
    });
    // Escape closes the menu first, before the viewer's own handler closes the
    // whole editor (capture phase makes sure we run first).
    document.addEventListener('keydown', event => {
      if (!state.open || event.key !== 'Escape') return;
      if (saveMenu()?.classList.contains('hidden') !== false) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSaveMenu(false);
    }, true);
    byId('editClose')?.addEventListener('click', close);

    cropBox.addEventListener('pointerdown', onCropPointerDown);
    window.addEventListener('pointermove', onCropPointerMove);
    window.addEventListener('pointermove', onCurvePointerMove);
    window.addEventListener('pointermove', onViewPointerMove);
    window.addEventListener('pointermove', onComparePointerMove);
    window.addEventListener('pointerup', onCropPointerUp);
    window.addEventListener('pointerup', onCurvePointerUp);
    window.addEventListener('pointerup', onViewPointerUp);
    window.addEventListener('pointerup', onComparePointerUp);
    window.addEventListener('pointercancel', onCropPointerUp);
    window.addEventListener('pointercancel', onCurvePointerUp);
    window.addEventListener('pointercancel', onViewPointerUp);
    window.addEventListener('pointercancel', onComparePointerUp);

    editView.addEventListener('pointerdown', onViewPointerDown);
    editView.addEventListener('dblclick', onViewDoubleClick);
    editView.addEventListener('wheel', onViewWheel, { passive: false });

    const divider = byId('editCompareDivider');
    divider?.addEventListener('pointerdown', onComparePointerDown);
    divider?.addEventListener('dblclick', resetCompare);

    for (const button of document.querySelectorAll('[data-edit-zoom]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        const action = button.dataset.editZoom;
        if (action === 'in') setViewZoom(state.viewZoom * ZOOM_STEP);
        else if (action === 'out') setViewZoom(state.viewZoom / ZOOM_STEP);
        else resetViewZoom();
      });
    }

    const compareButton = byId('editCompare');
    if (compareButton) {
      compareButton.setAttribute('aria-pressed', 'false');
      compareButton.addEventListener('click', () => {
        if (!state.open) return;
        showCompare(!state.compareOn);
      });
    }

    document.addEventListener('keydown', event => {
      if (!state.open) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if (modifier && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === '+' || event.key === '=') { event.preventDefault(); setViewZoom(state.viewZoom * ZOOM_STEP); }
      else if (event.key === '-') { event.preventDefault(); setViewZoom(state.viewZoom / ZOOM_STEP); }
      else if (event.key === '0') { event.preventDefault(); resetViewZoom(); }
      else if (event.key === '\\') { event.preventDefault(); showCompare(!state.compareOn); }
    });

    window.addEventListener('resize', () => {
      if (!state.open) return;
      fitCanvasToView();
      if (state.cropMode) updateCropBox();
      if (state.tool === 'curve') drawCurveEditor();
      if (state.compareOn) applyCompareClip();
    });
  }

  wireEvents();

  return {
    open,
    close,
    toggle: () => { if (state.open) close(); else void open(); },
    isOpen: () => state.open,
    getLastRenderMs: () => state.lastRenderMs
  };
}
