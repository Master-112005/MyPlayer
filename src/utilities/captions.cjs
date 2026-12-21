/*
 * Live captions engine for the desktop MyCinema player (Electron main process).
 *
 * Mirrors the phone's native CaptionEngine.kt: the speech engine binaries
 * (whisper-cli + ffmpeg) and Whisper models are downloaded once into the app's
 * user-data folder, a video's audio is decoded ahead of the playhead, cut into
 * speech runs (caption-logic.cjs) and recognised on this machine, and the
 * resulting cues are streamed to the player and cached per video so replays
 * and seeks back are instant. Nothing is uploaded anywhere.
 */

'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const {
  CAPTION_RATE,
  CaptionException,
  SpeechSegmenter,
  Coverage,
  float32ToWav,
  cuesFromWhisper
} = require('./caption-logic.cjs');

const LOOKAHEAD_SEC = 60;
const SAVE_EVERY_MS = 8000;
const REPORT_EVERY_MS = 2000;
const DOWNLOAD_STALL_MS = 20000;

const LANGUAGES = new Set(['', 'en', 'ja', 'ko', 'zh', 'es', 'fr', 'de', 'hi']);
const TASKS = new Set(['transcribe', 'translate']);

const WHISPER_ZIP_URL = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip';
const FFMPEG_ZIP_URL = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip';

const MODELS = [
  {
    id: 'whisper-base',
    label: 'Fast',
    note: 'Whisper base — quickest, fine for clear English speech',
    approxMb: 150,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'
  },
  {
    id: 'whisper-small',
    label: 'Accurate',
    note: 'Whisper small — much better for Japanese and Korean, needs a fast PC',
    approxMb: 370,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
  }
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sessionSleep(session, ms) {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      session.sleepers.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    session.sleepers.add(wake);
  });
}

function killChild(child) {
  if (!child || child.exitCode != null || child.killed) return;
  try { child.kill(); } catch { /* already gone */ }
}

async function fileSize(file) {
  try { return (await fsp.stat(file)).size; } catch { return 0; }
}

function isFileNonEmpty(file) {
  try { return fs.statSync(file).size > 0; } catch { return false; }
}

async function findFile(dir, name) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findFile(full, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full;
    }
  }
  return null;
}

function findFileSync(dir, name) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileSync(full, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full;
    }
  }
  return null;
}

/** Runs a short helper process (unzip) and collects its output. */
function runCollect(command, args, { cwd, timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message || error) });
      return;
    }
    const timer = setTimeout(() => { killChild(child); }, timeoutMs);
    child.stdout?.on('data', (data) => { if (stdout.length < 8192) stdout += data; });
    child.stderr?.on('data', (data) => { if (stderr.length < 8192) stderr += data; });
    child.on('error', (error) => finish({ code: -1, stdout, stderr: String(error?.message || error) }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }));
  });
}

async function extractZip(zipPath, destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  // Windows 10+ ships bsdtar, which unpacks zips in one fast call.
  const tar = await runCollect('tar', ['-xf', zipPath, '-C', destDir]);
  if (tar.code === 0) return;
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const ps = await runCollect('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Expand-Archive -LiteralPath ${quote(zipPath)} -DestinationPath ${quote(destDir)} -Force`
  ]);
  if (ps.code !== 0) throw new CaptionException('The downloaded speech engine could not be unpacked.');
}

async function probeSize(url, signal) {
  try {
    const response = await fetch(url, { method: 'HEAD', redirect: 'follow', signal });
    if (!response.ok) return 0;
    const length = Number(response.headers.get('content-length'));
    return Number.isFinite(length) && length > 0 ? length : 0;
  } catch {
    return 0;
  }
}

/** Download `url` into `partPath`, resuming a partial file when the server allows it. */
async function downloadFile(url, partPath, { signal, onBytes } = {}) {
  // Connection drops, silent stalls and busy mirrors happen; keep resuming
  // from whatever is already on disk before giving up on the viewer.
  for (let attempt = 1; ; attempt += 1) {
    if (signal?.aborted) throw new CaptionException('Download cancelled');
    const existing = await fileSize(partPath);
    const headers = existing > 0 ? { Range: `bytes=${existing}-` } : {};
    const request = new AbortController();
    const abortRequest = () => request.abort();
    if (signal) signal.addEventListener('abort', abortRequest, { once: true });
    let stallTimer = 0;
    const armStall = () => {
      clearTimeout(stallTimer);
      // A live download resets this on every chunk; a silent stream is cut so
      // the loop below can resume it instead of waiting forever.
      stallTimer = setTimeout(abortRequest, DOWNLOAD_STALL_MS);
    };
    let out = null;
    let reachedServer = false;
    try {
      armStall();
      const response = await fetch(url, { headers, redirect: 'follow', signal: request.signal });
      reachedServer = true;
      armStall();
      if (response.status === 416) return existing; // already complete
      if (!response.ok) throw new CaptionException(`Download failed (HTTP ${response.status}). Try again in a moment.`);
      const append = response.status === 206 && existing > 0;
      if (!append && existing > 0) onBytes?.(0);
      let received = append ? existing : 0;
      out = fs.createWriteStream(partPath, { flags: append ? 'a' : 'w' });
      for await (const chunk of response.body) {
        if (signal?.aborted) throw new CaptionException('Download cancelled');
        armStall();
        const buffer = Buffer.from(chunk);
        await new Promise((resolve, reject) => out.write(buffer, (error) => (error ? reject(error) : resolve())));
        received += buffer.length;
        onBytes?.(received);
      }
      return received;
    } catch (error) {
      if (error instanceof CaptionException) throw error;
      if (signal?.aborted) throw new CaptionException('Download cancelled');
      if (attempt < 4) {
        await sleep(650 * attempt);
        continue;
      }
      if (!reachedServer) {
        throw new CaptionException('Could not reach the download server. Check the internet connection and try again.');
      }
      throw new CaptionException(request.signal.aborted
        ? 'The download stalled. Try again to resume it.'
        : 'The download was interrupted. Try again to resume it.');
    } finally {
      clearTimeout(stallTimer);
      signal?.removeEventListener('abort', abortRequest);
      if (out) await new Promise((resolve) => out.end(resolve));
    }
  }
}

function captionThreads() {
  return Math.max(2, Math.min(8, os.cpus().length - 2));
}

class CaptionEngine {
  constructor({ app }) {
    this.root = path.join(app.getPath('userData'), 'captions');
    this.binDir = path.join(this.root, 'bin');
    this.tmpDir = path.join(this.root, 'tmp');
    this.modelsDir = path.join(this.root, 'models');
    this.cacheDir = path.join(this.root, 'cache');
    this.whisperDir = path.join(this.binDir, 'whisper');
    this.ffmpegPath = path.join(this.binDir, 'ffmpeg.exe');
    this.download = null;
    this.session = null;
    this.sessionCounter = 0;
    this.segmentCounter = 0;
  }

  // ------------------------------------------------------------- status

  modelPath(model) {
    return path.join(this.modelsDir, model.id, 'model.bin');
  }

  whisperCli() {
    return findFileSync(this.whisperDir, 'whisper-cli.exe');
  }

  ffmpeg() {
    return fs.existsSync(this.ffmpegPath) ? this.ffmpegPath : '';
  }

  engineReady() {
    return Boolean(this.whisperCli() && this.ffmpeg());
  }

  status() {
    const available = this.engineReady();
    const out = {
      available,
      models: MODELS.map((model) => ({
        id: model.id,
        label: model.label,
        note: model.note,
        approxMb: model.approxMb,
        installed: isFileNonEmpty(this.modelPath(model))
      }))
    };
    if (!available) out.reason = 'The speech engine downloads with the first model.';
    return out;
  }

  // ------------------------------------------------------------ download

  cancelDownload() {
    if (!this.download) return false;
    this.download.cancelled = true;
    try { this.download.abort.abort(); } catch { /* ignore */ }
    return true;
  }

  async downloadModel(modelId, sender) {
    const model = MODELS.find((entry) => entry.id === modelId);
    if (!model) throw new CaptionException('Unknown caption model');
    if (this.download) throw new CaptionException('A download is already running');
    const abort = new AbortController();
    const state = { model: model.id, received: 0, total: 0, abort, cancelled: false };
    this.download = state;
    const emit = () => {
      try {
        if (sender && !sender.isDestroyed()) {
          sender.send('captions-model-progress', { model: state.model, received: state.received, total: state.total });
        }
      } catch { /* window closed */ }
    };
    try {
      await fsp.mkdir(this.binDir, { recursive: true });
      await fsp.mkdir(this.tmpDir, { recursive: true });
      const modelDir = path.dirname(this.modelPath(model));
      await fsp.mkdir(modelDir, { recursive: true });

      const jobs = [];
      if (!this.whisperCli()) {
        jobs.push({ kind: 'whisper', name: 'whisper.zip', url: WHISPER_ZIP_URL, target: path.join(this.tmpDir, 'whisper.zip') });
      }
      if (!this.ffmpeg()) {
        jobs.push({ kind: 'ffmpeg', name: 'ffmpeg.zip', url: FFMPEG_ZIP_URL, target: path.join(this.tmpDir, 'ffmpeg.zip') });
      }
      const modelPath = this.modelPath(model);
      if (!isFileNonEmpty(modelPath)) {
        jobs.push({ kind: 'model', name: 'model.bin', url: model.url, target: modelPath });
      }
      if (!jobs.length) return this.status();

      const sizes = await Promise.all(jobs.map((job) => probeSize(job.url, abort.signal)));
      if (state.cancelled) throw new CaptionException('Download cancelled');
      let total = sizes.every((size) => size > 0) ? sizes.reduce((sum, size) => sum + size, 0) : 0;
      let done = 0;
      for (const job of jobs) {
        job.part = `${job.target}.part`;
        job.existing = await fileSize(job.part);
        done += job.existing;
      }
      state.total = total;
      state.received = done;
      emit();

      let lastEmit = 0;
      for (const job of jobs) {
        if (state.cancelled) throw new CaptionException('Download cancelled');
        let reported = job.existing;
        await downloadFile(job.url, job.part, {
          signal: abort.signal,
          onBytes: (bytes) => {
            done += bytes - reported;
            reported = bytes;
            state.received = done;
            const now = Date.now();
            if (now - lastEmit > 120) {
              lastEmit = now;
              emit();
            }
          }
        });
        if (state.cancelled) throw new CaptionException('Download cancelled');
        await this.#installJob(job);
        state.received = done;
        emit();
      }
      return this.status();
    } catch (error) {
      try { state.abort.abort(); } catch { /* ignore */ }
      if (error instanceof CaptionException) throw error;
      throw new CaptionException(error?.message || 'The download failed. Try again.');
    } finally {
      if (this.download === state) this.download = null;
    }
  }

  async #installJob(job) {
    if (job.kind === 'whisper') {
      await fsp.rm(this.whisperDir, { recursive: true, force: true }).catch(() => {});
      await extractZip(job.part, this.whisperDir);
      await fsp.rm(job.part, { force: true }).catch(() => {});
      if (!this.whisperCli()) throw new CaptionException('The downloaded speech engine is missing whisper-cli.');
      return;
    }
    if (job.kind === 'ffmpeg') {
      const dest = path.join(this.tmpDir, 'ffmpeg-extract');
      await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
      await extractZip(job.part, dest);
      const found = await findFile(dest, 'ffmpeg.exe');
      if (!found) {
        await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
        throw new CaptionException('The downloaded speech engine is missing ffmpeg.');
      }
      await fsp.copyFile(found, this.ffmpegPath);
      await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(job.part, { force: true }).catch(() => {});
      return;
    }
    await fsp.rename(job.part, job.target);
  }

  async deleteModel(modelId) {
    const model = MODELS.find((entry) => entry.id === modelId);
    if (model) await fsp.rm(path.join(this.modelsDir, model.id), { recursive: true, force: true }).catch(() => {});
    return this.status();
  }

  // ------------------------------------------------------------ sessions

  stop() {
    const session = this.session;
    if (!session) return true;
    session.cancelled = true;
    this.session = null;
    killChild(session.child);
    killChild(session.whisperChild);
    for (const wake of session.sleepers) wake();
    session.sleepers.clear();
    return true;
  }

  updatePlayhead(params) {
    const session = this.session;
    if (!session || !params) return false;
    if (params.session != null && params.session !== session.id) return false;
    const position = Number(params.position);
    if (Number.isFinite(position)) {
      session.playhead = Math.max(0, position);
      for (const wake of session.sleepers) wake();
    }
    return true;
  }

  start(params, sender) {
    const filePath = typeof params?.path === 'string' ? params.path : '';
    if (!filePath) throw new CaptionException('No video is playing');
    const model = MODELS.find((entry) => entry.id === params?.model);
    if (!model) throw new CaptionException('Unknown caption model');
    const language = typeof params.language === 'string' ? params.language : '';
    const task = params.task === 'translate' ? 'translate' : 'transcribe';
    if (!LANGUAGES.has(language) || !TASKS.has(task)) throw new CaptionException('Unsupported caption mode');
    const from = Number.isFinite(Number(params.from)) ? Math.max(0, Number(params.from)) : 0;
    const duration = Number.isFinite(Number(params.duration)) && Number(params.duration) > 0 ? Number(params.duration) : Infinity;
    const rawTrack = params.audioTrack ?? params.track;
    const track = Number.isInteger(rawTrack) && rawTrack > 0 ? rawTrack : null;

    this.stop();
    const session = {
      id: ++this.sessionCounter,
      sender,
      filePath,
      model,
      language,
      task,
      from,
      duration,
      track,
      sendCached: params.sendCached !== false,
      playhead: from,
      cancelled: false,
      child: null,
      whisperChild: null,
      sleepers: new Set()
    };
    this.session = session;
    void this.#runSession(session);
    return { session: session.id };
  }

  shutdown() {
    this.cancelDownload();
    this.stop();
  }

  // --------------------------------------------------------- session run

  #emit(session, channel, payload) {
    if (session.cancelled) return;
    try {
      if (session.sender && !session.sender.isDestroyed()) session.sender.send(channel, payload);
    } catch { /* window closed */ }
  }

  #state(session, state, extra = {}) {
    this.#emit(session, 'captions-state', { session: session.id, state, ...extra });
  }

  async #cacheFile(session) {
    let key = session.filePath;
    try {
      const info = await fsp.stat(session.filePath);
      key = `${path.resolve(session.filePath).toLowerCase()}|${info.size}|${info.mtimeMs}`;
    } catch { /* file may be gone; still key by path */ }
    const raw = `${key}|${session.track ?? ''}|${session.model.id}|${session.language}|${session.task}`;
    const hash = crypto.createHash('sha1').update(raw).digest('hex');
    return path.join(this.cacheDir, `${hash}.json`);
  }

  async #loadCache(file) {
    const cache = { file, cues: [], coverage: new Coverage(), dirty: false };
    try {
      const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
      if (Array.isArray(raw?.cues)) {
        for (const cue of raw.cues) {
          if (Number.isFinite(cue?.s) && Number.isFinite(cue?.e) && cue.e > cue.s && typeof cue?.t === 'string' && cue.t) {
            cache.cues.push({ start: cue.s, end: cue.e, text: cue.t });
          }
        }
      }
      if (Array.isArray(raw?.covered)) {
        for (const span of raw.covered) if (Array.isArray(span)) cache.coverage.add(Number(span[0]), Number(span[1]));
      }
    } catch { /* new cache */ }
    return cache;
  }

  async #saveCache(cache) {
    if (!cache || !cache.file) return;
    try {
      await fsp.mkdir(this.cacheDir, { recursive: true });
      const payload = JSON.stringify({
        cues: cache.cues.map((cue) => ({ s: cue.start, e: cue.end, t: cue.text })),
        covered: cache.coverage.all()
      });
      const tmp = `${cache.file}.tmp`;
      await fsp.writeFile(tmp, payload);
      await fsp.rename(tmp, cache.file);
      cache.dirty = false;
    } catch { /* cache is best-effort */ }
  }

  async #runSession(session) {
    let cache = null;
    try {
      const whisper = this.whisperCli();
      const ffmpeg = this.ffmpeg();
      if (!whisper || !ffmpeg) throw new CaptionException('Download a model to install the speech engine first');
      const modelPath = this.modelPath(session.model);
      if (!isFileNonEmpty(modelPath)) throw new CaptionException('Download the caption model first');
      const tools = { whisper, whisperDir: path.dirname(whisper), ffmpeg, modelPath };

      this.#state(session, 'loading');
      cache = await this.#loadCache(await this.#cacheFile(session));
      if (session.sendCached && cache.cues.length) {
        this.#emit(session, 'captions-cues', {
          session: session.id,
          cues: cache.cues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }))
        });
      }

      let from = session.from;
      this.#state(session, 'running', { position: from });
      while (!session.cancelled) {
        const start = cache.coverage.firstUncovered(from);
        if (start >= session.duration - 0.5) break;
        const stop = cache.coverage.nextCoveredStart(start, session.duration);
        await this.#decodeRange(session, cache, tools, start, stop);
        if (!Number.isFinite(stop)) break;
        from = stop;
      }
      if (!session.cancelled) this.#state(session, 'done');
    } catch (error) {
      if (session.cancelled) return;
      const message = error instanceof CaptionException
        ? error.message
        : `Captions stopped: ${error?.message || 'something went wrong'}`;
      this.#state(session, 'error', { message });
    } finally {
      if (cache) await this.#saveCache(cache);
      if (this.session === session) this.session = null;
    }
  }

  async #decodeRange(session, cache, tools, start, stop) {
    const pending = [];
    const segmenter = new SpeechSegmenter((segStart, samples) => { pending.push({ start: segStart, samples }); });
    segmenter.reset(start);
    let fedSamples = 0;
    let coveredFrom = start;
    let lastSave = Date.now();
    let lastReport = 0;

    const drain = async () => {
      while (pending.length && !session.cancelled) {
        const next = pending.shift();
        await this.#captionSegment(session, tools, cache, next.start, next.samples);
      }
    };

    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(start), '-i', session.filePath];
    if (Number.isFinite(stop)) args.push('-t', String(Math.max(0.1, stop - start)));
    args.push('-vn', '-sn', '-dn');
    // mpv numbers audio tracks 1..N among audio streams only; ffmpeg's
    // `0:a:<n>` specifier is zero-based and ignores video/sub streams.
    if (session.track != null) args.push('-map', `0:a:${session.track - 1}?`);
    args.push('-ac', '1', '-ar', String(CAPTION_RATE), '-f', 'f32le', 'pipe:1');

    let child;
    try {
      child = spawn(tools.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      throw new CaptionException(`Captions stopped: ${error?.message || 'the audio decoder could not start'}`);
    }
    session.child = child;
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (data) => { if (stderr.length < 4096) stderr += data; });
    const closed = new Promise((resolve) => {
      child.on('error', (error) => resolve({ code: -1, error }));
      child.on('close', (code) => resolve({ code: code ?? -1 }));
    });

    let remainder = Buffer.alloc(0);
    try {
      for await (const chunk of child.stdout) {
        if (session.cancelled) break;
        const chunkStart = start + fedSamples / CAPTION_RATE;
        let waited = false;
        while (!session.cancelled && chunkStart > session.playhead + LOOKAHEAD_SEC) {
          if (!waited) {
            waited = true;
            this.#state(session, 'ahead', { position: session.playhead });
          }
          await sessionSleep(session, 250);
        }
        if (session.cancelled) break;
        if (waited) lastReport = 0;

        const buffer = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
        const usable = buffer.length - (buffer.length % 4);
        remainder = usable < buffer.length ? buffer.subarray(usable) : Buffer.alloc(0);
        if (!usable) continue;
        const floats = new Float32Array(usable / 4);
        for (let i = 0; i < floats.length; i += 1) floats[i] = buffer.readFloatLE(i * 4);
        fedSamples += floats.length;

        segmenter.push(floats);
        await drain();
        if (session.cancelled) break;

        const now = Date.now();
        const safe = segmenter.processedUntil;
        if (safe > coveredFrom) {
          cache.coverage.add(coveredFrom, safe);
          cache.dirty = true;
          coveredFrom = safe;
        }
        if (now - lastSave > SAVE_EVERY_MS) {
          lastSave = now;
          await this.#saveCache(cache);
        }
        if (now - lastReport > REPORT_EVERY_MS) {
          lastReport = now;
          this.#state(session, 'running', { position: safe });
        }
      }
    } catch (error) {
      if (!session.cancelled) {
        killChild(child);
        throw new CaptionException(`Captions stopped: ${error?.message || 'the audio stream failed'}`);
      }
    }

    if (session.cancelled) {
      killChild(child);
      const safe = segmenter.processedUntil;
      if (safe > coveredFrom) {
        cache.coverage.add(coveredFrom, safe);
        cache.dirty = true;
      }
      return;
    }

    const result = await closed;
    if (result.code !== 0) {
      const detail = (result.error?.message || stderr.trim().split(/\r?\n/).filter(Boolean).pop() || '').trim();
      throw new CaptionException(fedSamples
        ? `Captions stopped: ${detail || 'the audio could not be decoded'}`
        : `This video's audio could not be read${detail ? `: ${detail}` : ''}.`);
    }

    segmenter.flush();
    await drain();
    if (session.cancelled) return;
    const end = Number.isFinite(stop) ? stop : segmenter.processedUntil;
    if (end > coveredFrom) {
      cache.coverage.add(coveredFrom, end);
      cache.dirty = true;
    }
  }

  async #captionSegment(session, tools, cache, segStart, samples) {
    if (session.cancelled || samples.length < CAPTION_RATE / 10) return;
    const seconds = samples.length / CAPTION_RATE;
    const id = `${process.pid}-${++this.segmentCounter}`;
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const wavPath = path.join(this.tmpDir, `seg-${id}.wav`);
    const outBase = path.join(this.tmpDir, `seg-${id}`);
    try {
      await fsp.writeFile(wavPath, float32ToWav(samples, CAPTION_RATE));
      const args = [
        '-m', tools.modelPath,
        '-f', wavPath,
        '-l', session.language || 'auto',
        ...(session.task === 'translate' ? ['-tr'] : []),
        '-oj', '-of', outBase,
        '-np',
        '-t', String(captionThreads()),
        '-ng'
      ];
      const result = await this.#runWhisper(session, tools.whisper, args, tools.whisperDir);
      if (session.cancelled) return;
      if (result.code !== 0) {
        const detail = result.stderr.trim().split(/\r?\n/).filter(Boolean).pop() || '';
        throw new CaptionException(`Captions stopped: ${detail || 'the speech model could not run'}`);
      }
      let json;
      try { json = JSON.parse(await fsp.readFile(`${outBase}.json`, 'utf8')); } catch { return; }
      const cues = cuesFromWhisper(json, segStart, seconds);
      const batch = [];
      for (const cue of cues) {
        if (!(cue.end > cue.start) || !cue.text) continue;
        cache.cues.push(cue);
        cache.dirty = true;
        batch.push({ start: cue.start, end: cue.end, text: cue.text });
      }
      if (batch.length) this.#emit(session, 'captions-cues', { session: session.id, cues: batch });
    } finally {
      await fsp.rm(wavPath, { force: true }).catch(() => {});
      await fsp.rm(`${outBase}.json`, { force: true }).catch(() => {});
    }
  }

  #runWhisper(session, exe, args, cwd) {
    return new Promise((resolve) => {
      let stderr = '';
      let child;
      try {
        child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        resolve({ code: -1, stderr: String(error?.message || error) });
        return;
      }
      session.whisperChild = child;
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (data) => { if (stderr.length < 4096) stderr += data; });
      child.on('error', (error) => resolve({ code: -1, stderr: String(error?.message || error) }));
      child.on('close', (code) => {
        if (session.whisperChild === child) session.whisperChild = null;
        resolve({ code: code ?? -1, stderr });
      });
    });
  }
}

module.exports = { CaptionEngine, MODELS, sleep };
