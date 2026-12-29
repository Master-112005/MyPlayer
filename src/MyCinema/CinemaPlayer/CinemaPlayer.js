import { defineMpvVideoElement } from '../../../node_modules/electron-mpv-video/dist/renderer/index.js';
import {
  CAPTION_MODES,
  DEFAULT_CAPTION_SETTINGS,
  LiveCaptions,
  describeCaptionState,
  normalizeCaptionSettings
} from './captions.js';
import { SubtitleTrack } from './subtitles.js';

defineMpvVideoElement();

const $ = id => document.getElementById(id);
const video = $('video');
const params = new URLSearchParams(location.search);
const controls = [...document.querySelectorAll('.auto-hide')];
let revealed = false;
let hideTimer;
let leaveTimer;
let keyboardStatusTimer;
let progressTimer;
let volumeFrame = 0;
let closing = false;
let moving = false;
let scrubbing = false;
let scrubValue = 0;
let playbackDuration = 0;
let playbackState = { currentTime: 0, duration: 0, paused: true };
let playbackStateReady = false;
let openGeneration = 0;
let lastUiCurrent = '';
let lastUiRemaining = '';
let lastUiSlider = '';
let lastUiDisabled = null;
let lastSavedResumePosition = -1;
let lastAspect = 0;
let errorTimer;
let keyboardSeekPending = 0;
let keyboardSeekTimer;
let toggleChain = Promise.resolve();
let ended = false;
let volumeSaveTimer;
let recoveryPending = params.get('recovered') === '1';
const volumeKey = 'mycinema-volume';
let fullscreen = false;
let fullscreenChanging = false;
let shrunk = false;
let shrinkChanging = false;
let controlsRevealTimer;
let playingState = null;
let volumeLevel = Number($('volume').value) || 75;
let volumeLimit = 100;
let volumeBoostEnabled = false;
let volumeSettingsReady;
let previousVolumeLevel = volumeLevel;
let muted = false;
let tapToToggleEnabled = false;
let currentFilePath = null;
let pendingResume = null;
let resumeTimer;
let lastResumeSave = 0;
const subtitleSettingsKey = 'mycinema-subtitle-settings';
let subtitleSettings = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(subtitleSettingsKey) || '{}');
    return {
      position: saved.position === 'top' ? 'top' : 'bottom',
      size: ['0.75', '1', '1.25', '1.5'].includes(String(saved.size)) ? String(saved.size) : '1'
    };
  } catch { return { position: 'bottom', size: '1' }; }
})();
const captionSettingsKey = 'mycinema-caption-settings';
const FALLBACK_CAPTION_MODELS = [
  { id: 'whisper-base', label: 'Fast', approxMb: 150, installed: false },
  { id: 'whisper-small', label: 'Accurate', approxMb: 370, installed: false }
];
function loadCaptionSettings() {
  try { return normalizeCaptionSettings(JSON.parse(localStorage.getItem(captionSettingsKey) || '{}')); }
  catch { return { ...DEFAULT_CAPTION_SETTINGS }; }
}
let captionSettings = loadCaptionSettings();
let captionAudioTrack = null;
const subtitleTrack = new SubtitleTrack($('subtitleLayer'));
const liveCaptions = new LiveCaptions({
  subtitles: subtitleTrack,
  getConfig: () => captionSettings,
  onChange: () => {
    renderCaptionStatus();
    syncCaptionOptionControls();
  }
});

// A failed promise or stray exception in the player must never take the window
// down or leave it half-working; log it quietly and keep playing.
window.addEventListener('unhandledrejection', event => {
  event.preventDefault();
  console.warn('MyCinema player:', event.reason);
});
window.addEventListener('error', event => {
  console.warn('MyCinema player:', event.error || event.message);
});

// The window is shown by the main process only after the first paint, so the
// opening fade starts on that signal instead of at page load (where it would
// already be over by the time the window appears).
function revealPlayer() {
  if (revealed) return;
  revealed = true;
  const player = $('player');
  requestAnimationFrame(() => requestAnimationFrame(() => player.classList.add('is-revealed')));
}
window.player.onVideoWindowShown?.(revealPlayer);
// Safety net if the show signal is ever missed: never leave the player hidden.
setTimeout(revealPlayer, 600);

function fadePlayerOut() {
  const player = $('player');
  player.classList.add('is-closing');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  return new Promise(resolve => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      player.removeEventListener('transitionend', onEnd);
      clearTimeout(timer);
      resolve();
    };
    const onEnd = event => {
      if (event.target === player && event.propertyName === 'opacity') done();
    };
    player.addEventListener('transitionend', onEnd);
    const timer = setTimeout(done, 340);
  });
}

async function closePlayer() {
  if (closing) return;
  closing = true;
  // Never let a slow progress read stall the exit animation.
  const saved = Promise.race([
    saveCurrentPosition(),
    new Promise(resolve => setTimeout(resolve, 500))
  ]);
  const captionsStopped = Promise.race([
    liveCaptions.stop({ release: true }),
    new Promise(resolve => setTimeout(resolve, 500))
  ]);
  await Promise.all([saved, captionsStopped, fadePlayerOut()]);
  window.player.close();
}

async function applySubtitleSettings() {
  updateSubtitleSettingOptions();
  applySubtitleOverlaySettings();
  try {
    await Promise.all([
      video.setSubtitlePosition(subtitleSettings.position === 'top' ? 0 : 100),
      video.setSubtitleScale(Number(subtitleSettings.size))
    ]);
  } catch (error) { reportError(`Could not apply subtitle settings: ${error.message || error}`); }
}
function applySubtitleOverlaySettings() {
  const layer = $('subtitleLayer');
  if (!layer) return;
  layer.classList.toggle('is-top', subtitleSettings.position === 'top');
  layer.style.setProperty('--sub-size', String(subtitleSettings.size || '1'));
}

function updateSubtitleSettingOptions() {
  const selections = [
    { button: 'subtitlePositionButton', menu: 'subtitlePositionOptions', value: subtitleSettings.position },
    { button: 'subtitleSizeButton', menu: 'subtitleSizeOptions', value: subtitleSettings.size }
  ];
  for (const { button, menu, value } of selections) {
    const control = $(button);
    const options = $(menu);
    const selected = [...options.querySelectorAll('[role="option"]')].find(option => option.dataset.value === value);
    control.querySelector('span').textContent = selected?.textContent || '';
    for (const option of options.querySelectorAll('[role="option"]')) {
      const active = option === selected;
      option.classList.toggle('selected', active);
      option.setAttribute('aria-selected', String(active));
    }
  }
}

function closeSubtitleSettingMenus(except = '') {
  const menus = {
    subtitlePositionOptions: 'subtitlePositionButton',
    subtitleSizeOptions: 'subtitleSizeButton',
    captionModeOptions: 'captionModeButton',
    captionModelOptions: 'captionModelButton'
  };
  for (const [id, buttonId] of Object.entries(menus)) {
    if (id === except) continue;
    $(id)?.classList.add('hidden');
    $(id)?.classList.remove('open-up');
    $(buttonId)?.setAttribute('aria-expanded', 'false');
  }
}

// ---------- live captions ----------

function formatMegabytes(bytes) {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}
function patchCaptions(patch) {
  captionSettings = normalizeCaptionSettings({ ...captionSettings, ...patch });
  try { localStorage.setItem(captionSettingsKey, JSON.stringify(captionSettings)); } catch {}
}
function captionModels() {
  const models = liveCaptions.status?.models;
  return Array.isArray(models) && models.length ? models : FALLBACK_CAPTION_MODELS;
}
function selectedCaptionModel() {
  const models = captionModels();
  return liveCaptions.modelInfo(captionSettings.model)
    || models.find(model => model.id === captionSettings.model)
    || models[0]
    || null;
}
/** (Re)start captioning at the playhead; a no-op while captions are off. */
function startLiveCaptions({ fresh = true } = {}) {
  if (!currentFilePath || captionSettings.mode === 'off') return Promise.resolve(false);
  const position = playbackStateReady ? playbackState.currentTime : 0;
  const duration = playbackState.duration > 0 ? playbackState.duration : 0;
  return liveCaptions.start({ id: currentFilePath, path: currentFilePath }, position, {
    audioTrack: captionAudioTrack,
    fresh,
    duration
  });
}
function noteCaptionSeek(position) {
  if (!liveCaptions.active) return;
  if (Number.isFinite(position)) liveCaptions.seeked(Math.max(0, position));
}
/** A chosen subtitle track replaces generated captions rather than mixing with them. */
async function disableCaptionsForSubtitle() {
  if (!liveCaptions.active) return;
  patchCaptions({ mode: 'off' });
  await liveCaptions.stop();
  renderCaptionOptions();
}
function renderCaptionStatus() {
  const state = $('captionState');
  if (!state) return;
  state.textContent = describeCaptionState(liveCaptions, captionSettings);
  const status = liveCaptions.status;
  const model = selectedCaptionModel();
  const download = liveCaptions.download;
  // Keep the model Download row visible whenever the selected model is
  // missing (or the engine itself needs installing), so it can be
  // pre-downloaded even while captions are Off.
  const needsModel = liveCaptions.supported && model
    && (!model.installed || Boolean(status && !status.available));

  let hint = '';
  if (!liveCaptions.supported) hint = 'Live captions need the desktop player.';
  else if (status && !status.available) hint = status.reason || '';
  else if (captionSettings.mode === 'ja' || captionSettings.mode === 'ko') {
    hint = 'Tip: the Accurate model is much better at Japanese and Korean.';
  }
  $('captionHint').textContent = hint;
  $('captionHint').hidden = !hint;

  $('captionDownloadRow').hidden = !(needsModel || download);
  if (download) {
    const percent = download.total > 0 ? Math.min(100, (download.received / download.total) * 100) : 0;
    $('captionDownloadText').textContent = download.total
      ? `Downloading ${formatMegabytes(download.received)} of ${formatMegabytes(download.total)}`
      : 'Downloading…';
    $('captionProgress').style.width = `${percent}%`;
    $('captionDownload').textContent = 'Cancel';
  } else if (needsModel) {
    $('captionDownloadText').textContent = `One-time download of about ${model.approxMb} MB. Captions then work offline.`;
    $('captionProgress').style.width = '0%';
    $('captionDownload').textContent = 'Download';
  }
  $('captionProgressTrack').hidden = !download;
}
function syncCaptionOptionControls() {
  const modeButton = $('captionModeButton');
  const modeOptions = $('captionModeOptions');
  if (!modeButton || !modeOptions) return;
  const modeDef = CAPTION_MODES.find(entry => entry.value === captionSettings.mode) || CAPTION_MODES[0];
  modeButton.querySelector('span').textContent = modeDef.label;
  for (const option of modeOptions.querySelectorAll('[role="option"]')) {
    const active = option.dataset.value === captionSettings.mode;
    option.classList.toggle('selected', active);
    option.setAttribute('aria-selected', String(active));
  }

  const models = captionModels();
  const selected = models.find(model => model.id === captionSettings.model) || models[0];
  const modelButton = $('captionModelButton');
  const modelOptions = $('captionModelOptions');
  if (!selected || !modelButton || !modelOptions) return;
  modelButton.querySelector('span').textContent = `${selected.label}${selected.installed ? ' · Installed' : ''}`;
  const signature = models.map(model => `${model.id}:${model.label}:${model.installed ? 1 : 0}`).join('|');
  if (modelOptions.dataset.signature !== signature) {
    modelOptions.dataset.signature = signature;
    modelOptions.replaceChildren(...models.map(model => {
      const option = document.createElement('button');
      option.type = 'button';
      option.role = 'option';
      option.dataset.value = model.id;
      option.textContent = `${model.label}${model.installed ? ' · Installed' : ` · ~${model.approxMb} MB`}`;
      option.title = model.note || '';
      return option;
    }));
  }
  for (const option of modelOptions.querySelectorAll('[role="option"]')) {
    const active = option.dataset.value === captionSettings.model;
    option.classList.toggle('selected', active);
    option.setAttribute('aria-selected', String(active));
  }
}
function renderCaptionOptions() {
  const modeOptions = $('captionModeOptions');
  if (modeOptions && !modeOptions.children.length) {
    modeOptions.replaceChildren(...CAPTION_MODES.map(({ value, label }) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.role = 'option';
      option.dataset.value = value;
      option.textContent = label;
      return option;
    }));
  }
  syncCaptionOptionControls();
  renderCaptionStatus();
}

function timeText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60);
  if (hours) return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
function showControls() {
  clearTimeout(leaveTimer);
  clearTimeout(keyboardStatusTimer);
  $('keyboardStatus').classList.remove('visible');
  document.documentElement.classList.remove('controls-hidden');
  controls.forEach(control => control.classList.remove('faded'));
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hideControls, 5000);
}
function closePlayerSettings() {
  $('playerSettings').classList.add('hidden');
  $('videoSettingsButton').setAttribute('aria-expanded', 'false');
  closeSubtitleSettingMenus();
}
function hideControls() {
  // Keep the sheet open (and the toolbar visible) while the user is reading
  // settings; closing it restarts the auto-hide timer.
  if (!$('playerSettings').classList.contains('hidden')) return;
  document.documentElement.classList.add('controls-hidden');
  controls.forEach(control => control.classList.add('faded'));
  $('trackMenu').classList.add('hidden');
  closePlayerSettings();
}
function showKeyboardStatus(message) {
  const status = $('keyboardStatus');
  status.textContent = message;
  status.classList.add('visible');
  clearTimeout(keyboardStatusTimer);
  keyboardStatusTimer = setTimeout(() => status.classList.remove('visible'), 1200);
}
function reportError(message) {
  // Errors that arrive while the player is closing (a destroyed session, a
  // window that is already gone) are expected shutdown noise, not user-facing.
  if (closing || /destroyed|disposed|not attached|Unknown player session/i.test(String(message))) return;
  const banner = $('error');
  if (banner.textContent !== message || banner.classList.contains('hidden')) banner.textContent = message;
  banner.classList.remove('hidden');
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => banner.classList.add('hidden'), 8000);
}
function applyVolume() {
  if (volumeFrame) return;
  volumeFrame = requestAnimationFrame(() => {
    volumeFrame = 0;
    video.setVolume(volumeLevel).catch(error => reportError(`Volume change failed: ${error.message || error}`));
  });
}
function setTimeLabels(current, duration) {
  const currentText = timeText(current);
  const remainingText = `-${timeText(Math.max(0, duration - current))}`;
  if (currentText !== lastUiCurrent) {
    lastUiCurrent = currentText;
    $('currentTime').textContent = currentText;
  }
  if (remainingText !== lastUiRemaining) {
    lastUiRemaining = remainingText;
    $('remainingTime').textContent = remainingText;
  }
}
// Progress is driven by mpv's throttled state events. This keeps the UI in
// sync without polling the native player over IPC, which could otherwise
// block the main process on very long files or seeks.
function updateProgress(info = null) {
  if (closing) return;
  if (info) {
    playbackState = {
      currentTime: Number(info.currentTime ?? info.time) || 0,
      duration: Number(info.duration) || 0,
      paused: Boolean(info.paused)
    };
    playbackStateReady = true;
  }
  if (!playbackStateReady) return;
  const { duration, paused } = playbackState;
  const current = playbackState.currentTime;
  playbackDuration = duration;
  setPlaying(!paused);
  if (scrubbing) {
    const scrubTime = duration ? scrubValue / 1000 * duration : 0;
    setTimeLabels(scrubTime, duration);
    subtitleTrack.update(scrubTime);
    return;
  }
  liveCaptions.tick(current);
  subtitleTrack.update(current);
  setTimeLabels(current, duration);
  const slider = duration ? String(Math.round(current / duration * 1000)) : '0';
  if (slider !== lastUiSlider) {
    lastUiSlider = slider;
    $('timeline').value = slider;
  }
  const disabled = !duration;
  if (disabled !== lastUiDisabled) {
    lastUiDisabled = disabled;
    $('timeline').disabled = disabled;
  }
  if (currentFilePath && !pendingResume && current >= 10 && duration > 0) {
    const now = Date.now();
    if (now - lastResumeSave >= 3500 && Math.abs(current - lastSavedResumePosition) >= 0.25) {
      lastResumeSave = now;
      lastSavedResumePosition = current;
      void window.player.saveVideoResume(currentFilePath, current, duration).catch(() => {});
    }
  }
}
function resetProgressUi() {
  playbackState = { currentTime: 0, duration: 0, paused: true };
  playbackStateReady = true;
  playbackDuration = 0;
  lastUiCurrent = '';
  lastUiRemaining = '';
  lastUiSlider = '';
  lastUiDisabled = null;
  updateProgress();
}
async function openVideo(filePath, title) {
  const generation = ++openGeneration;
  await volumeSettingsReady;
  if (closing || generation !== openGeneration) return;
  if (currentFilePath) await saveCurrentPosition();
  if (closing || generation !== openGeneration) return;
  // A new video starts its own caption session once it is open, and audio
  // track ids only make sense for the file that is currently loaded.
  captionAudioTrack = null;
  await liveCaptions.stop();
  if (closing || generation !== openGeneration) return;
  clearTimeout(resumeTimer);
  pendingResume = null;
  scrubbing = false;
  ended = false;
  $('resumePrompt').classList.add('hidden');
  $('player').classList.add('video-opening');
  currentFilePath = filePath;
  lastResumeSave = 0;
  lastSavedResumePosition = -1;
  $('error').classList.add('hidden');
  const displayTitle = title || filePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'MyCinema';
  document.title = displayTitle;
  $('videoTitle').textContent = displayTitle;
  $('videoTitle').title = displayTitle;
  resetProgressUi();
  lastAspect = 0;
  video.resetVideoDimensions();
  if (progressTimer) clearInterval(progressTimer);
  progressTimer = setInterval(() => updateProgress(), 500);
  try {
    await applySubtitleSettings();
    if (closing || generation !== openGeneration) return;
    await video.open(filePath);
    if (closing || generation !== openGeneration) return;
    showControls();
    const [saved, playback] = await Promise.all([
      window.player.getVideoResume(filePath),
      video.getPlaybackInfo()
    ]);
    if (closing || generation !== openGeneration) return;
    const { duration } = playback;
    updateProgress({
      currentTime: Number(playback.currentTime) || 0,
      duration: Number(duration) || 0,
      paused: Boolean(playback.paused)
    });
    void startLiveCaptions({ fresh: true });
    if (saved?.position >= 10 && saved.position < (duration || saved.duration) - 10) {
      pendingResume = { filePath, position: saved.position };
      if (recoveryPending) {
        // The player window was restarted after a crash: carry on silently from
        // the last saved position rather than asking the viewer again.
        recoveryPending = false;
        await continueFromSavedPosition();
        if (closing || generation !== openGeneration) return;
        $('player').classList.remove('video-opening');
        return;
      }
      const prompt = $('resumePrompt');
      prompt.textContent = `Continue · ${timeText(saved.position)}`;
      prompt.classList.remove('hidden');
      resumeTimer = setTimeout(async () => {
        if (pendingResume?.filePath !== filePath || closing || generation !== openGeneration) return;
        pendingResume = null;
        prompt.classList.add('hidden');
        try { await video.play(); } catch (error) { reportError(`Could not start this video: ${error.message || error}`); }
      }, 5000);
    } else {
      recoveryPending = false;
      await video.play();
    }
    if (closing || generation !== openGeneration) return;
    $('player').classList.remove('video-opening');
  } catch (error) {
    if (generation !== openGeneration) return;
    void liveCaptions.stop();
    $('player').classList.remove('video-opening');
    clearInterval(progressTimer);
    progressTimer = null;
    reportError(`Could not play this video: ${error.message || error}`);
  }
}
async function saveCurrentPosition() {
  if (!currentFilePath || pendingResume) return;
  try {
    const info = await video.getPlaybackInfo();
    if (info.duration > 0) await window.player.saveVideoResume(currentFilePath, info.currentTime, info.duration);
  } catch {}
}
async function continueFromSavedPosition() {
  if (!pendingResume) return;
  const { position } = pendingResume;
  clearTimeout(resumeTimer);
  pendingResume = null;
  $('resumePrompt').classList.add('hidden');
  try {
    // Right after open the duration can still be 0 while the file loads; wait
    // briefly for it so the seek is clamped correctly instead of jumping to 0.
    let info = await video.getPlaybackInfo();
    for (let attempt = 0; attempt < 15 && !(info.duration > 0) && !closing; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      info = await video.getPlaybackInfo();
    }
    const target = info.duration > 0 ? Math.min(position, Math.max(0, info.duration - 1)) : position;
    await video.seek(target);
    noteCaptionSeek(target);
    await video.play();
  } catch (error) { reportError(`Could not resume this video: ${error.message || error}`); }
}
function seekBy(seconds) {
  video.seekRelative(seconds)
    .then(async () => {
      try { noteCaptionSeek((await video.getPlaybackInfo()).currentTime); } catch {}
    })
    .catch(error => reportError(`Seek failed: ${error.message || error}`));
}
async function seekToPercentage(percent) {
  try {
    const { duration } = await video.getPlaybackInfo();
    if (duration > 0) {
      const position = duration * percent / 100;
      playbackState = { ...playbackState, currentTime: position, duration };
      ended = false;
      await video.seek(position);
      noteCaptionSeek(position);
      updateProgress();
      showKeyboardStatus(timeText(position));
    }
  } catch (error) { reportError(`Seek failed: ${error.message || error}`); }
}
function seekForKeyboard(seconds) {
  // Holding an arrow key repeats ~30 times a second. Coalesce the repeats into
  // one seek so the native player is never flooded with queued seek commands.
  keyboardSeekPending += seconds;
  clearTimeout(keyboardSeekTimer);
  keyboardSeekTimer = setTimeout(async () => {
    const amount = keyboardSeekPending;
    keyboardSeekPending = 0;
    if (!amount || closing) return;
    try {
      const { currentTime, duration } = await video.getPlaybackInfo();
      if (duration <= 0) return;
      const position = Math.max(0, Math.min(duration, currentTime + amount));
      ended = false;
      await video.seekRelative(amount);
      noteCaptionSeek(position);
      showKeyboardStatus(timeText(position));
    } catch (error) { reportError(`Seek failed: ${error.message || error}`); }
  }, 70);
}
function setPlaying(playing) {
  if (playingState === playing) return;
  const wasPlaying = playingState === true;
  playingState = playing;
  // Persist the position the moment playback pauses so closing the app right
  // after a pause (or a crash) never loses where the viewer was.
  if (wasPlaying && !playing && !ended && !closing && !$('player').classList.contains('video-opening')) void saveCurrentPosition();
  $('player').classList.toggle('playing', playing);
  $('toggle').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('toggle').title = playing ? 'Pause' : 'Play';
}
function togglePlay() {
  // Serialize toggles so rapid key/click presses cannot interleave their
  // read-then-write round trips and leave the player in the opposite state.
  const run = toggleChain.then(async () => {
    try {
      const { paused, currentTime, duration } = await video.getPlaybackInfo();
      if (paused) {
        // keep-open leaves the player parked on the last frame at the end of a
        // video; pressing play there must start it again.
        if (ended || (duration > 0 && currentTime >= duration - 0.5)) {
          await video.seek(0);
          ended = false;
          noteCaptionSeek(0);
        }
        await video.play();
      } else await video.pause();
      updateProgress();
      return paused;
    } catch (error) { reportError(`Playback control failed: ${error.message || error}`); }
  });
  toggleChain = run.catch(() => {});
  return run;
}
function displayTrackLanguage(language) {
  const code = language?.trim().toLowerCase();
  const names = { eng: 'English', en: 'English', tel: 'Telugu', te: 'Telugu', hin: 'Hindi', hi: 'Hindi', tam: 'Tamil', ta: 'Tamil', kan: 'Kannada', kn: 'Kannada', mal: 'Malayalam', ml: 'Malayalam', ben: 'Bengali', bn: 'Bengali', urd: 'Urdu', ur: 'Urdu', ara: 'Arabic', ar: 'Arabic', fra: 'French', fre: 'French', fr: 'French', deu: 'German', ger: 'German', de: 'German', spa: 'Spanish', es: 'Spanish', ita: 'Italian', it: 'Italian', jpn: 'Japanese', ja: 'Japanese', kor: 'Korean', ko: 'Korean', zho: 'Chinese', chi: 'Chinese', zh: 'Chinese', por: 'Portuguese', pt: 'Portuguese', rus: 'Russian', ru: 'Russian' };
  return names[code] || language?.trim();
}
function trackName(track, type) {
  const title = displayTrackLanguage(track.title?.trim());
  const language = displayTrackLanguage(track.language);
  return title && language && title.toLowerCase() !== language.toLowerCase() ? `${title} · ${language}` : title || language || `${type === 'audio' ? 'Audio' : 'Subtitle'} track ${track.id}`;
}
async function showTrackMenu(type, anchor) {
  const menu = $('trackMenu');
  showControls();
  menu.replaceChildren();
  menu.classList.remove('hidden');
  try {
    const tracks = await video.getTracks(type);
    const heading = document.createElement('div');
    heading.className = 'menu-title';
    heading.textContent = type === 'audio' ? 'Audio' : 'Subtitles';
    menu.append(heading);
    const options = [{ id: 'no', title: type === 'sub' ? 'Subtitles Off' : 'Audio Off', selected: tracks.every(track => !track.selected) }, ...tracks];
    if (tracks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = `No ${type === 'audio' ? 'audio' : 'subtitle'} tracks in this video`;
      menu.append(empty);
    }
    for (const track of options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.role = 'menuitem';
      item.classList.toggle('selected', Boolean(track.selected));
      item.textContent = track.id === 'no' ? track.title : trackName(track, type);
      item.addEventListener('click', async () => {
        try {
          await video.selectTrack(type, String(track.id));
          if (type === 'audio') {
            const numeric = Number(track.id);
            captionAudioTrack = track.id !== 'no' && Number.isInteger(numeric) && numeric > 0 ? numeric : null;
            if (liveCaptions.active) void startLiveCaptions({ fresh: true });
          } else if (track.id !== 'no' && liveCaptions.active) {
            await disableCaptionsForSubtitle();
          }
          menu.classList.add('hidden');
          showControls();
        } catch (error) { reportError(`Could not change ${type === 'audio' ? 'audio' : 'subtitle'} track: ${error.message || error}`); }
      });
      menu.append(item);
    }
    const bounds = anchor.getBoundingClientRect();
    menu.style.left = `${Math.min(bounds.left, innerWidth - menu.offsetWidth - 16)}px`;
  } catch (error) {
    reportError(`Could not read ${type === 'audio' ? 'audio' : 'subtitle'} tracks: ${error.message || error}`);
    menu.classList.add('hidden');
  }
}
async function cycleTrack(type, keyboard = false) {
  try {
    const tracks = await video.getTracks(type);
    if (!tracks.length) {
      if (keyboard) return showKeyboardStatus(type === 'audio' ? 'No audio tracks' : 'No subtitles');
      return showTrackMenu(type, type === 'audio' ? $('audioTrack') : $('subtitleTrack'));
    }
    const options = [{ id: 'no', selected: tracks.every(track => !track.selected) }, ...tracks];
    const current = options.findIndex(track => track.selected);
    const next = options[(current + 1) % options.length];
    await video.selectTrack(type, String(next.id));
    if (type === 'audio') {
      const numeric = Number(next.id);
      captionAudioTrack = next.id !== 'no' && Number.isInteger(numeric) && numeric > 0 ? numeric : null;
      if (liveCaptions.active) void startLiveCaptions({ fresh: true });
    } else if (type === 'sub' && next.id !== 'no' && liveCaptions.active) {
      await disableCaptionsForSubtitle();
    }
    $('trackMenu').classList.add('hidden');
    if (keyboard) showKeyboardStatus(next.id === 'no' ? (type === 'audio' ? 'Audio off' : 'Subtitles off') : (type === 'audio' ? 'Audio: ' : 'Subtitles: ') + trackName(next, type));
  } catch (error) {
    reportError(`Could not change ${type === 'audio' ? 'audio' : 'subtitle'} track: ${error.message || error}`);
  }
}
function persistVolume() {
  clearTimeout(volumeSaveTimer);
  volumeSaveTimer = setTimeout(() => {
    try { localStorage.setItem(volumeKey, String(previousVolumeLevel || volumeLevel || 75)); } catch {}
  }, 400);
}
function setVolume(level) {
  volumeLevel = Math.max(0, Math.min(volumeLimit, Number.isFinite(level) ? level : volumeLevel));
  $('volume').value = String(volumeLevel);
  $('volumeValue').textContent = `${volumeLevel}%`;
  if (volumeLevel > 0) { previousVolumeLevel = volumeLevel; muted = false; persistVolume(); }
  else muted = true;
  const muteButton = $('muteVolume');
  muteButton.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  muteButton.title = muted ? 'Unmute' : 'Mute';
  muteButton.innerHTML = muted
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M12.92 3.32c.8-.72 2.08-.15 2.08.93v15.5a1.25 1.25 0 0 1-2.08.93l-4.5-4a.75.75 0 0 0-.49-.18H4.25C3.01 16.5 2 15.49 2 14.25v-4.5C2 8.5 3 7.5 4.25 7.5h3.68c.18 0 .36-.07.5-.2l4.49-3.98Zm.58 1.49L9.42 8.43c-.4.37-.94.57-1.49.57H4.25a.75.75 0 0 0-.75.75v4.5c0 .41.34.75.75.75h3.68c.55 0 1.08.2 1.5.56l4.07 3.63V4.8Zm2.72 4.4c.3-.28.77-.28 1.06 0L19 10.95l1.72-1.72a.75.75 0 1 1 1.06 1.06L20.06 12l1.72 1.72a.75.75 0 0 1-1.06 1.06L19 13.06l-1.72 1.72a.75.75 0 1 1-1.06-1.06L17.94 12l-1.72-1.72a.75.75 0 0 1 0-1.06Z"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M14.7 3.44c.2.23.3.51.3.81v15.5a1.25 1.25 0 0 1-2.06.96L7.98 16.5H4.25c-1.24 0-2.25-1-2.25-2.25v-4.5C2 8.51 3 7.5 4.25 7.5h3.73l4.96-4.2a1.25 1.25 0 0 1 1.76.14ZM13.5 4.8 8.52 9H4.25a.75.75 0 0 0-.75.75v4.5c0 .41.34.75.75.75h4.27l4.98 4.21V4.8Zm3.6 3.85a.75.75 0 0 1 1.03.25c.58.94.87 2 .87 3.14 0 1.15-.3 2.2-.87 3.14a.75.75 0 1 1-1.28-.78c.43-.7.65-1.48.65-2.36 0-.88-.22-1.66-.65-2.36a.75.75 0 0 1 .25-1.03Z"/></svg>';
  applyVolume();
}
async function setFullscreen(requested) {
  if (fullscreenChanging || requested === fullscreen) return;
  fullscreenChanging = true;
  try {
    await transitionFullscreenShade(true);
    const active = await window.player.setVideoFullscreen(requested);
    if (active && shrunk) updateShrinkUi(false);
    updateFullscreenUi(Boolean(active));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (Boolean(active) !== requested) reportError('Windows did not enter fullscreen mode. Try the fullscreen button again.');
  } catch (error) {
    reportError(`Fullscreen failed: ${error.message || error}`);
  } finally {
    await transitionFullscreenShade(false);
    fullscreenChanging = false;
  }
}
function transitionFullscreenShade(visible) {
  const shade = $('transitionShade');
  const targetOpacity = visible ? 1 : 0;
  const currentOpacity = Number(getComputedStyle(shade).opacity);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(currentOpacity - targetOpacity) < 0.01) {
    shade.classList.toggle('visible', visible);
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let fallback;
    const finish = event => {
      if (event && (event.target !== shade || event.propertyName !== 'opacity')) return;
      clearTimeout(fallback);
      shade.removeEventListener('transitionend', finish);
      shade.removeEventListener('transitioncancel', finish);
      resolve();
    };
    shade.addEventListener('transitionend', finish);
    shade.addEventListener('transitioncancel', finish);
    fallback = setTimeout(finish, 1500);
    shade.classList.toggle('visible', visible);
  });
}
function updateFullscreenUi(active) {
  fullscreen = active;
  document.documentElement.classList.toggle('fullscreen-mode', active);
  $('fullscreen').setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
  $('fullscreen').title = active ? 'Exit fullscreen' : 'Fullscreen';
  $('fullscreen').innerHTML = active
    ? '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M8.5 3.75a.75.75 0 0 0-1.5 0v2.5c0 .41-.34.75-.75.75h-2.5a.75.75 0 0 0 0 1.5h2.5c1.24 0 2.25-1 2.25-2.25v-2.5Zm0 16.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 0-.75-.75h-2.5a.75.75 0 0 1 0-1.5h2.5c1.24 0 2.25 1 2.25 2.25v2.5ZM16.25 3a.75.75 0 0 0-.75.75v2.5c0 1.24 1 2.25 2.25 2.25h2.5a.75.75 0 0 0 0-1.5h-2.5a.75.75 0 0 1-.75-.75v-2.5a.75.75 0 0 0-.75-.75Zm-.75 17.25a.75.75 0 0 0 1.5 0v-2.5c0-.41.34-.75.75-.75h2.5a.75.75 0 0 0 0-1.5h-2.5c-1.24 0-2.25 1-2.25 2.25v2.5Z"/></svg>'
    : '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M4.5 5.75c0-.69.56-1.25 1.25-1.25h2a.75.75 0 0 0 0-1.5h-2A2.75 2.75 0 0 0 3 5.75v2a.75.75 0 0 0 1.5 0v-2Zm0 12.5c0 .69.56 1.25 1.25 1.25h2a.75.75 0 0 1 0 1.5h-2A2.75 2.75 0 0 1 3 18.25v-2a.75.75 0 0 1 1.5 0v2ZM18.25 4.5c.69 0 1.25.56 1.25 1.25v2a.75.75 0 0 0 1.5 0v-2A2.75 2.75 0 0 0 18.25 3h-2a.75.75 0 0 0 0 1.5h2Zm1.25 13.75c0 .69-.56 1.25-1.25 1.25h-2a.75.75 0 0 0 0 1.5h2A2.75 2.75 0 0 0 21 18.25v-2a.75.75 0 0 0-1.5 0v2Z"/></svg>';
}
window.player.onVideoFullscreenChanged(active => {
  updateFullscreenUi(active);
});
const shrinkIcons = {
  shrink: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15"/></svg>',
  restore: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.75 9h4.5m0 0V4.5M3.75 9l5.25-5.25M20.25 9h-4.5m0 0V4.5M20.25 9L15 3.75M3.75 15h4.5m0 0v4.5M3.75 15l5.25 5.25M20.25 15h-4.5m0 0v4.5m0-4.5l5.25 5.25"/></svg>'
};
function updateShrinkUi(active) {
  shrunk = Boolean(active);
  document.documentElement.classList.toggle('shrink-mode', shrunk);
  const button = $('shrinkWindow');
  const label = shrunk ? 'Restore player' : 'Shrink player';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.setAttribute('aria-pressed', String(shrunk));
  button.innerHTML = `${shrunk ? shrinkIcons.restore : shrinkIcons.shrink}<span>${shrunk ? 'Restore' : 'Shrink'}</span>`;
}
async function setShrunk(requested) {
  if (shrinkChanging || requested === shrunk) return;
  shrinkChanging = true;
  const root = document.documentElement;
  try {
    if (requested) {
      // Switch to the compact chrome while the window is fading out so the
      // full-size controls never flash inside the mini window.
      updateShrinkUi(true);
      root.classList.add('is-shrinking');
    } else {
      root.classList.add('is-restoring');
    }
    try {
      const active = Boolean(await window.player.setVideoShrunk(requested));
      if (!requested && !active) {
        // Fade the regular controls back in once the window has expanded.
        root.classList.add('controls-revealing');
        clearTimeout(controlsRevealTimer);
        controlsRevealTimer = setTimeout(() => root.classList.remove('controls-revealing'), 340);
      }
      updateShrinkUi(active);
    } finally {
      root.classList.remove('is-shrinking', 'is-restoring');
    }
  } catch (error) {
    updateShrinkUi(!requested);
    reportError(`Could not resize the player: ${error.message || error}`);
  } finally {
    shrinkChanging = false;
  }
}
// Keep the compact chrome when the renderer reloads (for example after a crash
// recovery) while the window itself is still the mini player.
window.player.getVideoShrunk?.().then(active => {
  if (active) updateShrinkUi(true);
}).catch(() => {});
window.player.onVideoShrunkChanged?.(active => updateShrinkUi(active));
const volumeBoostToggle = $('volumeBoostToggle');
const volumeWarning = $('volumeWarning');
function setVolumeLimit(boostEnabled) {
  volumeBoostEnabled = Boolean(boostEnabled);
  volumeLimit = volumeBoostEnabled ? 200 : 100;
  volumeBoostToggle.checked = volumeBoostEnabled;
  $('volume').max = String(volumeLimit);
  if (volumeLevel > volumeLimit) setVolume(volumeLimit);
}
async function saveVolumeBoost(enabled) {
  try {
    if (!await window.player.setCinemaVolumeBoost(enabled)) throw new Error('save failed');
    setVolumeLimit(enabled);
  } catch {
    volumeBoostToggle.checked = volumeBoostEnabled;
    reportError('Could not save the volume setting. Try again.');
  }
}
volumeBoostToggle.addEventListener('change', () => {
  if (volumeBoostToggle.checked) {
    volumeBoostToggle.checked = false;
    volumeWarning.returnValue = '';
    if (!volumeWarning.open) volumeWarning.showModal();
  } else void saveVolumeBoost(false);
});
volumeWarning.addEventListener('close', () => {
  if (volumeWarning.returnValue === 'enable') void saveVolumeBoost(true);
});
volumeSettingsReady = window.player.getCinemaVolumeBoost()
  .then(setVolumeLimit)
  .catch(() => setVolumeLimit(false))
  .then(() => {
    // Remember the last volume between videos and sessions.
    let saved = NaN;
    try { saved = Number(localStorage.getItem(volumeKey)); } catch {}
    if (Number.isFinite(saved) && saved > 0) setVolume(Math.round(saved));
  });
window.player.onCinemaVolumeBoostChanged(setVolumeLimit);

function handlePlaybackEnded() {
  if (ended || closing) return;
  ended = true;
  setPlaying(false);
  showControls();
  // A finished video must not offer "Continue" next time.
  if (currentFilePath && playbackState.duration > 0) {
    void window.player.saveVideoResume(currentFilePath, playbackState.duration, playbackState.duration).catch(() => {});
  }
}
video.addEventListener('mpv-state', event => {
  if (event.detail.status === 'Ended') handlePlaybackEnded();
  else if (event.detail.status === 'Playing') ended = false;
  setPlaying(event.detail.status === 'Playing');
  if (video.videoWidth && video.videoHeight) {
    const aspect = video.videoWidth / video.videoHeight;
    if (Math.abs(aspect - lastAspect) > 0.005) {
      lastAspect = aspect;
      window.player.setVideoAspect(video.videoWidth, video.videoHeight);
    }
  }
  updateProgress({ currentTime: event.detail.time, duration: event.detail.duration, paused: event.detail.status !== 'Playing' });
});
video.addEventListener('mpv-error', event => reportError(`Video playback error: ${event.detail}`));
window.player.onVideoOpen(item => openVideo(item.filePath, item.title));
$('toggle').addEventListener('click', togglePlay);
$('player').addEventListener('click', event => {
  if (!tapToToggleEnabled || !event.composedPath().includes(video)) return;
  showControls();
  void togglePlay();
}, true);
window.player.getCinemaTapToggle().then(enabled => { tapToToggleEnabled = Boolean(enabled); }).catch(() => { tapToToggleEnabled = false; });
window.player.onCinemaTapToggleChanged(enabled => { tapToToggleEnabled = Boolean(enabled); });
$('back').addEventListener('click', () => seekBy(-10));
$('forward').addEventListener('click', () => seekBy(10));
$('audioTrack').addEventListener('click', event => showTrackMenu('audio', event.currentTarget));
$('subtitleTrack').addEventListener('click', event => showTrackMenu('sub', event.currentTarget));
$('shrinkWindow').addEventListener('click', () => {
  showControls();
  void setShrunk(!shrunk);
});
$('videoSettingsButton').addEventListener('click', () => {
  const panel = $('playerSettings');
  showControls();
  if (!panel.classList.contains('hidden')) {
    closePlayerSettings();
    showControls();
    return;
  }
  panel.classList.remove('hidden');
  $('videoSettingsButton').setAttribute('aria-expanded', 'true');
  panel.querySelector('.player-settings-scroll')?.scrollTo({ top: 0 });
  updateSubtitleSettingOptions();
  renderCaptionOptions();
  if (!liveCaptions.download) void liveCaptions.refresh();
});
$('playerSettingsClose').addEventListener('click', () => {
  closePlayerSettings();
  showControls();
  $('videoSettingsButton').focus();
});
function toggleSubtitleSettingMenu(buttonId, menuId) {
  const button = $(buttonId);
  const menu = $(menuId);
  const opening = menu.classList.contains('hidden');
  closeSubtitleSettingMenus(menuId);
  menu.classList.toggle('hidden', !opening);
  button.setAttribute('aria-expanded', String(opening));
  if (opening) {
    // Options expand in place inside the scrolling panel, so bring the whole
    // list into view instead of letting it sit below the fold.
    requestAnimationFrame(() => menu.scrollIntoView?.({ block: 'nearest' }));
  }
}
function chooseSubtitleSetting(kind, value) {
  subtitleSettings = { ...subtitleSettings, [kind]: value };
  localStorage.setItem(subtitleSettingsKey, JSON.stringify(subtitleSettings));
  closeSubtitleSettingMenus();
  applySubtitleSettings();
}
$('subtitlePositionButton').addEventListener('click', () => toggleSubtitleSettingMenu('subtitlePositionButton', 'subtitlePositionOptions'));
$('subtitleSizeButton').addEventListener('click', () => toggleSubtitleSettingMenu('subtitleSizeButton', 'subtitleSizeOptions'));
$('subtitlePositionOptions').addEventListener('click', event => {
  const option = event.target.closest('[role="option"]');
  if (option) chooseSubtitleSetting('position', option.dataset.value);
});
$('subtitleSizeOptions').addEventListener('click', event => {
  const option = event.target.closest('[role="option"]');
  if (option) chooseSubtitleSetting('size', option.dataset.value);
});
$('captionModeButton').addEventListener('click', () => toggleSubtitleSettingMenu('captionModeButton', 'captionModeOptions'));
$('captionModelButton').addEventListener('click', () => toggleSubtitleSettingMenu('captionModelButton', 'captionModelOptions'));
$('captionModeOptions').addEventListener('click', async event => {
  const option = event.target.closest('[role="option"]');
  if (!option) return;
  patchCaptions({ mode: option.dataset.value });
  closeSubtitleSettingMenus();
  if (captionSettings.mode === 'off') {
    await liveCaptions.stop();
  } else {
    if (!liveCaptions.status) await liveCaptions.refresh();
    const started = await startLiveCaptions({ fresh: true });
    if (started) showKeyboardStatus('Preparing captions…');
  }
  renderCaptionOptions();
});
$('captionModelOptions').addEventListener('click', async event => {
  const option = event.target.closest('[role="option"]');
  if (!option) return;
  patchCaptions({ model: option.dataset.value });
  closeSubtitleSettingMenus();
  if (captionSettings.mode !== 'off') await startLiveCaptions({ fresh: true });
  renderCaptionOptions();
});
$('captionDownload').addEventListener('click', async () => {
  if (liveCaptions.download) {
    void liveCaptions.cancelDownload();
    return;
  }
  const ok = await liveCaptions.downloadModel(captionSettings.model);
  renderCaptionOptions();
  if (ok) {
    showKeyboardStatus('Model ready · starting captions');
    if (captionSettings.mode !== 'off') await startLiveCaptions({ fresh: true });
  } else if (liveCaptions.state.message) {
    showKeyboardStatus(liveCaptions.state.message);
  }
});
// Caption settings are shared with the library settings panel through localStorage.
window.addEventListener('storage', event => {
  if (event.key !== captionSettingsKey) return;
  captionSettings = loadCaptionSettings();
  renderCaptionOptions();
  if (!liveCaptions.download) void liveCaptions.refresh();
  if (captionSettings.mode === 'off') void liveCaptions.stop();
  else if (currentFilePath) void startLiveCaptions({ fresh: true });
});
$('timeline').addEventListener('pointerdown', () => {
  scrubbing = true;
  scrubValue = Number($('timeline').value) || 0;
});
$('timeline').addEventListener('input', () => {
  scrubbing = true;
  scrubValue = Number($('timeline').value) || 0;
  updateProgress();
});
$('timeline').addEventListener('change', async () => {
  const value = Number($('timeline').value);
  scrubbing = false;
  try {
    const { duration } = await video.getPlaybackInfo();
    if (duration) {
      const target = value / 1000 * duration;
      playbackState = { ...playbackState, currentTime: target, duration };
      await video.seek(target);
      noteCaptionSeek(target);
    }
  } catch (error) { reportError(`Seek failed: ${error.message || error}`); }
  updateProgress();
  showControls();
});
function endScrub() {
  if (!scrubbing) return;
  // Let a pending change event commit first; only an aborted click clears here.
  setTimeout(() => {
    if (!scrubbing) return;
    scrubbing = false;
    updateProgress();
  }, 60);
}
$('timeline').addEventListener('pointerup', endScrub);
$('timeline').addEventListener('pointercancel', endScrub);
$('volume').addEventListener('input', () => {
  setVolume(Number($('volume').value));
});
$('muteVolume').addEventListener('click', () => setVolume(muted ? (previousVolumeLevel || 75) : 0));
$('resumePrompt').addEventListener('click', continueFromSavedPosition);
$('fullscreen').addEventListener('click', () => setFullscreen(!fullscreen));
$('player').addEventListener('dblclick', event => {
  if (shrunk || event.target.closest('button,input,label,.track-menu')) return;
  setFullscreen(!fullscreen);
});
$('close').addEventListener('click', () => { void closePlayer(); });
window.addEventListener('beforeunload', () => {
  void saveCurrentPosition();
  void liveCaptions.stop({ release: true });
  closing = true;
  clearInterval(progressTimer);
  clearTimeout(hideTimer);
  clearTimeout(leaveTimer);
});
document.addEventListener('mousemove', () => {
  if (moving) return;
  moving = true;
  requestAnimationFrame(() => { moving = false; });
  showControls();
});
document.addEventListener('mouseleave', () => {
  clearTimeout(hideTimer);
  leaveTimer = setTimeout(hideControls, 250);
});
document.addEventListener('click', event => {
  if (!event.target.closest('#trackMenu, #audioTrack, #subtitleTrack')) $('trackMenu').classList.add('hidden');
  if (!event.target.closest('#playerSettings, #videoSettingsButton')) {
    if (!$('playerSettings').classList.contains('hidden')) {
      closePlayerSettings();
      showControls();
    }
  }
  else if (!event.target.closest('.setting-control')) closeSubtitleSettingMenus();
});
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  const target = event.target instanceof Element ? event.target : null;
  if (event.key === 'Escape' && !$('playerSettings').classList.contains('hidden')) {
    closePlayerSettings();
    showControls();
    $('videoSettingsButton').focus();
    event.preventDefault();
    return;
  }
  if ((target && target.closest('input,textarea,select,[contenteditable="true"],.setting-select,.setting-options')) || event.metaKey || event.shiftKey || event.ctrlKey && event.altKey) return;
  const key = event.key.toLowerCase();
  let handled = true;
  if (event.altKey && event.code === 'ArrowLeft') seekForKeyboard(-60);
  else if (event.altKey && event.code === 'ArrowRight') seekForKeyboard(60);
  else if (event.ctrlKey && event.code === 'ArrowLeft') seekForKeyboard(-30);
  else if (event.ctrlKey && event.code === 'ArrowRight') seekForKeyboard(30);
  else if (event.code === 'Space') void togglePlay().then(playing => { if (playing != null) showKeyboardStatus(playing ? 'Playing' : 'Paused'); });
  else if (event.code === 'ArrowLeft') seekForKeyboard(-10);
  else if (event.code === 'ArrowRight') seekForKeyboard(10);
  else if (event.code === 'ArrowUp') { setVolume(volumeLevel + 5); showKeyboardStatus(`Volume ${volumeLevel}%`); }
  else if (event.code === 'ArrowDown') { setVolume(volumeLevel - 5); showKeyboardStatus(`Volume ${volumeLevel}%`); }
  else if (!event.altKey && !event.ctrlKey && !event.metaKey && /^Digit[0-9]$|^Numpad[0-9]$/.test(event.code)) {
    const number = Number(event.code.at(-1));
    void seekToPercentage(number * 10);
  }
  else if (key === 'm') { const wasMuted = muted; setVolume(wasMuted ? (previousVolumeLevel || 75) : 0); showKeyboardStatus(wasMuted ? 'Unmuted' : 'Muted'); }
  else if (key === 'v') void cycleTrack('sub', true);
  else if (key === 'b') void cycleTrack('audio', true);
  else if (key === 'f') void setFullscreen(shrunk ? true : !fullscreen);
  else if (key === 'i') void setShrunk(!shrunk).then(() => { if (!shrunk) showControls(); });
  else if (event.code === 'Escape') {
    if (fullscreen) void setFullscreen(false);
    else if (shrunk) void setShrunk(false).then(() => showControls());
  }
  else handled = false;
  if (handled) {
    event.preventDefault();
    hideControls();
  }
});

renderCaptionOptions();
void liveCaptions.refresh();
const initialPath = params.get('filePath');
if (initialPath) openVideo(initialPath, params.get('title'));
updateProgress();
hideControls();
