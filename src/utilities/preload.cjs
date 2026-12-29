const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('node:url');
require('electron-mpv-video/preload').exposeMpvApi();

// ipcRenderer.invoke wraps main-process errors with a long Electron prefix;
// callers only want the caption engine's own message.
function captionInvoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).catch((error) => {
    const message = String(error?.message || error)
      .replace(/^Error invoking remote method '[^']+':\s*/, '')
      .replace(/^(?:Error|CaptionException):\s*/, '');
    throw new Error(message);
  });
}
function captionListener(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('player', {
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  scanFolder: folder => ipcRenderer.invoke('scan-folder', folder),
  onMusicFolderChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('music-folder-changed', listener);
    return () => ipcRenderer.removeListener('music-folder-changed', listener);
  },
  getTrackInfo: filePath => ipcRenderer.invoke('track-info', filePath),
  getTrackSearchInfo: (filePath, includeLyrics = true) => ipcRenderer.invoke('track-search-info', filePath, includeLyrics),
  chooseVideoFolder: () => ipcRenderer.invoke('choose-video-folder'),
  scanVideoFolder: folder => ipcRenderer.invoke('scan-video-folder', folder),
  choosePhotoFolder: () => ipcRenderer.invoke('choose-photo-folder'),
  scanPhotoFolder: folder => ipcRenderer.invoke('scan-photo-folder', folder),
  watchPhotoFolders: folders => ipcRenderer.invoke('watch-photo-folders', folders),
  getPhotoRendition: (filePath, maxSize, options) => ipcRenderer.invoke('photo-rendition', filePath, maxSize, options),
  getPhotoMetadata: filePath => ipcRenderer.invoke('photo-metadata', filePath),
  getPhotoBasic: filePath => ipcRenderer.invoke('photo-basic', filePath),
  revealPhoto: filePath => ipcRenderer.invoke('photo-reveal', filePath),
  trashPhotos: paths => ipcRenderer.invoke('photo-trash', paths),
  copyPhotos: paths => ipcRenderer.invoke('photo-copy', paths),
  getClipboardPhotos: () => ipcRenderer.invoke('photo-clipboard-files'),
  sharePhotos: paths => ipcRenderer.invoke('photo-share', paths),
  choosePhotoDestination: () => ipcRenderer.invoke('choose-photo-destination'),
  scanPhotoTransfer: payload => ipcRenderer.invoke('photo-transfer-scan', payload),
  transferPhotos: payload => ipcRenderer.invoke('photo-transfer', payload),
  onPhotoTransferProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('photo-transfer-progress', listener);
    return () => ipcRenderer.removeListener('photo-transfer-progress', listener);
  },
  photoFileUrl: filePath => typeof filePath === 'string' ? pathToFileURL(filePath).href : '',
  openPhotoWindow: payload => ipcRenderer.invoke('open-photo-window', payload),
  getPhotoPayload: () => ipcRenderer.invoke('photo-window-payload'),
  getPhotoData: (filePath, maxSize) => ipcRenderer.invoke('photo-data', filePath, maxSize),
  savePhotoEdit: (filePath, data, format, mode) => ipcRenderer.invoke('save-photo-edit', filePath, data, format, mode),
  setPhotoFullscreen: fullscreen => ipcRenderer.invoke('set-photo-fullscreen', fullscreen),
  onPhotoFullscreenChanged: callback => {
    const listener = (_event, fullscreen) => callback(fullscreen);
    ipcRenderer.on('photo-fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('photo-fullscreen-changed', listener);
  },
  onPhotoOpen: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('photo-open', listener);
    return () => ipcRenderer.removeListener('photo-open', listener);
  },
  onPhotosChanged: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('photos-changed', listener);
    return () => ipcRenderer.removeListener('photos-changed', listener);
  },
  setWindowFullscreen: fullscreen => ipcRenderer.invoke('set-window-fullscreen', fullscreen),
  getWindowFullscreen: () => ipcRenderer.invoke('get-window-fullscreen'),
  onWindowFullscreenChanged: callback => {
    const listener = (_event, fullscreen) => callback(fullscreen);
    ipcRenderer.on('window-fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('window-fullscreen-changed', listener);
  },
  videoFileUrl: filePath => typeof filePath === 'string' ? pathToFileURL(filePath).href : '',
  openVideoWindow: (filePath, title) => ipcRenderer.invoke('open-video-window', filePath, title),
  getVideoResume: filePath => ipcRenderer.invoke('video-resume-get', filePath),
  saveVideoResume: (filePath, position, duration) => ipcRenderer.invoke('video-resume-save', filePath, position, duration),
  setVideoAspect: (width, height) => ipcRenderer.invoke('set-video-aspect', width, height),
  setVideoFullscreen: fullscreen => ipcRenderer.invoke('set-video-fullscreen', fullscreen),
  setVideoShrunk: shrunk => ipcRenderer.invoke('set-video-shrunk', shrunk),
  getVideoShrunk: () => ipcRenderer.invoke('get-video-shrunk'),
  onVideoShrunkChanged: callback => {
    const listener = (_event, shrunk) => callback(shrunk);
    ipcRenderer.on('video-shrunk-changed', listener);
    return () => ipcRenderer.removeListener('video-shrunk-changed', listener);
  },
  getCinemaVolumeBoost: () => ipcRenderer.invoke('cinema-volume-boost-get'),
  setCinemaVolumeBoost: enabled => ipcRenderer.invoke('cinema-volume-boost-set', enabled),
  captionStatus: () => captionInvoke('caption-status'),
  downloadCaptionModel: params => captionInvoke('caption-model-download', params),
  cancelCaptionDownload: () => captionInvoke('caption-model-cancel'),
  deleteCaptionModel: params => captionInvoke('caption-model-delete', params),
  startCaptions: params => captionInvoke('captions-start', params),
  updateCaptionPlayhead: params => captionInvoke('captions-playhead', params),
  stopCaptions: params => captionInvoke('captions-stop', params),
  onCaptionCues: callback => captionListener('captions-cues', callback),
  onCaptionState: callback => captionListener('captions-state', callback),
  onCaptionModelProgress: callback => captionListener('captions-model-progress', callback),
  getCinemaTapToggle: () => ipcRenderer.invoke('cinema-tap-toggle-get'),
  setCinemaTapToggle: enabled => ipcRenderer.invoke('cinema-tap-toggle-set', enabled),
  onCinemaTapToggleChanged: callback => {
    const listener = (_event, enabled) => callback(enabled);
    ipcRenderer.on('cinema-tap-toggle-changed', listener);
    return () => ipcRenderer.removeListener('cinema-tap-toggle-changed', listener);
  },
  onCinemaVolumeBoostChanged: callback => {
    const listener = (_event, enabled) => callback(enabled);
    ipcRenderer.on('cinema-volume-boost-changed', listener);
    return () => ipcRenderer.removeListener('cinema-volume-boost-changed', listener);
  },
  openDefaultApps: kind => ipcRenderer.invoke('open-default-apps', kind),
  onVideoFullscreenChanged: callback => {
    const listener = (_event, fullscreen) => callback(fullscreen);
    ipcRenderer.on('video-fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('video-fullscreen-changed', listener);
  },
  onVideoOpen: callback => {
    const listener = (_event, video) => callback(video);
    ipcRenderer.on('video-open', listener);
    return () => ipcRenderer.removeListener('video-open', listener);
  },
  onVideoWindowShown: callback => {
    const listener = () => callback();
    ipcRenderer.on('video-window-shown', listener);
    return () => ipcRenderer.removeListener('video-window-shown', listener);
  },
  setAppMode: mode => ipcRenderer.invoke('set-app-mode', mode),
  getAppInfo: () => ipcRenderer.invoke('app-info'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  respondToUpdatePrompt: (id, action) => ipcRenderer.invoke('update-prompt-response', id, action),
  onUpdatePrompt: callback => {
    const listener = (_event, prompt) => callback(prompt);
    ipcRenderer.on('update-prompt', listener);
    return () => ipcRenderer.removeListener('update-prompt', listener);
  },
  onUpdateStatus: callback => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  getMiniMode: () => ipcRenderer.invoke('get-mini-mode'),
  setMiniMode: mini => ipcRenderer.invoke('set-mini-mode', mini),
  setMiniQueue: open => ipcRenderer.invoke('set-mini-queue', Boolean(open)),
  close: () => ipcRenderer.send('window-close'),
  minimize: () => ipcRenderer.send('window-minimize')
});
