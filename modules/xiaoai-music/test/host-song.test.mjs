import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SONG_DEFAULTS, createLocalSongHook, singEnvironment, singRoot, singVoices, songConfig,
} from '../lib/host/song.mjs';

const fakes = ({ settings = {}, config = {}, dataDir = '' } = {}) => ({
  settings: () => settings,
  config: () => config,
  dataDir: () => dataDir,
});

test('module settings drive the song config when the host has no built-in song', () => {
  const settings = { songRoot: 'D:\\RVC', songVoice: 'mother', neteaseCookie: 'MUSIC_U=abc', songSeparatorModel: 'x.ckpt', songKeepWork: true };
  const config = songConfig(fakes({ settings }));
  assert.equal(config.root, 'D:\\RVC');
  assert.equal(config.voice, 'mother');
  assert.equal(config.neteaseCookie, 'MUSIC_U=abc');
  assert.equal(config.separatorModel, 'x.ckpt');
  assert.equal(config.keepWork, true);
  assert.equal(config.enabled, false);
});

test('host song config still seeds the values and module settings only override explicit fields', () => {
  const host = { enabled: true, root: 'C:\\Aurabot\\rvc', voice: 'host-voice', separatorModel: 'host.ckpt', maxVoiceSec: 60 };
  assert.deepEqual(songConfig(fakes({ config: { song: host } })), { ...SONG_DEFAULTS, ...host });
  const merged = songConfig(fakes({ config: { song: host }, settings: { songRoot: 'E:\\rvc' } }));
  assert.equal(merged.root, 'E:\\rvc');
  assert.equal(merged.voice, 'host-voice');
  assert.equal(merged.maxVoiceSec, 60);
  assert.equal(merged.enabled, true);
});

test('an empty module setting never wipes a value coming from the host config', () => {
  const merged = songConfig(fakes({ config: { song: { root: 'C:\\rvc' } }, settings: { songRoot: '   ', neteaseCookie: '' } }));
  assert.equal(merged.root, 'C:\\rvc');
  assert.equal(merged.neteaseCookie, '');
});

test('singRoot falls back to the shared default location and reads voices from models/', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoai-song-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'models'), { recursive: true });
  await writeFile(join(root, 'models', 'voice-a.pth'), 'pth');
  assert.equal(singRoot(fakes({ settings: { songRoot: root } })), root);
  assert.deepEqual(singVoices(fakes({ settings: { songRoot: root } })).map(item => item.id), ['voice-a']);
});

test('singEnvironment reports the configured root and the missing parts without installing anything', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'xiaoai-song-env-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const environment = singEnvironment(fakes({ settings: { songRoot: root } }));
  assert.equal(environment.root, root);
  assert.equal(environment.ready, false);
  assert.equal(environment.voices, 0);
  assert.equal(environment.parts.python, false);
  assert.ok(Array.isArray(environment.separatorLinks));
});

test('the local hook prefers a host song slot and reports inactive when nothing provides one', async () => {
  const calls = [];
  const host = {
    active: (slot) => slot === 'song',
    call: async (slot, args) => { calls.push([slot, args]); return { file: 'host.wav' }; },
  };
  const hook = createLocalSongHook({ ...fakes(), core: { local: host } });
  assert.equal(hook.active('song'), true);
  assert.equal(hook.active('tts'), false);
  await hook.call('song', { task: 'xiaoai-full-song/v1' });
  assert.deepEqual(calls, [['song', { task: 'xiaoai-full-song/v1' }]]);

  const idle = createLocalSongHook(fakes({ dataDir: join(tmpdir(), 'xiaoai-missing-hook-dir') }));
  assert.equal(idle.active('song'), false);
});

test('without a host slot the local hook loads song-convert.mjs from the module data directory', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'xiaoai-song-hook-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'song-convert.mjs'), 'export default async (args) => ({ kind: "describe", voiceId: args.voiceId })\n', 'utf8');
  const hook = createLocalSongHook(fakes({ dataDir: dir }));
  assert.equal(hook.active('song'), true);
  const result = await hook.call('song', { task: 'xiaoai-full-song/v1', describe: true, voiceId: 'v1' });
  assert.deepEqual(result, { kind: 'describe', voiceId: 'v1' });
  await assert.rejects(() => hook.call('tts', {}), /只提供 song 槽位/);
});

test('a broken module hook is reported instead of silently falling back', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'xiaoai-song-hook-bad-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'song-convert.mjs'), 'export const nope = 1\n', 'utf8');
  const hook = createLocalSongHook(fakes({ dataDir: dir }));
  await assert.rejects(() => hook.call('song', {}), /export default/);
});
