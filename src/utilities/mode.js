const appMode = new URLSearchParams(location.search).get('app');
document.documentElement.dataset.appMode = appMode === 'cinema' ? 'cinema' : appMode === 'photos' ? 'photos' : 'music';
