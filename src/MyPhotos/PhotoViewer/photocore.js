// Image-processing core for the MyPhotos editor.
//
// The pipeline is split into small passes so the editor can cache the
// geometry stage and only re-run the expensive work when it is needed:
//
//   blur -> optics -> tone/white balance/color -> denoise -> presence
//        -> sharpen -> glow/bloom -> finishing (vignette + grain)
//
// Tone and white balance are baked into per-channel LUTs (computed in linear
// light), while everything that depends on local luminance or hue runs in a
// single tight pixel loop. All helpers are pure and take a 2D canvas whose
// geometry has already been rendered by the editor.

export const MIXER_CHANNELS = [
  { id: 'red', label: 'Red', hue: 0 },
  { id: 'orange', label: 'Orange', hue: 30 },
  { id: 'yellow', label: 'Yellow', hue: 60 },
  { id: 'green', label: 'Green', hue: 120 },
  { id: 'aqua', label: 'Aqua', hue: 180 },
  { id: 'blue', label: 'Blue', hue: 240 },
  { id: 'purple', label: 'Purple', hue: 270 },
  { id: 'magenta', label: 'Magenta', hue: 300 }
];

export const GEOMETRY_KEYS = [
  'rotation', 'flipH', 'flipV', 'crop', 'straighten', 'scale', 'perspectiveH', 'perspectiveV'
];

export const DEFAULT_GRADE = '#808080';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const num = value => Number(value) || 0;

export { clamp };

/* ------------------------------------------------------------------ */
/* Colour space helpers                                                */
/* ------------------------------------------------------------------ */

// The sRGB transfer function is sampled once. Working in linear light is what
// keeps exposure and white-balance moves from clipping colour, which is the
// main weakness of doing the math directly on 8-bit sRGB values.
const SRGB_TO_LINEAR = new Float32Array(256);
for (let index = 0; index < 256; index++) {
  const value = index / 255;
  SRGB_TO_LINEAR[index] = value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(value) {
  const v = clamp(value, 0, 1);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function smoothstep(edge0, edge1, value) {
  const span = edge1 - edge0 || 1e-6;
  const t = clamp((value - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

// Hue rotation around the luma axis. Used by the "hue shift" control; it
// preserves luminance, so rotating hues does not darken the image.
function hueMatrix(angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072
  ];
}

function colorDelta(hex) {
  const value = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!value) return [0, 0, 0];
  const number = parseInt(value[1], 16);
  return [
    ((number >> 16 & 255) - 128) / 128 * 70,
    ((number >> 8 & 255) - 128) / 128 * 70,
    ((number & 255) - 128) / 128 * 70
  ];
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function emptyMixer() {
  return Object.fromEntries(MIXER_CHANNELS.map(channel => [channel.id, { hue: 0, sat: 0, lum: 0 }]));
}

export function defaultCurves() {
  return { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
}

export function defaultSettings() {
  return {
    rotation: 0,
    flipH: false,
    flipV: false,
    crop: null,
    straighten: 0,
    scale: 100,
    perspectiveH: 0,
    perspectiveV: 0,
    exposure: 0,
    brightness: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    clarity: 0,
    texture: 0,
    dehaze: 0,
    temperature: 0,
    tint: 0,
    vibrance: 0,
    saturation: 0,
    colorBalance: 0,
    mixerChannel: 'red',
    mixerMode: 'hsl',
    mixer: emptyMixer(),
    gradeShadows: DEFAULT_GRADE,
    gradeMidtones: DEFAULT_GRADE,
    gradeHighlights: DEFAULT_GRADE,
    gradeGlobal: DEFAULT_GRADE,
    gradeBlending: 50,
    gradeBalance: 0,
    curves: defaultCurves(),
    curveChannel: 'rgb',
    sharpen: 0,
    sharpenRadius: 1,
    sharpenMask: 0,
    denoise: 0,
    denoiseColor: 0,
    grain: 0,
    grainSize: 1.5,
    vignette: 0,
    vignetteMidpoint: 50,
    vignetteFeather: 50,
    glow: 0,
    bloom: 0,
    blur: 0,
    fade: 0,
    lensCorrection: 0,
    chromatic: 0,
    distortion: 0,
    maskType: 'none',
    maskAngle: 0,
    maskPosition: 50,
    maskSize: 60,
    maskFeather: 50,
    maskInvert: false,
    maskExposure: 0,
    maskContrast: 0,
    maskSaturation: 0,
    filter: 'original'
  };
}

// Presets are complete looks: applying one starts from the defaults so a
// previous edit can never leak through. Grading colours are 50% grey when the
// look does not use them.
export const PRESETS = {
  original: {},
  auto: {},
  vivid: { contrast: 10, vibrance: 32, saturation: 6, clarity: 12, blacks: -6, temperature: 3 },
  warm: { temperature: 28, tint: 6, vibrance: 10, contrast: 4, highlights: -6, shadows: 8 },
  cool: { temperature: -26, tint: -4, contrast: 7, vibrance: 6, shadows: 6 },
  portrait: { contrast: 4, highlights: -14, shadows: 14, vibrance: 14, clarity: -4, texture: 6, temperature: 6, tint: 3 },
  mono: { saturation: -100, contrast: 12, clarity: 10, grain: 8, fade: 4, blacks: -4 },
  fade: { contrast: -10, saturation: -14, fade: 42, blacks: 12, highlights: -8, grain: 6 },
  noir: { saturation: -100, contrast: 30, blacks: -18, clarity: 14, grain: 10, vignette: 24, vignetteMidpoint: 38 },
  pop: { vibrance: 26, saturation: 14, contrast: 16, clarity: 10, temperature: 2 },
  cinematic: {
    contrast: 8, fade: 18, vibrance: -4, saturation: -6, vignette: 14,
    gradeShadows: '#55779c', gradeHighlights: '#e7b184', gradeBlending: 42, gradeBalance: 8
  }
};

/* ------------------------------------------------------------------ */
/* Tone curve (monotone cubic Hermite / Fritsch-Carlson)               */
/* ------------------------------------------------------------------ */

// Piecewise-linear curves leave visible corners and PCHIP avoids the
// overshoot a naive Catmull-Rom gives, so this is what photographic apps use.
export function curveSampler(points) {
  const sorted = (Array.isArray(points) && points.length >= 2 ? points : [[0, 0], [1, 1]])
    .map(point => [clamp(num(point[0]), 0, 1), clamp(num(point[1]), 0, 1)])
    .sort((left, right) => left[0] - right[0]);
  const count = sorted.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    xs[index] = sorted[index][0];
    ys[index] = sorted[index][1];
  }
  const slopes = new Float64Array(Math.max(1, count - 1));
  for (let index = 0; index < count - 1; index++) {
    const span = xs[index + 1] - xs[index] || 1e-6;
    slopes[index] = (ys[index + 1] - ys[index]) / span;
  }
  const tangents = new Float64Array(count);
  tangents[0] = slopes[0] || 0;
  tangents[count - 1] = slopes[Math.max(0, count - 2)] || 0;
  for (let index = 1; index < count - 1; index++) {
    const left = slopes[index - 1];
    const right = slopes[index];
    tangents[index] = left * right <= 0 ? 0 : (left + right) / 2;
  }
  // Enforce monotonicity so a curve can never fold back on itself.
  for (let index = 0; index < count - 1; index++) {
    const slope = slopes[index];
    if (!slope) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const a = tangents[index] / slope;
    const b = tangents[index + 1] / slope;
    const sum = a * a + b * b;
    if (sum > 9) {
      const scale = 3 / Math.sqrt(sum);
      tangents[index] = scale * a * slope;
      tangents[index + 1] = scale * b * slope;
    }
  }
  return value => {
    if (value <= xs[0]) return ys[0];
    if (value >= xs[count - 1]) return ys[count - 1];
    let index = 0;
    while (index < count - 2 && value > xs[index + 1]) index++;
    const span = xs[index + 1] - xs[index] || 1e-6;
    const t = (value - xs[index]) / span;
    const t2 = t * t;
    const t3 = t2 * t;
    return clamp(
      (2 * t3 - 3 * t2 + 1) * ys[index]
      + (t3 - 2 * t2 + t) * span * tangents[index]
      + (-2 * t3 + 3 * t2) * ys[index + 1]
      + (t3 - t2) * span * tangents[index + 1],
      0, 1
    );
  };
}

export function sampleCurve(points, value) {
  return curveSampler(points)(value);
}

export function curveLut(points) {
  const sample = curveSampler(points);
  const lut = new Uint8ClampedArray(256);
  for (let index = 0; index < 256; index++) lut[index] = clamp(sample(index / 255) * 255, 0, 255);
  return lut;
}

/* ------------------------------------------------------------------ */
/* LUT builders                                                        */
/* ------------------------------------------------------------------ */

// Everything that only depends on the input channel value is collapsed into
// three 256-entry LUTs: white balance gains and exposure in linear light, then
// brightness/contrast/whites/blacks/fade and finally the RGB + per-channel
// curves. A slider drag therefore costs three array lookups per channel.
export function buildToneLuts(settings) {
  const temperature = clamp(num(settings.temperature), -100, 100) / 100;
  const tint = clamp(num(settings.tint), -100, 100) / 100;
  const exposure = Math.pow(2, clamp(num(settings.exposure), -100, 100) / 50);
  const brightness = clamp(num(settings.brightness), -100, 100) / 100 * 0.22;
  const contrast = 1 + clamp(num(settings.contrast), -100, 100) / 100 * 0.85;
  const whites = clamp(num(settings.whites), -100, 100) / 100;
  const blacks = clamp(num(settings.blacks), -100, 100) / 100;
  const fade = clamp(num(settings.fade), 0, 100) / 100;

  const gains = [
    Math.pow(2, temperature * 0.50 + tint * 0.14),
    Math.pow(2, -tint * 0.28),
    Math.pow(2, -temperature * 0.50 + tint * 0.14)
  ];
  // Partial luminance compensation keeps white balance from acting like a
  // second exposure slider.
  const lumaGain = 0.2126 * gains[0] + 0.7152 * gains[1] + 0.0722 * gains[2];
  const norm = Math.pow(lumaGain, -0.82);
  const channelGain = gains.map(gain => gain * norm * exposure);

  const curves = settings.curves || defaultCurves();
  const rgb = curveLut(curves.rgb);
  const red = curveLut(curves.r);
  const green = curveLut(curves.g);
  const blue = curveLut(curves.b);

  const luts = {
    r: new Uint8ClampedArray(256),
    g: new Uint8ClampedArray(256),
    b: new Uint8ClampedArray(256)
  };
  for (let index = 0; index < 256; index++) {
    for (let channel = 0; channel < 3; channel++) {
      let value = SRGB_TO_LINEAR[index] * channelGain[channel];
      value = linearToSrgb(value) + brightness;
      value = (value - 0.5) * contrast + 0.5;
      const anchor = clamp(value, 0, 1);
      if (whites) value += whites * 0.30 * anchor * anchor;
      if (blacks) value += blacks * 0.30 * (1 - anchor) * (1 - anchor);
      if (fade) {
        value = value * (1 - 0.22 * fade) + 0.10 * fade;
        if (value > 0.62) value -= (value - 0.62) * 0.35 * fade;
      }
      const tone = rgb[clamp(Math.round(clamp(value, 0, 1) * 255), 0, 255)];
      const target = channel === 0 ? red : channel === 1 ? green : blue;
      luts[channel === 0 ? 'r' : channel === 1 ? 'g' : 'b'][index] = target[tone];
    }
  }
  return luts;
}

function lutsAreIdentity(luts) {
  for (let index = 0; index < 256; index++) {
    if (luts.r[index] !== index || luts.g[index] !== index || luts.b[index] !== index) return false;
  }
  return true;
}

function colorDeltaIsNeutral(hex) {
  const delta = colorDelta(hex);
  return Math.abs(delta[0]) < 0.001 && Math.abs(delta[1]) < 0.001 && Math.abs(delta[2]) < 0.001;
}

// Split toning: shadow/midtone/highlight colours weighted by luma and baked
// into three per-luma offset LUTs, so the pixel loop only does three adds.
function buildGradeLut(settings) {
  const amount = clamp(num(settings.gradeBlending), 0, 100) / 100;
  if (!amount) return null;
  const shadows = colorDelta(settings.gradeShadows);
  const midtones = colorDelta(settings.gradeMidtones);
  const highlights = colorDelta(settings.gradeHighlights);
  const global = colorDelta(settings.gradeGlobal);
  if (colorDeltaIsNeutral(settings.gradeShadows) && colorDeltaIsNeutral(settings.gradeMidtones)
    && colorDeltaIsNeutral(settings.gradeHighlights) && colorDeltaIsNeutral(settings.gradeGlobal)) return null;
  const balance = clamp(num(settings.gradeBalance), -100, 100) / 100;
  const lut = { r: new Float32Array(256), g: new Float32Array(256), b: new Float32Array(256) };
  for (let index = 0; index < 256; index++) {
    const luma = index / 255;
    let shadowWeight = (1 - luma) * (1 - luma);
    let highlightWeight = luma * luma;
    const midtoneWeight = Math.max(0, 1 - shadowWeight - highlightWeight);
    shadowWeight *= 1 - balance * 0.5;
    highlightWeight *= 1 + balance * 0.5;
    for (let channel = 0; channel < 3; channel++) {
      const offset = (global[channel]
        + shadows[channel] * shadowWeight
        + midtones[channel] * midtoneWeight
        + highlights[channel] * highlightWeight) * amount;
      lut[channel === 0 ? 'r' : channel === 1 ? 'g' : 'b'][index] = offset;
    }
  }
  return lut;
}

// The HSL mixer is evaluated through a 360-entry hue table. Building it once
// removes the per-pixel angular distance and smoothstep math.
function buildMixerTable(settings) {
  const mode = settings.mixerMode === 'point' ? 'point' : settings.mixerMode === 'range' ? 'range' : 'hsl';
  const inner = mode === 'point' ? 8 : mode === 'range' ? 35 : 15;
  const outer = mode === 'point' ? 26 : mode === 'range' ? 115 : 45;
  const hue = new Float32Array(360);
  const sat = new Float32Array(360);
  const lum = new Float32Array(360);
  let active = false;
  for (const channel of MIXER_CHANNELS) {
    const values = settings.mixer?.[channel.id];
    if (!values) continue;
    const shift = clamp(num(values.hue), -100, 100);
    const satValue = clamp(num(values.sat), -100, 100);
    const lumValue = clamp(num(values.lum), -100, 100);
    if (!shift && !satValue && !lumValue) continue;
    active = true;
    for (let degree = 0; degree < 360; degree++) {
      let distance = Math.abs(degree - channel.hue);
      if (distance > 180) distance = 360 - distance;
      const weight = 1 - smoothstep(inner, outer, distance);
      if (!weight) continue;
      hue[degree] += shift / 100 * 30 * weight;
      sat[degree] += satValue / 100 * weight;
      lum[degree] += lumValue / 100 * 0.30 * weight;
    }
  }
  return active ? { hue, sat, lum } : null;
}

/* ------------------------------------------------------------------ */
/* Scratch canvases                                                    */
/* ------------------------------------------------------------------ */

let scratchCanvas = null;
let scratchContext = null;

function getScratchContext(width, height) {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchContext = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  scratchContext.setTransform(1, 0, 0, 1, 0, 0);
  scratchContext.filter = 'none';
  scratchContext.globalAlpha = 1;
  scratchContext.globalCompositeOperation = 'source-over';
  scratchContext.clearRect(0, 0, width, height);
  return scratchContext;
}

// Returns a scratch canvas holding a Gaussian-blurred copy of `canvas`.
// Chromium's canvas filter is hardware accelerated and far faster than a
// hand-written convolution at preview sizes.
function blurredCopy(canvas, radius, filterPrefix = '') {
  const width = canvas.width;
  const height = canvas.height;
  const ctx = getScratchContext(width, height);
  ctx.filter = `${filterPrefix}blur(${Math.max(0.1, radius).toFixed(2)}px)`;
  ctx.drawImage(canvas, 0, 0);
  ctx.filter = 'none';
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Optics: lens distortion + chromatic aberration (bilinear)           */
/* ------------------------------------------------------------------ */

export function applyOptics(canvas, settings) {
  const distortion = clamp(num(settings.distortion), -100, 100) / 100;
  const chromatic = clamp(num(settings.chromatic), -100, 100) / 100;
  if (!distortion && !chromatic) return;
  const width = canvas.width;
  const height = canvas.height;
  if (width < 4 || height < 4) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let source;
  try { source = ctx.getImageData(0, 0, width, height); } catch { return; }
  const src = source.data;
  const output = ctx.createImageData(width, height);
  const out = output.data;
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const norm = 1 / (cx * cx + cy * cy || 1);
  const ca = chromatic * 0.012;
  const hasCa = Math.abs(ca) > 1e-5;
  // Without compensation a positive distortion samples past the frame edge and
  // smears the border pixels, so the whole mapping is pre-scaled to keep the
  // corner sampling exactly on the source corner. No clamping, no border smear.
  // Negative distortion already samples inward everywhere, so it needs none.
  const strength = distortion * 0.55;
  const compensation = strength > 0 ? 1 / (1 + strength) : 1;

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const d2 = (dx * dx + dy2) * norm;
      const factor = compensation * (1 + strength * d2);
      const bx = cx + dx * factor;
      const by = cy + dy * factor;

      // Green is the reference axis; red/blue are pushed in opposite
      // directions radially to correct (or add) lateral CA.
      let gx = bx;
      let gy = by;
      let rx = hasCa ? cx + (bx - cx) * (1 + ca) : bx;
      let ry = hasCa ? cy + (by - cy) * (1 + ca) : by;
      let bx2 = hasCa ? cx + (bx - cx) * (1 - ca) : bx;
      let by2 = hasCa ? cy + (by - cy) * (1 - ca) : by;

      if (gx < 0) gx = 0; else if (gx > width - 1) gx = width - 1;
      if (gy < 0) gy = 0; else if (gy > height - 1) gy = height - 1;
      const gx0 = gx | 0;
      const gy0 = gy | 0;
      const gx1 = gx0 < width - 1 ? gx0 + 1 : gx0;
      const gy1 = gy0 < height - 1 ? gy0 + 1 : gy0;
      const gfx = gx - gx0;
      const gfy = gy - gy0;
      const g00 = (gy0 * width + gx0) * 4;
      const g10 = (gy0 * width + gx1) * 4;
      const g01 = (gy1 * width + gx0) * 4;
      const g11 = (gy1 * width + gx1) * 4;
      const gw00 = (1 - gfx) * (1 - gfy);
      const gw10 = gfx * (1 - gfy);
      const gw01 = (1 - gfx) * gfy;
      const gw11 = gfx * gfy;
      const di = (y * width + x) * 4;

      if (!hasCa) {
        const red = src[g00] * gw00 + src[g10] * gw10 + src[g01] * gw01 + src[g11] * gw11;
        const green = src[g00 + 1] * gw00 + src[g10 + 1] * gw10 + src[g01 + 1] * gw01 + src[g11 + 1] * gw11;
        const blue = src[g00 + 2] * gw00 + src[g10 + 2] * gw10 + src[g01 + 2] * gw01 + src[g11 + 2] * gw11;
        out[di] = red; out[di + 1] = green; out[di + 2] = blue; out[di + 3] = 255;
        continue;
      }

      if (rx < 0) rx = 0; else if (rx > width - 1) rx = width - 1;
      if (ry < 0) ry = 0; else if (ry > height - 1) ry = height - 1;
      if (bx2 < 0) bx2 = 0; else if (bx2 > width - 1) bx2 = width - 1;
      if (by2 < 0) by2 = 0; else if (by2 > height - 1) by2 = height - 1;
      const rxi = rx | 0, ryi = ry | 0, bxi = bx2 | 0, byi = by2 | 0;
      const rxi1 = rxi < width - 1 ? rxi + 1 : rxi;
      const ryi1 = ryi < height - 1 ? ryi + 1 : ryi;
      const bxi1 = bxi < width - 1 ? bxi + 1 : bxi;
      const byi1 = byi < height - 1 ? byi + 1 : byi;
      const rfx = rx - rxi, rfy = ry - ryi, bfx = bx2 - bxi, bfy = by2 - byi;
      const r00 = (ryi * width + rxi) * 4, r10 = (ryi * width + rxi1) * 4;
      const r01 = (ryi1 * width + rxi) * 4, r11 = (ryi1 * width + rxi1) * 4;
      const b00 = (byi * width + bxi) * 4, b10 = (byi * width + bxi1) * 4;
      const b01 = (byi1 * width + bxi) * 4, b11 = (byi1 * width + bxi1) * 4;

      out[di] = src[r00] * (1 - rfx) * (1 - rfy) + src[r10] * rfx * (1 - rfy)
        + src[r01] * (1 - rfx) * rfy + src[r11] * rfx * rfy;
      out[di + 1] = src[g00 + 1] * gw00 + src[g10 + 1] * gw10 + src[g01 + 1] * gw01 + src[g11 + 1] * gw11;
      out[di + 2] = src[b00 + 2] * (1 - bfx) * (1 - bfy) + src[b10 + 2] * bfx * (1 - bfy)
        + src[b01 + 2] * (1 - bfx) * bfy + src[b11 + 2] * bfx * bfy;
      out[di + 3] = 255;
    }
  }
  ctx.putImageData(output, 0, 0);
}

/* ------------------------------------------------------------------ */
/* Dehaze (dark-channel prior)                                         */
/* ------------------------------------------------------------------ */

// O(1)-per-pixel box average via a summed-area table.
function boxBlurFloat(source, width, height, radius) {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += source[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
    }
  }
  const output = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = y - radius < 0 ? 0 : y - radius;
    const y1 = y + radius >= height ? height - 1 : y + radius;
    for (let x = 0; x < width; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius >= width ? width - 1 : x + radius;
      const sum = integral[(y1 + 1) * stride + x1 + 1]
        - integral[y0 * stride + x1 + 1]
        - integral[(y1 + 1) * stride + x0]
        + integral[y0 * stride + x0];
      output[y * width + x] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return output;
}

// Edge-preserving refinement: q = a * guide + b, where a and b are local
// regression coefficients over a box window. This is what keeps the dehaze
// transmission map glued to real edges instead of bleeding past them.
function guidedFilter(guide, input, width, height, radius, epsilon) {
  const count = width * height;
  const guideSquared = new Float32Array(count);
  const guideInput = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    const value = guide[index];
    guideSquared[index] = value * value;
    guideInput[index] = value * input[index];
  }
  const meanGuide = boxBlurFloat(guide, width, height, radius);
  const meanInput = boxBlurFloat(input, width, height, radius);
  const meanGuideSquared = boxBlurFloat(guideSquared, width, height, radius);
  const meanGuideInput = boxBlurFloat(guideInput, width, height, radius);
  const slope = new Float32Array(count);
  const offset = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    const variance = meanGuideSquared[index] - meanGuide[index] * meanGuide[index];
    const covariance = meanGuideInput[index] - meanGuide[index] * meanInput[index];
    const a = covariance / (variance + epsilon);
    slope[index] = a;
    offset[index] = meanInput[index] - a * meanGuide[index];
  }
  const meanSlope = boxBlurFloat(slope, width, height, radius);
  const meanOffset = boxBlurFloat(offset, width, height, radius);
  const output = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    output[index] = meanSlope[index] * guide[index] + meanOffset[index];
  }
  return output;
}

// Dark-channel prior: haze-free pixels always have at least one near-zero
// channel in a local patch. The patch minimum estimates the transmission map;
// the brightest of those pixels approximates the atmospheric light.
export function buildDehazeMap(canvas) {
  const maxDim = 320;
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const width = Math.max(8, Math.round(canvas.width * scale));
  const height = Math.max(8, Math.round(canvas.height * scale));
  const ctx = getScratchContext(width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, width, height);
  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height).data; } catch { return null; }
  const data = pixels;
  const minChannel = new Float32Array(width * height);
  for (let index = 0, pixel = 0; index < data.length; index += 4, pixel++) {
    minChannel[pixel] = Math.min(data[index], data[index + 1], data[index + 2]);
  }
  const dark = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let minimum = 255;
      for (let oy = -1; oy <= 1; oy++) {
        const sy = clamp(y + oy, 0, height - 1);
        for (let ox = -1; ox <= 1; ox++) {
          const sx = clamp(x + ox, 0, width - 1);
          const value = minChannel[sy * width + sx];
          if (value < minimum) minimum = value;
        }
      }
      dark[y * width + x] = minimum;
    }
  }
  // Atmospheric light: mean colour of the brightest 0.1% of the dark channel.
  const histogram = new Uint32Array(256);
  for (let pixel = 0; pixel < dark.length; pixel++) histogram[Math.round(dark[pixel])]++;
  const wanted = Math.max(1, Math.ceil(dark.length * 0.001));
  let accumulated = 0;
  let threshold = 255;
  for (let value = 255; value >= 0; value--) {
    accumulated += histogram[value];
    if (accumulated >= wanted) { threshold = value; break; }
  }
  let airR = 0, airG = 0, airB = 0, airCount = 0;
  for (let pixel = 0; pixel < dark.length; pixel++) {
    if (dark[pixel] < threshold) continue;
    const index = pixel * 4;
    airR += data[index];
    airG += data[index + 1];
    airB += data[index + 2];
    airCount++;
  }
  if (!airCount) airCount = 1;
  const air = [airR / airCount, airG / airCount, airB / airCount];
  const airLuma = Math.max(24, 0.2126 * air[0] + 0.7152 * air[1] + 0.0722 * air[2]);
  const transmission = new Float32Array(width * height);
  for (let pixel = 0; pixel < dark.length; pixel++) {
    transmission[pixel] = clamp(1 - 0.92 * (dark[pixel] / airLuma), 0.18, 1);
  }
  // The raw patch transmission map is blocky and produces bright halos around
  // high-contrast edges when upsampled. A guided filter (He et al.) refines it
  // against the image itself, so the map follows real object boundaries.
  const guide = new Float32Array(width * height);
  for (let pixel = 0, index = 0; pixel < guide.length; pixel++, index += 4) {
    guide[pixel] = (0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]) / 255;
  }
  const refined = guidedFilter(guide, transmission, width, height, 9, 0.006);
  for (let pixel = 0; pixel < refined.length; pixel++) {
    refined[pixel] = clamp(refined[pixel], 0.18, 1);
  }
  return { width, height, transmission: refined, air };
}

export class RenderCache {
  constructor() {
    this.dehaze = new WeakMap();
  }

  dehazeMap(canvas) {
    if (!this.dehaze.has(canvas)) this.dehaze.set(canvas, buildDehazeMap(canvas));
    return this.dehaze.get(canvas);
  }

  // Base canvases are reused in place when the geometry changes, so object
  // identity alone cannot tell whether a cached map is still valid.
  clear() {
    this.dehaze = new WeakMap();
  }
}

/* ------------------------------------------------------------------ */
/* Tone + colour pass                                                  */
/* ------------------------------------------------------------------ */

function buildMask(settings) {
  if (!settings.maskType || settings.maskType === 'none') return null;
  return {
    type: settings.maskType === 'radial' ? 'radial' : 'linear',
    angle: num(settings.maskAngle) * Math.PI / 180,
    position: clamp(num(settings.maskPosition) / 100, 0, 1),
    size: clamp(num(settings.maskSize) / 100, 0.03, 2),
    feather: clamp(num(settings.maskFeather) / 100, 0.01, 1),
    invert: Boolean(settings.maskInvert),
    exposure: Math.pow(2, clamp(num(settings.maskExposure), -100, 100) / 100),
    contrast: 1 + clamp(num(settings.maskContrast), -100, 100) / 100,
    saturation: 1 + clamp(num(settings.maskSaturation), -100, 100) / 100
  };
}

export function applyToneAndColor(ctx, width, height, settings, { dehazeMap = null } = {}) {
  const luts = buildToneLuts(settings);
  const highlights = clamp(num(settings.highlights), -100, 100) / 100;
  const shadows = clamp(num(settings.shadows), -100, 100) / 100;
  const vibrance = clamp(num(settings.vibrance), -100, 100) / 100;
  const saturation = clamp(num(settings.saturation), -100, 100) / 100;
  const dehaze = clamp(num(settings.dehaze), 0, 100) / 100;
  const hueAngle = clamp(num(settings.colorBalance), -100, 100) / 100 * Math.PI;
  const matrix = hueAngle ? hueMatrix(hueAngle) : null;
  const grade = buildGradeLut(settings);
  const mixer = buildMixerTable(settings);
  const mask = buildMask(settings);
  const useDehaze = Boolean(dehaze > 0.001 && dehazeMap);
  const identity = lutsAreIdentity(luts);

  if (identity && !highlights && !shadows && !vibrance && !saturation && !matrix
    && !grade && !mixer && !mask && !useDehaze) return;

  // Highlight/shadow strength depends only on luma, so it becomes two 256
  // entry tables instead of two smoothstep calls per pixel.
  const highlightWeight = new Float32Array(256);
  const shadowWeight = new Float32Array(256);
  for (let index = 0; index < 256; index++) {
    const luma = index / 255;
    highlightWeight[index] = smoothstep(0.52, 1, luma) * highlights * 0.9;
    shadowWeight[index] = (1 - smoothstep(0, 0.48, luma)) * shadows * 0.9;
  }

  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height); } catch { return; }
  const data = pixels.data;
  const lutR = luts.r, lutG = luts.g, lutB = luts.b;
  const satAdj = saturation;
  const vibAdj = vibrance;
  const hl = highlights, sh = shadows;
  const hlPositive = hl > 0, shPositive = sh > 0;
  const gradeR = grade?.r, gradeG = grade?.g, gradeB = grade?.b;
  const maskCos = mask ? Math.cos(mask.angle) : 0;
  const maskSin = mask ? Math.sin(mask.angle) : 0;
  const maskPos = mask ? (mask.position - 0.5) * 1.1 : 0;
  const maskHalfFeather = mask ? mask.feather * 0.5 : 0;
  const maskSize = mask ? mask.size : 0;
  const maskRadialFeather = mask ? mask.feather * 0.4 : 0;
  const dh = useDehaze ? dehazeMap : null;
  const dhWidth = dh ? dh.width : 0;
  const dhHeight = dh ? dh.height : 0;
  const dhScaleX = dh ? (dh.width - 1) / Math.max(1, width - 1) : 0;
  const dhScaleY = dh ? (dh.height - 1) / Math.max(1, height - 1) : 0;
  const airR = dh ? dh.air[0] : 0, airG = dh ? dh.air[1] : 0, airB = dh ? dh.air[2] : 0;

  for (let y = 0; y < height; y++) {
    const py = y / height - 0.5;
    const dy2 = py * py;
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      let red = lutR[data[index]];
      let green = lutG[data[index + 1]];
      let blue = lutB[data[index + 2]];
      let luma = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;

      if (hl || sh) {
        const lumaIndex = luma <= 0 ? 0 : luma >= 1 ? 255 : (luma * 255 + 0.5) | 0;
        if (hl) {
          const weight = highlightWeight[lumaIndex];
          if (hlPositive) {
            red += (255 - red) * weight;
            green += (255 - green) * weight;
            blue += (255 - blue) * weight;
          } else {
            red += red * weight;
            green += green * weight;
            blue += blue * weight;
          }
        }
        if (sh) {
          const weight = shadowWeight[lumaIndex];
          if (shPositive) {
            red += (255 - red) * weight;
            green += (255 - green) * weight;
            blue += (255 - blue) * weight;
          } else {
            red += red * weight;
            green += green * weight;
            blue += blue * weight;
          }
        }
        luma = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
      }

      if (dh) {
        const fx = x * dhScaleX;
        const fy = y * dhScaleY;
        const x0 = fx | 0;
        const y0 = fy | 0;
        const x1 = x0 < dhWidth - 1 ? x0 + 1 : x0;
        const y1 = y0 < dhHeight - 1 ? y0 + 1 : y0;
        const fxWeight = fx - x0;
        const fyWeight = fy - y0;
        const top = dh.transmission[y0 * dhWidth + x0] * (1 - fxWeight)
          + dh.transmission[y0 * dhWidth + x1] * fxWeight;
        const bottom = dh.transmission[y1 * dhWidth + x0] * (1 - fxWeight)
          + dh.transmission[y1 * dhWidth + x1] * fxWeight;
        const transmission = top * (1 - fyWeight) + bottom * fyWeight;
        if (transmission < 0.999) {
          const inverse = 1 / transmission;
          const nextR = (red - airR) * inverse + airR;
          const nextG = (green - airG) * inverse + airG;
          const nextB = (blue - airB) * inverse + airB;
          red += (nextR - red) * dehaze;
          green += (nextG - green) * dehaze;
          blue += (nextB - blue) * dehaze;
        }
      }

      if (satAdj || vibAdj) {
        const maximum = red > green ? (red > blue ? red : blue) : (green > blue ? green : blue);
        const minimum = red < green ? (red < blue ? red : blue) : (green < blue ? green : blue);
        const pixelSaturation = maximum > 0 ? (maximum - minimum) / maximum : 0;
        let factor = 1 + satAdj + vibAdj * (1 - pixelSaturation);
        if (factor < 0) factor = 0;
        if (factor !== 1) {
          const grey = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          red = grey + (red - grey) * factor;
          green = grey + (green - grey) * factor;
          blue = grey + (blue - grey) * factor;
        }
      }

      if (matrix) {
        const nextR = matrix[0] * red + matrix[1] * green + matrix[2] * blue;
        const nextG = matrix[3] * red + matrix[4] * green + matrix[5] * blue;
        const nextB = matrix[6] * red + matrix[7] * green + matrix[8] * blue;
        red = nextR;
        green = nextG;
        blue = nextB;
      }

      if (mixer) {
        const maximum = red > green ? (red > blue ? red : blue) : (green > blue ? green : blue);
        const minimum = red < green ? (red < blue ? red : blue) : (green < blue ? green : blue);
        const delta = maximum - minimum;
        if (delta > 0.5 && maximum > 0) {
          let hue;
          if (maximum === red) hue = (green - blue) / delta;
          else if (maximum === green) hue = (blue - red) / delta + 2;
          else hue = (red - green) / delta + 4;
          hue *= 60;
          if (hue < 0) hue += 360;
          if (hue >= 360) hue -= 360;
          const hueIndex = hue >= 359.5 ? 359 : hue | 0;
          const shift = mixer.hue[hueIndex];
          const satChange = mixer.sat[hueIndex];
          const lumChange = mixer.lum[hueIndex];
          if (shift !== 0 || satChange !== 0 || lumChange !== 0) {
            let nextHue = hue + shift;
            if (nextHue < 0) nextHue += 360; else if (nextHue >= 360) nextHue -= 360;
            let nextSat = (delta / maximum) * (1 + satChange);
            nextSat = nextSat < 0 ? 0 : nextSat > 1 ? 1 : nextSat;
            let nextValue = maximum * (1 + lumChange);
            nextValue = nextValue < 0 ? 0 : nextValue > 255 ? 255 : nextValue;
            const chroma = nextValue * nextSat;
            const sector = nextHue / 60;
            const second = chroma * (1 - Math.abs(sector % 2 - 1));
            const match = nextValue - chroma;
            if (sector < 1) { red = chroma + match; green = second + match; blue = match; }
            else if (sector < 2) { red = second + match; green = chroma + match; blue = match; }
            else if (sector < 3) { red = match; green = chroma + match; blue = second + match; }
            else if (sector < 4) { red = match; green = second + match; blue = chroma + match; }
            else if (sector < 5) { red = second + match; green = match; blue = chroma + match; }
            else { red = chroma + match; green = match; blue = second + match; }
          }
        }
      }

      if (gradeR) {
        luma = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
        const lumaIndex = luma <= 0 ? 0 : luma >= 1 ? 255 : (luma * 255 + 0.5) | 0;
        red += gradeR[lumaIndex];
        green += gradeG[lumaIndex];
        blue += gradeB[lumaIndex];
      }

      if (mask) {
        let weight;
        if (mask.type === 'linear') {
          const projection = (x / width - 0.5) * maskCos + py * maskSin;
          weight = smoothstep(maskPos - maskHalfFeather, maskPos + maskHalfFeather, projection);
        } else {
          const px = x / width - 0.5;
          const radius = Math.sqrt(px * px + dy2) / 0.7071;
          weight = 1 - smoothstep(maskSize - maskRadialFeather, maskSize + maskRadialFeather, radius);
        }
        if (mask.invert) weight = 1 - weight;
        if (weight > 0.001) {
          const grey = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          let nextR = (grey + (red - grey) * mask.saturation) * mask.exposure;
          let nextG = (grey + (green - grey) * mask.saturation) * mask.exposure;
          let nextB = (grey + (blue - grey) * mask.saturation) * mask.exposure;
          nextR = (nextR - 128) * mask.contrast + 128;
          nextG = (nextG - 128) * mask.contrast + 128;
          nextB = (nextB - 128) * mask.contrast + 128;
          red += (nextR - red) * weight;
          green += (nextG - green) * weight;
          blue += (nextB - blue) * weight;
        }
      }

      data[index] = red < 0 ? 0 : red > 255 ? 255 : red;
      data[index + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
      data[index + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
      data[index + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

/* ------------------------------------------------------------------ */
/* Detail passes                                                       */
/* ------------------------------------------------------------------ */

// Edge-aware denoise: a small bilateral filter on luminance only (so colour is
// untouched), followed by a chroma smoother. Keeping the range weight tied to
// the local difference preserves edges while flattening sensor noise.
export function applyDenoise(canvas, settings) {
  const lumaAmount = clamp(num(settings.denoise), 0, 100) / 100;
  const colorAmount = clamp(num(settings.denoiseColor), 0, 100) / 100;
  if (!lumaAmount && !colorAmount) return;
  const width = canvas.width;
  const height = canvas.height;
  if (width < 4 || height < 4) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height); } catch { return; }
  const data = pixels.data;

  if (lumaAmount) {
    const luma = new Float32Array(width * height);
    for (let pixel = 0, index = 0; pixel < luma.length; pixel++, index += 4) {
      luma[pixel] = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
    }
    const range = 4 + lumaAmount * 34;
    // Range weights only depend on the absolute difference, so a 256-entry
    // table replaces a division inside the filter kernel.
    const rangeLut = new Float32Array(256);
    for (let index = 0; index < 256; index++) rangeLut[index] = 1 - Math.min(1, index / range);
    const radius = lumaAmount > 0.62 ? 2 : 1;
    // Separable bilateral approximation: horizontal then vertical. Two 5-tap
    // passes are both faster and less blotchy than one 9-tap pass.
    const horizontal = new Float32Array(luma.length);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const center = luma[row + x];
        let sum = 0;
        let total = 0;
        const from = x - radius < 0 ? 0 : x - radius;
        const to = x + radius >= width ? width - 1 : x + radius;
        for (let sx = from; sx <= to; sx++) {
          const value = luma[row + sx];
          const weight = rangeLut[(value - center) < 0 ? (center - value) | 0 : (value - center) | 0];
          sum += value * weight;
          total += weight;
        }
        horizontal[row + x] = total ? sum / total : center;
      }
    }
    const smooth = new Float32Array(luma.length);
    for (let y = 0; y < height; y++) {
      const from = y - radius < 0 ? 0 : y - radius;
      const to = y + radius >= height ? height - 1 : y + radius;
      for (let x = 0; x < width; x++) {
        const center = luma[y * width + x];
        let sum = 0;
        let total = 0;
        for (let sy = from; sy <= to; sy++) {
          const value = horizontal[sy * width + x];
          const weight = rangeLut[(value - center) < 0 ? (center - value) | 0 : (value - center) | 0];
          sum += value * weight;
          total += weight;
        }
        smooth[y * width + x] = total ? sum / total : center;
      }
    }
    for (let pixel = 0, index = 0; pixel < luma.length; pixel++, index += 4) {
      const delta = (smooth[pixel] - luma[pixel]) * lumaAmount;
      data[index] += delta;
      data[index + 1] += delta;
      data[index + 2] += delta;
    }
  }

  if (colorAmount) {
    // Smooth the red-green and blue-green differences (a cheap opponent
    // space) so colour blotches disappear without softening real edges. A
    // separable 3-tap box blur on those two planes is enough and very cheap.
    const rg = new Float32Array(width * height);
    const bg = new Float32Array(width * height);
    for (let pixel = 0, index = 0; pixel < rg.length; pixel++, index += 4) {
      rg[pixel] = data[index] - data[index + 1];
      bg[pixel] = data[index + 2] - data[index + 1];
    }
    const blend = colorAmount * 0.8;
    const third = 1 / 3;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const left = x > 0 ? row + x - 1 : row + x;
        const right = x < width - 1 ? row + x + 1 : row + x;
        const pixel = row + x;
        const avgRg = (rg[left] + rg[pixel] + rg[right]) * third;
        const avgBg = (bg[left] + bg[pixel] + bg[right]) * third;
        const index = pixel * 4;
        const green = data[index + 1];
        data[index] = green + rg[pixel] + (avgRg - rg[pixel]) * blend;
        data[index + 2] = green + bg[pixel] + (avgBg - bg[pixel]) * blend;
      }
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

// Clarity and texture are the same local-contrast operation at two radii, so
// they share one read of the canvas and one write-back. Clarity is weighted
// towards the midtones (large-radius detail looks wrong in shadows), while
// texture keeps a flatter weight and works on fine structure only.
export function applyPresence(canvas, settings) {
  const clarity = clamp(num(settings.clarity), -100, 100) / 100;
  const texture = clamp(num(settings.texture), -100, 100) / 100;
  if (!clarity && !texture) return;
  const width = canvas.width;
  const height = canvas.height;
  if (width < 3 || height < 3) return;
  const maxDim = Math.max(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let pixels;
  let softClarity = null;
  let softTexture = null;
  try {
    if (clarity) softClarity = blurredCopy(canvas, Math.max(2, maxDim * 0.028)).getImageData(0, 0, width, height);
    if (texture) softTexture = blurredCopy(canvas, Math.max(1, maxDim * 0.006)).getImageData(0, 0, width, height);
    pixels = ctx.getImageData(0, 0, width, height);
  } catch { return; }
  const data = pixels.data;
  const clarityData = softClarity ? softClarity.data : null;
  const textureData = softTexture ? softTexture.data : null;
  const clarityAmount = clarity * 1.15;
  const textureAmount = texture * 1.35;
  for (let index = 0; index < data.length; index += 4) {
    const luma = (0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]) / 255;
    let delta = 0;
    if (clarityData) {
      const softLuma = (0.2126 * clarityData[index] + 0.7152 * clarityData[index + 1] + 0.0722 * clarityData[index + 2]) / 255;
      delta += (luma - softLuma) * 255 * clarityAmount * 4 * luma * (1 - luma);
    }
    if (textureData) {
      const softLuma = (0.2126 * textureData[index] + 0.7152 * textureData[index + 1] + 0.0722 * textureData[index + 2]) / 255;
      const weight = 1 - Math.abs(luma - 0.5) * 1.1;
      delta += (luma - softLuma) * 255 * textureAmount * weight;
    }
    if (!delta) continue;
    data[index] += delta;
    data[index + 1] += delta;
    data[index + 2] += delta;
  }
  ctx.putImageData(pixels, 0, 0);
}

// Unsharp mask with a soft threshold. The threshold doubles as the noise
// mask, so flat areas gain no halos while real edges still crisp up.
export function applySharpen(canvas, settings, pixelScale = 1) {
  const amount = clamp(num(settings.sharpen), 0, 100) / 100;
  if (!amount) return;
  const radius = clamp(num(settings.sharpenRadius) || 1, 0.3, 6) * pixelScale;
  const threshold = clamp(num(settings.sharpenMask), 0, 100) / 100 * 48;
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const blurred = blurredCopy(canvas, radius);
  let pixels;
  let soft;
  try {
    pixels = ctx.getImageData(0, 0, width, height);
    soft = blurred.getImageData(0, 0, width, height);
  } catch { return; }
  const data = pixels.data;
  const base = soft.data;
  const softEdge = threshold + 6;
  for (let index = 0; index < data.length; index += 4) {
    const luma = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
    const softLuma = 0.2126 * base[index] + 0.7152 * base[index + 1] + 0.0722 * base[index + 2];
    const difference = luma - softLuma;
    const magnitude = difference < 0 ? -difference : difference;
    if (magnitude <= threshold) continue;
    const weight = threshold > 0 ? smoothstep(threshold, softEdge, magnitude) : 1;
    const delta = difference * amount * 1.8 * weight;
    data[index] += delta;
    data[index + 1] += delta;
    data[index + 2] += delta;
  }
  ctx.putImageData(pixels, 0, 0);
}

/* ------------------------------------------------------------------ */
/* Effects                                                             */
/* ------------------------------------------------------------------ */

export function applyLensBlur(canvas, settings, pixelScale = 1) {
  const amount = clamp(num(settings.blur), 0, 100) / 100;
  if (!amount) return;
  const width = canvas.width;
  const height = canvas.height;
  const radius = amount * 11 * Math.max(1, pixelScale);
  const ctx = getScratchContext(width, height);
  ctx.filter = `blur(${radius.toFixed(2)}px)`;
  ctx.drawImage(canvas, 0, 0);
  ctx.filter = 'none';
  const target = canvas.getContext('2d', { willReadFrequently: true });
  target.setTransform(1, 0, 0, 1, 0, 0);
  target.clearRect(0, 0, width, height);
  target.drawImage(scratchCanvas, 0, 0);
}

export function applyGlow(canvas, settings) {
  const glow = clamp(num(settings.glow), 0, 100) / 100;
  const bloom = clamp(num(settings.bloom), 0, 100) / 100;
  if (!glow && !bloom) return;
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d');
  const radius = Math.max(3, Math.min(64, Math.round(Math.max(width, height) * 0.022)));
  if (glow) {
    blurredCopy(canvas, radius);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = glow * 0.55;
    ctx.drawImage(scratchCanvas, 0, 0);
    ctx.restore();
  }
  if (bloom) {
    // Threshold first so only real highlights glow, then blur what is left.
    blurredCopy(canvas, radius * 1.6, 'brightness(1.35) contrast(1.9) ');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = bloom * 0.7;
    ctx.drawImage(scratchCanvas, 0, 0);
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ */
/* Finishing: vignette, peripheral lens correction + film grain        */
/* ------------------------------------------------------------------ */

let grainTile = null;
let grainTileCell = 0;

// Grain is a cached noise tile drawn with the `overlay` blend mode. The blend
// itself produces the filmic look: no change on pure black/white and the
// strongest effect in the midtones, which is exactly how silver grain behaves.
function grainPattern(ctx, cell) {
  if (!grainTile) {
    grainTile = document.createElement('canvas');
    grainTile.width = 256;
    grainTile.height = 256;
  }
  if (grainTileCell !== cell) {
    const tileCtx = grainTile.getContext('2d');
    const image = tileCtx.createImageData(256, 256);
    const data = image.data;
    for (let y = 0; y < 256; y++) {
      const gy = (y / cell) | 0;
      for (let x = 0; x < 256; x++) {
        const gx = (x / cell) | 0;
        let hash = Math.imul(gx, 374761393) + Math.imul(gy, 668265263) + 0x9e3779b9;
        hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
        const noise = ((hash ^ (hash >>> 16)) >>> 0) / 4294967295;
        const value = 128 + Math.round((noise - 0.5) * 84);
        const index = (y * 256 + x) * 4;
        data[index] = value;
        data[index + 1] = value;
        data[index + 2] = value;
        data[index + 3] = 255;
      }
    }
    tileCtx.putImageData(image, 0, 0);
    grainTileCell = cell;
  }
  return ctx.createPattern(grainTile, 'repeat');
}

// A radial gradient is smooth, GPU composited and has none of the banding a
// per-pixel smoothstep gives on 8-bit gradients at low strengths.
function drawRadialShade(ctx, width, height, amount, midpoint, feather, dark) {
  if (!amount) return;
  const cx = width / 2;
  const cy = height / 2;
  const corner = Math.hypot(cx, cy) || 1;
  const inner = corner * clamp(midpoint, 0.02, 0.9);
  const gradient = ctx.createRadialGradient(cx, cy, inner, cx, cy, corner);
  const power = clamp(feather, 0.2, 4);
  const stops = 12;
  const colour = dark ? '0,0,0' : '255,255,255';
  for (let index = 0; index <= stops; index++) {
    const t = index / stops;
    const eased = Math.pow(t * t * (3 - 2 * t), power);
    gradient.addColorStop(t, `rgba(${colour},${(amount * eased).toFixed(4)})`);
  }
  ctx.save();
  if (!dark) ctx.globalCompositeOperation = 'screen';
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export function applyFinishing(ctx, width, height, settings, pixelScale = 1, draft = false) {
  const vignette = clamp(num(settings.vignette), -100, 100) / 100;
  const lens = clamp(num(settings.lensCorrection), -100, 100) / 100;
  const grain = draft ? 0 : clamp(num(settings.grain), 0, 100) / 100;
  if (!vignette && !lens && !grain) return;

  if (vignette || lens) {
    const midpoint = 0.12 + clamp(num(settings.vignetteMidpoint), 0, 100) / 100 * 0.52;
    const feather = 0.45 + clamp(num(settings.vignetteFeather), 0, 100) / 100 * 1.9;
    if (vignette) drawRadialShade(ctx, width, height, Math.abs(vignette) * 0.92, midpoint, feather, vignette > 0);
    // "Lens correction" compensates peripheral illumination falloff, so a
    // positive value brightens the corners.
    if (lens) drawRadialShade(ctx, width, height, Math.abs(lens) * 0.55, 0.42, 1.15, lens < 0);
  }

  if (grain) {
    const cell = Math.max(1, Math.round(clamp(num(settings.grainSize) || 1.5, 1, 6) * Math.max(0.5, pixelScale) * 4) / 4);
    const pattern = grainPattern(ctx, cell);
    if (pattern) {
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = grain * 0.55;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Full pipeline                                                       */
/* ------------------------------------------------------------------ */

export function renderAdjusted(canvas, settings, { draft = false, pixelScale = 1, cache = null, baseCanvas = canvas } = {}) {
  if (canvas.width < 2 || canvas.height < 2) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const width = canvas.width;
  const height = canvas.height;

  applyLensBlur(canvas, settings, pixelScale);
  applyOptics(canvas, settings);
  let dehazeMap = null;
  if (num(settings.dehaze) > 0.001 && cache) {
    dehazeMap = cache.dehazeMap(baseCanvas);
  }
  applyToneAndColor(ctx, width, height, settings, { dehazeMap });

  if (!draft) {
    applyDenoise(canvas, settings);
    applyPresence(canvas, settings, pixelScale);
    applySharpen(canvas, settings, pixelScale);
    applyGlow(canvas, settings);
  }
  applyFinishing(ctx, width, height, settings, pixelScale, draft);
}

/* ------------------------------------------------------------------ */
/* Histogram + auto analysis                                           */
/* ------------------------------------------------------------------ */

function percentile(histogram, total, fraction) {
  const target = Math.max(1, Math.round(total * fraction));
  let accumulated = 0;
  for (let index = 0; index < 256; index++) {
    accumulated += histogram[index];
    if (accumulated >= target) return index;
  }
  return 255;
}

// Samples the canvas on a grid, builds RGB + luma histograms and collects the
// mean of near-neutral pixels for grey-world white balance.
export function analyzeImage(canvas, step = 2) {
  const width = canvas.width;
  const height = canvas.height;
  if (width < 2 || height < 2) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height); } catch { return null; }
  const data = pixels.data;
  const hist = {
    r: new Uint32Array(256),
    g: new Uint32Array(256),
    b: new Uint32Array(256),
    l: new Uint32Array(256)
  };
  let total = 0;
  let sumR = 0, sumG = 0, sumB = 0;
  let neutralR = 0, neutralG = 0, neutralB = 0, neutralCount = 0;
  const stride = Math.max(1, Math.round(step));
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const index = (y * width + x) * 4;
      const red = data[index];
      const green = data[index + 1];
      const blue = data[index + 2];
      hist.r[red]++;
      hist.g[green]++;
      hist.b[blue]++;
      const luma = (0.2126 * red + 0.7152 * green + 0.0722 * blue) | 0;
      hist.l[luma]++;
      total++;
      sumR += red; sumG += green; sumB += blue;
      const maximum = red > green ? (red > blue ? red : blue) : (green > blue ? green : blue);
      const minimum = red < green ? (red < blue ? red : blue) : (green < blue ? green : blue);
      const saturation = maximum > 0 ? (maximum - minimum) / maximum : 0;
      if (saturation < 0.16 && luma > 24 && luma < 236) {
        neutralR += red;
        neutralG += green;
        neutralB += blue;
        neutralCount++;
      }
    }
  }
  if (!total) return null;
  return {
    width, height, total, hist,
    mean: { r: sumR / total, g: sumG / total, b: sumB / total },
    neutral: neutralCount
      ? { r: neutralR / neutralCount, g: neutralG / neutralCount, b: neutralB / neutralCount, count: neutralCount }
      : { r: sumR / total, g: sumG / total, b: sumB / total, count: 0 }
  };
}

// Auto tone aims the median at 0.46, stretches a flat histogram and neutralises
// the average near-neutral colour. The values are intentionally gentle; the
// user can still push them afterwards.
export function autoSettingsFrom(analysis) {
  if (!analysis) return {};
  const black = percentile(analysis.hist.l, analysis.total, 0.006) / 255;
  const median = percentile(analysis.hist.l, analysis.total, 0.5) / 255;
  const white = percentile(analysis.hist.l, analysis.total, 0.994) / 255;
  const range = Math.max(0, white - black);
  const neutral = analysis.neutral;
  const meanR = neutral.r / 255;
  const meanG = neutral.g / 255;
  const meanB = neutral.b / 255;
  return {
    exposure: clamp(Math.log2(0.46 / Math.max(0.08, median)) * 50, -65, 65),
    contrast: clamp((0.60 - range) * 80, -8, 34),
    whites: white > 0.965 ? -8 : clamp((0.90 - white) * 60, -6, 14),
    blacks: black > 0.06 ? -clamp(black * 260, 0, 18) : clamp((0.05 - black) * 120, 0, 6),
    highlights: white > 0.975 ? -12 : 0,
    shadows: black < 0.02 ? 8 : 0,
    temperature: clamp((meanB - meanR) * 320, -60, 60),
    tint: clamp(((meanR + meanB) / 2 - meanG) * 300, -40, 40),
    vibrance: 8,
    clarity: 6
  };
}

function smoothedBins(values) {
  const smooth = new Float32Array(256);
  for (let index = 0; index < 256; index++) {
    const previous = values[index > 0 ? index - 1 : 0];
    const next = values[index < 255 ? index + 1 : 255];
    smooth[index] = (previous + values[index] * 2 + next) / 4;
  }
  return smooth;
}

function histogramPeak(values) {
  let peak = 0;
  for (let index = 4; index < 252; index++) {
    if (values[index] > peak) peak = values[index];
  }
  return peak || 1;
}

// Shared by the Light-panel histogram and the tone-curve backdrop.
export function paintHistogram(ctx, hist, left, top, width, height, { rgb = true } = {}) {
  const luma = smoothedBins(hist.l);
  const scale = height / Math.sqrt(histogramPeak(luma));
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();
  if (rgb) {
    ctx.globalCompositeOperation = 'lighter';
    const channels = [
      { values: smoothedBins(hist.r), colour: 'rgba(255, 84, 84, .42)' },
      { values: smoothedBins(hist.g), colour: 'rgba(96, 255, 138, .38)' },
      { values: smoothedBins(hist.b), colour: 'rgba(92, 148, 255, .48)' }
    ];
    for (const channel of channels) {
      const channelScale = height / Math.sqrt(histogramPeak(channel.values));
      ctx.beginPath();
      ctx.moveTo(left, top + height);
      for (let index = 0; index < 256; index++) {
        const x = left + width * index / 255;
        const y = top + height - Math.min(height, Math.sqrt(channel.values[index]) * channelScale);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(left + width, top + height);
      ctx.closePath();
      ctx.fillStyle = channel.colour;
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.beginPath();
  ctx.moveTo(left, top + height);
  for (let index = 0; index < 256; index++) {
    const x = left + width * index / 255;
    const y = top + height - Math.min(height, Math.sqrt(luma[index]) * scale);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(left + width, top + height);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, .10)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, .55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let index = 0; index < 256; index++) {
    const x = left + width * index / 255;
    const y = top + height - Math.min(height, Math.sqrt(luma[index]) * scale);
    if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawHistogramCanvas(canvas, hist) {
  if (!canvas || !hist) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const cssWidth = Math.max(120, Math.round(rect.width || canvas.parentElement?.clientWidth || 300));
  const cssHeight = Math.max(40, Math.round(rect.height || 64));
  if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  paintHistogram(ctx, hist, 0, 0, cssWidth, cssHeight);
}

