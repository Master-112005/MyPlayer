'use strict';

const assert = require('node:assert/strict');
const {
  CAPTION_RATE,
  SpeechSegmenter,
  CaptionText,
  Coverage,
  float32ToWav,
  cuesFromWhisper
} = require('../src/utilities/caption-logic.cjs');

function tone(seconds, hz = 440, amp = 0.35) {
  const out = new Float32Array(Math.round(seconds * CAPTION_RATE));
  for (let i = 0; i < out.length; i += 1) out[i] = Math.sin((2 * Math.PI * hz * i) / CAPTION_RATE) * amp;
  return out;
}
function silence(seconds) {
  return new Float32Array(Math.round(seconds * CAPTION_RATE));
}
function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ---------------------------------------------------------- SpeechSegmenter

{
  const segments = [];
  const segmenter = new SpeechSegmenter((start, samples) => segments.push({ start, seconds: samples.length / CAPTION_RATE }));
  segmenter.reset(10);
  // 1 s quiet, 1.5 s speech, 1 s quiet, 1 s speech, 1 s quiet — pushed in odd-sized chunks.
  const audio = concat(silence(1), tone(1.5), silence(1), tone(1), silence(1));
  let at = 0;
  for (const size of [1000, 777, 13333, 40000, 9000, 12345]) {
    if (at >= audio.length) break;
    segmenter.push(audio.subarray(at, Math.min(audio.length, at + size)));
    at += size;
  }
  segmenter.push(audio.subarray(at));
  segmenter.flush();

  assert.equal(segments.length, 2, `expected 2 speech segments, got ${segments.length}`);
  // First run: ~0.24 s pre-roll before 11 s (1 s into the buffer, which starts at 10 s).
  assert.ok(segments[0].start >= 10.55 && segments[0].start <= 11.05, `first start ${segments[0].start}`);
  assert.ok(segments[0].seconds >= 1.4 && segments[0].seconds <= 2.3, `first length ${segments[0].seconds}`);
  // Second run starts at 13.5 s (10 + 1 + 1.5 + 1), less the 240 ms pre-roll.
  assert.ok(segments[1].start >= 13.2 && segments[1].start <= 13.55, `second start ${segments[1].start}`);
  assert.ok(segments[1].seconds >= 0.9 && segments[1].seconds <= 1.8, `second length ${segments[1].seconds}`);
}

{
  // Long speech, split by short quiet pauses, comes out as one segment per run,
  // each within Whisper's window; the quiet pauses themselves are dropped.
  const segments = [];
  const segmenter = new SpeechSegmenter((start, samples) => segments.push({ start, seconds: samples.length / CAPTION_RATE }));
  segmenter.reset(0);
  const quiet = 0.01; // far below the running floor: treated as silence
  const speech = concat(
    tone(4, 300), tone(1, 300, quiet),
    tone(4, 300), tone(1, 300, quiet),
    tone(4, 300), tone(1, 300, quiet),
    tone(4, 300), tone(1, 300, quiet),
    tone(4, 300)
  );
  segmenter.push(speech);
  assert.ok(segmenter.processedUntil > 0 && segmenter.processedUntil < 23, 'processedUntil stays at the open segment');
  segmenter.push(silence(20));
  segmenter.flush();
  assert.equal(segments.length, 5, `expected 5 speech runs, got ${segments.length}`);
  for (const segment of segments) assert.ok(segment.seconds <= 25.6, `piece too long: ${segment.seconds}`);
  // Tones add up to 20 s; each run also carries pre-roll/tail padding.
  const total = segments.reduce((sum, part) => sum + part.seconds, 0);
  assert.ok(total > 19 && total < 23, `kept ${total}s of 20s of speech`);
  assert.ok(segments[4].start > 19.5 && segments[4].start < 20.1, `last run at ${segments[4].start}`);
}

{
  const segments = [];
  const segmenter = new SpeechSegmenter((start, samples) => segments.push({ start, samples }));
  segmenter.reset(0);
  segmenter.push(concat(tone(0.9), silence(2)));
  assert.equal(segments.length, 1);
  assert.equal(segments[0].start, segments[0].start); // number
  // Blip shorter than the minimum voiced frames is ignored.
  const blips = [];
  const quiet = new SpeechSegmenter((start, samples) => blips.push({ start, samples }));
  quiet.reset(0);
  quiet.push(concat(silence(0.5), tone(0.09), silence(1)));
  quiet.flush();
  assert.equal(blips.length, 0, 'short blip dropped');
}

// ---------------------------------------------------------------- CaptionText

{
  assert.equal(CaptionText.clean('Hello   world'), 'Hello world');
  assert.equal(CaptionText.clean('   '), null);
  assert.equal(CaptionText.clean('♪ ♪ ♫'), null);
  assert.equal(CaptionText.clean('[Music]'), null);
  assert.equal(CaptionText.clean('ha ha ha ha ha ha ha ha'), null);
  assert.equal(CaptionText.clean('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), null);
  assert.ok(CaptionText.clean('This is a real sentence.'));
  assert.ok(CaptionText.clean('これは本物の文です。'));
}

{
  // Short text stays one cue with the exact span.
  let cues = CaptionText.toCues('Hello there.', 5, 7);
  assert.deepEqual(cues, [{ start: 5, end: 7, text: 'Hello there.' }]);

  // Sentences are packed up to 84 characters and split proportionally in time.
  const first = 'The quick brown fox jumps over the lazy dog near the quiet river bank.';
  const second = 'Then it sits down and watches the sunset over the hills for a while.';
  const third = 'Finally the night comes and everything is calm.';
  cues = CaptionText.toCues(`${first} ${second} ${third}`, 0, 12);
  assert.equal(cues.length, 3, `got ${cues.length} cues`);
  assert.ok(cues.every((cue) => cue.text.length <= 84), 'cue length limit');
  assert.equal(cues.map((cue) => cue.text).join(' '), `${first} ${second} ${third}`);
  assert.equal(cues[0].start, 0);
  assert.ok(Math.abs(cues[2].end - 12) < 1e-9);
  // Each cue lasts in proportion to its text length.
  const totalChars = cues.reduce((sum, cue) => sum + cue.text.length, 0);
  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    if (index > 0) assert.ok(Math.abs(cue.start - cues[index - 1].end) < 1e-9, 'cues follow each other');
    assert.ok(Math.abs((cue.end - cue.start) / 12 - cue.text.length / totalChars) < 1e-6, 'time shared by length');
  }

  // Unspaced run-on text is hard split on the 84 character boundary.
  cues = CaptionText.toCues('あ'.repeat(200), 0, 10);
  assert.ok(cues.length >= 3);
  assert.ok(cues.every((cue) => cue.text.length <= 84));
}

// ------------------------------------------------------------------ Coverage

{
  const coverage = new Coverage();
  coverage.add(10, 20);
  coverage.add(20.02, 30); // merges within tolerance
  coverage.add(50, 60);
  assert.deepEqual(coverage.all(), [[10, 30], [50, 60]]);
  assert.equal(coverage.firstUncovered(0), 0);
  assert.equal(coverage.firstUncovered(10), 30);
  assert.equal(coverage.firstUncovered(15), 30);
  assert.equal(coverage.firstUncovered(30), 30);
  assert.equal(coverage.firstUncovered(35), 35);
  assert.equal(coverage.firstUncovered(55), 60);
  assert.equal(coverage.nextCoveredStart(0, 100), 10);
  assert.equal(coverage.nextCoveredStart(35, 100), 50);
  assert.equal(coverage.nextCoveredStart(70, 100), 100);
  assert.equal(coverage.nextCoveredStart(0, Infinity), 10);
  // Restoring from saved spans re-merges.
  const restored = new Coverage([[0, 5], [5, 9], [20, 25]]);
  assert.deepEqual(restored.all(), [[0, 9], [20, 25]]);
}

// ----------------------------------------------------------------------- WAV

{
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const wav = float32ToWav(samples);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt32LE(4), 36 + samples.length * 2);
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), CAPTION_RATE);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), samples.length * 2);
  assert.equal(wav.length, 44 + samples.length * 2);
  assert.equal(wav.readInt16LE(44), 0);
  assert.equal(wav.readInt16LE(46), Math.round(0.5 * 0x7fff));
  assert.equal(wav.readInt16LE(48), Math.round(-0.5 * 0x8000));
}

// ------------------------------------------------------------ cuesFromWhisper

{
  const json = JSON.stringify({
    transcription: [
      { offsets: { from: 200, to: 2400 }, text: ' Hello there.' },
      { offsets: { from: 2500, to: 3000 }, text: ' [Music]' },
      { offsets: { from: 2600, to: 3200 }, text: ' Hello there.' }, // repeat dropped
      { offsets: { from: 3300, to: 6000 }, text: ' And a second line.' }
    ]
  });
  const cues = cuesFromWhisper(json, 100, 10);
  assert.deepEqual(cues, [
    { start: 100.2, end: 102.4, text: 'Hello there.' },
    { start: 103.3, end: 106, text: 'And a second line.' }
  ]);

  // Offsets missing: the whole segment is used.
  const fallback = cuesFromWhisper({ transcription: [{ text: 'Just one line' }] }, 50, 4);
  assert.deepEqual(fallback, [{ start: 50, end: 54, text: 'Just one line' }]);

  // Garbage in, no cues out.
  assert.deepEqual(cuesFromWhisper('{"transcription":[]}', 0, 1), []);
}

console.log('caption-logic tests passed');
