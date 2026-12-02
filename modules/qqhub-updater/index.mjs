// QQ Hub 本体检查更新与自动更新模块（插件商店版）
//
// 功能：
//   - 三条通道：「稳定版（stable）」「Beta 测试版（beta）」「开发版（dev，跟踪 main 最新提交）」
//   - 拉取 GitHub Releases（带 ETag/304 省配额）与完整更新日志，网络受限时自动降级 jsDelivr / 本地 CHANGELOG.md
//   - 出站代理：设置里没填就沿用模块市场代理，直连 30 秒的下载走代理只要 3 秒（lib/net.mjs 的 CONNECT 隧道）
//   - 经 DSH pluginManager 执行一键/自动升级（优先原生 updateBundle，支持 HMR 热重载与失败自动回滚）
//   - 准备阶段有下载进度、失败原因落盘；可选定时自动检查、自动更新（静默时段）与主人私聊通知
//   - 主人命令 /更新（/update）快速查看、切换通道或立即升级

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  channelLabel,
  compareSemver,
  isChannelName,
  isInUpdateWindow,
  isPrerelease,
  normalizeChannel,
  normalizeVersion,
  parseGitHubRepo,
  pinnedShaOf,
  selectForChannel,
  shortSha,
  validateMirrorPrefix,
  validateUpdateWindow,
} from './lib/semver.mjs'
import{  fetchMainCommit, fetchReleases, mainReleaseEntry } from './lib/releases.mjs'
import{  createFetcher, hasProxyAuth, normalizeProxy, redactProxy } from './lib/net.mjs'
import {
  buildManualCommands,
  createStateStore,
  executeUpdatePlan,
  inspectInstallEnvironment,
  prepareUpdatePlan,
} from './lib/updater.mjs'

const MODULE_ID = 'qqhub-updater'
const MODULE_VERSION = '1.1.0'
const DEFAULT_REPO = 'lecheng2018/dsh-qq-hub'
const TICK_MS = 15 * 60 * 1000
const INITIAL_CHECK_DELAY_MS = 15_000
const STALE_UPDATING_MS = 5 * 60 * 1000
const ALLOWED_INTERVAL_HOURS = new Set([1, 3, 6, 12, 24])

const DEFAULTS = Object.freeze({
  channel: 'stable',
  autoCheck: true,
  checkIntervalHours: 6,
  autoUpdate: false,
  autoUpdateWindow: '',
  notifyOwner: true,
  githubMirror: '',
  httpProxy: '',
})

/** 规范化并校验设置补丁，仅允许声明字段。 */
export function sanitizeSettingsPatch(patch, current = DEFAULTS) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, message: '参数格式错误' }
  }
  const next = {}
  if (Object.hasOwn(patch, 'channel')) {
    const raw = String(patch.channel ?? '').trim().toLowerCase()
    if (!isChannelName(raw)) {
      return { ok: false, message: '更新通道只能选择 stable（稳定版）、beta（测试版）或 dev（开发版）' }
    }
    next.channel = normalizeChannel(raw)
  }
  if (Object.hasOwn(patch, 'autoCheck')) {
    next.autoCheck = Boolean(patch.autoCheck)
  }
  if (Object.hasOwn(patch, 'checkIntervalHours')) {
    const h = Number(patch.checkIntervalHours)
    if (!Number.isFinite(h) || h < 1 || h > 168) {
      return { ok: false, message: '检查间隔应在 1～168 小时之间' }
    }
    next.checkIntervalHours = ALLOWED_INTERVAL_HOURS.has(Math.round(h)) ? Math.round(h) : Math.round(h)
  }
  if (Object.hasOwn(patch, 'autoUpdate')) {
    next.autoUpdate = Boolean(patch.autoUpdate)
  }
  if (Object.hasOwn(patch, 'autoUpdateWindow')) {
    const w = validateUpdateWindow(patch.autoUpdateWindow)
    if (!w.ok) return { ok: false, message: w.message }
    next.autoUpdateWindow = w.value
  }
  if (Object.hasOwn(patch, 'notifyOwner')) {
    next.notifyOwner = Boolean(patch.notifyOwner)
  }
  if (Object.hasOwn(patch, 'githubMirror')) {
    const m = validateMirrorPrefix(patch.githubMirror)
    if (!m.ok) return { ok: false, message: m.message }
    next.githubMirror = m.value
  }
  if (Object.hasOwn(patch, 'httpProxy')) {
    const rawProxy = String(patch.httpProxy ?? '').trim()
    if (!rawProxy) {
      next.httpProxy = ''
    } else {
      const normalizedProxy = normalizeProxy(rawProxy)
      if (!normalizedProxy) return { ok: false, message: '代理地址应形如 http://proxy.example.com:7890（只支持 http/https，不能带路径或账号以外的查询参数）' }
      next.httpProxy = normalizedProxy
    }
  }
  return { ok: true, patch: next, merged: { ...DEFAULTS, ...(current || {}), ...next } }
}

/** 读取宿主 package.json（获取包名、版本号、GitHub 仓库）。 */
function readHostPackage(root) {
  if (!root) return null
  const p = join(root, 'package.json')
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

/** 从请求读取 JSON body（兼容宿主 http.body 与单测 mock）。 */
async function readJsonBody(api, req) {
  if (req && req.body && typeof req.body === 'object') return req.body
  if (typeof api?.core?.http?.body === 'function') {
    try { return (await api.core.http.body(req)) || {} } catch { return {} }
  }
  return {}
}

/** 判断 HTTP 方法是否为 POST（或测试未指定 method 时拒绝非 POST）。 */
function isPost(req) {
  return String(req?.method || 'GET').toUpperCase() === 'POST'
}

export default {
  id: 'qqhub-updater',
  name: '版本更新',
  version: '1.1.0',
  api: 1,
  description: '检查并自动更新 QQ Hub 本体，支持稳定版 / Beta 测试版 / 开发版（main）通道、代理下载与可折叠历史更新日志',
  panel: 'panel.js',
  defaults: { ...DEFAULTS },

  setup(api, deps = {}) {
    // 注入的 fetch 优先（单测用）；否则每次请求现算代理，面板改了代理立即生效
    const injectedFetch = deps.fetchImpl || null
    const fetchImpl = (url, options) => (injectedFetch || fetcher())(url, options)
    const nowFn = deps.now || (() => Date.now())
    const scheduleUpdate = deps.scheduleUpdate || ((fn) => {
      const t = setTimeout(fn, 150)
      t.unref?.()
    })

    const hostRoot = api.core?.root || ''
    const hostPkg = readHostPackage(hostRoot)
    const pkgName = String(hostPkg?.name || 'dsh-qq-hub')
    const repo = parseGitHubRepo(hostPkg, DEFAULT_REPO)
    const currentVersion = normalizeVersion(api.version || hostPkg?.version) || String(api.version || hostPkg?.version || '')
    const localChangelogPath = hostRoot ? join(hostRoot, 'CHANGELOG.md') : ''
    const stateFile = api.dataDir('state.json')
    const downloadDir = api.dataDir('downloads')
    const store = createStateStore(stateFile)

    // ---- 出站代理：设置里没填就沿用模块市场的代理（国内直连 GitHub 下载 1.4 MB 要 30 秒，走代理 3 秒） ----
    function resolveProxy() {
      const s = readSettings()
      if (s.httpProxy) return s.httpProxy
      let cfg = {}
      try { cfg = typeof api.config === 'function' ? api.config() : {} } catch (error) { cfg = {} }
      return normalizeProxy(cfg && cfg.modules && cfg.modules.market && cfg.modules.market.httpProxy)
    }

    let fetcherCache = { proxy: '', impl: null }
    function fetcher() {
      const proxy = resolveProxy()
      if (fetcherCache.impl && fetcherCache.proxy === proxy) return fetcherCache.impl
      const built = createFetcher({ proxy, log: api.log })
      fetcherCache = { proxy, impl: built }
      return built
    }

    let state = store.load()
    let disposed = false
    let checkingPromise = null
    let updatingLock = false

    // 启动收敛：如果上次热更新正在进行中、而当前已加载出目标版本，标记完成；超时则清理死锁
    if (state.updating && state.updating.inProgress) {
      const targetVer = normalizeVersion(state.updating.to)
      if (targetVer && currentVersion && compareSemver(currentVersion, targetVer) >= 0) {
        state.lastUpdate = {
          ok: true,
          from: state.updating.from || '',
          to: currentVersion,
          channel: state.updating.channel || 'stable',
          method: state.updating.method || 'DSH 热更新',
          application: 'applied',
          restartRequired: false,
          restored: false,
          finishedAt: nowFn(),
          message: `已更新并热重载到 v${currentVersion}`,
        }
        state.updating = null
        state.lastFailedVersion = ''
        store.save(state)
      } else if (nowFn() - Number(state.updating.startedAt || 0) > STALE_UPDATING_MS) {
        state.updating = null
        store.save(state)
      }
    }

    function readSettings() {
      const raw = typeof api.settings === 'function' ? api.settings() : {}
      const merged = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) }
      merged.channel = normalizeChannel(merged.channel)
      merged.autoCheck = Boolean(merged.autoCheck)
      merged.checkIntervalHours = Math.max(1, Math.min(168, Math.round(Number(merged.checkIntervalHours) || 6)))
      merged.autoUpdate = Boolean(merged.autoUpdate)
      merged.autoUpdateWindow = validateUpdateWindow(merged.autoUpdateWindow).ok ? String(merged.autoUpdateWindow || '').trim() : ''
      merged.notifyOwner = Boolean(merged.notifyOwner)
      merged.githubMirror = validateMirrorPrefix(merged.githubMirror).ok ? String(merged.githubMirror || '').trim() : ''
      merged.httpProxy = normalizeProxy(merged.httpProxy)
      return merged
    }

    function persistSettings(patch) {
      if (typeof api.saveSettings === 'function') {
        api.saveSettings(patch)
        return readSettings()
      }
      if (typeof api.setConfig === 'function') {
        api.setConfig((cur) => ({
          ...(cur || {}),
          ext: {
            ...((cur && cur.ext) || {}),
            [MODULE_ID]: { ...((cur && cur.ext && cur.ext[MODULE_ID]) || {}), ...patch },
          },
        }))
      }
      return readSettings()
    }

    /** 经宿主 Outbox 私聊通知主人（绝不直连 onebot）。 */
    async function notifyOwnerText(text) {
      const cfg = typeof api.config === 'function' ? api.config() : {}
      const s = readSettings()
      if (!s.notifyOwner) return false
      if (!cfg?.enabled || cfg?.dryRun) return false
      const ownerQQ = String(cfg?.ownerQQ || '').trim()
      if (!ownerQQ || typeof api.sendText !== 'function') return false
      try {
        await api.sendText(`private:${ownerQQ}`, text)
        return true
      } catch (error) {
        api.log?.warn?.('通知主人失败：', error?.message || error)
        return false
      }
    }

    /** 当前 profile 名（手动命令用）。 */
    function profileName() {
      const name = String(process.env.DSH_PROFILE || '').trim()
      if (name) return name
      const dir = String(process.env.DSH_PROFILE_DIR || '').trim()
      const parts = dir.split(/[\\/]/).filter(Boolean)
      if (parts.length && parts[parts.length - 2] === 'profiles') return parts[parts.length - 1]
      return 'web'
    }

    /** 开发版通道的目标：main 最新提交（没拉到就返回空）。 */
    function devTarget(env) {
      const betaView = selectForChannel(state.releases, 'beta', currentVersion)
      const entry = mainReleaseEntry(state.main, {
        repo,
        currentVersion,
        latestReleased: (betaView.latest && betaView.latest.version) || '',
      })
      const installedSha = pinnedShaOf(env && env.source)
      if (!entry) return { channel: 'dev', latest: null, history: [], allInChannel: [], relation: 'empty', hasUpdate: false, installedSha }
      const sameCommit = Boolean(installedSha) && installedSha === entry.commit
      const history = betaView.allInChannel
      return {
        channel: 'dev',
        latest: entry,
        history,
        allInChannel: [entry, ...history],
        relation: sameCommit ? 'up-to-date' : 'update-available',
        hasUpdate: !sameCommit,
        installedSha,
      }
    }

    /** 按通道挑目标：稳定版/Beta 看 Releases，开发版看 main 最新提交。 */
    function selectTarget(channel, env) {
      const ch = normalizeChannel(channel)
      if (ch === 'dev') return devTarget(env)
      return selectForChannel(state.releases, ch, currentVersion)
    }

    /** 组装只读面板状态（绝不产生副作用）。 */
    async function buildStateView(overrideChannel) {
      const settings = readSettings()
      const channel = overrideChannel ? normalizeChannel(overrideChannel) : settings.channel
      const env = await inspectInstallEnvironment({ dsh: api.dsh, pkgName })
      const selected = selectTarget(channel, env)
      const stableView = selectForChannel(state.releases, 'stable', currentVersion)
      const betaView = selectForChannel(state.releases, 'beta', currentVersion)
      const devView = devTarget(env)
      const manual = buildManualCommands({ repo, release: selected.latest, profile: profileName() })
      const updating = state.updating && state.updating.inProgress && (nowFn() - Number(state.updating.startedAt || 0) <= STALE_UPDATING_MS)
        ? state.updating
        : null
      const devInfo = state.main && state.main.ok
        ? {
            sha: state.main.sha,
            shortSha: state.main.shortSha,
            subject: state.main.subject,
            version: state.main.version,
            date: state.main.date,
            htmlUrl: state.main.htmlUrl,
            checkedAt: Number(state.main.checkedAt) || 0,
            installedSha: devView.installedSha || '',
            error: '',
          }
        : (state.main && state.main.error ? { error: state.main.error, installedSha: devView.installedSha || '' } : null)

      const installedSha = devView.installedSha || ''
      const knownReleaseMatch = installedSha
        ? (state.releases || []).some((r) => r && !r.dev && (
            (r.targetCommitish && r.targetCommitish.toLowerCase() === installedSha)
            || (r.tag && state.shaCache && String(state.shaCache[r.tag] || '').toLowerCase() === installedSha)
          ))
        : false
      const updatedAsDev = Boolean(
        installedSha
        && state.lastUpdate
        && state.lastUpdate.ok
        && state.lastUpdate.channel === 'dev'
        && String(state.lastUpdate.tag || '').toLowerCase() === installedSha
      )
      const onMainCommit = Boolean(
        installedSha
        && state.main
        && state.main.ok
        && state.main.sha === installedSha
        && !knownReleaseMatch
      )
      const currentIsDev = Boolean(
        updatedAsDev
        || onMainCommit
        || (channel === 'dev' && installedSha && !knownReleaseMatch)
      )

      const rawProxy = resolveProxy()
      const publicSettings = {
        ...settings,
        httpProxy: redactProxy(settings.httpProxy),
      }

      return {
        ok: true,
        repo,
        pkgName,
        currentVersion,
        currentIsBeta: !currentIsDev && isPrerelease(currentVersion, false),
        currentIsDev,
        currentSha: installedSha,
        currentSource: String(env.source || ''),
        settings: publicSettings,
        httpProxyHasAuth: hasProxyAuth(settings.httpProxy),
        env,
        channel: selected.channel,
        channelLabel: channelLabel(selected.channel),
        relation: selected.relation,
        hasUpdate: selected.hasUpdate,
        latest: selected.latest,
        history: selected.history,
        dev: devInfo,
        proxy: redactProxy(rawProxy),
        proxyHasAuth: hasProxyAuth(rawProxy),
        channelSummary: {
          stableLatest: (stableView.latest && stableView.latest.version) || '',
          betaLatest: (betaView.latest && betaView.latest.version) || '',
          devLatest: devView.latest ? devView.latest.shortSha : '',
          devVersion: devView.latest ? devView.latest.version : '',
          stableCount: stableView.allInChannel.length,
          betaCount: betaView.allInChannel.length,
        },
        source: state.source || '',
        warning: state.warning || '',
        lastError: state.lastError || '',
        lastCheckedAt: Number(state.lastCheckedAt) || 0,
        updating,
        lastUpdate: state.lastUpdate || null,
        manual,
      }
    }

    /** 执行一次更新检查，并更新本地持久化缓存。 */
    async function checkNow({ force = false, channel } = {}) {
      if (checkingPromise) return checkingPromise
      const settings = readSettings()
      const targetChannel = channel ? normalizeChannel(channel) : settings.channel
      const minCacheMs = force ? 0 : 2 * 60 * 1000
      if (!force && state.lastCheckedAt && (nowFn() - state.lastCheckedAt) < minCacheMs && state.releases.length) {
        return buildStateView(targetChannel)
      }

      checkingPromise = (async () => {
        const res = await fetchReleases({
          repo,
          cached: { etag: state.etag, source: state.source, releases: state.releases },
          localChangelogPath,
          fetchImpl,
        })
        state.releases = res.releases || []
        state.source = res.source || state.source
        state.warning = res.warning || ''
        if (res.etag) state.etag = res.etag
        if (res.ok) {
          state.lastCheckedAt = nowFn()
          state.lastError = ''
        } else {
          state.lastError = res.error || '检查更新失败'
        }
        // 开发版通道另外拉 main 最新提交（稳定版/Beta 不用，省一次 API 调用）
        if (targetChannel === 'dev'){ 
          const mainOpts ={  repo, fetchImpl }
          const mainInfo = await fetchMainCommit(mainOpts)
          state.main ={  ...mainInfo, checkedAt: nowFn() }
        }
        store.save(state)
        return buildStateView(targetChannel)
      })()

      try {
        return await checkingPromise
      } finally {
        checkingPromise = null
      }
    }

    /**
     * 执行本体升级或显式版本切换。
     * - asyncStart=true（面板请求）：先完成全部前置校验与下载/SHA 解析，落盘 updating 标记后立即返回，
     *   再异步触发 DSH pluginManager，避免 HMR 卸载本体时中断浏览器 HTTP 响应。
     * - asyncStart=false（后台自动更新或单测）：等待执行完成并返回最终结果。
     */
    async function triggerUpdate({
      version = '',
      channel,
      allowDowngrade = false,
      asyncStart = false,
      reason = 'manual',
    } = {}) {
      if (updatingLock || (state.updating && state.updating.inProgress && (nowFn() - Number(state.updating.startedAt || 0) <= STALE_UPDATING_MS))) {
        return { ok: false, message: '已有更新任务正在执行，请稍候完成后再试' }
      }
      const settings = readSettings()
      const ch = channel ? normalizeChannel(channel) : settings.channel
      const env = await inspectInstallEnvironment({ dsh: api.dsh, pkgName })
      if (!env.supported) {
        return { ok: false, message: env.reason || '当前安装环境不支持自动更新', env }
      }

      // 若尚无发布缓存，先即时拉取一次；开发版通道顺便刷新 main 最新提交
      if (!state.releases.length || ch === 'dev') {
        await checkNow({ force: true, channel: ch })
      }
      const selected = selectTarget(ch, env)
      const wanted = version
        ? (selected.allInChannel.find((r) => r.version === normalizeVersion(version) || r.tag === version || r.commit === version)
          || state.releases.find((r) => r.version === normalizeVersion(version) || r.tag === version))
        : selected.latest
      if (!wanted) {
        return { ok: false, message: version ? ('未找到版本 ' + version) : '当前通道暂无可用版本' }
      }

      updatingLock = true
      let prepared
      const progressOpts = { report: null }
      // 下载进度落盘（节流 3 秒），面板能显示「已下载 x / y」而不是干等
      let lastProgressAt = 0
      const expectedBytes = wanted && wanted.tarballAsset ? Number(wanted.tarballAsset.size) || 0 : 0
      const onProgress = (received) => {
        const now = nowFn()
        if (now - lastProgressAt < 3000) return
        lastProgressAt = now
        if (!state.updating) state.updating = { inProgress: true, from: '', to: wanted.version, channel: ch, method: '准备更新', reason, startedAt: now }
        state.updating.stage = 'download'
        state.updating.received = received
        state.updating.total = expectedBytes
        try { store.save(state) } catch (error) {}
      }
      try {
        prepared = await prepareUpdatePlan({
          env,
          release: wanted,
          currentVersion,
          allowDowngrade: Boolean(allowDowngrade),
          repo,
          downloadDir,
          mirrorPrefix: settings.githubMirror,
          shaCache: state.shaCache,
          fetchImpl,
          onProgress,
        })
      } catch (error) {
        updatingLock = false
        const message = '准备更新失败：' + (error && error.message ? error.message : error)
        api.log?.warn?.(message)
        // 把失败原因落盘：面板刷新后仍能看到，不用翻日志
        state.updating = null
        state.lastUpdate = {
          ok: false,
          stage: 'prepare',
          from: selected.installedSha || currentVersion,
          to: wanted.version,
          channel: ch,
          method: '准备更新',
          reason,
          finishedAt: nowFn(),
          message,
        }
        try { store.save(state) } catch (error) {}
        return { ok: false, message, stage: 'prepare' }
      }

      if (!prepared.ok) {
        updatingLock = false
        api.log?.warn?.('更新未开始：' + prepared.message)
        state.updating = null
        state.lastUpdate = {
          ok: false,
          stage: 'prepare',
          from: selected.installedSha || currentVersion,
          to: wanted.version,
          channel: ch,
          method: '准备更新',
          reason,
          finishedAt: nowFn(),
          message: prepared.message,
        }
        try { store.save(state) } catch (error) {}
        return { ok: false, message: prepared.message, stage: 'prepare' }
      }

      const plan = prepared.plan
      if (plan.sha && wanted.tag) {
        state.shaCache[wanted.tag] = plan.sha
      }
      state.updating = {
        inProgress: true,
        from: plan.from,
        to: plan.to,
        tag: plan.tag || '',
        channel: ch,
        method: plan.methodLabel,
        reason,
        stage: 'install',
        startedAt: nowFn(),
      }
      store.save(state)

      const pluginManager = api.dsh?.get?.('pluginManager')
      const hmr = api.dsh?.get?.('hmr')
      const label = channelLabel(ch)

      const run = async () => {
        try {
          const outcome = await executeUpdatePlan({ pluginManager, hmr, pkgName, plan })
          // 重新读取最新磁盘状态再写回（避免覆盖期间其他写入）
          const latestState = store.load()
          latestState.updating = null
          latestState.lastUpdate = { ...outcome, channel: ch, reason }
          if (outcome.ok) {
            latestState.lastFailedVersion = ''
          } else {
            latestState.lastFailedVersion = plan.dev && plan.tag ? plan.tag : plan.to
          }
          store.save(latestState)
          state = latestState
          if (reason === 'auto') {
            const summary = outcome.ok
              ? ('QQ Hub 已自动更新：' + plan.from + ' → ' + plan.to + '（' + label + '）' + (outcome.restartRequired ? '，重启 DSH 后生效' : '，热重载已生效') + '。')
              : ('QQ Hub 自动更新到 ' + plan.to + ' 失败：' + outcome.message)
            await notifyOwnerText(summary)
          }
          return outcome
        } finally {
          updatingLock = false
        }
      }

      if (asyncStart) {
        scheduleUpdate(() => { run().catch((error) => api.log?.warn?.('后台更新执行异常：', error?.message || error)) })
        const targetLabel = plan.tag && ch === 'dev' ? ('提交 ' + shortSha(plan.tag)) : ('v' + plan.to)
        return {
          ok: true,
          started: true,
          from: plan.from,
          to: plan.to,
          channel: ch,
          method: plan.methodLabel,
          hmr: env.hmr,
          message: '已开始更新 QQ Hub：' + plan.from + ' → ' + targetLabel,
        }
      }

      const outcome = await run()
      return outcome
    }

    /** 定时检查与自动更新主循环。 */
    async function tick({ force = false } = {}) {
      if (disposed) return { skipped: 'disposed' }
      const settings = readSettings()
      if (!force && !settings.autoCheck) return { skipped: 'autoCheck-off' }
      const intervalMs = settings.checkIntervalHours * 3600_000
      if (!force && state.lastCheckedAt && (nowFn() - state.lastCheckedAt) < intervalMs) {
        return { skipped: 'within-interval' }
      }

      const view = await checkNow({ force: true, channel: settings.channel })
      if (!view.hasUpdate || !view.latest) return { ok: true, hasUpdate: false }

      const isDev = view.channel === 'dev'
      // 开发版目标用「提交」标识，正式版/Beta 用版本号
      const targetKey = isDev ? (view.latest.commit || view.latest.tag) : view.latest.version
      const targetVer = view.latest.version
      const chLabel = channelLabel(view.channel)
      const targetText = isDev ? ('main 最新提交 ' + shortSha(targetKey)) : ('v' + targetVer)

      // 自动更新：仅升级（永不自动降级），需在允许时段内，且同一失败版本不死循环重试
      if (settings.autoUpdate && view.env?.supported && state.lastFailedVersion !== targetKey) {
        if (isInUpdateWindow(settings.autoUpdateWindow, new Date(nowFn()))) {
          api.log?.info?.('发现 ' + chLabel + ' 新目标 ' + targetText + '，触发自动更新')
          const outcome = await triggerUpdate({
            version: isDev ? targetKey : targetVer,
            channel: settings.channel,
            allowDowngrade: false,
            asyncStart: false,
            reason: 'auto',
          })
          return { ok: outcome.ok, autoUpdated: true, outcome }
        }
      }

      // 不自动更新（或未到静默时段）：同一目标只私聊提醒主人一次
      if (settings.notifyOwner && state.lastNotifiedVersion !== targetKey) {
        const text = isDev
          ? ('QQ Hub 主分支有新提交 ' + shortSha(targetKey) + '（当前 ' + (view.dev && view.dev.installedSha ? shortSha(view.dev.installedSha) : ('v' + currentVersion)) + '）。可在面板「系统 → 版本更新」切到开发版通道一键安装，或回复 /更新 dev 立即更新。')
          : ('QQ Hub 发现新版本 v' + targetVer + '（当前 v' + currentVersion + '，通道：' + chLabel + '）。可在面板「系统 → 版本更新」查看更新日志并一键升级，或回复 /更新 now 立即更新。')
        const sent = await notifyOwnerText(text)
        if (sent) {
          state.lastNotifiedVersion = targetKey
          store.save(state)
        }
      }

      return { ok: true, hasUpdate: true, latest: targetVer, channel: view.channel }
    }

    // ---- 面板 HTTP 路由（/qq-hub/api/ext/qqhub-updater/*）----

    // 只读状态：不触发网络写入或配置修改
    api.route('/state', async () => buildStateView())

    // 手动检查更新
    api.route('/check', async (req) => {
      if (!isPost(req)) return { ok: false, message: '请使用 POST 请求检查更新' }
      const body = await readJsonBody(api, req)
      const ch = body.channel ? normalizeChannel(body.channel) : undefined
      return checkNow({ force: body.force !== false, channel: ch })
    })

    // 保存设置（通道切换、自动检查、自动更新开关、时段、镜像）
    api.route('/config', async (req) => {
      if (!isPost(req)) return { ok: false, message: '请使用 POST 请求保存设置' }
      const body = await readJsonBody(api, req)
      const cur = readSettings()
      const checked = sanitizeSettingsPatch(body, cur)
      if (!checked.ok) return { ok: false, message: checked.message }
      persistSettings(checked.patch)
      if (Object.hasOwn(checked.patch, 'channel') && checked.patch.channel !== cur.channel) {
        // 切换通道时清除上次失败标记，方便用户重试新通道
        state.lastFailedVersion = ''
        store.save(state)
      }
      const view = await buildStateView()
      return { ...view, message: '设置已保存' }
    })

    // 触发升级 / 版本切换
    api.route('/update', async (req) => {
      if (!isPost(req)) return { ok: false, message: '请使用 POST 请求执行更新' }
      const body = await readJsonBody(api, req)
      const version = typeof body.version === 'string' ? body.version.trim() : ''
      const channel = body.channel ? normalizeChannel(body.channel) : undefined
      const allowDowngrade = body.allowDowngrade === true
      return triggerUpdate({
        version,
        channel,
        allowDowngrade,
        asyncStart: body.sync !== true,
        reason: 'manual',
      })
    })

    // ---- 主人 QQ 命令 ----
    if (typeof api.command === 'function') {
      const describe = (v) => {
        const label = channelLabel(v.channel)
        const isDev = v.channel === 'dev'
        const latestText = !v.latest
          ? '暂无'
          : (isDev ? ('main 提交 ' + (v.latest.shortSha || shortSha(v.latest.commit))) : ('v' + v.latest.version))
        const statusText = v.hasUpdate
          ? (isDev
              ? ('发现新的 main 提交 ' + latestText + '！发送 /更新 now 可一键安装。')
              : ('发现新版本 ' + latestText + '！发送 /更新 now 可一键升级。'))
          : v.relation === 'ahead-of-channel'
            ? ('当前版本高于' + label + '最新（' + latestText + '）。')
            : ('当前已是' + label + '最新。')
        const currentText = (isDev || v.currentIsDev) && v.currentSource && pinnedShaOf(v.currentSource)
          ? ('提交 ' + shortSha(pinnedShaOf(v.currentSource)) + '（v' + v.currentVersion + '）')
          : ('v' + v.currentVersion)
        return 'QQ Hub 版本检查（' + label + '）\n当前：' + currentText + '\n通道最新：' + latestText + '\n' + statusText
      }
      const switchTo = async (ch) => {
        persistSettings({ channel: ch })
        const v = await checkNow({ force: true, channel: ch })
        return '已切换到' + channelLabel(ch) + '通道。\n' + describe(v)
      }
      api.command({
        name: '更新',
        aliases: ['update', '检查更新'],
        desc: '检查或更新 QQ Hub 本体：/更新 [check|stable|beta|dev|now]',
        run: async (arg) => {
          const sub = String(arg || '').trim().toLowerCase()
          if (sub === 'stable' || sub === '稳定' || sub === '稳定版') return switchTo('stable')
          if (sub === 'beta' || sub === '测试' || sub === '测试版') return switchTo('beta')
          if (sub === 'dev' || sub === 'main' || sub === '开发' || sub === '开发版') return switchTo('dev')
          if (sub === 'now' || sub === '升级' || sub === '立即更新') {
            const v = await checkNow({ force: true })
            if (!v.hasUpdate || !v.latest) return '当前 v' + v.currentVersion + ' 已是所选通道最新，无需更新。'
            const target = v.channel === 'dev' ? (v.latest.commit || v.latest.tag) : v.latest.version
            const r = await triggerUpdate({ version: target, channel: v.channel, allowDowngrade: false, asyncStart: true, reason: 'command' })
            if (!r.ok) return '更新未启动：' + r.message
            const targetText = v.channel === 'dev' ? ('提交 ' + shortSha(target)) : ('v' + r.to)
            return '已开始更新 QQ Hub：' + r.from + ' → ' + targetText + '，完成后会自动重载。'
          }
          const v = await checkNow({ force: true })
          return describe(v)
        },
      })
    }

    // ---- 定时任务与清理 ----
    if (typeof api.every === 'function') {
      api.every(TICK_MS, () => tick(), 'qqhub-updater-tick')
    }
    if (typeof api.later === 'function') {
      api.later(INITIAL_CHECK_DELAY_MS, () => tick())
    }
    if (typeof api.onDispose === 'function') {
      api.onDispose(() => { disposed = true })
    }

    return {
      version: MODULE_VERSION,
      state: () => buildStateView(),
      check: (opts) => checkNow(opts),
      update: (opts) => triggerUpdate(opts),
      tick: (opts) => tick(opts),
      setChannel: (ch) => {
        const checked = sanitizeSettingsPatch({ channel: ch }, readSettings())
        if (!checked.ok) throw new Error(checked.message)
        return persistSettings(checked.patch)
      },
      dispose: () => { disposed = true },
    }
  },
}
