import assert from 'node:assert/strict';
import {
  CAPTION_MODES,
  DEFAULT_CAPTION_SETTINGS,
  LiveCaptions,
  captionSettingsFrom,
  describeCaptionState,
  normalizeCaptionSettings
} from '../src/MyCinema/CinemaPlayer/captions.js';
import { SubtitleTrack, parseSubtitles } from '../src/MyCinema/CinemaPlayer/subtitles.js';

// ------------------------------------------------------------- fake DOM

class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.className = '';
    this.textContent = '';
    this.children = [];
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
}
const layer = {
  children: [],
  replaceChildren(...nodes) {
    this.children = [];
    for (const node of nodes) {
      if (node?.isFragment) this.children.push(...node.children);
      else if (node) this.children.push(node);
    }
  }
};
globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  createDocumentFragment: () => ({
    isFragment: true,
    children: [],
    append(...nodes) {
      this.children.push(...nodes);
    }
  })
};

// ------------------------------------------------------------ subtitles

assert.equal(CAPTION_MODES.length, 5);
assert.deepEqual(DEFAULT_CAPTION_SETTINGS, { mode: 'off', model: 'whisper-base' });
assert.deepEqual(captionSettingsFrom({}), { mode: 'off', model: 'whisper-base' });
assert.deepEqual(captionSettingsFrom({ captionSettings: { mode: 'ja' } }), {
  mode: 'ja',
  model: 'whisper-base'
});
assert.deepEqual(normalizeCaptionSettings(null), { mode: 'off', model: 'whisper-base' });
assert.deepEqual(normalizeCaptionSettings({ mode: 'bogus', model: 'whisper-small' }), {
  mode: 'off',
  model: 'whisper-small'
});
assert.deepEqual(normalizeCaptionSettings({ mode: 'auto', model: '' }), {
  mode: 'auto',
  model: 'whisper-base'
});

{
  const srt = '\uFEFF1\r\n00:00:02,000 --> 00:00:04,500\r\nHello <i>there</i>\r\n\r\n2\r\n00:00:00,500 --> 00:00:01,500\r\nFirst &amp; line\r\n';
  const cues = parseSubtitles(srt);
  assert.deepEqual(cues, [
    { start: 0.5, end: 1.5, text: 'First & line' },
    { start: 2, end: 4.5, text: 'Hello there' }
  ]);
  assert.deepEqual(parseSubtitles('not subtitles'), []);
  assert.deepEqual(parseSubtitles(null), []);
}

{
  const track = new SubtitleTrack(layer);
  assert.equal(track.loaded, false);
  assert.equal(track.load('movie', parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nLine <b>one</b>\n')), true);
  assert.equal(track.source, 'file');
  assert.equal(track.name, 'movie');
  track.update(1.5);
  assert.equal(layer.children.length, 1);
  assert.equal(layer.children[0].className, 'subtitle-line');
  assert.equal(layer.children[0].textContent, 'Line one');
  // Same active cue again: no DOM churn.
  const before = layer.children;
  track.update(1.6);
  assert.equal(layer.children, before);
  track.update(3);
  assert.equal(layer.children.length, 0);
  track.unload();
  assert.equal(track.loaded, false);
  assert.equal(track.source, '');
}

// --------------------------------------------------------- live captions

const listeners = {};
const calls = [];
let nextSession = 7;
const models = [
  { id: 'whisper-base', label: 'Fast', approxMb: 150, installed: false },
  { id: 'whisper-small', label: 'Accurate', approxMb: 370, installed: false }
];
let available = true;
let releaseDownload = null;
const api = {
  captionStatus: async () => ({ available, models }),
  startCaptions: async (params) => {
    calls.push(['start', params]);
    return { session: nextSession };
  },
  stopCaptions: async (params) => {
    calls.push(['stop', params]);
    return true;
  },
  updateCaptionPlayhead: async (params) => {
    calls.push(['tick', params.position]);
    return true;
  },
  downloadCaptionModel: async ({ model }) => {
    calls.push(['download', model]);
    listeners.progress?.({ model, received: 50, total: 100 });
    await new Promise((resolve) => { releaseDownload = resolve; });
    models[0].installed = true;
    return { available, models };
  },
  cancelCaptionDownload: async () => {
    calls.push(['cancel']);
    return true;
  },
  deleteCaptionModel: async ({ model }) => {
    calls.push(['delete', model]);
    const entry = models.find((item) => item.id === model);
    if (entry) entry.installed = false;
    return { available, models };
  },
  onCaptionCues: (callback) => { listeners.cues = callback; return () => {}; },
  onCaptionState: (callback) => { listeners.state = callback; return () => {}; },
  onCaptionModelProgress: (callback) => { listeners.progress = callback; return () => {}; }
};

const liveLayer = new SubtitleTrack(layer);
let changes = 0;
let cfg = { mode: 'ja', model: 'whisper-base' };
const cap = new LiveCaptions({
  subtitles: liveLayer,
  getConfig: () => cfg,
  onChange: () => { changes += 1; },
  api
});

assert.equal(cap.supported, true);
assert.equal(describeCaptionState(cap, { mode: 'off', model: 'whisper-base' }), 'Off');
assert.equal(describeCaptionState(cap, cfg), 'Starts when a video plays');

const status = await cap.refresh();
assert.equal(status.available, true);
assert.equal(cap.modelInfo('whisper-small').approxMb, 370);
assert.equal(describeCaptionState(cap, cfg), 'Starts when a video plays');

// Start sends the mode's language/task plus the playhead and selected track.
models[0].installed = true;
assert.equal(await cap.start({ id: 'v1', path: '/videos/a.mp4' }, 12.5, {
  audioTrack: 2,
  duration: 120
}), true);
let call = calls.find((entry) => entry[0] === 'start')[1];
assert.equal(call.path, '/videos/a.mp4');
assert.equal(call.model, 'whisper-base');
assert.equal(call.language, 'ja');
assert.equal(call.task, 'translate');
assert.equal(call.from, 12.5);
assert.equal(call.duration, 120);
assert.equal(call.audioTrack, 2);
assert.equal(call.sendCached, true);
assert.equal(cap.session, 7);
assert.equal(cap.state.phase, 'loading');
assert.equal(liveLayer.source, 'live');

// Events from other sessions are ignored; the current session merges cues
// sorted and deduplicated, then draws the active cue into the overlay.
listeners.cues({ session: 3, cues: [{ start: 1, end: 2, text: 'stale' }] });
listeners.cues({ session: 7, cues: [
  { start: 5, end: 7, text: 'Hello' },
  { start: 1, end: 3, text: 'First' }
] });
listeners.cues({ session: 7, cues: [{ start: 5, end: 7, text: 'Hello' }] });
assert.deepEqual(liveLayer.cues.map((cue) => cue.text), ['First', 'Hello']);
liveLayer.update(2);
assert.equal(layer.children.length, 1);
assert.equal(layer.children[0].textContent, 'First');
liveLayer.update(6);
assert.equal(layer.children.length, 1);
assert.equal(layer.children[0].textContent, 'Hello');
liveLayer.update(8);
assert.equal(layer.children.length, 0);
assert.ok(changes > 0);

listeners.state({ session: 7, state: 'running', position: 40 });
assert.equal(cap.state.phase, 'running');
assert.match(describeCaptionState(cap, cfg), /Captioning . 2 lines/);

// Playhead reports are throttled to about once a second.
calls.length = 0;
cap.lastTick = -1e9;
cap.tick(12);
assert.deepEqual(calls, [['tick', 12]]);
calls.length = 0;
cap.tick(12.5);
assert.equal(calls.length, 0);

// A seek inside the reached range just reports the playhead; a far seek
// restarts captioning without cached replay and keeps the cues already shown.
calls.length = 0;
cap.seeked(30);
await new Promise((resolve) => setTimeout(resolve, 450));
assert.equal(calls.filter((entry) => entry[0] === 'start').length, 0);

calls.length = 0;
nextSession = 8;
cap.seeked(900);
await new Promise((resolve) => setTimeout(resolve, 450));
const restart = calls.find((entry) => entry[0] === 'start')?.[1];
assert.ok(restart, 'far seek restarted captioning');
assert.equal(restart.from, 900);
assert.equal(restart.sendCached, false);
assert.equal(cap.session, 8);
assert.equal(liveLayer.cues.length, 2);

// Downloading reports progress events and returns the refreshed status.
calls.length = 0;
const download = cap.downloadModel('whisper-base');
assert.deepEqual(cap.download, { model: 'whisper-base', received: 50, total: 100 });
listeners.progress({ model: 'whisper-small', received: 99, total: 100 });
assert.equal(cap.download.model, 'whisper-base');
listeners.progress({ model: 'whisper-base', received: 80, total: 100 });
assert.equal(cap.download.received, 80);
releaseDownload();
assert.equal(await download, true);
assert.equal(cap.download, null);
assert.equal(cap.modelInfo('whisper-base').installed, true);

// Cancelling a download is not shown as an error.
const realDownload = api.downloadCaptionModel;
api.downloadCaptionModel = async () => { throw new Error('Download cancelled'); };
assert.equal(await cap.downloadModel('whisper-small'), false);
assert.equal(cap.state.phase, 'needs-model');
assert.equal(cap.state.message, '');
api.downloadCaptionModel = realDownload;

// deleteModel updates the status model list.
await cap.deleteModel('whisper-base');
assert.equal(cap.modelInfo('whisper-base').installed, false);
assert.ok(calls.some((entry) => entry[0] === 'delete' && entry[1] === 'whisper-base'));

// A missing model stops at needs-model without starting anything.
calls.length = 0;
assert.equal(await cap.start({ id: 'v1', path: '/videos/a.mp4' }, 0), false);
assert.equal(cap.state.phase, 'needs-model');
assert.equal(calls.filter((entry) => entry[0] === 'start').length, 0);

// Off stops the session and clears live cues.
cfg = { mode: 'off', model: 'whisper-base' };
models[0].installed = true;
await cap.start({ id: 'v1', path: '/videos/a.mp4' }, 0);
assert.equal(liveLayer.cues.length, 0);
assert.equal(cap.state.phase, 'off');
assert.equal(calls.filter((entry) => entry[0] === 'stop').length > 0, true);
await cap.cancelDownload();
assert.ok(calls.some((entry) => entry[0] === 'cancel'));

// stop() never wipes a file subtitle track.
liveLayer.load('movie', [{ start: 0, end: 1, text: 'x' }]);
await cap.stop();
assert.equal(liveLayer.cues.length, 1);
assert.equal(liveLayer.source, 'file');

// Without the bridge API the UI degrades to unavailable.
{
  const unsupported = new LiveCaptions({
    subtitles: new SubtitleTrack(layer),
    getConfig: () => ({ mode: 'en', model: 'whisper-base' }),
    api: {}
  });
  assert.equal(unsupported.supported, false);
  const result = await unsupported.refresh();
  assert.equal(result.available, false);
  assert.equal(describeCaptionState(unsupported, { mode: 'en', model: 'whisper-base' }), 'Unavailable');
  assert.equal(await unsupported.start({ path: '/x.mp4' }, 0), false);
  assert.equal(unsupported.state.phase, 'off');
}

console.log('captions renderer tests passed');
