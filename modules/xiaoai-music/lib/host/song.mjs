// 翻唱运行环境：把 AuraBot 内置 song 模块里本模块用到的部分收进模块本体。
// 目标宿主（dsh-qq-hub）1.4.0-beta.4 起已移除内置 song，翻唱配置与音色目录改由本模块设置承载。
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSongStudio, defaultRoot, listVoices, pathsOf } from '../songs/studio.mjs';

const quiet = { info() {}, warn() {}, debug() {} };

/** 与 AuraBot 内置 song 配置同名的默认值（只保留本模块实际读取的键）。 */
export const SONG_DEFAULTS = Object.freeze({
  enabled: false,
  root: '',
  voice: '',
  pitch: 0,
  neteaseCookie: '',
  separatorModel: 'model_bs_roformer_ep_317_sdr_12.9755.ckpt',
  maxVoiceSec: 120,
  clipStart: 'auto',
  vocalVolume: 1,
  instVolume: 0.8,
  keepWork: false,
  pypiMirror: 'auto',
});

const text = (value, fallback = '') => typeof value === 'string' ? value.trim() : fallback;

/**
 * 模块设置 → `createSongStudio` 读取的 `{ song }` 形状。
 *
 * 宿主配置里仍有 `song` 段时（AuraBot 等）以它打底，本模块设置只覆盖用户显式填过的键；
 * 目标宿主没有这段配置时，则完全由模块设置提供。
 */
export function songConfig(api) {
  const host = api.config?.()?.song;
  const settings = api.settings?.() || {};
  const merged = { ...SONG_DEFAULTS, ...(host && typeof host === 'object' && !Array.isArray(host) ? host : {}) };
  const separatorModel = text(settings.songSeparatorModel);
  if (settings.songEnabled === true) merged.enabled = true;
  if (text(settings.songRoot)) merged.root = text(settings.songRoot);
  if (text(settings.songVoice)) merged.voice = text(settings.songVoice);
  if (String(settings.neteaseCookie || '')) merged.neteaseCookie = String(settings.neteaseCookie);
  if (separatorModel) merged.separatorModel = separatorModel;
  if (settings.songKeepWork === true) merged.keepWork = true;
  if (text(settings.songPypiMirror)) merged.pypiMirror = text(settings.songPypiMirror);
  return merged;
}

/** 翻唱环境根目录：设置留空就用与 AuraBot 相同的默认位置。 */
export function singRoot(api) {
  return songConfig(api).root || defaultRoot();
}

/** 环境根目录下的可用音色：[{id, pth, index}]。 */
export function singVoices(api) {
  return listVoices(pathsOf(singRoot(api)).models);
}

function studioFor(api, options = {}) {
  return createSongStudio({
    getConfig: () => ({ song: songConfig(api) }),
    log: quiet,
    workDir: '',
    ...options,
    sendVoiceFile: async () => { throw new Error('状态检查不向 QQ 发送文件'); },
  });
}

/** 环境各部件是否就绪（面板只读展示，不做安装）。 */
export function singEnvironment(api) {
  const root = singRoot(api);
  const status = studioFor(api).status();
  return {
    root,
    ready: Boolean(status.ready),
    parts: status.parts || {},
    voice: status.voice || '',
    voices: listVoices(pathsOf(root).models).length,
    separatorModel: status.separatorModel === true,
    separatorLinks: Array.isArray(status.separatorLinks) ? status.separatorLinks : [],
  };
}

/**
 * 本地整曲钩子。
 *
 * 宿主「本地接口」仍支持 `song` 槽位时（AuraBot 等）直接用宿主实现；
 * 目标宿主没有这个槽位，就在模块数据目录读用户自己的 `song-convert.mjs`。
 * 两种方式对模块其他部分暴露同一个 `{ active(slot), call(slot, args) }`。
 */
export function createLocalSongHook(api, { dir } = {}) {
  const root = dir || api.dataDir?.() || '';
  const host = api.core?.local;
  const file = () => join(root, 'song-convert.mjs');
  const hostActive = (slot) => {
    try { return host?.active?.(slot) === true; } catch { return false; }
  };
  const moduleActive = () => Boolean(root) && existsSync(file());
  return {
    file,
    active: (slot) => slot === 'song' && (hostActive(slot) || moduleActive()),
    async call(slot, args) {
      if (slot !== 'song') throw new Error('本地接口只提供 song 槽位。');
      if (hostActive(slot)) return host.call(slot, args);
      if (!moduleActive()) throw new Error('本地整曲钩子未开启：请在模块数据目录放好 song-convert.mjs');
      const module = await import(pathToFileURL(file()).href + '?v=' + statSync(file()).mtimeMs);
      const run = module.default || module.run;
      if (typeof run !== 'function') throw new Error('song-convert.mjs 里没有 export default 函数');
      return run(args);
    },
  };
}

/** 语音对话换声用：一个带 convertSpeech/status 的 song 服务。 */
export function createSongService(api, { log = quiet, workDir = '' } = {}) {
  const local = createLocalSongHook(api);
  const studio = studioFor(api, { log, workDir, local });
  return {
    status: () => studio.status(),
    search: (query) => studio.search(query),
    account: () => studio.account(),
    convertSpeech: (input, options) => studio.convertSpeech(input, options),
    importModels: (filename, buffer) => studio.importModels(filename, buffer),
    separatorLinks: () => studio.separatorLinks(),
    local,
  };
}
