'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CaptionEngine } = require('../src/utilities/captions.cjs');
const { CaptionException } = require('../src/utilities/caption-logic.cjs');

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myplayer-captions-'));
  const app = {
    getPath(name) {
      assert.equal(name, 'userData');
      return root;
    }
  };
  const engine = new CaptionEngine({ app });
  const events = [];
  const sender = {
    isDestroyed: () => false,
    send: (channel, payload) => events.push({ channel, payload })
  };

  try {
    // Fresh install: engine unavailable, both models listed and missing.
    let status = engine.status();
    assert.equal(status.available, false);
    assert.match(status.reason, /first model/i);
    assert.deepEqual(status.models.map((model) => model.id), ['whisper-base', 'whisper-small']);
    assert.deepEqual(status.models.map((model) => model.approxMb), [150, 370]);
    assert.ok(status.models.every((model) => model.installed === false));

    // Invalid inputs fail with readable errors instead of crashing.
    assert.throws(() => engine.start({ path: '', model: 'whisper-base' }, sender),
      (error) => error instanceof CaptionException && /No video/.test(error.message));
    assert.throws(() => engine.start({ path: path.join(root, 'video.mp4'), model: 'nope' }, sender),
      (error) => error instanceof CaptionException && /Unknown caption model/.test(error.message));
    assert.throws(() => engine.start({ path: path.join(root, 'video.mp4'), model: 'whisper-base', language: 'xx' }, sender),
      (error) => error instanceof CaptionException && /Unsupported caption mode/.test(error.message));
    await assert.rejects(engine.downloadModel('nope', sender),
      (error) => error instanceof CaptionException && /Unknown caption model/.test(error.message));

    // Starting before the engine/model is installed reports an error to the
    // requesting window instead of throwing or dying.
    const started = engine.start({
      path: path.join(root, 'video.mp4'),
      model: 'whisper-base',
      language: 'en',
      task: 'transcribe',
      from: 5,
      duration: 100
    }, sender);
    assert.equal(started.session, 1);
    await tick();
    const errorEvent = events.find((event) => event.channel === 'captions-state');
    assert.ok(errorEvent, 'caption-state event emitted');
    assert.equal(errorEvent.payload.session, 1);
    assert.equal(errorEvent.payload.state, 'error');
    assert.match(errorEvent.payload.message, /Download a model to install the speech engine first/);

    // A completed/failed session is cleared so playhead reports stop matching.
    assert.equal(engine.updatePlayhead({ position: 10 }), false);

    // Install fake tools + model files directly and verify status/delete.
    const modelFile = path.join(root, 'captions', 'models', 'whisper-base', 'model.bin');
    fs.mkdirSync(path.dirname(modelFile), { recursive: true });
    fs.writeFileSync(modelFile, 'fake model');
    status = engine.status();
    assert.equal(status.available, false);
    assert.equal(status.models.find((model) => model.id === 'whisper-base').installed, true);
    assert.equal(status.models.find((model) => model.id === 'whisper-small').installed, false);

    const afterDelete = await engine.deleteModel('whisper-base');
    assert.equal(afterDelete.models.find((model) => model.id === 'whisper-base').installed, false);
    assert.equal(fs.existsSync(path.dirname(modelFile)), false);
    // Deleting an unknown model is harmless.
    const unchanged = await engine.deleteModel('nope');
    assert.equal(unchanged.models.length, 2);

    // Engine ready but selected model missing: error names the model.
    const ffmpegPath = path.join(root, 'captions', 'bin', 'ffmpeg.exe');
    const whisperDir = path.join(root, 'captions', 'bin', 'whisper');
    fs.mkdirSync(whisperDir, { recursive: true });
    fs.writeFileSync(ffmpegPath, 'fake ffmpeg');
    fs.writeFileSync(path.join(whisperDir, 'whisper-cli.exe'), 'fake whisper');
    const ready = engine.status();
    assert.equal(ready.available, true);
    assert.equal(ready.reason, undefined);
    events.length = 0;
    const second = engine.start({
      path: path.join(root, 'video.mp4'),
      model: 'whisper-base',
      language: 'en',
      task: 'transcribe'
    }, sender);
    assert.equal(second.session, 2);
    await tick();
    const modelMissing = events.find((event) => event.channel === 'captions-state');
    assert.equal(modelMissing.payload.session, 2);
    assert.equal(modelMissing.payload.state, 'error');
    assert.match(modelMissing.payload.message, /Download the caption model first/);

    // Download guard and cancellation bookkeeping.
    assert.equal(engine.cancelDownload(), false);
    let aborted = false;
    engine.download = {
      model: 'whisper-base',
      abort: { abort() { aborted = true; } },
      cancelled: false
    };
    assert.equal(engine.cancelDownload(), true);
    assert.equal(engine.download.cancelled, true);
    assert.equal(aborted, true);
    await assert.rejects(engine.downloadModel('whisper-base', sender),
      (error) => error instanceof CaptionException && /already running/.test(error.message));

    // Shutdown cancels any in-flight download and stops the session.
    engine.download = {
      model: 'whisper-small',
      abort: { abort() {} },
      cancelled: false
    };
    engine.shutdown();
    assert.equal(engine.download.cancelled, true);
    assert.equal(engine.session, null);
  } finally {
    engine.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log('captions engine tests passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
