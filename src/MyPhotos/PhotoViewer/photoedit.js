// Photo editor for MyPhotos.
//
// All adjustment, curve, crop and export logic lives here. PhotoViewer.js owns
// the viewer shell and calls into this module through the small API returned by
// createPhotoEditor(): open(), close(), toggle() and isOpen().

const PREVIEW_MAX = 900;
const DRAFT_MAX = 560;
const PREVIEW_IDLE = 180;
const EXPORT_MAX = 4096;
const CURVE_PAD = 10;
const DEFAULT_GRADE = '#808080';

const DIRECT_SOURCE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg']);

function isDirectSource(path) {
  const name = String(path || '');
  const dot = name.lastIndexOf('.');
  return dot > 0 && DIRECT_SOURCE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

const FILTER_PRESETS = {
  original: {},
  vivid: { exposure: 6, contrast: 14, vibrance: 30, saturation: 8, temperature: 4 },
  warm: { exposure: 4, contrast: 5, vibrance: 12, temperature: 32 },
  cool: { contrast: 6, vibrance: 8, temperature: -32 },
  mono: { contrast: 6, saturation: -100 },
  fade: { exposure: 4, contrast: -12, saturation: -16, fade: 34, blacks: 10 },
  noir: { exposure: -4, contrast: 26, saturation: -100, fade: 8, blacks: -16 },
  pop: { exposure: 3, contrast: 18, vibrance: 24, saturation: 20 }
};

const MIXER_CHANNELS = [
  { id: 'red', label: 'Red', hue: 0 },
  { id: 'orange', label: 'Orange', hue: 30 },
  { id: 'yellow', label: 'Yellow', hue: 60 },
  { id: 'green', label: 'Green', hue: 120 },
  { id: 'aqua', label: 'Aqua', hue: 180 },
  { id: 'blue', label: 'Blue', hue: 240 },
  { id: 'purple', label: 'Purple', hue: 270 },
  { id: 'magenta', label: 'Magenta', hue: 300 }
];

const COLOR_KEYS = [
  'exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'whites', 'blacks',
  'temperature', 'tint', 'vibrance', 'saturation', 'colorBalance',
  'grain', 'vignette', 'glow', 'bloom', 'blur', 'fade',
  'sharpen', 'sharpenRadius', 'sharpenMask', 'denoise',
  'lensCorrection', 'chromatic', 'distortion'
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const baseName = value => String(value || '').split(/[\\/]/).pop() || String(value || '');

function emptyMixer() {
  return Object.fromEntries(MIXER_CHANNELS.map(channel => [channel.id, { hue: 0, sat: 0, lum: 0 }]));
}

function defaultCurves() {
  return { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
}

function defaultSettings() {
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
    grain: 0,
    vignette: 0,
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
    maskExposure: 0,
    maskContrast: 0,
    maskSaturation: 0,
    filter: 'original'
  };
}

function smoothstep(edge0, edge1, value) {
  const span = edge1 - edge0 || 1e-6;
  const t = clamp((value - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function curveLut(points) {
  const sorted = (Array.isArray(points) && points.length >= 2 ? points : [[0, 0], [1, 1]])
    .map(point => [clamp(Number(point[0]) || 0, 0, 1), clamp(Number(point[1]) || 0, 0, 1)])
    .sort((left, right) => left[0] - right[0]);
  const lut = new Uint8ClampedArray(256);
  for (let index = 0; index < 256; index++) {
    const x = index / 255;
    let left = sorted[0];
    let right = sorted[sorted.length - 1];
    for (let i = 0; i < sorted.length - 1; i++) {
      if (x >= sorted[i][0] && x <= sorted[i + 1][0]) {
        left = sorted[i];
        right = sorted[i + 1];
        break;
      }
    }
    const span = right[0] - left[0] || 1;
    const t = clamp((x - left[0]) / span, 0, 1);
    lut[index] = clamp((left[1] + (right[1] - left[1]) * t) * 255, 0, 255);
  }
  return lut;
}

function buildToneLuts(settings) {
  const base = new Uint8ClampedArray(256);
  const exposure = Math.pow(2, clamp(Number(settings.exposure) || 0, -100, 100) / 50);
  const brightness = clamp(Number(settings.brightness) || 0, -100, 100) / 100 * 0.5;
  const contrast = 1 + clamp(Number(settings.contrast) || 0, -100, 100) / 100;
  const whites = clamp(Number(settings.whites) || 0, -100, 100) / 100;
  const blacks = clamp(Number(settings.blacks) || 0, -100, 100) / 100;
  for (let index = 0; index < 256; index++) {
    let value = index / 255;
    value *= exposure;
    value += brightness;
    value = (value - 0.5) * contrast + 0.5;
    if (whites) value += whites * value * value * 0.35;
    if (blacks) value += blacks * (1 - value) * (1 - value) * 0.35;
    base[index] = clamp(value * 255, 0, 255);
  }
  const curves = settings.curves || defaultCurves();
  const rgb = curveLut(curves.rgb);
  const red = curveLut(curves.r);
  const green = curveLut(curves.g);
  const blue = curveLut(curves.b);
  const luts = { r: new Uint8ClampedArray(256), g: new Uint8ClampedArray(256), b: new Uint8ClampedArray(256) };
  for (let index = 0; index < 256; index++) {
    const tone = rgb[base[index]];
    luts.r[index] = red[tone];
    luts.g[index] = green[tone];
    luts.b[index] = blue[tone];
  }
  return luts;
}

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

function rgbToHsl(red, green, blue) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: lightness };
  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue;
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return { h: hue * 60, s: saturation, l: lightness };
}

function hslToRgb(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360 / 360;
  if (!saturation) {
    const value = lightness * 255;
    return [value, value, value];
  }
  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = t => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return [channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255];
}

function applyOptics(canvas, settings) {
  const distortion = clamp(Number(settings.distortion) || 0, -100, 100) / 100;
  const chromatic = clamp(Number(settings.chromatic) || 0, -100, 100) / 100;
  if (!distortion && !chromatic) return;
  const width = canvas.width;
  const height = canvas.height;
  if (width < 2 || height < 2) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let source;
  try { source = ctx.getImageData(0, 0, width, height); } catch { return; }
  const src = source.data;
  const output = ctx.createImageData(width, height);
  const out = output.data;
  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(cx, cy) || 1;
  const ca = chromatic * 0.012;
  for (let y = 0; y < height; y++) {
    const ny = (y - cy) / maxR;
    for (let x = 0; x < width; x++) {
      const nx = (x - cx) / maxR;
      const factor = 1 + distortion * 0.6 * (nx * nx + ny * ny);
      const baseX = cx + (x - cx) * factor;
      const baseY = cy + (y - cy) * factor;
      const redX = ca ? cx + (baseX - cx) * (1 + ca) : baseX;
      const redY = ca ? cy + (baseY - cy) * (1 + ca) : baseY;
      const blueX = ca ? cx + (baseX - cx) * (1 - ca) : baseX;
      const blueY = ca ? cy + (baseY - cy) * (1 - ca) : baseY;
      const gi = (clamp(Math.round(baseY), 0, height - 1) * width + clamp(Math.round(baseX), 0, width - 1)) * 4;
      const ri = (clamp(Math.round(redY), 0, height - 1) * width + clamp(Math.round(redX), 0, width - 1)) * 4;
      const bi = (clamp(Math.round(blueY), 0, height - 1) * width + clamp(Math.round(blueX), 0, width - 1)) * 4;
      const di = (y * width + x) * 4;
      out[di] = src[ri];
      out[di + 1] = src[gi + 1];
      out[di + 2] = src[bi + 2];
      out[di + 3] = 255;
    }
  }
  ctx.putImageData(output, 0, 0);
}

function curveIsNeutral(points) {
  if (!Array.isArray(points) || points.length !== 2) return false;
  const [first, second] = points;
  return Array.isArray(first) && Array.isArray(second)
    && Math.abs(Number(first[0])) < 1e-6 && Math.abs(Number(first[1])) < 1e-6
    && Math.abs(Number(second[0]) - 1) < 1e-6 && Math.abs(Number(second[1]) - 1) < 1e-6;
}

function colorDeltaIsNeutral(hex) {
  const delta = colorDelta(hex);
  return Math.abs(delta[0]) < 0.001 && Math.abs(delta[1]) < 0.001 && Math.abs(delta[2]) < 0.001;
}

// The per-pixel pass is the most expensive part of a preview. Skip it entirely
// when every control that feeds it is still at its neutral value.
function pixelGradeIsNeutral(settings, draft = false) {
  const nonZero = key => Math.abs(Number(settings[key]) || 0) > 0.0001;
  for (const key of [
    'exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'whites', 'blacks',
    'temperature', 'tint', 'vibrance', 'saturation', 'colorBalance',
    'fade', 'grain', 'vignette', 'lensCorrection'
  ]) {
    if (draft && key === 'grain') continue;
    if (nonZero(key)) return false;
  }
  if (settings.maskType && settings.maskType !== 'none') return false;
  if (!colorDeltaIsNeutral(settings.gradeShadows)
    || !colorDeltaIsNeutral(settings.gradeMidtones)
    || !colorDeltaIsNeutral(settings.gradeHighlights)
    || !colorDeltaIsNeutral(settings.gradeGlobal)) return false;
  for (const channel of MIXER_CHANNELS) {
    const values = settings.mixer?.[channel.id];
    if (values && (Number(values.hue) || Number(values.sat) || Number(values.lum))) return false;
  }
  const curves = settings.curves || {};
  return curveIsNeutral(curves.rgb) && curveIsNeutral(curves.r) && curveIsNeutral(curves.g) && curveIsNeutral(curves.b);
}

function applyPixelGrade(ctx, width, height, settings, draft = false) {
  if (pixelGradeIsNeutral(settings, draft)) return;
  let pixels;
  try { pixels = ctx.getImageData(0, 0, width, height); } catch { return; }
  const data = pixels.data;
  const luts = buildToneLuts(settings);
  const temperature = clamp(Number(settings.temperature) || 0, -100, 100) / 100;
  const tint = clamp(Number(settings.tint) || 0, -100, 100) / 100;
  const vibrance = clamp(Number(settings.vibrance) || 0, -100, 100) / 100;
  const saturation = clamp(Number(settings.saturation) || 0, -100, 100) / 100;
  const highlights = clamp(Number(settings.highlights) || 0, -100, 100) / 100;
  const shadows = clamp(Number(settings.shadows) || 0, -100, 100) / 100;
  const fade = clamp(Number(settings.fade) || 0, 0, 100) / 100;
  const grain = draft ? 0 : clamp(Number(settings.grain) || 0, 0, 100) / 100;
  const vignette = clamp(Number(settings.vignette) || 0, -100, 100) / 100;
  const lens = clamp(Number(settings.lensCorrection) || 0, -100, 100) / 100;
  const hueAngle = clamp(Number(settings.colorBalance) || 0, -100, 100) / 100 * Math.PI;
  const matrix = hueAngle ? hueMatrix(hueAngle) : null;

  const grade = {
    shadows: colorDelta(settings.gradeShadows),
    midtones: colorDelta(settings.gradeMidtones),
    highlights: colorDelta(settings.gradeHighlights),
    global: colorDelta(settings.gradeGlobal),
    amount: clamp(Number(settings.gradeBlending) || 0, 0, 100) / 100,
    balance: clamp(Number(settings.gradeBalance) || 0, -100, 100) / 100
  };

  const mixerMode = settings.mixerMode === 'point' ? 'point' : settings.mixerMode === 'range' ? 'range' : 'hsl';
  const mixerInner = mixerMode === 'point' ? 8 : mixerMode === 'range' ? 35 : 15;
  const mixerOuter = mixerMode === 'point' ? 26 : mixerMode === 'range' ? 115 : 45;

  const mixer = MIXER_CHANNELS
    .map(channel => ({
      center: channel.hue,
      hue: clamp(Number(settings.mixer?.[channel.id]?.hue) || 0, -100, 100),
      sat: clamp(Number(settings.mixer?.[channel.id]?.sat) || 0, -100, 100),
      lum: clamp(Number(settings.mixer?.[channel.id]?.lum) || 0, -100, 100)
    }))
    .filter(channel => channel.hue || channel.sat || channel.lum);

  const mask = settings.maskType && settings.maskType !== 'none' ? {
    type: settings.maskType,
    angle: (Number(settings.maskAngle) || 0) * Math.PI / 180,
    position: clamp((Number(settings.maskPosition) ?? 50) / 100, 0, 1),
    size: clamp((Number(settings.maskSize) ?? 60) / 100, 0.05, 2),
    feather: clamp((Number(settings.maskFeather) ?? 50) / 100, 0.01, 1),
    exposure: Math.pow(2, clamp(Number(settings.maskExposure) || 0, -100, 100) / 100),
    contrast: 1 + clamp(Number(settings.maskContrast) || 0, -100, 100) / 100,
    saturation: 1 + clamp(Number(settings.maskSaturation) || 0, -100, 100) / 100
  } : null;

  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(cx, cy) || 1;
  const cosMask = mask ? Math.cos(mask.angle) : 0;
  const sinMask = mask ? Math.sin(mask.angle) : 0;
  const gradeHasColor = !colorDeltaIsNeutral(settings.gradeShadows)
    || !colorDeltaIsNeutral(settings.gradeMidtones)
    || !colorDeltaIsNeutral(settings.gradeHighlights)
    || !colorDeltaIsNeutral(settings.gradeGlobal);
  const gradeAmount = gradeHasColor ? grade.amount : 0;
  const needsRadial = Boolean(vignette || lens);

  // Exposure/contrast/curves alone are fully baked into the tone LUTs. Run a
  // tight LUT-only loop for that very common case instead of the full grade.
  const needsPerPixel = Boolean(
    highlights || shadows || temperature || tint || vibrance || saturation
    || matrix || mixer.length || gradeAmount || fade || grain || needsRadial || mask
  );
  if (!needsPerPixel) {
    const lutR = luts.r;
    const lutG = luts.g;
    const lutB = luts.b;
    for (let index = 0; index < data.length; index += 4) {
      data[index] = lutR[data[index]];
      data[index + 1] = lutG[data[index + 1]];
      data[index + 2] = lutB[data[index + 2]];
    }
    ctx.putImageData(pixels, 0, 0);
    return;
  }

  let seed = 0x9e3779b9;

  for (let y = 0; y < height; y++) {
    const ny = (y - cy) / maxR;
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      let red = luts.r[data[index]];
      let green = luts.g[data[index + 1]];
      let blue = luts.b[data[index + 2]];
      const luma = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;

      if (highlights) {
        const weight = smoothstep(0.5, 1, luma) * highlights * 0.55;
        red += (highlights > 0 ? 255 - red : red) * weight;
        green += (highlights > 0 ? 255 - green : green) * weight;
        blue += (highlights > 0 ? 255 - blue : blue) * weight;
      }
      if (shadows) {
        const weight = (1 - smoothstep(0, 0.5, luma)) * shadows * 0.55;
        red += (shadows > 0 ? 255 - red : red) * weight;
        green += (shadows > 0 ? 255 - green : green) * weight;
        blue += (shadows > 0 ? 255 - blue : blue) * weight;
      }
      if (temperature) {
        red += temperature * 34;
        blue -= temperature * 34;
      }
      if (tint) {
        green -= tint * 26;
        red += tint * 8;
        blue += tint * 8;
      }

      const maximum = Math.max(red, green, blue);
      const minimum = Math.min(red, green, blue);
      const pixelSaturation = maximum > 0 ? (maximum - minimum) / maximum : 0;
      const factor = 1 + saturation + vibrance * (1 - pixelSaturation);
      if (factor !== 1) {
        const lum = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        red = lum + (red - lum) * factor;
        green = lum + (green - lum) * factor;
        blue = lum + (blue - lum) * factor;
      }

      if (matrix) {
        const nextRed = matrix[0] * red + matrix[1] * green + matrix[2] * blue;
        const nextGreen = matrix[3] * red + matrix[4] * green + matrix[5] * blue;
        const nextBlue = matrix[6] * red + matrix[7] * green + matrix[8] * blue;
        red = nextRed;
        green = nextGreen;
        blue = nextBlue;
      }

      if (mixer.length) {
        const hsl = rgbToHsl(clamp(red, 0, 255), clamp(green, 0, 255), clamp(blue, 0, 255));
        let changed = false;
        for (const channel of mixer) {
          let distance = Math.abs(hsl.h - channel.center);
          if (distance > 180) distance = 360 - distance;
          const weight = 1 - smoothstep(mixerInner, mixerOuter, distance);
          if (!weight) continue;
          if (channel.hue) hsl.h = (hsl.h + channel.hue / 100 * 30 * weight + 360) % 360;
          if (channel.sat) hsl.s = clamp(hsl.s * (1 + channel.sat / 100 * weight), 0, 1);
          if (channel.lum) hsl.l = clamp(hsl.l + channel.lum / 100 * 0.25 * weight, 0, 1);
          changed = true;
        }
        if (changed) {
          const rgb = hslToRgb(hsl.h, hsl.s, hsl.l);
          red = rgb[0];
          green = rgb[1];
          blue = rgb[2];
        }
      }

      if (gradeAmount) {
        const lum = clamp(luma, 0, 1);
        let weightShadows = (1 - lum) * (1 - lum);
        let weightHighlights = lum * lum;
        const weightMidtones = Math.max(0, 1 - weightShadows - weightHighlights);
        weightShadows *= 1 - grade.balance * 0.5;
        weightHighlights *= 1 + grade.balance * 0.5;
        red += (grade.global[0] + grade.shadows[0] * weightShadows + grade.midtones[0] * weightMidtones + grade.highlights[0] * weightHighlights) * gradeAmount;
        green += (grade.global[1] + grade.shadows[1] * weightShadows + grade.midtones[1] * weightMidtones + grade.highlights[1] * weightHighlights) * gradeAmount;
        blue += (grade.global[2] + grade.shadows[2] * weightShadows + grade.midtones[2] * weightMidtones + grade.highlights[2] * weightHighlights) * gradeAmount;
      }

      if (fade) {
        const amount = fade * 0.34;
        red = red * (1 - amount) + 128 * amount;
        green = green * (1 - amount) + 128 * amount;
        blue = blue * (1 - amount) + 128 * amount;
      }

      if (grain) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const noise = ((seed >>> 0) / 4294967295 - 0.5) * grain * 70;
        red += noise;
        green += noise;
        blue += noise;
      }

      if (needsRadial) {
        const distance = Math.hypot(x - cx, y - cy) / maxR;
        if (vignette) {
          const amount = 1 - vignette * smoothstep(0.25, 1, distance) * 0.85;
          red *= amount;
          green *= amount;
          blue *= amount;
        }
        if (lens) {
          const amount = 1 + lens * smoothstep(0.25, 1, distance) * 0.6;
          red *= amount;
          green *= amount;
          blue *= amount;
        }
      }

      if (mask) {
        let weight;
        if (mask.type === 'linear') {
          const px = x / width - 0.5;
          const py = y / height - 0.5;
          const projection = px * cosMask + py * sinMask;
          const position = (mask.position - 0.5) * 1.2;
          weight = smoothstep(position - mask.feather * 0.5, position + mask.feather * 0.5, projection);
        } else {
          const dx = x / width - 0.5;
          const dy = y / height - 0.5;
          const radius = Math.hypot(dx, dy);
          weight = 1 - smoothstep(mask.size - mask.feather * 0.3, mask.size + mask.feather * 0.3, radius);
        }
        if (weight > 0) {
          const lum = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          let nextRed = (lum + (red - lum) * mask.saturation) * mask.exposure;
          let nextGreen = (lum + (green - lum) * mask.saturation) * mask.exposure;
          let nextBlue = (lum + (blue - lum) * mask.saturation) * mask.exposure;
          nextRed = (nextRed - 128) * mask.contrast + 128;
          nextGreen = (nextGreen - 128) * mask.contrast + 128;
          nextBlue = (nextBlue - 128) * mask.contrast + 128;
          red = red * (1 - weight) + nextRed * weight;
          green = green * (1 - weight) + nextGreen * weight;
          blue = blue * (1 - weight) + nextBlue * weight;
        }
      }

      data[index] = clamp(red, 0, 255);
      data[index + 1] = clamp(green, 0, 255);
      data[index + 2] = clamp(blue, 0, 255);
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

let scratchCanvas = null;
let scratchContext = null;

function getScratchCanvas(width, height) {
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
  scratchContext.clearRect(0, 0, width, height);
  return scratchContext;
}

function applySharpen(canvas, settings, pixelScale = 1) {
  const amount = clamp(Number(settings.sharpen) || 0, 0, 100) / 100;
  if (!amount) return;
  const radius = clamp(Number(settings.sharpenRadius) || 1, 0.3, 6) * pixelScale;
  const threshold = clamp(Number(settings.sharpenMask) || 0, 0, 100) / 100 * 60;
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const blurContext = getScratchCanvas(width, height);
  blurContext.filter = `blur(${radius}px)`;
  blurContext.drawImage(canvas, 0, 0);
  let original;
  let soft;
  try {
    original = ctx.getImageData(0, 0, width, height);
    soft = blurContext.getImageData(0, 0, width, height);
  } catch { return; }
  const data = original.data;
  const base = soft.data;
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index] - base[index];
    const green = data[index + 1] - base[index + 1];
    const blue = data[index + 2] - base[index + 2];
    if (Math.abs(red) < threshold && Math.abs(green) < threshold && Math.abs(blue) < threshold) continue;
    data[index] = clamp(data[index] + red * amount * 1.5, 0, 255);
    data[index + 1] = clamp(data[index + 1] + green * amount * 1.5, 0, 255);
    data[index + 2] = clamp(data[index + 2] + blue * amount * 1.5, 0, 255);
  }
  ctx.putImageData(original, 0, 0);
}

function applyGlow(canvas, settings) {
  const glow = clamp(Number(settings.glow) || 0, 0, 100) / 100;
  const bloom = clamp(Number(settings.bloom) || 0, 0, 100) / 100;
  if (!glow && !bloom) return;
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d');
  const radius = Math.max(4, Math.min(48, Math.round(Math.max(width, height) * 0.02)));
  if (glow) {
    const blurContext = getScratchCanvas(width, height);
    blurContext.filter = `blur(${radius}px)`;
    blurContext.drawImage(canvas, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = glow * 0.55;
    ctx.drawImage(scratchCanvas, 0, 0);
    ctx.restore();
  }
  if (bloom) {
    const blurContext = getScratchCanvas(width, height);
    blurContext.filter = `brightness(1.5) contrast(1.7) blur(${radius}px)`;
    blurContext.drawImage(canvas, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = bloom * 0.7;
    ctx.drawImage(scratchCanvas, 0, 0);
    ctx.restore();
  }
}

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
  const state = {
    open: false,
    token: 0,
    image: null,
    objectUrl: '',
    settings: defaultSettings(),
    tool: 'light',
    cropMode: false,
    cropDraft: { x: 0, y: 0, w: 1, h: 1 },
    cropAspect: 'free',
    cropDrag: null,
    curveDrag: null,
    saving: false,
    previewFrame: 0,
    idleTimer: 0,
    draft: false,
    sourceMax: 0,
    sourceDirect: false,
    viewZoom: 1,
    panX: 0,
    panY: 0,
    panDrag: null,
    compareOn: false,
    fitW: 0,
    fitH: 0
  };

  let viewPadding = null;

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

  function drawEditedImage(canvas, imageElement, settings, { maxDim = PREVIEW_MAX, showFull = false, skipHeavy = false } = {}) {
    const { rotation, rotatedW, rotatedH } = geometryFor(settings, imageElement);
    const crop = showFull ? { x: 0, y: 0, w: 1, h: 1 } : normalizeCrop(settings.crop || { x: 0, y: 0, w: 1, h: 1 });
    const cropX = crop.x * rotatedW;
    const cropY = crop.y * rotatedH;
    const outW = Math.max(1, Math.round(crop.w * rotatedW));
    const outH = Math.max(1, Math.round(crop.h * rotatedH));
    const scale = Math.min(1, maxDim / Math.max(outW, outH));

    const nextWidth = Math.max(1, Math.round(outW * scale));
    const nextHeight = Math.max(1, Math.round(outH * scale));
    // Resizing a canvas resets its backing store and context state, so only
    // touch the attributes when the output size actually changes.
    if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
      canvas.width = nextWidth;
      canvas.height = nextHeight;
    }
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
    const pixelScale = Math.max(1, Math.max(canvas.width, canvas.height) / PREVIEW_MAX);
    const blurPx = skipHeavy ? 0
      : (clamp((Number(settings.blur) || 0) / 100 * 10, 0, 10) + clamp((Number(settings.denoise) || 0) / 100 * 1.6, 0, 1.6)) * pixelScale;
    if (blurPx) ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
    ctx.drawImage(imageElement, 0, 0);
    ctx.restore();

    // While a slider is being dragged, skip the most expensive passes; the
    // idle timer below renders them once the user pauses.
    if (!skipHeavy) {
      applyOptics(canvas, settings);
      applyPixelGrade(ctx, canvas.width, canvas.height, settings, false);
      applySharpen(canvas, settings, pixelScale);
      applyGlow(canvas, settings);
    } else {
      applyPixelGrade(ctx, canvas.width, canvas.height, settings, true);
    }
  }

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

  const ZOOM_MIN = 1;
  const ZOOM_MAX = 8;
  const ZOOM_STEP = 1.5;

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

  function compareSettings() {
    const settings = defaultSettings();
    for (const key of ['rotation', 'flipH', 'flipV', 'straighten', 'perspectiveH', 'perspectiveV', 'scale', 'crop']) {
      settings[key] = state.settings[key];
    }
    return settings;
  }

  function showCompare(on) {
    if (!state.open) return;
    if (on && !state.image) return;
    const canvas = byId('editCompareCanvas');
    if (!canvas) return;
    state.compareOn = on;
    const button = byId('editCompare');
    button?.classList.toggle('active', on);
    button?.setAttribute('aria-pressed', String(on));
    byId('editView')?.classList.toggle('comparing', on);
    if (!on) {
      canvas.classList.remove('visible');
      return;
    }
    drawEditedImage(canvas, state.image, compareSettings(), {
      // Render at full preview resolution. The overlay is stretched to the
      // visible canvas, so this stays sharp even if a draft render is pending.
      maxDim: PREVIEW_MAX,
      showFull: state.cropMode,
      skipHeavy: true
    });
    canvas.classList.add('visible');
  }

  function onViewPointerDown(event) {
    if (!state.open || state.cropMode || event.button !== 0) return;
    if (state.viewZoom <= 1.001) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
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
    const factor = Math.exp(-event.deltaY * 0.0015);
    setViewZoom(state.viewZoom * factor, { x: event.clientX, y: event.clientY });
  }

  function onViewDoubleClick(event) {
    if (!state.open || state.cropMode) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    if (state.viewZoom > 1.001) resetViewZoom();
    else setViewZoom(2.2, { x: event.clientX, y: event.clientY });
  }

  function renderPreview() {
    if (!state.image) return;
    const draft = state.draft;
    drawEditedImage(editCanvas, state.image, state.settings, {
      maxDim: draft ? DRAFT_MAX : PREVIEW_MAX,
      showFull: state.cropMode,
      skipHeavy: draft
    });
    fitCanvasToView();
  }

  function schedulePreview({ draft = false } = {}) {
    // Any edit change while the original is being previewed returns to the
    // edited version immediately, so the user keeps seeing what they change.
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
    }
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
    }
  }

  function syncGrading() {
    for (const input of document.querySelectorAll('[data-grade]')) {
      input.value = state.settings[input.dataset.grade] || DEFAULT_GRADE;
    }
  }

  function syncMaskTypes() {
    for (const button of document.querySelectorAll('[data-mask-type]')) {
      button.classList.toggle('active', button.dataset.maskType === state.settings.maskType);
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
    if (state.tool === 'curve') drawCurveEditor();
  }

  function curvePoints() {
    return state.settings.curves[state.settings.curveChannel] || [[0, 0], [1, 1]];
  }

  function sampleCurve(points, x) {
    if (!points.length) return x;
    if (x <= points[0][0]) return points[0][1];
    if (x >= points[points.length - 1][0]) return points[points.length - 1][1];
    for (let index = 0; index < points.length - 1; index++) {
      if (x >= points[index][0] && x <= points[index + 1][0]) {
        const span = points[index + 1][0] - points[index][0] || 1;
        const t = (x - points[index][0]) / span;
        return points[index][1] + (points[index + 1][1] - points[index][1]) * t;
      }
    }
    return x;
  }

  function drawCurveEditor() {
    const canvas = byId('curveCanvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = Math.max(160, Math.round(rect.width || 320));
    const cssHeight = 118;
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
    ctx.fillStyle = 'rgba(0, 0, 0, .28)';
    ctx.fillRect(pad, pad, width, height);
    ctx.strokeStyle = 'rgba(255, 255, 255, .08)';
    ctx.lineWidth = 1;
    for (let index = 0; index <= 4; index++) {
      const x = pad + width * index / 4;
      const y = pad + height * index / 4;
      ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, pad + height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(pad + width, y); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, .12)';
    ctx.beginPath();
    ctx.moveTo(pad, pad + height);
    ctx.lineTo(pad + width, pad);
    ctx.stroke();
    const points = curvePoints();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let index = 0; index <= 120; index++) {
      const x = index / 120;
      const y = sampleCurve(points, x);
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
    state.curveDrag = null;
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
    event.preventDefault();
  }

  function resetCurve() {
    if (!state.open) return;
    state.settings.curves[state.settings.curveChannel] = [[0, 0], [1, 1]];
    drawCurveEditor();
    schedulePreview();
  }

  function setTool(tool) {
    if (!state.open) return;
    if (state.cropMode && tool !== 'geometry') exitCropMode(false);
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
    renderPreview();
  }

  function enterCropMode() {
    if (!state.open) return;
    if (state.compareOn) showCompare(false);
    resetViewZoom();
    state.cropMode = true;
    state.cropDraft = normalizeCrop(state.settings.crop || { x: 0, y: 0, w: 1, h: 1 });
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

  function updateCropBox() {
    const draft = state.cropDraft;
    cropBox.style.left = `${draft.x * 100}%`;
    cropBox.style.top = `${draft.y * 100}%`;
    cropBox.style.width = `${draft.w * 100}%`;
    cropBox.style.height = `${draft.h * 100}%`;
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
    state.cropDraft = normalizeCrop(state.settings.crop || { x: 0, y: 0, w: 1, h: 1 });
    exitCropMode();
    showToast(isFull ? 'Crop cleared' : 'Crop applied');
  }

  function clearCrop() {
    if (!state.open) return;
    state.settings.crop = null;
    state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
    updateCropBox();
    schedulePreview();
    showToast('Crop cleared');
  }

  function rotateEdit(direction) {
    if (!state.open) return;
    state.settings.rotation = ((state.settings.rotation + (direction === 'left' ? -90 : 90)) % 360 + 360) % 360;
    state.settings.crop = null;
    state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
    schedulePreview();
    if (state.cropMode) updateCropBox();
  }

  function flipEdit(axis) {
    if (!state.open) return;
    if (axis === 'h') state.settings.flipH = !state.settings.flipH;
    else state.settings.flipV = !state.settings.flipV;
    state.settings.crop = null;
    state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
    schedulePreview();
    if (state.cropMode) updateCropBox();
  }

  function applyFilter(name) {
    if (!state.open) return;
    const settings = state.settings;
    const fresh = defaultSettings();
    for (const key of COLOR_KEYS) settings[key] = fresh[key];
    settings.mixer = emptyMixer();
    settings.mixerMode = fresh.mixerMode;
    settings.gradeShadows = fresh.gradeShadows;
    settings.gradeMidtones = fresh.gradeMidtones;
    settings.gradeHighlights = fresh.gradeHighlights;
    settings.gradeGlobal = fresh.gradeGlobal;
    settings.gradeBlending = fresh.gradeBlending;
    settings.gradeBalance = fresh.gradeBalance;
    settings.curves = defaultCurves();
    Object.assign(settings, FILTER_PRESETS[name] || {});
    settings.filter = name;
    syncAll();
    schedulePreview();
  }

  function resetEdit() {
    if (!state.open) return;
    state.settings = defaultSettings();
    state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
    state.cropAspect = 'free';
    state.cropMode = false;
    cropLayer.classList.add('hidden');
    for (const button of document.querySelectorAll('.edit-aspect')) button.classList.toggle('active', button.dataset.aspect === 'free');
    syncAll();
    schedulePreview();
    showToast('Edits reset');
  }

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
    editSave.disabled = true;
    const token = ++state.token;
    state.cropDraft = { x: 0, y: 0, w: 1, h: 1 };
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
    editPreparing.classList.add('hidden');
    editView.classList.remove('hidden');
    editSave.disabled = false;
    setTool('light');
    syncAll();
    editHint.textContent = `Up to ${EXPORT_MAX} px on the long edge`;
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
    cancelAnimationFrame(state.previewFrame);
    clearTimeout(state.idleTimer);
    state.idleTimer = 0;
    state.draft = false;
    state.compareOn = false;
    state.panDrag = null;
    byId('editCompare')?.classList.remove('active');
    byId('editCompare')?.setAttribute('aria-pressed', 'false');
    byId('editCompareCanvas')?.classList.remove('visible');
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

  async function save() {
    if (!state.open || !state.image || state.saving) return;
    const source = getCurrentPath();
    const format = editFormat.value === 'png' ? 'png' : 'jpeg';
    state.saving = true;
    editSave.disabled = true;
    editHint.textContent = 'Rendering your edit…';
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
        drawEditedImage(output, exportImage, state.settings, { maxDim: EXPORT_MAX, showFull: false });
      } finally {
        if (exportUrl) URL.revokeObjectURL(exportUrl);
      }
      const blob = await canvasToBlob(output, format === 'png' ? 'image/png' : 'image/jpeg', 0.92);
      if (!blob || !blob.size) throw new Error('The edited image could not be encoded.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const savedPath = await playerApi.savePhotoEdit(source, bytes, format);
      if (!savedPath) throw new Error('The edited copy could not be saved.');
      close();
      await onSaved(savedPath);
      showToast(`Saved ${baseName(savedPath)}`);
    } catch (error) {
      showToast(error.message || 'Could not save the edited photo');
      editHint.textContent = 'Nothing was changed on the original file';
      editSave.disabled = false;
    } finally {
      state.saving = false;
    }
  }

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
        schedulePreview({ draft: true });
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
        syncMixer();
        schedulePreview();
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
        schedulePreview({ draft: true });
      });
    }

    for (const input of document.querySelectorAll('[data-grade]')) {
      input.addEventListener('input', () => {
        if (!state.open) return;
        state.settings[input.dataset.grade] = input.value;
        state.settings.filter = 'original';
        schedulePreview({ draft: true });
      });
    }

    for (const button of document.querySelectorAll('[data-mask-type]')) {
      button.addEventListener('click', () => {
        if (!state.open) return;
        state.settings.maskType = button.dataset.maskType;
        state.settings.filter = 'original';
        syncMaskTypes();
        schedulePreview();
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
    byId('editSave')?.addEventListener('click', save);
    byId('editClose')?.addEventListener('click', close);

    cropBox.addEventListener('pointerdown', onCropPointerDown);
    window.addEventListener('pointermove', onCropPointerMove);
    window.addEventListener('pointermove', onCurvePointerMove);
    window.addEventListener('pointermove', onViewPointerMove);
    window.addEventListener('pointerup', onCropPointerUp);
    window.addEventListener('pointerup', onCurvePointerUp);
    window.addEventListener('pointerup', onViewPointerUp);
    window.addEventListener('pointercancel', onCropPointerUp);
    window.addEventListener('pointercancel', onCurvePointerUp);
    window.addEventListener('pointercancel', onViewPointerUp);

    editView.addEventListener('pointerdown', onViewPointerDown);
    editView.addEventListener('dblclick', onViewDoubleClick);
    editView.addEventListener('wheel', onViewWheel, { passive: false });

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
      if (event.key === '+' || event.key === '=') { event.preventDefault(); setViewZoom(state.viewZoom * ZOOM_STEP); }
      else if (event.key === '-') { event.preventDefault(); setViewZoom(state.viewZoom / ZOOM_STEP); }
      else if (event.key === '0') { event.preventDefault(); resetViewZoom(); }
    });

    window.addEventListener('resize', () => {
      if (!state.open) return;
      fitCanvasToView();
      if (state.cropMode) updateCropBox();
      if (state.tool === 'curve') drawCurveEditor();
    });
  }

  wireEvents();

  return {
    open,
    close,
    toggle: () => { if (state.open) close(); else void open(); },
    isOpen: () => state.open
  };
}
