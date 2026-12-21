/*
 * Pure logic behind live captions on the desktop MyCinema player.
 *
 * This is a direct port of the phone's `CaptionLogic.kt` (speech segmenter,
 * text cleaner / cue builder and coverage bookkeeping) plus the small WAV and
 * Whisper-JSON helpers the main-process engine needs. Nothing here touches
 * Electron, so the whole file is covered by `tests/caption-logic.test.cjs`.
 */

'use strict';

const CAPTION_RATE = 16000;

/** Error type the caption engine throws with a message meant for the viewer. */
class CaptionException extends Error {
  constructor(message) {
    super(message);
    this.name = 'CaptionException';
  }
}

/**
 * Energy-based speech segmenter. Cuts the audio into speech runs separated by
 * silence so each run can be recognised on its own, and never lets a run grow
 * past what Whisper's 30 second window accepts.
 *
 * Timing is derived from the number of samples pushed, so `reset` must be
 * called with the absolute time of the first sample of every contiguous range.
 */
class SpeechSegmenter {
  static FRAME = 480; // 30 ms at 16 kHz
  static PRE_ROLL = 8; // 240 ms kept before speech starts
  static START_RUN = 3; // voiced frames in a row that open a segment
  static END_SILENCE = 17; // ~510 ms of quiet closes a segment
  static KEEP_TAIL = 6; // quiet frames kept after the last speech
  static MAX_FRAMES = 833; // ~25 s
  static CUT_WINDOW = 150; // look for the quietest frame in the last ~4.5 s
  static MIN_VOICED = 8; // ignore blips shorter than ~240 ms
  static FLOOR_DB = -48;
  static MARGIN_DB = 9;

  /** @param {(startSec: number, samples: Float32Array) => void} onSegment */
  constructor(onSegment) {
    this.onSegment = onSegment;
    this.originSec = 0;
    this.frameNo = 0;
    this.carry = new Float32Array(SpeechSegmenter.FRAME);
    this.carryLen = 0;
    this.noiseDb = -55;
    this.inSpeech = false;
    this.voicedRun = 0;
    this.silentRun = 0;
    this.preRoll = [];
    this.seg = [];
    this.segDb = [];
    this.segStartFrame = 0;
  }

  reset(originSec) {
    this.originSec = originSec;
    this.frameNo = 0;
    this.carryLen = 0;
    this.inSpeech = false;
    this.voicedRun = 0;
    this.silentRun = 0;
    this.preRoll = [];
    this.seg = [];
    this.segDb = [];
    this.segStartFrame = 0;
  }

  /** Everything before this time has been handed to `onSegment` or judged silent. */
  get processedUntil() {
    const frame = this.inSpeech ? this.segStartFrame : this.frameNo;
    return this.originSec + (frame * SpeechSegmenter.FRAME) / CAPTION_RATE;
  }

  push(samples) {
    const { FRAME } = SpeechSegmenter;
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(FRAME - this.carryLen, samples.length - offset);
      this.carry.set(samples.subarray(offset, offset + take), this.carryLen);
      this.carryLen += take;
      offset += take;
      if (this.carryLen === FRAME) {
        this.#frame(this.carry.slice());
        this.carryLen = 0;
      }
    }
  }

  /** Closes whatever is in flight; the final partial frame is dropped. */
  flush() {
    if (this.inSpeech) this.#finish(SpeechSegmenter.KEEP_TAIL);
    this.inSpeech = false;
    this.voicedRun = 0;
    this.silentRun = 0;
    this.preRoll = [];
  }

  #floor() {
    return Math.max(this.noiseDb + SpeechSegmenter.MARGIN_DB, SpeechSegmenter.FLOOR_DB);
  }

  #frame(data) {
    const { START_RUN, END_SILENCE, MAX_FRAMES, PRE_ROLL } = SpeechSegmenter;
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
    const db = 20 * Math.log10(Math.sqrt(sum / data.length) + 1e-9);

    // The floor follows dips quickly and drifts up slowly, so a loud scene
    // does not keep the threshold permanently low or high.
    this.noiseDb = db < this.noiseDb ? db : this.noiseDb + 0.01 * (db - this.noiseDb);
    this.noiseDb = Math.min(-35, Math.max(-70, this.noiseDb));
    const voiced = db > this.#floor();

    if (!this.inSpeech) {
      this.preRoll.push(data);
      while (this.preRoll.length > PRE_ROLL) this.preRoll.shift();
      this.voicedRun = voiced ? this.voicedRun + 1 : 0;
      if (this.voicedRun >= START_RUN) {
        this.inSpeech = true;
        this.segStartFrame = this.frameNo - this.preRoll.length + 1;
        this.seg = [];
        this.segDb = [];
        for (const frame of this.preRoll) {
          this.seg.push(frame);
          this.segDb.push(-100);
        }
        // The recent frames that triggered the start are voiced.
        for (let i = 0; i < Math.min(START_RUN, this.segDb.length); i += 1) {
          this.segDb[this.segDb.length - 1 - i] = db;
        }
        this.preRoll = [];
        this.silentRun = 0;
      }
    } else {
      this.seg.push(data);
      this.segDb.push(db);
      this.silentRun = voiced ? 0 : this.silentRun + 1;
      if (this.silentRun >= END_SILENCE) {
        this.#finish(SpeechSegmenter.KEEP_TAIL);
        this.inSpeech = false;
        this.voicedRun = 0;
      } else if (this.seg.length >= MAX_FRAMES) {
        this.#cutAtQuietest();
      }
    }
    this.frameNo += 1;
  }

  #finish(keepTail) {
    const { KEEP_TAIL } = SpeechSegmenter;
    // Trim the quiet tail down to `keepTail` frames.
    let end = this.seg.length;
    let quiet = 0;
    while (end > 0 && quiet < this.seg.length && this.#silentRunAt(end - 1)) {
      end -= 1;
      quiet += 1;
    }
    const keepUntil = Math.min(this.seg.length, end + KEEP_TAIL);
    this.#emit(0, keepUntil);
    this.seg = [];
    this.segDb = [];
  }

  #silentRunAt(index) {
    return this.segDb[index] <= this.#floor();
  }

  #cutAtQuietest() {
    const { CUT_WINDOW } = SpeechSegmenter;
    const from = Math.max(0, this.seg.length - CUT_WINDOW);
    let best = from;
    for (let i = from; i < this.seg.length; i += 1) if (this.segDb[i] < this.segDb[best]) best = i;
    this.#emit(0, best + 1);
    const rest = this.seg.slice(best + 1);
    const restDb = this.segDb.slice(best + 1);
    this.segStartFrame += best + 1;
    this.seg = rest;
    this.segDb = restDb;
  }

  #emit(from, to) {
    const { FRAME, MIN_VOICED } = SpeechSegmenter;
    if (to <= from) return;
    const floor = this.#floor();
    let voiced = 0;
    for (let i = from; i < to; i += 1) if (this.segDb[i] > floor) voiced += 1;
    if (voiced < MIN_VOICED) return;

    const samples = new Float32Array((to - from) * FRAME);
    for (let i = from; i < to; i += 1) samples.set(this.seg[i], (i - from) * FRAME);
    const start = this.originSec + ((this.segStartFrame + from) * FRAME) / CAPTION_RATE;
    this.onSegment(start, samples);
  }
}

/** Cleans recogniser output and turns it into timed cues. */
const NOISE_ONLY = /^[\s\p{P}\p{S}♪♬♫]*$/u;
const BRACKETED = /^[\[(（【].{0,30}[\])）】]$/u;
const SENTENCE_END = /(?<=[.!?。！？…])\s*/u;
const TRIM_PUNCT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const MAX_CHARS = 84;

/** "ha ha ha ha ha ha ..." and similar loops Whisper falls into on noise. */
function isRepeating(text) {
  const words = text.split(' ').filter((word) => word.trim() !== '');
  if (words.length >= 8) {
    const distinct = new Set(words.map((word) => word.toLowerCase().replace(TRIM_PUNCT, ''))).size;
    if (distinct * 4 <= words.length) return true;
  }
  // Unspaced scripts: a short unit repeated many times.
  if (text.length >= 24) {
    for (let unit = 1; unit <= 6; unit += 1) {
      const chunk = text.slice(0, unit);
      if (chunk.trim() === '') continue;
      let count = 0;
      for (let at = 0; at + unit <= text.length; at += unit) if (text.slice(at, at + unit) === chunk) count += 1;
      if (count * unit >= text.length * 0.8) return true;
    }
  }
  return false;
}

function wrapSentence(sentence) {
  if (sentence.length <= MAX_CHARS) return [sentence];
  const out = [];
  let line = '';
  for (const word of sentence.split(' ')) {
    if (word.length > MAX_CHARS) {
      // No spaces (Japanese, Korean run-ons): hard split.
      if (line) {
        out.push(line);
        line = '';
      }
      for (let at = 0; at < word.length; at += MAX_CHARS) out.push(word.slice(at, at + MAX_CHARS));
      continue;
    }
    if (line && line.length + 1 + word.length > MAX_CHARS) {
      out.push(line);
      line = '';
    }
    line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

const CaptionText = {
  /** Returns null when the text is empty, music, or a typical Whisper hallucination. */
  clean(raw) {
    if (typeof raw !== 'string') return null;
    const text = raw.replace(/\s+/gu, ' ').trim();
    if (!text || NOISE_ONLY.test(text) || BRACKETED.test(text)) return null;
    if (isRepeating(text)) return null;
    return text;
  },

  /** Splits `text` into cues that share `[start, end]` in proportion to their length. */
  toCues(text, start, end) {
    const span = Math.max(end - start, 0.5);
    const sentences = String(text || '')
      .split(SENTENCE_END)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length > 0);
    if (!sentences.length) return [];

    // Greedily pack sentences into cues of at most MAX_CHARS characters;
    // one oversize sentence is split on spaces.
    const chunks = [];
    let current = '';
    const flushChunk = () => {
      if (current) chunks.push(current);
      current = '';
    };
    for (const sentence of sentences) {
      for (const piece of wrapSentence(sentence)) {
        if (!current) current = piece;
        else if (current.length + 1 + piece.length <= MAX_CHARS) current = `${current} ${piece}`;
        else {
          flushChunk();
          current = piece;
        }
      }
    }
    flushChunk();

    const total = Math.max(1, chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let cursor = start;
    return chunks.map((chunk, index) => {
      const share = (span * chunk.length) / total;
      const cue = {
        start: cursor,
        end: index === chunks.length - 1 ? start + span : cursor + share,
        text: chunk
      };
      cursor += share;
      return cue;
    });
  }
};

/** Which stretches of a video have already been captioned. */
class Coverage {
  constructor(initial = []) {
    this.spans = [];
    for (const span of initial) if (Array.isArray(span)) this.add(Number(span[0]), Number(span[1]));
  }

  all() {
    return this.spans.map(([from, to]) => [from, to]);
  }

  add(from, to) {
    if (!(to > from)) return;
    let a = from;
    let b = to;
    const kept = [];
    for (const span of this.spans) {
      if (span[1] >= a - 0.05 && span[0] <= b + 0.05) {
        a = Math.min(a, span[0]);
        b = Math.max(b, span[1]);
      } else {
        kept.push(span);
      }
    }
    kept.push([a, b]);
    kept.sort((left, right) => left[0] - right[0]);
    this.spans = kept;
  }

  /** First time at or after `from` that has not been captioned. */
  firstUncovered(from) {
    let at = from;
    for (const [start, end] of this.spans) {
      if (start <= at + 0.05 && end > at) at = end;
    }
    return at;
  }

  /** Start of the next captioned stretch after `at`, or `fallback` if none. */
  nextCoveredStart(at, fallback) {
    for (const [start] of this.spans) if (start > at + 0.05) return Math.min(start, fallback);
    return fallback;
  }
}

/** 16-bit mono PCM WAV from normalised float samples. */
function float32ToWav(samples, sampleRate = CAPTION_RATE) {
  const dataBytes = samples.length * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16); // PCM header size
  wav.writeUInt16LE(1, 20); // PCM format
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28); // byte rate
  wav.writeUInt16LE(2, 32); // block align
  wav.writeUInt16LE(16, 34); // bits per sample
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i] || 0));
    wav.writeInt16LE(Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), 44 + i * 2);
  }
  return wav;
}

/**
 * Turns one `whisper-cli -oj` JSON document for a segment starting at
 * `startSec` into cues. Offsets from Whisper are milliseconds into the segment.
 */
function cuesFromWhisper(json, startSec, durationSec) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const list = Array.isArray(data?.transcription) ? data.transcription : [];
  const segmentEnd = startSec + Math.max(0.1, durationSec);
  const cues = [];
  let lastText = '';
  for (const item of list) {
    const text = CaptionText.clean(item?.text || '');
    if (!text || text === lastText) continue;
    lastText = text;
    const from = Number(item?.offsets?.from);
    const to = Number(item?.offsets?.to);
    const valid = Number.isFinite(from) && Number.isFinite(to) && to > from;
    const cueStart = valid ? Math.min(segmentEnd, startSec + from / 1000) : startSec;
    const cueEnd = valid ? Math.min(segmentEnd, startSec + to / 1000) : segmentEnd;
    if (cueEnd <= cueStart) continue;
    cues.push(...CaptionText.toCues(text, cueStart, cueEnd));
  }
  return cues;
}

module.exports = {
  CAPTION_RATE,
  CaptionException,
  SpeechSegmenter,
  CaptionText,
  Coverage,
  float32ToWav,
  cuesFromWhisper
};
