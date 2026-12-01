// qqhub-updater 自测（不联网）：node --test module.test.mjs
import{  test } from 'node:test'
import{  strict as assert } from 'node:assert'
import{  mkdtempSync, readFileSync, existsSync } from 'node:fs'
import{  tmpdir } from 'node:os'
import{  join } from 'node:path'
import{  createHash } from 'node:crypto'

import{  decodeChunked, hasProxyAuth, normalizeProxy, redactProxy } from './lib/net.mjs'
import{  channelLabel, normalizeChannel, pinnedShaOf, shortSha, compareSemver } from './lib/semver.mjs'
import{  mainReleaseEntry } from './lib/releases.mjs'
import{  buildManualCommands, downloadAndVerifyTarball, prepareUpdatePlan } from './lib/updater.mjs'
import mod, {  sanitizeSettingsPatch } from './index.mjs'

const SHA = '9dbe55daba16e539e0dd1a4256ee0427bce7341e'

test('通道：stable / beta / dev 与中文名', () => {
  assert.equal(normalizeChannel('stable'), 'stable')
  assert.equal(normalizeChannel('beta'), 'beta')
  assert.equal(normalizeChannel('开发版'), 'dev')
  assert.equal(normalizeChannel('main'), 'dev')
  assert.equal(normalizeChannel('乱写'), 'stable')
  assert.equal(channelLabel('dev'), '开发版（main）')
  assert.equal(channelLabel('beta'), 'Beta 测试版')
})

test('提交号工具：shortSha / pinnedShaOf', () => {
  assert.equal(shortSha(SHA), '9dbe55d')
  assert.equal(shortSha('abc'), '')
  assert.equal(pinnedShaOf('github:o/r#' + SHA), SHA)
  assert.equal(pinnedShaOf('github:o/r#path:sub&' + SHA), SHA)
  assert.equal(pinnedShaOf('file:/a/b.tgz'), '')
  assert.equal(pinnedShaOf('github:o/r#main'), '')
})

test('代理地址规范化与凭据脱敏', async () => {
  assert.equal(normalizeProxy('http://proxy.example.com:7890'), 'http://proxy.example.com:7890')
  assert.equal(normalizeProxy(' http://proxy.example.com:7890/ '), 'http://proxy.example.com:7890')
  assert.equal(normalizeProxy('socks5://x:1'), '')
  assert.equal(normalizeProxy('http://x:1/path'), '')
  assert.equal(normalizeProxy(''), '')

  const authUrl = new URL('http://proxy.example.com:7890')
  authUrl.username = 'test-user'
  authUrl.password = 'test-placeholder' // pii-scan:ignore
  const withAuth = authUrl.toString().replace(/\/+$/, '')

  assert.equal(normalizeProxy(withAuth), withAuth)
  assert.equal(redactProxy(withAuth), 'http://proxy.example.com:7890')
  assert.equal(hasProxyAuth(withAuth), true)
  assert.equal(hasProxyAuth('http://proxy.example.com:7890'), false)

  const dir = mkdtempSync(join(tmpdir(), 'upd-state-'))
  const instance = mod.setup({
    dataDir: (name) => join(dir, name),
    settings: () => ({ httpProxy: withAuth }),
    config: () => ({ modules: { market: { httpProxy: withAuth } } }),
    route: () => {},
    dsh: { get: () => null },
  })
  const view = await instance.state()
  assert.equal(view.settings.httpProxy, 'http://proxy.example.com:7890')
  assert.equal(view.proxy, 'http://proxy.example.com:7890')
  assert.equal(view.httpProxyHasAuth, true)
  assert.equal(view.proxyHasAuth, true)
})

test('chunked 解码', () => {
  const buf = Buffer.from('4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n')
  assert.equal(decodeChunked(buf).bytes.toString(), 'Wikipedia')
  assert.equal(decodeChunked(buf).done, true)
})

test('mainReleaseEntry：开发版条目带提交与说明', () => {
  const entry = mainReleaseEntry({ ok: true, sha: SHA, shortSha: '9dbe55d', subject: 'fix: x', message: 'fix: x\n\n正文', date: '2026-11-30T00:00:00Z', htmlUrl: 'https://github.com/o/r/commit/' + SHA, version: '1.5.3' }, {  repo: 'o/r', latestReleased: '1.5.7-test.20261129.1' })
  assert.equal(entry.dev, true)
  assert.equal(entry.tag, SHA)
  assert.equal(entry.commit, SHA)
  assert.equal(entry.installable, true)
  assert.match(entry.name, /9dbe55d/)
  assert.match(entry.body, /对比最近正式发布/)
  assert.equal(mainReleaseEntry({ ok: false, error: 'x' }, {  repo: 'o/r' }), null)
})

test('开发版更新计划：按提交装 git，同提交不重复装', async () => {
  const env ={  supported: true, mode: 'tarball', source: 'file:/x/dsh-qq-hub-1.5.7.tgz', pkgName: 'dsh-qq-hub' }
  const release = mainReleaseEntry({ ok: true, sha: SHA, shortSha: '9dbe55d', subject: 's', message: 's', date: '', version: '1.5.3' }, {  repo: 'o/r' })
  const plan = await prepareUpdatePlan({ env, release, currentVersion: '1.5.7-test.20261129.1', repo: 'o/r' })
  assert.equal(plan.ok, true)
  assert.equal(plan.plan.spec, 'github:o/r#' + SHA)
  assert.equal(plan.plan.strategy, 'reinstall')
  assert.equal(plan.plan.dev, true)

  const same = await prepareUpdatePlan({ env: {  ...env, source: 'github:o/r#' + SHA }, release, currentVersion: '1.5.3', repo: 'o/r' })
  assert.equal(same.ok, false)
  assert.match(same.message, /最新提交/)
})

test('设置：代理校验与通道校验', () => {
  const ok = sanitizeSettingsPatch({ httpProxy: ' http://proxy.example.com:7890 ' })
  assert.equal(ok.ok, true)
  assert.equal(ok.patch.httpProxy, 'http://proxy.example.com:7890')
  assert.equal(sanitizeSettingsPatch({ httpProxy: '' }).patch.httpProxy, '')
  assert.equal(sanitizeSettingsPatch({ httpProxy: 'socks5://x:1' }).ok, false)
  assert.equal(sanitizeSettingsPatch({ channel: 'dev' }).patch.channel, 'dev')
  assert.equal(sanitizeSettingsPatch({ channel: 'nightly' }).ok, false)
})

test('手动命令：按平台与 profile 生成', () => {
  const rel ={  tag: SHA, prerelease: true, dev: true, commit: SHA }
  const manual = buildManualCommands({ repo: 'o/r', release: rel, profile: 'web', platform: 'linux' })
  assert.equal(manual.linux, 'dsh plugin --profile web add github:o/r#' + SHA)
  assert.ok(manual.windows.includes('--profile web add github:o/r#'))
  assert.equal(manual.current, manual.linux)
  const win = buildManualCommands({ repo: 'o/r', release: rel, profile: 'desktop', platform: 'win32' })
  assert.equal(win.current, win.windows)
})

test('下载：进度回调 + sha256 校验 + 失败重试', async () => {
  const body = Buffer.alloc(4096, 7)
  const sha = createHash('sha256').update(body).digest('hex')
  let attempts = 0
  let progress = 0
  const fetchImpl = async (url) => {
    attempts++
    if (url.includes('sha256.txt')) {
      return{  ok: true, status: 200, headers: {  get: () => null }, text: async () => sha + '  dsh-qq-hub-9.9.9.tgz\n' }
    }
    if (attempts === 1) throw new Error('模拟网络抖动')
    return {
      ok: true,
      status: 200,
      headers: {  get: (k) => (k === 'content-length' ? String(body.length) : null) },
      body: {  getReader: () => {
        let sent = false
        return{  read: async () => (sent ?{  done: true } : (sent = true, {  done: false, value: body })) }
      } },
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'upd-test-'))
  const release = {
    version: '9.9.9',
    tarballAsset: {  name: 'dsh-qq-hub-9.9.9.tgz', url: 'https://github.com/o/r/releases/download/v9.9.9/dsh-qq-hub-9.9.9.tgz' },
    sha256Asset: {  name: 'sha256.txt', url: 'https://github.com/o/r/releases/download/v9.9.9/sha256.txt' },
  }
  const out = await downloadAndVerifyTarball({ release, downloadDir: dir, fetchImpl, onProgress: (n) =>{  progress = n } })
  assert.equal(out.verifiedSha256, true)
  assert.equal(out.sha256, sha)
  assert.equal(out.bytes, body.length)
  assert.equal(progress, body.length)
  assert.ok(existsSync(out.filePath))
  assert.equal(readFileSync(out.filePath).length, body.length)
})

test('下载：sha256 不匹配要报错', async () => {
  const body = Buffer.alloc(1024, 1)
  const fetchImpl = async (url) => {
    if (url.includes('sha256.txt')) return{  ok: true, status: 200, headers: {  get: () => null }, text: async () => '0'.repeat(64) + '  dsh-qq-hub-9.9.9.tgz\n' }
    return{  ok: true, status: 200, headers: {  get: () => null }, arrayBuffer: async () => body }
  }
  const dir = mkdtempSync(join(tmpdir(), 'upd-test-'))
  const release ={  version: '9.9.9', tarballAsset: {  name: 'dsh-qq-hub-9.9.9.tgz', url: 'https://github.com/o/r/releases/download/v9.9.9/dsh-qq-hub-9.9.9.tgz' }, sha256Asset: {  name: 'sha256.txt', url: 'https://github.com/o/r/releases/download/v9.9.9/sha256.txt' } }
  await assert.rejects(() => downloadAndVerifyTarball({ release, downloadDir: dir, fetchImpl }), /SHA-256/)
})

test('状态视图：从 main 安装时 currentIsDev 为 true（不误标为稳定版）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upd-dev-state-'))
  const pm = {
    listBundles: async () => [{ name: 'dsh-qq-hub', installed: true, version: '1.5.3', source: 'github:lecheng2018/dsh-qq-hub#' + SHA }],
  }
  const instance = mod.setup({
    version: '1.5.3',
    dataDir: (name) => join(dir, name),
    settings: () => ({ channel: 'dev' }),
    config: () => ({}),
    route: () => {},
    dsh: { get: (k) => (k === 'pluginManager' ? pm : null) },
  })
  const view = await instance.state()
  assert.equal(view.currentIsDev, true)
  assert.equal(view.currentIsBeta, false)
  assert.equal(view.currentSha, SHA)
})
