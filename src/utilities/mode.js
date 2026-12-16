const appModeParam = new URLSearchParams(location.search).get('app');
const appModeAttr = document.documentElement.dataset.appMode;
const appMode = appModeParam
  || (appModeAttr === 'cinema' || appModeAttr === 'photos' ? appModeAttr : 'music');
document.documentElement.dataset.appMode = appMode;
