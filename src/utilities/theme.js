// Background theme switch (black glass / white glass). Each app keeps its own
// preference, so MyMusic, MyCinema and MyPhotos switch independently.
(() => {
  const root = document.documentElement;
  const appMode = root.dataset.appMode || 'music';
  const storageKey = `myplayer.background.${appMode}`;
  const readTheme = () => {
    try {
      return localStorage.getItem(storageKey) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  };
  const applyTheme = theme => {
    root.dataset.theme = theme;
    const light = theme === 'light';
    const label = light ? 'Switch to black background' : 'Switch to white background';
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.setAttribute('aria-pressed', String(light));
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  };
  let theme = readTheme();
  applyTheme(theme);
  const syncButtons = () => applyTheme(theme);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncButtons, { once: true });
  else syncButtons();
  document.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('[data-theme-toggle]') : null;
    if (!button) return;
    theme = theme === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem(storageKey, theme);
    } catch {}
    applyTheme(theme);
  });
})();
