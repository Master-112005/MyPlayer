const fs = require('node:fs');
const path = require('node:path');

const root = process.env.MPV_PKG_ROOT || path.join(__dirname, '..', 'node_modules', 'electron-mpv-video');
function replace(relativePath, before, after, marker) {
  const file = path.join(root, relativePath);
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(marker)) return;
  if (!text.includes(before)) throw new Error(`Cannot patch electron-mpv-video: ${relativePath} changed upstream`);
  fs.writeFileSync(file, text.replace(before, after));
}

{
  const file = path.join(root, 'native/mpv-addon/src/mpv_addon.cc');
  let text = fs.readFileSync(file, 'utf8').replace(/^[ \t]*set_option\("panscan", "1"\);\r?\n/gm, '');
  if (!text.includes('set_option("panscan", "0");')) {
    text = text.replace('    set_option("audio-display", "no");\n', '    set_option("audio-display", "no");\n    set_option("panscan", "0");\n');
  }
  fs.writeFileSync(file, text);
}

replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("setVolume", &MpvPlayer::SetVolume),\n',
  '      InstanceMethod("setVolume", &MpvPlayer::SetVolume),\n      InstanceMethod("setPanScan", &MpvPlayer::SetPanScan),\n',
  'InstanceMethod("setPanScan"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("setPanScan", &MpvPlayer::SetPanScan),\n',
  '      InstanceMethod("setPanScan", &MpvPlayer::SetPanScan),\n      InstanceMethod("setSubtitlePosition", &MpvPlayer::SetSubtitlePosition),\n      InstanceMethod("setSubtitleScale", &MpvPlayer::SetSubtitleScale),\n',
  'InstanceMethod("setSubtitlePosition"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  Napi::Value SeekRelative(const Napi::CallbackInfo& info) {',
  '  Napi::Value SetSubtitlePosition(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "setSubtitlePosition(value) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    int64_t position = std::clamp<int64_t>(info[0].As<Napi::Number>().Int64Value(), 0, 100);\n    const char* verticalAlign = position == 0 ? "top" : "bottom";\n    // Honor app placement for text tracks by removing ASS script-position overrides.\n    // shortcut: bitmap subtitles keep authored placement; moving them needs a custom renderer.\n    int ret = mpv_set_property_string(handle_, "sub-ass-override", "strip");\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition(ASS override)", ret);\n    ret = mpv_set_property_string(handle_, "sub-align-y", verticalAlign);\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition(alignment)", ret);\n    ret = mpv_set_property(handle_, "sub-pos", MPV_FORMAT_INT64, &position);\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value SetSubtitleScale(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "setSubtitleScale(value) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    double scale = std::clamp(info[0].As<Napi::Number>().DoubleValue(), 0.5, 3.0);\n    int ret = mpv_set_property(handle_, "sub-scale", MPV_FORMAT_DOUBLE, &scale);\n    if (ret < 0) throw_mpv_error(env, "setSubtitleScale", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value SeekRelative(const Napi::CallbackInfo& info) {',
  'Napi::Value SetSubtitlePosition');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  Napi::Value SetSubtitlePosition(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "setSubtitlePosition(value) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    int64_t position = std::clamp<int64_t>(info[0].As<Napi::Number>().Int64Value(), 0, 100);\n    int ret = mpv_set_property(handle_, "sub-pos", MPV_FORMAT_INT64, &position);\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition", ret);\n    return env.Undefined();\n  }',
  '  Napi::Value SetSubtitlePosition(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "setSubtitlePosition(value) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    int64_t position = std::clamp<int64_t>(info[0].As<Napi::Number>().Int64Value(), 0, 100);\n    const char* verticalAlign = position == 0 ? "top" : "bottom";\n    // Honor app placement for text tracks by removing ASS script-position overrides.\n    // shortcut: bitmap subtitles keep authored placement; moving them needs a custom renderer.\n    int ret = mpv_set_property_string(handle_, "sub-ass-override", "strip");\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition(ASS override)", ret);\n    ret = mpv_set_property_string(handle_, "sub-align-y", verticalAlign);\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition(alignment)", ret);\n    ret = mpv_set_property(handle_, "sub-pos", MPV_FORMAT_INT64, &position);\n    if (ret < 0) throw_mpv_error(env, "setSubtitlePosition", ret);\n    return env.Undefined();\n  }',
  'setSubtitlePosition(ASS override)');
replace('dist/main/mpv-service.js',
  "    'player:set-panscan',\n",
  "    'player:set-panscan',\n    'player:set-subtitle-position',\n    'player:set-subtitle-scale',\n",
  "'player:set-subtitle-position'");
replace('dist/main/mpv-service.js',
  '    setVolume(value) {\n        this.assertAlive();',
  '    setSubtitlePosition(value) {\n        this.assertAlive();\n        this.player.setSubtitlePosition(Math.max(0, Math.min(100, Math.round(finiteNumber(value, \'subtitle position\')))));\n    }\n    setSubtitleScale(value) {\n        this.assertAlive();\n        this.player.setSubtitleScale(Math.max(0.5, Math.min(3, finiteNumber(value, \'subtitle scale\'))));\n    }\n    setVolume(value) {\n        this.assertAlive();',
  '    setSubtitlePosition(value)');
replace('dist/main/mpv-service.js',
  "        electron.ipcMain.handle(channel('player:set-panscan'), async (event, id, value) => this.getOwnedSession(event, id).setPanScan(finiteNumber(value, 'panscan')));\n",
  "        electron.ipcMain.handle(channel('player:set-panscan'), async (event, id, value) => this.getOwnedSession(event, id).setPanScan(finiteNumber(value, 'panscan')));\n        electron.ipcMain.handle(channel('player:set-subtitle-position'), async (event, id, value) => this.getOwnedSession(event, id).setSubtitlePosition(finiteNumber(value, 'subtitle position')));\n        electron.ipcMain.handle(channel('player:set-subtitle-scale'), async (event, id, value) => this.getOwnedSession(event, id).setSubtitleScale(finiteNumber(value, 'subtitle scale')));\n",
  "handle(channel('player:set-subtitle-position')");
replace('dist/preload/index.cjs',
  "        setPanScan: (value) => electron.ipcRenderer.invoke(channel('player:set-panscan'), id, value),\n",
  "        setPanScan: (value) => electron.ipcRenderer.invoke(channel('player:set-panscan'), id, value),\n        setSubtitlePosition: (value) => electron.ipcRenderer.invoke(channel('player:set-subtitle-position'), id, value),\n        setSubtitleScale: (value) => electron.ipcRenderer.invoke(channel('player:set-subtitle-scale'), id, value),\n",
  'setSubtitlePosition: (value)');
replace('dist/renderer/mpv-video.js',
  '    async setPanScan(value) {\n',
  '    async setSubtitlePosition(value) {\n        await this.ensureReady();\n        await this.player?.setSubtitlePosition(value);\n    }\n    async setSubtitleScale(value) {\n        await this.ensureReady();\n        await this.player?.setSubtitleScale(value);\n    }\n    async setPanScan(value) {\n',
  '    async setSubtitlePosition(value)');
replace('dist/renderer/mpv-video.d.ts',
  '    setPanScan(value: number): Promise<void>;\n',
  '    setPanScan(value: number): Promise<void>;\n    setSubtitlePosition(value: number): Promise<void>;\n    setSubtitleScale(value: number): Promise<void>;\n',
  '    setSubtitlePosition(value: number): Promise<void>;');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  Napi::Value SetVolume(const Napi::CallbackInfo& info) {',
  '  Napi::Value SetPanScan(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "setPanScan(value) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    double value = std::clamp(info[0].As<Napi::Number>().DoubleValue(), 0.0, 1.0);\n    int ret = mpv_set_property(handle_, "panscan", MPV_FORMAT_DOUBLE, &value);\n    if (ret < 0) throw_mpv_error(env, "setPanScan", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value SetVolume(const Napi::CallbackInfo& info) {',
  'Napi::Value SetPanScan');
{
  const file = path.join(root, 'native/mpv-addon/src/mpv_addon.cc');
  let text = fs.readFileSync(file, 'utf8');
  if (text.includes('observe("dwidth", MPV_FORMAT_INT64);') && !text.includes('observe("width", MPV_FORMAT_INT64);')) {
    text = text.replace('    observe("dwidth", MPV_FORMAT_INT64);\n', '    observe("width", MPV_FORMAT_INT64);\n    observe("height", MPV_FORMAT_INT64);\n    observe("dwidth", MPV_FORMAT_INT64);\n');
  }
  fs.writeFileSync(file, text);
}
replace('native/mpv-addon/src/mpv_addon.cc',
  '    observe("width", MPV_FORMAT_INT64);\n    observe("height", MPV_FORMAT_INT64);\n',
  '    observe("width", MPV_FORMAT_INT64);\n    observe("height", MPV_FORMAT_INT64);\n    observe("dwidth", MPV_FORMAT_INT64);\n    observe("dheight", MPV_FORMAT_INT64);\n',
  'observe("dwidth"');
{
  const file = path.join(root, 'dist/renderer/mpv-video.js');
  let text = fs.readFileSync(file, 'utf8');
  const videoDimensionCases = /            case '(?:width|dwidth)':\n[\s\S]*?            case 'video-codec':/;
  if (!text.includes('displayWidth: 0,')) {
    if (!videoDimensionCases.test(text)) throw new Error('Cannot patch electron-mpv-video: video dimension events changed upstream');
    text = text.replace(videoDimensionCases,
      "            case 'width':\n                this.state.width = typeof event.data === 'number' && event.data > 0 ? event.data : this.state.width;\n                break;\n            case 'height':\n                this.state.height = typeof event.data === 'number' && event.data > 0 ? event.data : this.state.height;\n                break;\n            case 'dwidth':\n                this.state.displayWidth = typeof event.data === 'number' && event.data > 0 ? event.data : this.state.displayWidth;\n                break;\n            case 'dheight':\n                this.state.displayHeight = typeof event.data === 'number' && event.data > 0 ? event.data : this.state.displayHeight;\n                break;\n            case 'video-codec':");
  }
  fs.writeFileSync(file, text);
}
replace('dist/renderer/mpv-video.js',
  '        height: 0,\n        codec: \'-\',',
  '        height: 0,\n        displayWidth: 0,\n        displayHeight: 0,\n        codec: \'-\',',
  'displayWidth: 0,');
{
  const file = path.join(root, 'dist/renderer/mpv-video.js');
  let text = fs.readFileSync(file, 'utf8');
  if (!text.includes('resetVideoDimensions()')) {
    const oldGetters = '    get videoWidth() {\n        return this.state.width;\n    }\n    get videoHeight() {\n        return this.state.height;\n    }';
    const displayGetters = '    get videoWidth() {\n        return this.state.displayWidth || this.state.width;\n    }';
    const getters = text.includes(oldGetters) ? oldGetters : text.includes(displayGetters) ? displayGetters : null;
    if (!getters) throw new Error('Cannot patch electron-mpv-video: video dimension getters changed upstream');
    text = text.replace(getters, `    resetVideoDimensions() {\n        this.state.width = this.state.height = this.state.displayWidth = this.state.displayHeight = 0;\n    }\n${getters}`);
  }
  fs.writeFileSync(file, text);
}
replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("setVolume", &MpvPlayer::SetVolume),\n',
  '      InstanceMethod("setVolume", &MpvPlayer::SetVolume),\n      InstanceMethod("cycleAudioTrack", &MpvPlayer::CycleAudioTrack),\n      InstanceMethod("cycleSubtitleTrack", &MpvPlayer::CycleSubtitleTrack),\n',
  'InstanceMethod("cycleAudioTrack"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '    return env.Undefined();\n  }\n\n  Napi::Value SetUpdateCallback',
  '    return env.Undefined();\n  }\n\n  Napi::Value CycleAudioTrack(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    int ret = command({"cycle", "audio"});\n    if (ret < 0) throw_mpv_error(env, "cycleAudioTrack", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value CycleSubtitleTrack(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    int ret = command({"cycle", "sub"});\n    if (ret < 0) throw_mpv_error(env, "cycleSubtitleTrack", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value SetUpdateCallback',
  'Napi::Value CycleAudioTrack');
replace('dist/main/mpv-service.js',
  "    'player:set-volume',\n",
  "    'player:set-volume',\n    'player:cycle-audio-track',\n    'player:cycle-subtitle-track',\n",
  "'player:cycle-audio-track'");
replace('dist/main/mpv-service.js',
  '        this.volume = nextVolume;\n    }\n    setRenderSize(size) {',
  '        this.volume = nextVolume;\n    }\n    cycleAudioTrack() {\n        this.assertAlive();\n        this.player.cycleAudioTrack();\n    }\n    cycleSubtitleTrack() {\n        this.assertAlive();\n        this.player.cycleSubtitleTrack();\n    }\n    setRenderSize(size) {',
  '    cycleAudioTrack()');
replace('dist/main/mpv-service.js',
  "        electron.ipcMain.handle(channel('player:set-volume'), async (event, id, value) => this.getOwnedSession(event, id).setVolume(finiteNumber(value, 'volume')));\n",
  "        electron.ipcMain.handle(channel('player:set-volume'), async (event, id, value) => this.getOwnedSession(event, id).setVolume(finiteNumber(value, 'volume')));\n        electron.ipcMain.handle(channel('player:cycle-audio-track'), async (event, id) => this.getOwnedSession(event, id).cycleAudioTrack());\n        electron.ipcMain.handle(channel('player:cycle-subtitle-track'), async (event, id) => this.getOwnedSession(event, id).cycleSubtitleTrack());\n",
  "handle(channel('player:cycle-audio-track')");
replace('dist/main/mpv-service.js',
  "    'player:set-volume',\n",
  "    'player:set-volume',\n    'player:set-panscan',\n",
  "'player:set-panscan'");
replace('dist/main/mpv-service.js',
  '    setVolume(value) {\n        this.assertAlive();',
  '    setPanScan(value) {\n        this.assertAlive();\n        const nextValue = Math.max(0, Math.min(1, finiteNumber(value, \'panscan\')));\n        this.player.setPanScan(nextValue);\n    }\n    setVolume(value) {\n        this.assertAlive();',
  '    setPanScan(value)');
replace('dist/main/mpv-service.js',
  "        electron.ipcMain.handle(channel('player:set-volume'), async (event, id, value) => this.getOwnedSession(event, id).setVolume(finiteNumber(value, 'volume')));\n",
  "        electron.ipcMain.handle(channel('player:set-volume'), async (event, id, value) => this.getOwnedSession(event, id).setVolume(finiteNumber(value, 'volume')));\n        electron.ipcMain.handle(channel('player:set-panscan'), async (event, id, value) => this.getOwnedSession(event, id).setPanScan(finiteNumber(value, 'panscan')));\n",
  "handle(channel('player:set-panscan')");
replace('dist/preload/index.cjs',
  '        setVolume: (value) => electron.ipcRenderer.invoke(channel(\'player:set-volume\'), id, value),\n',
  '        setVolume: (value) => electron.ipcRenderer.invoke(channel(\'player:set-volume\'), id, value),\n        setPanScan: (value) => electron.ipcRenderer.invoke(channel(\'player:set-panscan\'), id, value),\n',
  'setPanScan: (value)');
replace('dist/renderer/mpv-video.js',
  '    async setVolume(value) {\n',
  '    async setPanScan(value) {\n        await this.ensureReady();\n        await this.player?.setPanScan(value);\n    }\n    async setVolume(value) {\n',
  '    async setPanScan(value)');
replace('dist/renderer/mpv-video.d.ts',
  '    setVolume(value: number): Promise<void>;\n',
  '    setVolume(value: number): Promise<void>;\n    setPanScan(value: number): Promise<void>;\n',
  'setPanScan(value: number)');
replace('dist/preload/index.cjs',
  "        setVolume: (value) => electron.ipcRenderer.invoke(channel('player:set-volume'), id, value),\n",
  "        setVolume: (value) => electron.ipcRenderer.invoke(channel('player:set-volume'), id, value),\n        cycleAudioTrack: () => electron.ipcRenderer.invoke(channel('player:cycle-audio-track'), id),\n        cycleSubtitleTrack: () => electron.ipcRenderer.invoke(channel('player:cycle-subtitle-track'), id),\n",
  'cycleAudioTrack: () => electron.ipcRenderer');
replace('dist/renderer/mpv-video.js',
  '        await this.player?.setVolume(volume);\n    }\n    async setRenderMode(mode) {',
  '        await this.player?.setVolume(volume);\n    }\n    async cycleAudioTrack() {\n        await this.ensureReady();\n        await this.player?.cycleAudioTrack();\n    }\n    async cycleSubtitleTrack() {\n        await this.ensureReady();\n        await this.player?.cycleSubtitleTrack();\n    }\n    async setRenderMode(mode) {',
  '    async cycleAudioTrack()');
replace('dist/renderer/mpv-video.d.ts',
  '    setVolume(value: number): Promise<void>;\n',
  '    setVolume(value: number): Promise<void>;\n    cycleAudioTrack(): Promise<void>;\n    cycleSubtitleTrack(): Promise<void>;\n',
  '    cycleAudioTrack(): Promise<void>;');

replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("seek", &MpvPlayer::Seek),\n',
  '      InstanceMethod("seek", &MpvPlayer::Seek),\n      InstanceMethod("seekRelative", &MpvPlayer::SeekRelative),\n',
  'InstanceMethod("seekRelative"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("cycleSubtitleTrack", &MpvPlayer::CycleSubtitleTrack),\n',
  '      InstanceMethod("cycleSubtitleTrack", &MpvPlayer::CycleSubtitleTrack),\n      InstanceMethod("getTracks", &MpvPlayer::GetTracks),\n      InstanceMethod("selectTrack", &MpvPlayer::SelectTrack),\n      InstanceMethod("getPlaybackInfo", &MpvPlayer::GetPlaybackInfo),\n',
  'InstanceMethod("getTracks"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '      InstanceMethod("selectTrack", &MpvPlayer::SelectTrack),\n',
  '      InstanceMethod("selectTrack", &MpvPlayer::SelectTrack),\n      InstanceMethod("getPlaybackInfo", &MpvPlayer::GetPlaybackInfo),\n',
  'InstanceMethod("getPlaybackInfo"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '#include <cstdlib>\n', '#include <cctype>\n#include <cmath>\n#include <cstdlib>\n', '#include <cmath>');
replace('native/mpv-addon/src/mpv_addon.cc',
  '    return env.Undefined();\n  }\n\n  Napi::Value SetVolume',
  '    return env.Undefined();\n  }\n\n  Napi::Value SeekRelative(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsNumber()) {\n      Napi::TypeError::New(env, "seekRelative(seconds) requires a number").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    double seconds = info[0].As<Napi::Number>().DoubleValue();\n    int ret = command({"seek", std::to_string(seconds), "relative+exact"});\n    if (ret < 0) throw_mpv_error(env, "seekRelative", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value SetVolume',
  'Napi::Value SeekRelative');
replace('native/mpv-addon/src/mpv_addon.cc',
  'int ret = command({"seek", std::to_string(seconds), "relative+exact"});',
  'int ret = command({"seek", std::to_string(seconds), "relative+keyframes"});',
  'std::to_string(seconds), "relative+keyframes"');
replace('native/mpv-addon/src/mpv_addon.cc',
  'set_option("hwdec", hwdec && hwdec[0] ? hwdec : "no");',
  'set_option("hwdec", hwdec && hwdec[0] ? hwdec : "auto-safe");',
  'set_option("hwdec", hwdec && hwdec[0] ? hwdec : "auto-safe");\n    set_option("sw-fast", "yes");\n    set_option("framedrop", "vo");');
replace('native/mpv-addon/src/mpv_addon.cc',
  '#include <cstdlib>\n', '#include <cctype>\n#include <cstdlib>\n', '#include <cctype>');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  Napi::Value SetUpdateCallback(const Napi::CallbackInfo& info) {',
  '  Napi::Value GetTracks(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 1 || !info[0].IsString()) {\n      Napi::TypeError::New(env, "getTracks(type) requires audio or sub").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    const std::string type = info[0].As<Napi::String>().Utf8Value();\n    if (type != "audio" && type != "sub") {\n      Napi::TypeError::New(env, "track type must be audio or sub").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    int64_t count = 0;\n    if (mpv_get_property(handle_, "track-list/count", MPV_FORMAT_INT64, &count) < 0) return Napi::Array::New(env);\n    auto read = [this](const std::string& name) {\n      char* result = mpv_get_property_string(handle_, name.c_str());\n      std::string value = result ? result : "";\n      if (result) mpv_free(result);\n      return value;\n    };\n    Napi::Array tracks = Napi::Array::New(env);\n    uint32_t index = 0;\n    for (int64_t i = 0; i < std::min<int64_t>(count, 256); ++i) {\n      const std::string prefix = "track-list/" + std::to_string(i) + "/";\n      if (read(prefix + "type") != type) continue;\n      const std::string id = read(prefix + "id");\n      const std::string title = read(prefix + "title");\n      const std::string language = read(prefix + "lang");\n      Napi::Object track = Napi::Object::New(env);\n      track.Set("id", id);\n      track.Set("title", !title.empty() ? title : (!language.empty() ? language : (type == "audio" ? "Audio track " : "Subtitle track ") + id));\n      track.Set("language", language);\n      track.Set("selected", read(prefix + "selected") == "yes");\n      tracks.Set(index++, track);\n    }\n    return tracks;\n  }\n\n  Napi::Value SelectTrack(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (info.Length() < 2 || !info[0].IsString() || !info[1].IsString()) {\n      Napi::TypeError::New(env, "selectTrack(type, id) requires string values").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    const std::string type = info[0].As<Napi::String>().Utf8Value();\n    const std::string id = info[1].As<Napi::String>().Utf8Value();\n    const bool validId = id == "no" || (!id.empty() && std::all_of(id.begin(), id.end(), [](unsigned char c) { return std::isdigit(c); }));\n    if ((type != "audio" && type != "sub") || !validId) {\n      Napi::TypeError::New(env, "invalid track selection").ThrowAsJavaScriptException();\n      return env.Undefined();\n    }\n    const char* property = type == "audio" ? "aid" : "sid";\n    int ret = command({"set", property, id});\n    if (ret < 0) throw_mpv_error(env, "selectTrack", ret);\n    return env.Undefined();\n  }\n\n  Napi::Value GetPlaybackInfo(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    double currentTime = 0;\n    double duration = 0;\n    int paused = 1;\n    mpv_get_property(handle_, "time-pos", MPV_FORMAT_DOUBLE, &currentTime);\n    mpv_get_property(handle_, "duration", MPV_FORMAT_DOUBLE, &duration);\n    mpv_get_property(handle_, "pause", MPV_FORMAT_FLAG, &paused);\n    Napi::Object result = Napi::Object::New(env);\n    result.Set("currentTime", std::isfinite(currentTime) ? currentTime : 0);\n    result.Set("duration", std::isfinite(duration) ? duration : 0);\n    result.Set("paused", paused != 0);\n    return result;\n  }\n\n  Napi::Value SetUpdateCallback(const Napi::CallbackInfo& info) {',
  'Napi::Value GetTracks');

replace('dist/main/mpv-service.js', "    'player:seek',\n", "    'player:seek',\n    'player:seek-relative',\n    'player:get-tracks',\n    'player:select-track',\n", "'player:seek-relative'");
replace('dist/main/mpv-service.js',
  '    setPanScan(value) {',
  '    seekRelative(seconds) {\n        this.assertAlive();\n        this.player.seekRelative(finiteNumber(seconds, \'seconds\'));\n    }\n    setPanScan(value) {',
  '    seekRelative(seconds)');
replace('dist/main/mpv-service.js',
  '    cycleSubtitleTrack() {\n        this.assertAlive();\n        this.player.cycleSubtitleTrack();\n    }\n    setRenderSize(size) {',
  '    cycleSubtitleTrack() {\n        this.assertAlive();\n        this.player.cycleSubtitleTrack();\n    }\n    getTracks(type) {\n        this.assertAlive();\n        if (type !== \'audio\' && type !== \'sub\') throw new TypeError(\'track type must be audio or sub\');\n        return this.player.getTracks(type);\n    }\n    selectTrack(type, id) {\n        this.assertAlive();\n        if (type !== \'audio\' && type !== \'sub\') throw new TypeError(\'track type must be audio or sub\');\n        if (typeof id !== \'string\' || (id !== \'no\' && !/^\\d+$/.test(id))) throw new TypeError(\'invalid track id\');\n        this.player.selectTrack(type, id);\n    }\n    setRenderSize(size) {',
  '    getTracks(type)');
replace('dist/main/mpv-service.js',
  "        electron.ipcMain.handle(channel('player:seek'), async (event, id, seconds) => this.getOwnedSession(event, id).seek(finiteNumber(seconds, 'seconds')));\n",
  "        electron.ipcMain.handle(channel('player:seek'), async (event, id, seconds) => this.getOwnedSession(event, id).seek(finiteNumber(seconds, 'seconds')));\n        electron.ipcMain.handle(channel('player:seek-relative'), async (event, id, seconds) => this.getOwnedSession(event, id).seekRelative(finiteNumber(seconds, 'seconds')));\n        electron.ipcMain.handle(channel('player:get-tracks'), async (event, id, type) => this.getOwnedSession(event, id).getTracks(type));\n        electron.ipcMain.handle(channel('player:select-track'), async (event, id, type, trackId) => this.getOwnedSession(event, id).selectTrack(type, trackId));\n",
  "handle(channel('player:seek-relative')");
replace('dist/preload/index.cjs',
  "        seek: (seconds) => electron.ipcRenderer.invoke(channel('player:seek'), id, seconds),\n",
  "        seek: (seconds) => electron.ipcRenderer.invoke(channel('player:seek'), id, seconds),\n        seekRelative: (seconds) => electron.ipcRenderer.invoke(channel('player:seek-relative'), id, seconds),\n        getTracks: (type) => electron.ipcRenderer.invoke(channel('player:get-tracks'), id, type),\n        selectTrack: (type, trackId) => electron.ipcRenderer.invoke(channel('player:select-track'), id, type, trackId),\n",
  'seekRelative: (seconds) => electron.ipcRenderer');
replace('dist/renderer/mpv-video.js',
  '    async seek(seconds) {\n        await this.ensureReady();\n        await this.player?.seek(seconds);\n    }\n',
  '    async seek(seconds) {\n        await this.ensureReady();\n        await this.player?.seek(seconds);\n    }\n    async seekRelative(seconds) {\n        await this.ensureReady();\n        await this.player?.seekRelative(seconds);\n    }\n',
  '    async seekRelative(seconds)');
replace('dist/renderer/mpv-video.js',
  '    async cycleSubtitleTrack() {\n        await this.ensureReady();\n        await this.player?.cycleSubtitleTrack();\n    }\n',
  '    async cycleSubtitleTrack() {\n        await this.ensureReady();\n        await this.player?.cycleSubtitleTrack();\n    }\n    async getTracks(type) {\n        await this.ensureReady();\n        return (await this.player?.getTracks(type)) ?? [];\n    }\n    async selectTrack(type, id) {\n        await this.ensureReady();\n        await this.player?.selectTrack(type, id);\n    }\n',
  '    async getTracks(type)');
replace('dist/renderer/mpv-video.d.ts',
  '    seek(seconds: number): Promise<void>;\n',
  '    seek(seconds: number): Promise<void>;\n    seekRelative(seconds: number): Promise<void>;\n',
  '    seekRelative(seconds: number)');
replace('dist/renderer/mpv-video.d.ts',
  '    cycleSubtitleTrack(): Promise<void>;\n',
  '    cycleSubtitleTrack(): Promise<void>;\n    getTracks(type: \'audio\' | \'sub\'): Promise<Array<{ id: string; title: string; language: string; selected: boolean }>>;\n    selectTrack(type: \'audio\' | \'sub\', id: string): Promise<void>;\n',
  '    getTracks(type:');

replace('dist/main/mpv-service.js',
  "    'player:select-track',\n",
  "    'player:select-track',\n    'player:get-playback-info',\n",
  "'player:get-playback-info'");
replace('dist/main/mpv-service.js',
  '        this.player.selectTrack(type, id);\n    }\n',
  '        this.player.selectTrack(type, id);\n    }\n    getPlaybackInfo() {\n        this.assertAlive();\n        return this.player.getPlaybackInfo();\n    }\n',
  '    getPlaybackInfo()');
replace('dist/main/mpv-service.js',
  "        electron.ipcMain.handle(channel('player:select-track'), async (event, id, type, trackId) => this.getOwnedSession(event, id).selectTrack(type, trackId));\n",
  "        electron.ipcMain.handle(channel('player:select-track'), async (event, id, type, trackId) => this.getOwnedSession(event, id).selectTrack(type, trackId));\n        electron.ipcMain.handle(channel('player:get-playback-info'), async (event, id) => {\n            if (!this.windows.has(event.sender.id)) return { currentTime: 0, duration: 0, paused: true };\n            return this.getOwnedSession(event, id).getPlaybackInfo();\n        });\n",
  "if (!this.windows.has(event.sender.id)) return { currentTime: 0");
replace('dist/preload/index.cjs',
  "        selectTrack: (type, trackId) => electron.ipcRenderer.invoke(channel('player:select-track'), id, type, trackId),\n",
  "        selectTrack: (type, trackId) => electron.ipcRenderer.invoke(channel('player:select-track'), id, type, trackId),\n        getPlaybackInfo: () => electron.ipcRenderer.invoke(channel('player:get-playback-info'), id),\n",
  'getPlaybackInfo: () => electron.ipcRenderer');
replace('dist/renderer/mpv-video.js',
  '    async selectTrack(type, id) {\n        await this.ensureReady();\n        await this.player?.selectTrack(type, id);\n    }\n',
  '    async selectTrack(type, id) {\n        await this.ensureReady();\n        await this.player?.selectTrack(type, id);\n    }\n    async getPlaybackInfo() {\n        await this.ensureReady();\n        return (await this.player?.getPlaybackInfo()) ?? { currentTime: 0, duration: 0, paused: true };\n    }\n',
  '    async getPlaybackInfo()');
replace('dist/renderer/mpv-video.d.ts',
  '    selectTrack(type: \'audio\' | \'sub\', id: string): Promise<void>;\n',
  '    selectTrack(type: \'audio\' | \'sub\', id: string): Promise<void>;\n    getPlaybackInfo(): Promise<{ currentTime: number; duration: number; paused: boolean }>;\n',
  '    getPlaybackInfo(): Promise<');

replace('native/mpv-addon/src/mpv_addon.cc',
  '    set_option("msg-level", "all=warn");\n',
  '    set_option("msg-level", "all=warn");\n    set_option("volume-max", "200");\n',
  'set_option("volume-max", "200")');
replace('native/mpv-addon/src/mpv_addon.cc',
  '    set_option("volume-max", "200");\n',
  '    set_option("volume-max", "200");\n    set_option("sub-font", "Segoe UI");\n    set_option("sub-color", "#FFFFFF");\n    set_option("sub-border-color", "#161616");\n    set_option("sub-border-size", "2");\n    set_option("sub-shadow-offset", "1.5");\n',
  'set_option("sub-font", "Segoe UI")');
replace('native/mpv-addon/src/mpv_addon.cc',
  'double volume = std::clamp(info[0].As<Napi::Number>().DoubleValue(), 0.0, 100.0);',
  'double volume = std::clamp(info[0].As<Napi::Number>().DoubleValue(), 0.0, 200.0);',
  'std::clamp(info[0].As<Napi::Number>().DoubleValue(), 0.0, 200.0)');
replace('dist/main/mpv-service.js',
  'const nextVolume = Math.max(0, Math.min(100, finiteNumber(value, \'volume\')));',
  'const nextVolume = Math.max(0, Math.min(200, finiteNumber(value, \'volume\')));',
  'Math.min(200, finiteNumber(value, \'volume\'))');
replace('dist/renderer/mpv-video.js',
  '    get volume() {\n        const value = Number(this.getAttribute(\'volume\') ?? 80);\n        return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 80;\n    }',
  '    get volume() {\n        const value = Number(this.getAttribute(\'volume\') ?? 80);\n        return Number.isFinite(value) ? Math.max(0, Math.min(200, value)) : 80;\n    }',
  'return Number.isFinite(value) ? Math.max(0, Math.min(200, value)) : 80;');
replace('dist/renderer/mpv-video.js',
  '        const volume = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 80;',
  '        const volume = Number.isFinite(value) ? Math.max(0, Math.min(200, value)) : 80;',
  'const volume = Number.isFinite(value) ? Math.max(0, Math.min(200, value)) : 80;');

// ---------------------------------------------------------------------------
// Playback performance and stability patches for long / high-bitrate videos.
// ---------------------------------------------------------------------------

// Main process: make frame/event pumps resilient when a window renderer goes
// away, and bound the shared-texture handshake so a stalled frame can never
// freeze playback. Also throttle time-pos IPC chatter.
replace('dist/main/mpv-service.js',
  '    sharedTextureFrameInFlight = false;\n    framePumpRunning = false;',
  '    sharedTextureFrameInFlight = false;\n    abortFrameWait = null;\n    destroyPromise = null;\n    framePumpRunning = false;',
  'abortFrameWait = null;');
replace('dist/main/mpv-service.js',
  '    async destroy() {\n        if (this.destroyed)\n            return;\n        this.destroyed = true;\n        this.onDestroyed(this.id);\n        this.stopCallbacks();\n        await this.waitForFramePump();\n        this.player.destroy();\n    }',
  "    destroy() {\n        if (this.destroyPromise)\n            return this.destroyPromise;\n        this.destroyed = true;\n        this.onDestroyed(this.id);\n        this.stopCallbacks();\n        this.abortFrameWait?.();\n        this.destroyPromise = (async () => {\n            try {\n                await this.waitForFramePump();\n            }\n            catch (error) {\n                console.error('Error while stopping the MPV frame pump:', error);\n            }\n            try {\n                this.player.destroy();\n            }\n            catch (error) {\n                console.error('Error while destroying the MPV player:', error);\n            }\n        })();\n        return this.destroyPromise;\n    }",
  'if (this.destroyPromise)');
replace('dist/main/mpv-service.js',
  "    sendEvent(event) {\n        this.trackEvent(event);\n        if (this.window.isDestroyed())\n            return;\n        this.window.webContents.send(channel('player:event'), {",
  "    sendEvent(event) {\n        this.trackEvent(event);\n        if (this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        if (event.type === 'property-change' && event.name === 'time-pos') {\n            const now = Date.now();\n            if (this.lastTimePosEventAt && now - this.lastTimePosEventAt < 200)\n                return;\n            this.lastTimePosEventAt = now;\n        }\n        this.window.webContents.send(channel('player:event'), {",
  'this.lastTimePosEventAt && now - this.lastTimePosEventAt < 200');
replace('dist/main/mpv-service.js',
  '    sendError(type, error) {\n        if (this.window.isDestroyed())\n            return;',
  '    sendError(type, error) {\n        if (this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;',
  'sendError(type, error) {\n        if (this.window.isDestroyed() || this.window.webContents.isDestroyed())');
replace('dist/main/mpv-service.js',
  '    async renderOneFrame() {\n        if (this.destroyed || this.window.isDestroyed())\n            return;\n        if (this.pipeline === \'shared-texture\') {\n            if (!electron.sharedTexture) {\n                throw new Error(\'Electron sharedTexture API is not available in this runtime\');\n            }\n            if (this.sharedTextureFrameInFlight)\n                return;\n            this.sharedTextureFrameInFlight = true;\n            let imported;\n            try {\n                const textureInfo = this.player.renderSharedTexture(this.renderSize.width, this.renderSize.height);\n                const referencesReleased = new Promise((resolve) => {\n                    imported = electron.sharedTexture.importSharedTexture({\n                        textureInfo,\n                        allReferencesReleased: () => {\n                            this.sharedTextureFrameInFlight = false;\n                            resolve();\n                        },\n                    });\n                });\n                await electron.sharedTexture.sendSharedTexture({\n                    frame: this.window.webContents.mainFrame,\n                    importedSharedTexture: imported,\n                }, this.id);\n                imported.release();\n                await referencesReleased;\n            }\n            catch (error) {\n                this.sharedTextureFrameInFlight = false;\n                imported?.release();\n                throw error;\n            }\n        }',
  "    async renderOneFrame() {\n        if (this.destroyed || this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        if (this.pipeline === 'shared-texture') {\n            if (!electron.sharedTexture) {\n                throw new Error('Electron sharedTexture API is not available in this runtime');\n            }\n            if (this.sharedTextureFrameInFlight)\n                return;\n            this.sharedTextureFrameInFlight = true;\n            let imported;\n            let released = false;\n            let releaseResolve;\n            let abortResolve;\n            const aborted = new Promise((resolve) => { abortResolve = resolve; });\n            this.abortFrameWait = abortResolve;\n            const releaseImported = () => {\n                if (!imported || released)\n                    return;\n                released = true;\n                try {\n                    imported.release();\n                }\n                catch {\n                }\n            };\n            try {\n                const textureInfo = this.player.renderSharedTexture(this.renderSize.width, this.renderSize.height);\n                const referencesReleased = new Promise((resolve) => { releaseResolve = resolve; });\n                imported = electron.sharedTexture.importSharedTexture({\n                    textureInfo,\n                    allReferencesReleased: () => {\n                        releaseResolve?.();\n                    },\n                });\n                const sendPromise = Promise.resolve(electron.sharedTexture.sendSharedTexture({\n                    frame: this.window.webContents.mainFrame,\n                    importedSharedTexture: imported,\n                }, this.id));\n                sendPromise.catch(() => { });\n                const sent = await Promise.race([\n                    sendPromise.then(() => true),\n                    aborted.then(() => false),\n                ]);\n                if (!sent) {\n                    sendPromise.then(releaseImported, releaseImported);\n                    return;\n                }\n                releaseImported();\n                let releaseTimer;\n                try {\n                    await Promise.race([\n                        referencesReleased,\n                        aborted,\n                        new Promise((resolve) => { releaseTimer = setTimeout(resolve, 2000); }),\n                    ]);\n                }\n                finally {\n                    clearTimeout(releaseTimer);\n                }\n            }\n            catch (error) {\n                releaseImported();\n                if (!this.destroyed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed())\n                    throw error;\n            }\n            finally {\n                if (this.abortFrameWait === abortResolve)\n                    this.abortFrameWait = null;\n                this.sharedTextureFrameInFlight = false;\n            }\n        }",
  'this.abortFrameWait = abortResolve;');
replace('dist/main/mpv-service.js',
  '    queueFrame() {\n        this.framePumpPending = true;\n        if (this.framePumpRunning || this.destroyed)\n            return;\n        this.framePumpRunning = true;\n        const pump = (async () => {\n            try {\n                while (this.framePumpPending && !this.destroyed && !this.window.isDestroyed()) {\n                    this.framePumpPending = false;\n                    try {\n                        await this.renderOneFrame();\n                    }\n                    catch (error) {\n                        this.sharedTextureFrameInFlight = false;\n                        this.sendError(\'render-error\', error);\n                    }\n                }\n            }\n            finally {\n                this.framePumpRunning = false;\n                this.framePumpPromise = null;\n                if (this.framePumpPending && !this.destroyed && !this.window.isDestroyed()) {\n                    this.queueFrame();\n                }\n            }\n        })();\n        this.framePumpPromise = pump;\n        void pump;\n    }',
  "    queueFrame() {\n        if (this.destroyed || this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        this.framePumpPending = true;\n        if (this.framePumpRunning || this.destroyed)\n            return;\n        this.framePumpRunning = true;\n        const pump = (async () => {\n            try {\n                while (this.framePumpPending && !this.destroyed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {\n                    this.framePumpPending = false;\n                    try {\n                        await this.renderOneFrame();\n                    }\n                    catch (error) {\n                        this.sharedTextureFrameInFlight = false;\n                        const now = Date.now();\n                        if (this.lastRenderErrorAt && now - this.lastRenderErrorAt < 250)\n                            continue;\n                        this.lastRenderErrorAt = now;\n                        this.sendError('render-error', error);\n                    }\n                }\n            }\n            finally {\n                this.framePumpRunning = false;\n                this.framePumpPromise = null;\n                if (this.framePumpPending && !this.destroyed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {\n                    this.queueFrame();\n                }\n            }\n        })();\n        this.framePumpPromise = pump;\n        void pump;\n    }",
  'if (this.destroyed || this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        this.framePumpPending = true;');
replace('dist/main/mpv-service.js',
  '    queueEvents() {\n        this.eventPumpPending = true;\n        if (this.eventPumpRunning || this.destroyed)\n            return;\n        this.eventPumpRunning = true;\n        queueMicrotask(() => {\n            try {\n                while (this.eventPumpPending && !this.destroyed && !this.window.isDestroyed()) {\n                    this.eventPumpPending = false;\n                    try {\n                        for (const event of this.player.pollEvents())\n                            this.sendEvent(event);\n                    }\n                    catch (error) {\n                        this.sendError(\'event-error\', error);\n                    }\n                }\n            }\n            finally {\n                this.eventPumpRunning = false;\n                if (this.eventPumpPending && !this.destroyed && !this.window.isDestroyed()) {\n                    this.queueEvents();\n                }\n            }\n        });\n    }',
  "    queueEvents() {\n        if (this.destroyed || this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        this.eventPumpPending = true;\n        if (this.eventPumpRunning || this.destroyed)\n            return;\n        this.eventPumpRunning = true;\n        queueMicrotask(() => {\n            try {\n                while (this.eventPumpPending && !this.destroyed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {\n                    this.eventPumpPending = false;\n                    try {\n                        for (const event of this.player.pollEvents())\n                            this.sendEvent(event);\n                    }\n                    catch (error) {\n                        this.sendError('event-error', error);\n                    }\n                }\n            }\n            finally {\n                this.eventPumpRunning = false;\n                if (this.eventPumpPending && !this.destroyed && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {\n                    this.queueEvents();\n                }\n            }\n        });\n    }",
  'if (this.destroyed || this.window.isDestroyed() || this.window.webContents.isDestroyed())\n            return;\n        this.eventPumpPending = true;');
replace('dist/main/mpv-service.js',
  '    attachWindow(window) {\n        this.assertActive();\n        const id = window.webContents.id;\n        if (this.windows.has(id))\n            return;\n        const onClosed = () => {\n            this.windows.delete(id);\n            void this.destroyWindowSessions(window);\n        };\n        this.windows.set(id, { window, onClosed });\n        window.once(\'closed\', onClosed);\n    }\n    async detachWindow(window) {\n        const attached = this.windows.get(window.webContents.id);\n        if (attached) {\n            attached.window.off(\'closed\', attached.onClosed);\n            this.windows.delete(window.webContents.id);\n        }\n        await this.destroyWindowSessions(window);\n    }\n    async dispose() {\n        if (this.disposed)\n            return;\n        this.disposed = true;\n        for (const attached of this.windows.values()) {\n            attached.window.off(\'closed\', attached.onClosed);\n        }',
  "    attachWindow(window) {\n        this.assertActive();\n        const webContents = window.webContents;\n        const id = webContents.id;\n        if (this.windows.has(id))\n            return;\n        const cleanup = () => {\n            window.off('closed', onClosed);\n            try {\n                if (!webContents.isDestroyed())\n                    webContents.off('render-process-gone', onRendererGone);\n            }\n            catch {\n            }\n        };\n        const onClosed = () => {\n            cleanup();\n            this.windows.delete(id);\n            void this.destroyWindowSessions(window, id);\n        };\n        const onRendererGone = (_event, details) => {\n            if (details?.reason === 'clean-exit')\n                return;\n            void this.destroyWindowSessions(window, id);\n        };\n        this.windows.set(id, { window, onClosed, onRendererGone, cleanup });\n        window.once('closed', onClosed);\n        webContents.on('render-process-gone', onRendererGone);\n    }\n    async detachWindow(window) {\n        let id;\n        try {\n            id = window.webContents.id;\n        }\n        catch {\n        }\n        let attached = id === undefined ? undefined : this.windows.get(id);\n        if (!attached) {\n            for (const [key, value] of this.windows) {\n                if (value.window === window) {\n                    attached = value;\n                    id = key;\n                    break;\n                }\n            }\n        }\n        if (attached) {\n            attached.cleanup?.();\n            this.windows.delete(id);\n        }\n        await this.destroyWindowSessions(window, id);\n    }\n    async dispose() {\n        if (this.disposed)\n            return;\n        this.disposed = true;\n        for (const attached of this.windows.values()) {\n            attached.cleanup?.();\n        }",
  'const onRendererGone = (_event, details) => {');
replace('dist/main/mpv-service.js',
  '    async destroyWindowSessions(window) {\n        const ownerWebContentsId = window.webContents.id;\n        const owned = Array.from(this.sessions.values()).filter((session) => session.belongsTo(ownerWebContentsId));\n        await Promise.all(owned.map((session) => session.destroy()));\n    }',
  '    async destroyWindowSessions(window, ownerId) {\n        let ownerWebContentsId = ownerId;\n        if (ownerWebContentsId === undefined) {\n            try {\n                ownerWebContentsId = window.webContents.id;\n            }\n            catch {\n                return;\n            }\n        }\n        const owned = Array.from(this.sessions.values()).filter((session) => session.belongsTo(ownerWebContentsId));\n        await Promise.all(owned.map((session) => session.destroy()));\n    }',
  'async destroyWindowSessions(window, ownerId) {');

// Preload: release imported shared textures without rebuilding Electron's
// renderer IPC binding, and isolate callback failures.
replace('dist/preload/index.cjs',
  '    electron.sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, playerId) => {\n        const frame = importedSharedTexture.getVideoFrame();\n        try {\n            if (!playerId)\n                return;\n            const callbacks = sharedTextureCallbacks.get(playerId);\n            if (!callbacks)\n                return;\n            for (const callback of callbacks) {\n                await callback(frame);\n            }\n        }\n        finally {\n            frame.close();\n            importedSharedTexture.release();\n        }\n    });\n    sharedTextureReceiverRegistered = true;\n}',
  "    electron.sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, playerId) => {\n        let frame;\n        try {\n            frame = importedSharedTexture.getVideoFrame();\n            if (!playerId)\n                return;\n            const callbacks = sharedTextureCallbacks.get(playerId);\n            if (!callbacks)\n                return;\n            for (const callback of callbacks) {\n                try {\n                    await callback(frame);\n                }\n                catch (error) {\n                    console.error('electron-mpv-video frame callback failed:', error);\n                }\n            }\n        }\n        finally {\n            frame?.close();\n            releaseImportedSharedTexture(importedSharedTexture);\n        }\n    });\n    sharedTextureReceiverRegistered = true;\n}\n// Electron 45's importedSharedTexture.release() lazily rebuilds the renderer IPC\n// binding, which replaces the hidden ipcNative event target and cuts off all\n// existing ipcRenderer listeners. Release the texture through subtle.release()\n// and notify the browser through the already-loaded ipcRenderer instead.\nfunction releaseImportedSharedTexture(importedSharedTexture) {\n    const notifyBrowser = () => {\n        try {\n            Promise.resolve(electron.ipcRenderer.invoke('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN', importedSharedTexture.textureId)).catch((error) => {\n                console.error('electron-mpv-video failed to release shared texture:', error);\n            });\n        }\n        catch (error) {\n            console.error('electron-mpv-video failed to notify shared texture release:', error);\n        }\n    };\n    if (importedSharedTexture?.subtle && typeof importedSharedTexture.subtle.release === 'function') {\n        try {\n            importedSharedTexture.subtle.release(notifyBrowser);\n            return;\n        }\n        catch (error) {\n            console.error('electron-mpv-video failed to release shared texture resource:', error);\n            return;\n        }\n    }\n    importedSharedTexture.release();\n}",
  'function releaseImportedSharedTexture');

// Native addon: long-video cache/decoder options, keyframe seeking, safer
// callback lifetimes, and cleanup on failed initialization.
replace('native/mpv-addon/src/mpv_addon.cc',
  '    const char* hwdec = std::getenv("MPV_HWDEC");\n#ifdef _WIN32\n    set_option("hwdec", hwdec && hwdec[0] ? hwdec : "auto-safe");\n#else\n    set_option("hwdec", hwdec && hwdec[0] ? hwdec : "auto-safe");\n#endif\n    set_option("sw-fast", "yes");\n    set_option("vo", "libmpv");',
  '    const char* hwdec = std::getenv("MPV_HWDEC");\n    set_option("hwdec", hwdec && hwdec[0] ? hwdec : "auto-safe");\n    set_option("sw-fast", "yes");\n    set_option("framedrop", "vo");\n    // Local-file cache keeps long, high-bitrate movies smooth across disk or\n    // decode hiccups; the byte caps keep memory use bounded.\n    set_option("cache", "yes");\n    set_option("audio-buffer", "0.5");\n    set_option("demuxer-max-bytes", "256MiB");\n    set_option("demuxer-max-back-bytes", "64MiB");\n    set_option("demuxer-readahead-secs", "30");\n    set_option("vo", "libmpv");',
  'set_option("demuxer-max-back-bytes", "64MiB")');
replace('native/mpv-addon/src/mpv_addon.cc',
  '    double seconds = info[0].As<Napi::Number>().DoubleValue();\n    int ret = command({"seek", std::to_string(seconds), "absolute"});',
  '    double seconds = info[0].As<Napi::Number>().DoubleValue();\n    // Keyframe seeks stay responsive on very long movies where exact seeks\n    // can stall for seconds while decoding from a distant keyframe.\n    int ret = command({"seek", std::to_string(seconds), "absolute+keyframes"});',
  'std::to_string(seconds), "absolute+keyframes"');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  static void on_mpv_render_update(void* ctx) {\n    auto* self = static_cast<MpvPlayer*>(ctx);\n    if (self && self->alive_ && self->update_callback_) {\n      self->update_callback_.NonBlockingCall(call_js_no_args);\n    }\n  }\n\n  static void on_mpv_wakeup(void* ctx) {\n    auto* self = static_cast<MpvPlayer*>(ctx);\n    if (self && self->alive_ && self->event_callback_) {\n      self->event_callback_.NonBlockingCall(call_js_no_args);\n    }\n  }',
  '  static void on_mpv_render_update(void* ctx) {\n    auto* self = static_cast<MpvPlayer*>(ctx);\n    if (!self) return;\n    std::lock_guard<std::mutex> lock(self->callback_mutex_);\n    if (self->alive_ && self->update_callback_) {\n      self->update_callback_.NonBlockingCall(call_js_no_args);\n    }\n  }\n\n  static void on_mpv_wakeup(void* ctx) {\n    auto* self = static_cast<MpvPlayer*>(ctx);\n    if (!self) return;\n    std::lock_guard<std::mutex> lock(self->callback_mutex_);\n    if (self->alive_ && self->event_callback_) {\n      self->event_callback_.NonBlockingCall(call_js_no_args);\n    }\n  }',
  'std::lock_guard<std::mutex> lock(self->callback_mutex_);');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  Napi::Value SetUpdateCallback(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (update_callback_) {\n      update_callback_.Release();\n      update_callback_ = nullptr;\n    }\n    if (info.Length() >= 1 && info[0].IsFunction()) {\n      update_callback_ = Napi::ThreadSafeFunction::New(\n        env,\n        info[0].As<Napi::Function>(),\n        "mpv-render-update",\n        1,\n        1\n      );\n    }\n    return env.Undefined();\n  }\n\n  Napi::Value SetEventCallback(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    if (event_callback_) {\n      event_callback_.Release();\n      event_callback_ = nullptr;\n    }\n    if (info.Length() >= 1 && info[0].IsFunction()) {\n      event_callback_ = Napi::ThreadSafeFunction::New(\n        env,\n        info[0].As<Napi::Function>(),\n        "mpv-event-wakeup",\n        1,\n        1\n      );\n    }\n    return env.Undefined();\n  }',
  '  Napi::Value SetUpdateCallback(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    std::lock_guard<std::mutex> lock(callback_mutex_);\n    if (update_callback_) {\n      update_callback_.Release();\n      update_callback_ = nullptr;\n    }\n    if (info.Length() >= 1 && info[0].IsFunction()) {\n      update_callback_ = Napi::ThreadSafeFunction::New(\n        env,\n        info[0].As<Napi::Function>(),\n        "mpv-render-update",\n        1,\n        1\n      );\n    }\n    return env.Undefined();\n  }\n\n  Napi::Value SetEventCallback(const Napi::CallbackInfo& info) {\n    Napi::Env env = info.Env();\n    std::lock_guard<std::mutex> lock(callback_mutex_);\n    if (event_callback_) {\n      event_callback_.Release();\n      event_callback_ = nullptr;\n    }\n    if (info.Length() >= 1 && info[0].IsFunction()) {\n      event_callback_ = Napi::ThreadSafeFunction::New(\n        env,\n        info[0].As<Napi::Function>(),\n        "mpv-event-wakeup",\n        1,\n        1\n      );\n    }\n    return env.Undefined();\n  }',
  'std::lock_guard<std::mutex> lock(callback_mutex_);\n    if (update_callback_)');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  void cleanup() {\n    alive_ = false;\n    if (handle_) {\n      set_mpv_wakeup_callback(handle_, nullptr, nullptr);\n    }\n    if (render_context_) {\n      set_mpv_render_update_callback(render_context_, nullptr, nullptr);\n    }\n    if (update_callback_) {\n      update_callback_.Release();\n      update_callback_ = nullptr;\n    }\n    if (event_callback_) {\n      event_callback_.Release();\n      event_callback_ = nullptr;\n    }',
  '  void cleanup() {\n    {\n      std::lock_guard<std::mutex> lock(callback_mutex_);\n      alive_ = false;\n      if (update_callback_) {\n        update_callback_.Release();\n        update_callback_ = nullptr;\n      }\n      if (event_callback_) {\n        event_callback_.Release();\n        event_callback_ = nullptr;\n      }\n    }\n    if (handle_) {\n      set_mpv_wakeup_callback(handle_, nullptr, nullptr);\n    }\n    if (render_context_) {\n      set_mpv_render_update_callback(render_context_, nullptr, nullptr);\n    }',
  'alive_ = false;\n      if (update_callback_)');
replace('native/mpv-addon/src/mpv_addon.cc',
  '  std::atomic<bool> alive_ = true;\n  Napi::ThreadSafeFunction update_callback_;\n  Napi::ThreadSafeFunction event_callback_;',
  '  std::atomic<bool> alive_ = true;\n  std::mutex callback_mutex_;\n  Napi::ThreadSafeFunction update_callback_;\n  Napi::ThreadSafeFunction event_callback_;',
  'std::mutex callback_mutex_;\n  Napi::ThreadSafeFunction update_callback_;');
replace('native/mpv-addon/src/mpv_addon.cc',
  '    if (ret < 0) {\n      throw_mpv_error(env, "mpv_initialize", ret);',
  '    if (ret < 0) {\n      cleanup();\n      throw_mpv_error(env, "mpv_initialize", ret);',
  'cleanup();\n      throw_mpv_error(env, "mpv_initialize", ret);');
replace('native/mpv-addon/src/mpv_addon.cc',
  '      if (!init_gl()) {\n        Napi::Error::New(env, "Failed to initialize CGL context")',
  '      if (!init_gl()) {\n        cleanup();\n        Napi::Error::New(env, "Failed to initialize CGL context")',
  'cleanup();\n        Napi::Error::New(env, "Failed to initialize CGL context")');
replace('native/mpv-addon/src/mpv_addon.cc',
  '      if (!init_gl()) {\n        Napi::Error::New(env, "Failed to initialize WGL/D3D11 interop context")',
  '      if (!init_gl()) {\n        cleanup();\n        Napi::Error::New(env, "Failed to initialize WGL/D3D11 interop context")',
  'cleanup();\n        Napi::Error::New(env, "Failed to initialize WGL/D3D11 interop context")');
{
  const file = path.join(root, 'native/mpv-addon/src/mpv_addon.cc');
  let text = fs.readFileSync(file, 'utf8');
  const before = '      if (ret < 0) {\n        throw_mpv_error(env, "mpv_render_context_create(opengl)", ret);';
  const after = '      if (ret < 0) {\n        cleanup();\n        throw_mpv_error(env, "mpv_render_context_create(opengl)", ret);';
  if (!text.includes(after)) {
    if (!text.includes(before)) throw new Error('Cannot patch electron-mpv-video: mpv render context init changed upstream');
    text = text.replaceAll(before, after);
  }
  fs.writeFileSync(file, text);
}
replace('native/mpv-addon/src/mpv_addon.cc',
  '      if (ret < 0) {\n        throw_mpv_error(env, "mpv_render_context_create", ret);',
  '      if (ret < 0) {\n        cleanup();\n        throw_mpv_error(env, "mpv_render_context_create", ret);',
  'cleanup();\n        throw_mpv_error(env, "mpv_render_context_create", ret);');

// Renderer: cache the bind-group layout, fall back from shared-texture to
// WebGL when frame presentation fails, avoid redundant resize IPC, and
// recover from render errors without crashing playback.
replace('dist/renderer/mpv-video.js',
  '        const bindGroup = this.device.createBindGroup({\n            layout: this.pipeline.getBindGroupLayout(0),',
  '        this.bindGroupLayout ||= this.pipeline.getBindGroupLayout(0);\n        const bindGroup = this.device.createBindGroup({\n            layout: this.bindGroupLayout,',
  'this.bindGroupLayout ||=');
replace('dist/renderer/mpv-video.js',
  '    async initialize() {\n        this.canvasRenderer = new Canvas2DRenderer(this.canvas2d);',
  '    async initialize() {\n        this.lastRenderWidth = 0;\n        this.lastRenderHeight = 0;\n        this.canvasRenderer = new Canvas2DRenderer(this.canvas2d);',
  'this.lastRenderWidth = 0;');
replace('dist/renderer/mpv-video.js',
  '        const requestedMode = this.getAttribute(\'render-mode\') ?? this.renderMode;\n        this.renderMode = this.resolveRenderMode(requestedMode);\n        this.player = await window._electronMpvVideo.create({\n            renderMode: this.renderMode,\n            width: this.clientWidth || 960,\n            height: this.clientHeight || 540,\n        });',
  '        const requestedMode = this.getAttribute(\'render-mode\') ?? this.renderMode;\n        this.renderMode = this.resolveRenderMode(requestedMode);\n        const createPlayer = (mode) => window._electronMpvVideo.create({\n            renderMode: mode,\n            width: this.clientWidth || 960,\n            height: this.clientHeight || 540,\n        });\n        try {\n            this.player = await createPlayer(this.renderMode);\n        }\n        catch (sharedError) {\n            if (this.renderMode !== \'shared-texture\')\n                throw sharedError;\n            this.emitError(`Shared texture playback unavailable, switching renderer: ${sharedError instanceof Error ? sharedError.message : String(sharedError)}`);\n            this.renderMode = this.resolveRenderMode(\'webgl\');\n            this.sharedRenderer = null;\n            this.player = await createPlayer(this.renderMode);\n        }',
  'Shared texture playback unavailable, switching renderer:');
replace('dist/renderer/mpv-video.js',
  '                await this.activeSharedRenderer?.drawVideoFrame(frame);',
  '                try {\n                    await this.activeSharedRenderer?.drawVideoFrame(frame);\n                }\n                catch (error) {\n                    this.handleRenderError(error instanceof Error ? error.message : String(error));\n                }',
  'this.handleRenderError(error instanceof Error');
replace('dist/renderer/mpv-video.js',
  '        const ratio = window.devicePixelRatio || 1;\n        const width = Math.max(160, Math.floor(rect.width * ratio));\n        const height = Math.max(90, Math.floor(rect.height * ratio));\n        this.canvasRenderer?.resize(width, height);',
  '        const ratio = window.devicePixelRatio || 1;\n        const width = Math.max(160, Math.floor(rect.width * ratio));\n        const height = Math.max(90, Math.floor(rect.height * ratio));\n        if (this.lastRenderWidth === width && this.lastRenderHeight === height)\n            return;\n        this.lastRenderWidth = width;\n        this.lastRenderHeight = height;\n        this.canvasRenderer?.resize(width, height);',
  'if (this.lastRenderWidth === width && this.lastRenderHeight === height)');
replace('dist/renderer/mpv-video.js',
  '    handlePlayerEvent(event) {\n        if (event.type === \'render-error\' || event.type === \'event-error\') {\n            this.status = event.type;\n            this.emitError(event.data);\n            this.dispatchState();\n            return;\n        }',
  '    handlePlayerEvent(event) {\n        if (event.error) {\n            this.status = \'Error\';\n            this.emitError(event.error);\n            this.dispatchEvent(new CustomEvent(\'mpv-event\', { detail: event }));\n            this.dispatchState();\n            return;\n        }\n        if (event.type === \'render-error\') {\n            this.handleRenderError(event.data);\n            return;\n        }\n        if (event.type === \'event-error\') {\n            this.status = event.type;\n            this.emitError(event.data);\n            this.dispatchState();\n            return;\n        }',
  'if (event.error) {');
replace('dist/renderer/mpv-video.js',
  '    dispatchState() {\n        this.dispatchEvent(new CustomEvent(\'mpv-state\', {',
  '    handleRenderError(message) {\n        const now = Date.now();\n        this.renderErrorTimes = (this.renderErrorTimes || []).filter(time => now - time < 4000);\n        this.renderErrorTimes.push(now);\n        if (this.renderMode === \'shared-texture\' && this.renderErrorTimes.length >= 3) {\n            if (this.renderFallbackPending)\n                return;\n            this.renderFallbackPending = true;\n            this.renderErrorTimes = [];\n            void this.setRenderMode(\'webgl\').catch((error) => {\n                this.status = \'render-error\';\n                this.emitError(error);\n                this.dispatchState();\n            }).finally(() => { this.renderFallbackPending = false; });\n            return;\n        }\n        if (this.renderMode === \'shared-texture\')\n            return;\n        this.status = \'render-error\';\n        this.emitError(message);\n        this.dispatchState();\n    }\n    dispatchState() {\n        this.dispatchEvent(new CustomEvent(\'mpv-state\', {',
  'handleRenderError(message) {');
replace('dist/renderer/mpv-video.js',
  '    emitError(error) {\n        this.dispatchEvent(new CustomEvent(\'mpv-error\', {\n            detail: error instanceof Error ? error.message : String(error),\n        }));\n    }',
  '    emitError(error) {\n        const message = error instanceof Error ? error.message : String(error);\n        const now = Date.now();\n        if (message === this.lastErrorMessage && now - this.lastErrorAt < 1000)\n            return;\n        this.lastErrorMessage = message;\n        this.lastErrorAt = now;\n        this.dispatchEvent(new CustomEvent(\'mpv-error\', { detail: message }));\n    }',
  'if (message === this.lastErrorMessage && now - this.lastErrorAt < 1000)');

