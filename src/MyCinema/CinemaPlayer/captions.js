// Live captions for the desktop MyCinema player.
//
// Ported from the phone's www/js/media/captions.js. The heavy lifting happens
// in the Electron main process (src/utilities/captions.cjs): it decodes the
// video's audio a little ahead of the playhead, runs an on-device Whisper
// model, and streams timed cues back over the preload bridge (window.player).
// This module owns the renderer side: it starts and restarts the caption
// session as the viewer plays or seeks, feeds cues into the SubtitleTrack
// overlay, and keeps a small state object the settings panels show.

export const CAPTION_MODES = [
  { value: 'off', label: 'Off' },
  { value: 'en', label: 'English', language: 'en', task: 'transcribe' },
  { value: 'ja', label: 'Japanese → English', language: 'ja', task: 'translate' },
  { value: 'ko', label: 'Korean → English', language: 'ko', task: 'translate' },
  { value: 'auto', label: 'Auto-detect → English', language: '', task: 'translate' }
];

export const DEFAULT_CAPTION_SETTINGS = { mode: 'off', model: 'whisper-base' };

/** Merge the saved caption fields over the defaults. */
export function captionSettingsFrom(settings) {
  return { ...DEFAULT_CAPTION_SETTINGS, ...(settings?.captionSettings || {}) };
}

/** Clamp anything read from localStorage to a known mode and model id. */
export function normalizeCaptionSettings(saved) {
  const merged = captionSettingsFrom({ captionSettings: saved && typeof saved === 'object' ? saved : {} });
  const mode = CAPTION_MODES.find((entry) => entry.value === merged.mode)?.value || 'off';
  const model = typeof merged.model === 'string' && merged.model ? merged.model : DEFAULT_CAPTION_SETTINGS.model;
  return { mode, model };
}

const PLAYHEAD_INTERVAL = 1000; // ms between playhead reports to the main process
const SEEK_DEBOUNCE = 400; // ms of calm before a seek restarts captioning

function modeConfig(value) {
  return CAPTION_MODES.find((mode) => mode.value === value) || CAPTION_MODES[0];
}

export class LiveCaptions {
  /**
   * @param {object} options
   * @param {import('./subtitles.js').SubtitleTrack} options.subtitles
   * @param {() => {mode: string, model: string}} options.getConfig
   * @param {() => void} options.onChange   called whenever `state` or `status` changes
   * @param {object} [options.api]          preload bridge (defaults to window.player)
   */
  constructor({ subtitles, getConfig, onChange, api }) {
    this.subtitles = subtitles;
    this.getConfig = getConfig;
    this.onChange = onChange || (() => {});
    this.api = api || (typeof window !== 'undefined' ? window.player : null);

    this.status = null; // main-process status: { available, reason, models[] }
    this.state = { phase: 'off', message: '', position: 0 };
    this.download = null; // { model, received, total } while downloading

    this.item = null;
    this.audioTrack = null;
    this.session = null;
    this.pending = false; // startCaptions called, session id not yet known
    this.buffered = [];
    this.runFrom = 0;
    this.reached = 0;
    this.lastTick = 0;
    this.seekTimer = 0;
    this.listening = false;
    this.unlisteners = [];
  }

  get supported() {
    return Boolean(this.api?.startCaptions);
  }

  get active() {
    return this.state.phase !== 'off';
  }

  // ------------------------------------------------------------ status

  async refresh() {
    if (!this.supported) {
      this.status = { available: false, reason: 'Live captions are unavailable in this window.', models: [] };
      this.onChange();
      return this.status;
    }
    try {
      this.status = await this.api.captionStatus();
    } catch {
      this.status = { available: false, reason: 'Live captions are unavailable right now.', models: [] };
    }
    this.onChange();
    return this.status;
  }

  modelInfo(id) {
    return this.status?.models?.find((model) => model.id === id) || null;
  }

  // ---------------------------------------------------------- download

  async downloadModel(id) {
    if (!this.supported || this.download) return false;
    this.#listen();
    this.download = { model: id, received: 0, total: 0 };
    this.onChange();
    try {
      this.status = await this.api.downloadCaptionModel({ model: id });
      return true;
    } catch (error) {
      const message = error?.message || 'The download failed';
      // Cancelling is the viewer's choice, not a failure to report.
      this.#set(/cancel/i.test(message)
        ? { phase: 'needs-model', message: '' }
        : { phase: 'error', message });
      return false;
    } finally {
      this.download = null;
      this.onChange();
    }
  }

  async cancelDownload() {
    try {
      await this.api?.cancelCaptionDownload?.();
    } catch {
      /* ignore */
    }
  }

  async deleteModel(id) {
    try {
      this.status = await this.api.deleteCaptionModel({ model: id });
    } catch {
      /* ignore */
    }
    this.onChange();
  }

  // ----------------------------------------------------------- session

  /**
   * Begin captioning `item` from `position` seconds. Resolves to true when a
   * session was started; false when captions are off, unavailable, or the
   * model still needs downloading (the settings panel explains which).
   */
  async start(item, position = 0, { audioTrack = null, fresh = true, duration = 0 } = {}) {
    this.#cancelTimers();
    this.item = item;
    this.audioTrack = audioTrack;

    const { mode, model } = this.getConfig();
    const config = modeConfig(mode);
    if (config.value === 'off' || !item) {
      await this.stop();
      return false;
    }
    if (!this.supported) {
      this.#set({ phase: 'off', message: '' });
      return false;
    }
    if (!this.status) await this.refresh();
    if (!this.status?.available) {
      this.#set({ phase: 'error', message: this.status?.reason || 'Live captions are unavailable' });
      return false;
    }
    if (!this.modelInfo(model)?.installed) {
      this.#set({ phase: 'needs-model', message: '' });
      return false;
    }

    this.#listen();
    if (fresh) this.subtitles.beginLive('Live captions');
    this.pending = true;
    this.buffered = [];
    this.runFrom = position;
    this.reached = position;
    this.#set({ phase: 'loading', message: '', position });

    try {
      const result = await this.api.startCaptions({
        id: item.id ?? item.path ?? '',
        path: item.localPath || item.path || '',
        model,
        language: config.language,
        task: config.task,
        from: position,
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
        audioTrack,
        sendCached: fresh
      });
      this.session = result.session;
      this.pending = false;
      for (const event of this.buffered) this.#dispatch(event.name, event.data);
      this.buffered = [];
      return true;
    } catch (error) {
      this.pending = false;
      this.#set({ phase: 'error', message: error?.message || 'Captions could not start' });
      return false;
    }
  }

  async stop({ release = false } = {}) {
    this.#cancelTimers();
    this.session = null;
    this.pending = false;
    this.buffered = [];
    if (this.subtitles.source === 'live') this.subtitles.unload();
    this.#set({ phase: 'off', message: '', position: 0 });
    try {
      await this.api?.stopCaptions?.({ release });
    } catch {
      /* ignore */
    }
  }

  /** Call on every progress tick; reports the playhead about once a second. */
  tick(time) {
    if (!this.active || !this.supported) return;
    const now = performance.now();
    if (now - this.lastTick < PLAYHEAD_INTERVAL) return;
    this.lastTick = now;
    void this.api.updateCaptionPlayhead({ position: time }).catch(() => {});
  }

  /** Call when the viewer seeks. Restarts only if the target is not already covered. */
  seeked(time) {
    if (!this.item || !this.supported) return;
    const { mode } = this.getConfig();
    if (mode === 'off') return;
    clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => {
      const covered = time >= this.runFrom - 0.25 && time <= this.reached + 0.25;
      if (covered && this.state.phase !== 'error') {
        this.tick(time);
        return;
      }
      void this.start(this.item, time, { audioTrack: this.audioTrack, fresh: false });
    }, SEEK_DEBOUNCE);
  }

  // ------------------------------------------------------------ events

  #cancelTimers() {
    clearTimeout(this.seekTimer);
  }

  #listen() {
    if (this.listening || !this.api) return;
    this.listening = true;
    const forward = (name) => (data) => {
      if (this.pending) this.buffered.push({ name, data });
      else this.#dispatch(name, data);
    };
    this.api.onCaptionCues?.(forward('captionCues'));
    this.api.onCaptionState?.(forward('captionState'));
    this.api.onCaptionModelProgress?.((data) => {
      if (!this.download || data?.model !== this.download.model) return;
      this.download = { model: data.model, received: data.received || 0, total: data.total || 0 };
      this.onChange();
    });
  }

  #dispatch(name, data) {
    if (!data || data.session !== this.session) return;
    if (name === 'captionCues') {
      const cues = Array.isArray(data.cues) ? data.cues : [];
      this.subtitles.merge(cues);
      for (const cue of cues) {
        if (cue.start <= this.reached + 30) this.reached = Math.max(this.reached, cue.end);
      }
      this.onChange();
      return;
    }
    if (name === 'captionState') {
      if (Number.isFinite(data.position)) this.reached = Math.max(this.reached, data.position);
      const phase = data.state === 'error' ? 'error' : data.state;
      this.#set({ phase, message: data.message || '', position: data.position ?? this.state.position });
    }
  }

  #set(next) {
    this.state = { ...this.state, ...next };
    this.onChange();
  }
}

/** Human-readable one-liner for the settings panels. */
export function describeCaptionState(captions, config) {
  if (config.mode === 'off') return 'Off';
  if (!captions.supported) return 'Unavailable';
  const { phase, message } = captions.state;
  switch (phase) {
    case 'off':
      return 'Starts when a video plays';
    case 'needs-model':
      return 'Download a model to start';
    case 'loading':
      return 'Loading the speech model…';
    case 'running':
      return captions.subtitles.cues.length ? `Captioning · ${captions.subtitles.cues.length} lines` : 'Listening…';
    case 'ahead':
      return 'Captions are ahead of playback';
    case 'done':
      return `Complete · ${captions.subtitles.cues.length} lines`;
    case 'error':
      return message || 'Captions stopped';
    default:
      return 'Starting…';
  }
}
