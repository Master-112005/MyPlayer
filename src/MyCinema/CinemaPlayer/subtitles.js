// Subtitle overlay support for the desktop MyCinema player.
//
// The desktop player uses mpv for embedded and sidecar subtitles, which it
// draws into the video itself. Live captions are generated on the desktop's
// main process and arrive as timed cues, so they are drawn here in an HTML
// overlay layer. SubtitleTrack is a port of the phone's www/js/media/subtitles.js
// so both apps share the same cue bookkeeping (sorting, dedupe, seeking).

// Non-capturing hour group: the only captures we want are the two full
// timestamps that TIMING wraps around this fragment.
const TIME = String.raw`(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}`;
const TIMING = new RegExp(`^\\s*(${TIME})\\s*-->\\s*(${TIME})`, 'm');

export const SUBTITLE_POSITIONS = [
  { value: 'bottom', label: 'Bottom' },
  { value: 'top', label: 'Top' }
];
export const SUBTITLE_SIZES = [
  { value: '0.75', label: 'Small' },
  { value: '1', label: 'Medium' },
  { value: '1.25', label: 'Large' },
  { value: '1.5', label: 'Extra large' }
];

function toSeconds(stamp) {
  const clean = stamp.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function stripMarkup(text) {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Parse SRT or WebVTT text into [{ start, end, text }].
 * Returns an empty array for anything unparseable rather than throwing.
 */
export function parseSubtitles(input) {
  if (!input || typeof input !== 'string') return [];
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!TIMING.test(text)) return [];

  const blocks = text.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((line) => TIMING.test(line));
    if (timingIndex === -1) continue;

    const match = lines[timingIndex].match(TIMING);
    const start = toSeconds(match[1]);
    const end = toSeconds(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const body = lines
      .slice(timingIndex + 1)
      .join('\n')
      .trim();
    const cleaned = stripMarkup(body);
    if (!cleaned) continue;

    cues.push({ start, end, text: cleaned });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export class SubtitleTrack {
  constructor(layer) {
    this.layer = layer;
    this.cues = [];
    this.name = '';
    this.source = ''; // 'live' for generated captions
    this.cursor = 0;
    this.activeKey = '';
    this.seen = new Set();
  }

  get loaded() {
    return this.cues.length > 0;
  }

  load(name, cues) {
    this.name = name || 'Subtitles';
    this.source = 'file';
    this.seen = new Set();
    this.cues = Array.isArray(cues) ? cues : [];
    this.cursor = 0;
    this.activeKey = '';
    this.clear();
    return this.loaded;
  }

  /** Start an empty, growing track for generated captions. */
  beginLive(name) {
    this.cues = [];
    this.name = name || 'Live captions';
    this.source = 'live';
    this.seen = new Set();
    this.cursor = 0;
    this.activeKey = '';
    this.clear();
  }

  /**
   * Add cues to the track, keeping it sorted and ignoring ones already present.
   * Live captions arrive in batches, and a restart replays cues the track has.
   */
  merge(incoming) {
    if (!Array.isArray(incoming) || !incoming.length) return;
    let added = false;
    for (const cue of incoming) {
      if (!cue || typeof cue.text !== 'string' || !(cue.end > cue.start)) continue;
      const key = `${Math.round(cue.start * 100)}:${cue.text}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.cues.push({ start: cue.start, end: cue.end, text: cue.text });
      added = true;
    }
    if (!added) return;
    this.cues.sort((a, b) => a.start - b.start);
    this.cursor = 0;
    this.activeKey = '';
  }

  unload() {
    this.cues = [];
    this.name = '';
    this.source = '';
    this.seen = new Set();
    this.cursor = 0;
    this.activeKey = '';
    this.clear();
  }

  clear() {
    if (this.layer) this.layer.replaceChildren();
  }

  /** Called on every progress tick. Cheap: no layout while unchanged. */
  update(time) {
    if (!this.layer || !this.cues.length) return;

    // Keep the cursor near the playhead, then walk forward/back a little so
    // seeking in both directions stays correct.
    if (time < (this.cues[this.cursor]?.start ?? 0) - 4) this.cursor = 0;
    while (this.cursor < this.cues.length && this.cues[this.cursor].end < time) this.cursor += 1;
    while (this.cursor > 0 && this.cues[this.cursor - 1].end >= time) this.cursor -= 1;

    const active = [];
    for (let index = this.cursor; index < this.cues.length; index += 1) {
      const cue = this.cues[index];
      if (cue.start > time) break;
      if (time >= cue.start && time <= cue.end) active.push(cue);
    }

    const key = active.map((cue) => `${cue.start}:${cue.text}`).join('|');
    if (key === this.activeKey) return;
    this.activeKey = key;

    if (!active.length) {
      this.layer.replaceChildren();
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const cue of active) {
      const line = document.createElement('div');
      line.className = 'subtitle-line';
      line.textContent = cue.text;
      fragment.append(line);
    }
    this.layer.replaceChildren(fragment);
  }
}
