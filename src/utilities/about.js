(() => {
  const versionEl = document.getElementById('aboutVersion');
  const metaEl = document.getElementById('aboutMeta');
  const button = document.getElementById('checkUpdateButton');
  const progress = document.getElementById('updateProgress');
  const fill = document.getElementById('updateProgressFill');
  const statusEl = document.getElementById('updateStatus');
  if (!button || !progress || !fill || !statusEl || !window.player) return;

  const platformNames = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
  const archNames = { x64: 'x64', arm64: 'ARM64', ia32: 'x86' };
  let state = 'idle';
  let latestVersion = '';

  const versionLabel = value => {
    if (!value) return '';
    const text = String(value);
    return text.startsWith('v') ? text : `v${text}`;
  };

  const setStatus = text => {
    statusEl.textContent = text || '';
  };

  const setButton = (label, disabled) => {
    button.textContent = label;
    button.disabled = Boolean(disabled);
  };

  const hideProgress = () => {
    progress.hidden = true;
    progress.classList.remove('indeterminate');
    progress.removeAttribute('aria-valuenow');
    fill.style.width = '0%';
  };

  const showProgress = (kind, percent) => {
    progress.hidden = false;
    if (kind === 'indeterminate') {
      progress.classList.add('indeterminate');
      progress.removeAttribute('aria-valuenow');
      fill.style.width = '';
      return;
    }
    progress.classList.remove('indeterminate');
    const value = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    fill.style.width = `${value}%`;
    progress.setAttribute('aria-valuenow', String(Math.round(value)));
  };

  const applyInfo = info => {
    if (!info) return;
    if (versionEl) versionEl.textContent = versionLabel(info.version) || '\u2026';
    // Only an installed build can replace itself, so no point offering the
    // button when running from source.
    if (info.packaged === false) {
      button.hidden = true;
      hideProgress();
      setStatus('Updates are only available in the installed app.');
    }
    if (metaEl) {
      const parts = [];
      if (info.platform) parts.push(platformNames[info.platform] || info.platform);
      if (info.arch) parts.push(archNames[info.arch] || info.arch);
      if (info.electron) parts.push(`Electron ${info.electron}`);
      if (info.chrome) parts.push(`Chromium ${info.chrome}`);
      metaEl.textContent = parts.join(' \u00b7 ');
    }
  };

  const handleStatus = status => {
    if (!status || !status.state) return;
    state = status.state;
    switch (status.state) {
      case 'checking':
        setButton('Checking\u2026', true);
        showProgress('indeterminate');
        setStatus('Checking for updates\u2026');
        break;
      case 'downloading': {
        latestVersion = status.version || latestVersion;
        const label = versionLabel(latestVersion);
        setButton('Downloading\u2026', true);
        showProgress('percent', status.percent);
        setStatus(Number.isFinite(status.percent)
          ? `Downloading ${label || 'update'} \u2014 ${Math.round(status.percent)}%`
          : `Downloading ${label || 'update'}\u2026`);
        break;
      }
      case 'ready':
        latestVersion = status.version || latestVersion;
        setButton('Restart & install', false);
        showProgress('percent', 100);
        setStatus(`${versionLabel(latestVersion) || 'Update'} is ready. Restart to install.`);
        break;
      case 'current':
        latestVersion = status.version || '';
        setButton('Check for updates', false);
        hideProgress();
        setStatus(latestVersion ? `You're up to date (${versionLabel(latestVersion)}).` : "You're up to date.");
        break;
      case 'error':
        setButton('Try again', false);
        hideProgress();
        setStatus("Couldn't check for updates. Check your connection and try again.");
        break;
      case 'dev':
        setButton('Check for updates', false);
        hideProgress();
        setStatus('Updates are only available in the installed app.');
        break;
      default:
        break;
    }
  };

  // The update prompt is built once per request and shown as a small in-app
  // dialog instead of a Windows message box.
  const buildUpdatePrompt = prompt => {
    const downloaded = prompt.kind === 'downloaded';
    const dialog = document.createElement('dialog');
    dialog.className = 'update-dialog';
    dialog.dataset.promptId = String(prompt.id);
    dialog.dataset.action = downloaded ? 'install' : 'download';

    const form = document.createElement('form');
    form.method = 'dialog';

    const icon = document.createElement('span');
    icon.className = 'update-dialog-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M12 2.25a9.75 9.75 0 1 1 0 19.5 9.75 9.75 0 0 1 0-19.5ZM12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm.75 4.25a.75.75 0 0 0-1.5 0v3.44l-1.72-1.72a.75.75 0 1 0-1.06 1.06l3 3c.3.3.77.3 1.06 0l3-3a.75.75 0 0 0-1.06-1.06l-1.72 1.72V8.25Zm-4.5 7.5a.75.75 0 0 1 .75-.75h6a.75.75 0 0 1 0 1.5h-6a.75.75 0 0 1-.75-.75Z"/></svg>';

    const kicker = document.createElement('span');
    kicker.className = 'update-kicker';
    kicker.textContent = downloaded ? 'Update ready' : 'Update available';

    const title = document.createElement('h2');
    title.textContent = downloaded ? 'Restart to finish updating' : 'A new MyPlayer is ready';

    const version = document.createElement('strong');
    version.className = 'update-version';
    version.textContent = versionLabel(prompt.version);

    const detail = document.createElement('p');
    detail.textContent = downloaded
      ? 'The download is finished, so restarting now takes a few seconds. If you choose Later, it installs the next time you quit.'
      : 'Download it now and keep using MyPlayer while it downloads. You can also get it later from Settings \u2192 About.';

    const actions = document.createElement('div');
    actions.className = 'update-dialog-actions';
    const later = document.createElement('button');
    later.type = 'submit';
    later.value = 'later';
    later.textContent = 'Later';
    const now = document.createElement('button');
    now.type = 'submit';
    now.value = 'now';
    now.className = 'primary';
    now.textContent = downloaded ? 'Restart & install' : 'Download now';
    actions.append(later, now);

    const info = document.createElement('span');
    info.className = 'update-current';
    info.textContent = prompt.currentVersion ? `Installed ${versionLabel(prompt.currentVersion)}` : '';

    form.append(icon, kicker, title, version, detail, info, actions);
    dialog.append(form);
    return dialog;
  };

  const handleUpdatePrompt = prompt => {
    if (!prompt || !prompt.id) return;
    // A newer prompt supersedes whatever is on screen.
    const existing = document.getElementById('appUpdateDialog');
    if (existing) {
      existing.dataset.promptId = '';
      existing.close();
      existing.remove();
    }
    const dialog = buildUpdatePrompt(prompt);
    dialog.id = 'appUpdateDialog';
    dialog.addEventListener('close', () => {
      const id = dialog.dataset.promptId;
      dialog.dataset.promptId = '';
      const action = dialog.returnValue === 'now' ? dialog.dataset.action : 'later';
      const send = window.player.respondToUpdatePrompt;
      if (id && send) Promise.resolve(send(id, action)).catch(() => {});
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('.update-dialog-actions .primary')?.focus();
  };

  button.addEventListener('click', async () => {
    if (state === 'ready') {
      state = 'installing';
      setButton('Restarting\u2026', true);
      setStatus('Restarting to install the update\u2026');
      try {
        await window.player.installUpdate();
      } catch {
        state = 'ready';
        setButton('Restart & install', false);
        setStatus('Could not restart. Try closing and reopening the app.');
      }
      return;
    }
    if (state === 'checking' || state === 'downloading' || state === 'installing') return;
    state = 'checking';
    setButton('Checking\u2026', true);
    showProgress('indeterminate');
    setStatus('Checking for updates\u2026');
    try {
      const result = await window.player.checkForUpdates();
      if (result && result.reason === 'dev' && state === 'checking') handleStatus({ state: 'dev' });
    } catch {
      state = 'error';
      setButton('Try again', false);
      hideProgress();
      setStatus("Couldn't check for updates. Check your connection and try again.");
    }
  });

  if (window.player.getAppInfo) window.player.getAppInfo().then(applyInfo).catch(() => {});
  if (window.player.getUpdateStatus) {
    window.player.getUpdateStatus()
      .then(status => { if (status && status.state && status.state !== 'idle') handleStatus(status); })
      .catch(() => {});
  }
  if (window.player.onUpdateStatus) window.player.onUpdateStatus(handleStatus);
  if (window.player.onUpdatePrompt) window.player.onUpdatePrompt(handleUpdatePrompt);
})();
