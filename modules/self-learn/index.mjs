// 自主学习（qq-hub 版）—— 没人叫它，它自己去找「真人怎么说话」的样本，自己筛、自己收、自己用。
//
// 移植自 aureth-labs/dsh-aurabot-qq-mods 的 modules/self-learn（作者 旭光Ⅺ，MIT）。
// 那边它靠 anti-bot 模块做判定和收库；本仓没有 anti-bot，所以判定（lib/classify.mjs）和
// 两本库（lib/corpus.mjs）直接带进来了：采集、判定、注入上下文都由本模块自己完成。
//
// 每一轮：
//   1) 跟着 bili 模块逛过的视频（读双方约定的 modules-data 索引）去 B 站抓评论，不够用热门榜补；
//   2) 读宿主共享聊天流水的最后一段，挑出群友说的实在句子；
//   3) 一次判定两头分：一眼人机的进反面教材，有反转/比喻/自嘲/细节的进金句库；
//   4) 每天到点写一份「今天学了什么」，顺手塞一条记忆。
// 平时不说话、不刷屏：只在活跃时段、有每日额度、失败退避，注进上下文的字数也有上限。

import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBiliClient, chooseVideos, readVisitedVideos } from './lib/bili.mjs'
import { isGoodLine, scoreBot, scoreWit, sanitizeLine } from './lib/classify.mjs'
import { dayKey, isValidDay, readChatLines } from './lib/chatlog.mjs'
import { createCorpus, rotate } from './lib/corpus.mjs'
import { buildReport, readReportFile, writeReportFile } from './lib/report.mjs'

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

const num = (value, fallback, min, max) => {
  const n = Number(value)
  const f = Number.isFinite(n) ? n : fallback
  return Math.min(max, Math.max(min, f))
}

/** 活跃时段判定（支持跨零点）。 */
export function inAwakeWindow(hour, from, to) {
  const a = num(from, 0, 0, 24)
  const b = num(to, 24, 0, 24)
  if (a === b) return true
  const h = num(hour, 0, 0, 23)
  return a < b ? (h >= a && h < b) : (h >= a || h < b)
}

export default {
  id: 'self-learn',
  name: '自主学习',
  version: '1.0.0',
  api: 1,
  description: '定时自己去 B 站（跟着逛过的视频）和聊天流水里找真人怎么说话，自动筛出人机反例和真人金句收进库里，聊天时轮换着学，每天写一份学了什么的小结。',
  panel: 'panel.js',
  defaults: {
    enabled: true,
    learnBili: true,              // 去 B 站评论里找样本
    followBiliShots: true,        // 优先跟着 bili 模块逛过的视频走
    learnChatlog: true,           // 也从聊天流水里学真人怎么说话
    onlyGroupChat: true,          // 只学群聊里别人说的话
    intervalHours: 2,             // 多久跑一轮
    maxRunsPerDay: 6,             // 一天最多几轮
    videosPerRun: 3,              // 一轮看几个视频
    commentsPerVideo: 20,         // 每个视频取多少条评论
    awakeFrom: 8,                 // 活跃时段
    awakeTo: 24,
    quietAfterErrors: 3,          // 连着出错几次就先歇着
    dailyReport: true,            // 每天写一份小结
    reportAt: 23,                 // 几点写
    chatlogMaxChars: 8000,        // 读聊天流水最多读多少字
    injectWhere: 'both',          // both / private / group / off
    injectBad: 3,                 // 每轮塞几条反面教材
    injectGood: 2,                // 每轮塞几条金句
    injectMaxChars: 700,          // 注入内容总字数上限
    botThreshold: 4,              // 判定「一眼人机」的门槛
    goodThreshold: 3,             // 判定「金句」的门槛
    maxBad: 60,                   // 反面教材库上限
    maxGood: 60,                  // 金句库上限
    expireDays: 60,               // 多少天没动过就清掉；0 = 不清
    tellTraits: true,             // 顺便告诉她「什么样的话像人机」
  },
  settings: [
    { key: 'enabled', label: '打开自主学习', type: 'switch', hint: '关掉就完全不自己动' },
    { key: 'learnBili', label: '去 B 站评论里学', type: 'switch' },
    { key: 'followBiliShots', label: '优先学逛过的视频', type: 'switch', hint: '读 bili 模块逛看过的视频；关掉就只按热门榜挑' },
    { key: 'learnChatlog', label: '从聊天流水里学', type: 'switch', hint: '挑群友说的实在句子，不学机器人自己说的' },
    { key: 'onlyGroupChat', label: '只学群聊里的话', type: 'switch', hint: '关掉 = 也看私聊' },
    { key: 'intervalHours', label: '隔多久跑一轮（小时）', type: 'number', min: 0.5, max: 24, step: 0.5 },
    { key: 'maxRunsPerDay', label: '一天最多跑几轮', type: 'number', min: 1, max: 24, step: 1 },
    { key: 'videosPerRun', label: '一轮看几个视频', type: 'number', min: 1, max: 8, step: 1 },
    { key: 'commentsPerVideo', label: '每个视频取多少条评论', type: 'number', min: 5, max: 50, step: 5 },
    { key: 'awakeFrom', label: '从几点开始跑', type: 'number', min: 0, max: 23, step: 1 },
    { key: 'awakeTo', label: '到几点结束', type: 'number', min: 1, max: 24, step: 1 },
    { key: 'quietAfterErrors', label: '连错几次先歇着', type: 'number', min: 1, max: 10, step: 1 },
    { key: 'chatlogMaxChars', label: '读聊天流水上限（字）', type: 'number', min: 1000, max: 50000, step: 1000 },
    { key: 'dailyReport', label: '每天写一份学了什么', type: 'switch' },
    { key: 'reportAt', label: '几点写小结', type: 'number', min: 0, max: 23, step: 1 },
    { key: 'injectWhere', label: '把学到的塞进哪儿的上下文', type: 'select', options: [
      { value: 'both', label: '私聊 + 群聊' },
      { value: 'private', label: '只在私聊' },
      { value: 'group', label: '只在群聊' },
      { value: 'off', label: '不塞（只收集）' },
    ] },
    { key: 'injectBad', label: '每轮参考几条反面教材', type: 'number', min: 0, max: 6, step: 1, hint: '「这些话别那么说」比讲抽象规则有用' },
    { key: 'injectGood', label: '每轮参考几条金句', type: 'number', min: 0, max: 6, step: 1, hint: '学语感，不是抄句子' },
    { key: 'injectMaxChars', label: '注入字数上限', type: 'number', min: 200, max: 2000, step: 100 },
    { key: 'botThreshold', label: '认人机的门槛（越高越严）', type: 'number', min: 2, max: 10, step: 1, hint: '默认 4；6 以上只认特别明显的' },
    { key: 'goodThreshold', label: '金句门槛（越高越挑）', type: 'number', min: 1, max: 10, step: 1, hint: '默认 3' },
    { key: 'maxBad', label: '反面教材库上限', type: 'number', min: 10, max: 200, step: 10 },
    { key: 'maxGood', label: '金句库上限', type: 'number', min: 10, max: 200, step: 10 },
    { key: 'expireDays', label: '多少天后清掉旧条目', type: 'number', min: 0, max: 365, step: 5, hint: '0 = 不自动清' },
    { key: 'tellTraits', label: '顺便告诉她「什么话像人机」', type: 'switch' },
  ],

  setup(api) {
    const hooks = api.__selfLearnTestHooks || {}
    const now = typeof hooks.now === 'function' ? hooks.now : () => Date.now()
    const sleep = (ms) => (typeof hooks.sleep === 'function' ? hooks.sleep(ms) : new Promise((resolve) => setTimeout(resolve, ms)))
    const S = () => api.settings()
    const log = (message) => { try { api.log?.info?.(message) } catch (error) {} }
    const warn = (message) => { try { api.log?.warn?.(message) } catch (error) {} }

    const root = api.dataDir()
    const stateFile = join(root, 'state.json')
    const reportDir = join(root, 'reports')
    // 双方约定的共享路径：bili 模块的截图索引里有它逛过的 bvid/title。文件不在就只是没得跟。
    const shotsFile = api.dataDir('..', 'bili', 'bili-shots', 'index.json')

    const corpus = createCorpus({ dir: root, log: warn })
    const bili = createBiliClient({ fetchImpl: hooks.fetch || globalThis.fetch, log: warn, timeoutMs: hooks.timeoutMs })

    let storeLib = null
    try { storeLib = api.lib?.('core/store.js') || null } catch (error) { storeLib = null }
    const chatlogDir = hooks.chatlogDir || (storeLib?.dataDir ? storeLib.dataDir('chatlog') : join(root, '..', '..', 'chatlog'))
    const chatLog = api.core?.chatLog || null

    let disposed = false
    let busy = false
    const rotation = { bad: 0, good: 0 }

    const today = () => dayKey(new Date(now()))

    // ---------- 状态（过零点自动翻页，只保留历史） ----------
    const emptyState = () => ({
      day: today(), runs: 0, bots: 0, goods: 0, chatLines: 0,
      errors: 0, lastAt: 0, lastError: '', lastErrorAt: 0, reportedDay: '', history: [],
    })

    function loadState() {
      let saved = null
      try { saved = JSON.parse(readFileSync(stateFile, 'utf8')) } catch (error) { saved = null }
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return emptyState()
      const history = Array.isArray(saved.history) ? saved.history.filter((item) => item && typeof item === 'object').slice(0, 40) : []
      if (saved.day !== today()) return { ...emptyState(), history }
      return {
        ...emptyState(),
        ...saved,
        runs: Math.max(0, Math.round(Number(saved.runs) || 0)),
        bots: Math.max(0, Math.round(Number(saved.bots) || 0)),
        goods: Math.max(0, Math.round(Number(saved.goods) || 0)),
        chatLines: Math.max(0, Math.round(Number(saved.chatLines) || 0)),
        errors: Math.max(0, Math.round(Number(saved.errors) || 0)),
        lastAt: Number(saved.lastAt) || 0,
        lastError: String(saved.lastError || '').slice(0, 200),
        lastErrorAt: Number(saved.lastErrorAt) || 0,
        reportedDay: String(saved.reportedDay || ''),
        history,
      }
    }

    function saveState(state) {
      const out = { ...state, history: (Array.isArray(state.history) ? state.history : []).slice(0, 40) }
      try {
        mkdirSync(root, { recursive: true })
        const tmp = `${stateFile}.tmp`
        writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8')
        renameSync(tmp, stateFile)
      } catch (error) {
        warn(`存学习状态失败：${error?.message || error}`)
      }
    }

    // ---------- 判定 + 入库 ----------
    /** 一句样本：人机的进反面库，金句的进金句库。onlyGood 用于聊天流水（只挑好的学）。 */
    function consider(rawText, source, { onlyGood = false } = {}) {
      const text = sanitizeLine(rawText)
      if (!text) return { bad: false, good: false }
      const s = S()
      const bot = scoreBot(text)
      if (!onlyGood && bot.score >= num(s.botThreshold, 4, 2, 10)) {
        const bad = corpus.add('bad', text, {
          why: bot.hits.join('、') || '类似人机',
          score: bot.score,
          source,
          cap: num(s.maxBad, 60, 10, 200),
        })
        return { bad, good: false }
      }
      const wit = scoreWit(text)
      if (wit.score >= num(s.goodThreshold, 3, 1, 10)) {
        const good = corpus.add('good', text, {
          why: wit.hits.join('、') || '挺有意思',
          score: wit.score,
          source,
          cap: num(s.maxGood, 60, 10, 200),
        })
        return { bad: false, good }
      }
      return { bad: false, good: false }
    }

    async function learnFromBili(state, detail) {
      const s = S()
      const perRun = num(s.videosPerRun, 3, 1, 8)
      const videos = await chooseVideos({
        client: bili,
        count: perRun,
        visited: s.followBiliShots ? readVisitedVideos(shotsFile, 6) : [],
        offset: (Number(state.runs) || 0) * perRun,
        log: warn,
      })
      if (!videos.length) { detail.push('B站这轮没拿到视频'); return { bots: 0, goods: 0 } }
      let bots = 0
      let goods = 0
      for (const video of videos) {
        if (disposed) break
        const title = String(video.title || video.bvid || '').slice(0, 24)
        let comments = []
        try {
          comments = await bili.comments(video.aid, num(s.commentsPerVideo, 20, 5, 50))
        } catch (error) {
          warn(`抓《${title}》评论失败：${error?.message || error}`)
        }
        if (!comments.length) continue
        for (const text of comments) {
          const result = consider(text, `B站《${title}》评论`)
          if (result.bad) bots++
          if (result.good) goods++
        }
        detail.push(`《${title}》${comments.length} 条`)
        await sleep(600)   // 别连太快
      }
      return { bots, goods }
    }

    function learnFromChatlog(detail) {
      const s = S()
      const { lines, day, source } = readChatLines({
        dir: chatlogDir,
        chatLog,
        day: today(),
        maxChars: num(s.chatlogMaxChars, 8000, 1000, 50000),
        onlyGroup: Boolean(s.onlyGroupChat),
        log: warn,
      })
      let chatLines = 0
      for (const line of lines) {
        if (consider(line, '聊天里真人说的话', { onlyGood: true }).good) chatLines++
      }
      if (lines.length) detail.push(`聊天流水 ${lines.length} 条（可用，来自${source === 'chatlog' ? '宿主流水' : day}）`)
      return chatLines
    }

    // ---------- 跑一轮 ----------
    async function runOnce({ reason = '定时' } = {}) {
      const s = S()
      if (disposed) return { ok: false, message: '模块已经停了' }
      if (!s.enabled) return { ok: false, message: '模块关着' }
      if (busy) return { ok: false, message: '上一轮还在跑' }
      const startedAt = now()
      const hour = new Date(startedAt).getHours()
      if (!inAwakeWindow(hour, s.awakeFrom, s.awakeTo)) return { ok: false, message: `不在活跃时段（${s.awakeFrom}–${s.awakeTo} 点）` }

      const state = loadState()
      const maxRuns = num(s.maxRunsPerDay, 6, 1, 24)
      if (state.runs >= maxRuns) return { ok: false, message: `今天跑满了（${state.runs}/${maxRuns}）` }
      const interval = num(s.intervalHours, 2, 0.5, 24)
      if (state.lastAt && startedAt - state.lastAt < interval * HOUR_MS) {
        return { ok: false, message: `还没到下次（${interval} 小时一轮）` }
      }

      busy = true
      const detail = []
      let bots = 0
      let goods = 0
      let chatLines = 0
      try {
        if (s.learnBili) {
          const fromBili = await learnFromBili(state, detail)
          bots += fromBili.bots
          goods += fromBili.goods
        }
        if (s.learnChatlog) chatLines = learnFromChatlog(detail)

        state.runs += 1
        state.bots += bots
        state.goods += goods
        state.chatLines += chatLines
        state.lastAt = now()
        state.errors = 0
        state.lastError = ''
        state.history = [{
          at: state.lastAt,
          reason,
          bots,
          goods,
          chatLines,
          ms: Math.max(0, state.lastAt - startedAt),
          detail: detail.join('；').slice(0, 300),
        }, ...state.history].slice(0, 40)
        saveState(state)
        log(`自主学习一轮（${reason}）：人机反例 ${bots}，金句 ${goods}，聊天流水 ${chatLines}${detail.length ? '｜' + detail.join('；') : ''}`)
        return { ok: true, message: `学了：反例 ${bots}，金句 ${goods}，真人发言 ${chatLines}`, bots, goods, chatLines }
      } catch (error) {
        state.errors += 1
        state.lastError = String(error?.message || error).slice(0, 200)
        state.lastErrorAt = now()
        saveState(state)
        warn(`自主学习出错：${state.lastError}`)
        return { ok: false, message: state.lastError }
      } finally {
        busy = false
      }
    }

    // ---------- 每天小结 ----------
    function writeReport(day = today()) {
      const target = isValidDay(day) ? String(day) : today()
      const text = buildReport({ day: target, state: loadState(), settings: S() })
      const written = writeReportFile({ dir: reportDir, day: target, text })
      if (!written.ok) warn(`写小结失败：${written.error}`)
      else log(`今天的学习小结写到 ${written.file}`)
      return { ok: written.ok, text, file: written.file }
    }

    function listReports(limit = 10) {
      try {
        return readdirSync(reportDir)
          .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
          .sort()
          .reverse()
          .slice(0, Math.max(1, Math.round(Number(limit) || 10)))
      } catch (error) {
        return []
      }
    }

    function statusText() {
      const s = S()
      const state = loadState()
      const stats = corpus.stats()
      return `今天跑了 ${state.runs}/${num(s.maxRunsPerDay, 6, 1, 24)} 轮｜反例 ${state.bots}｜金句 ${state.goods}｜真人发言 ${state.chatLines}｜库里反例 ${stats.bad} 条、金句 ${stats.good} 条${state.lastError ? '｜最近出错：' + state.lastError : ''}`
    }

    // ---------- 定时 ----------
    api.every(15 * 60_000, () => {
      if (disposed) return
      const s = S()
      if (!s.enabled) return
      const state = loadState()
      if (state.errors >= num(s.quietAfterErrors, 3, 1, 10)) {
        // 连着出错就先歇 6 小时再试；只歇到零点会白白空掉大半天
        const waited = state.lastErrorAt ? now() - state.lastErrorAt : 0
        if (waited < 6 * HOUR_MS) return
      }
      const hour = new Date(now()).getHours()
      if (s.dailyReport && hour === num(s.reportAt, 23, 0, 23) && state.reportedDay !== today()) {
        const report = writeReport()
        if (report.ok) {
          state.reportedDay = today()
          saveState(state)
          try {
            const memory = api.use?.('memory')
            memory?.addEvent?.({
              text: `今天自学了：${report.text.split('\n').slice(2, 5).join('；')}`,
              tags: ['自学'],
              importance: 0.4,
            })
          } catch (error) {}
        }
        return
      }
      runOnce({ reason: '定时' }).catch((error) => warn(String(error?.message || error)))
    }, '自主学习')

    // 启动 3 分钟后先试一轮（别一加载就冲）
    api.later(3 * 60_000, () => {
      if (disposed) return
      runOnce({ reason: '启动后' }).catch((error) => warn(String(error?.message || error)))
    })

    // 太久没动过的旧条目定期清一清
    api.every(6 * HOUR_MS, () => {
      if (disposed) return
      const days = num(S().expireDays, 60, 0, 365)
      if (days <= 0) return
      const removed = corpus.prune(now() - days * DAY_MS)
      if (removed.bad || removed.good) log(`清掉过期条目：反例 ${removed.bad}、金句 ${removed.good}`)
    }, '自主学习清理')

    // ---------- 主人命令 ----------
    api.command({
      name: '学',
      aliases: ['自学', 'learn'],
      desc: '/学 —— 立刻自学一轮；/学 状态 —— 看今天学了多少',
      run: async (arg) => {
        const value = String(arg ?? '').trim()
        if (value === '状态' || value.toLowerCase() === 'status') return statusText()
        const result = await runOnce({ reason: '主人让学' })
        return result.message || (result.ok ? '学完了' : '没学成')
      },
    })

    // ---------- 工具 ----------
    /**
     * 这次工具调用是不是主人发起的：必须在 execute 里按当前会话算，
     * 工厂只在挂工具清单时跑一次。hub.turnHasOwner(sessionId) 就是「这轮只有主人在说话」。
     */
    function ownerToolCall(exec) {
      const sid = exec?.agent?.session?.id || exec?.session?.id || exec?.sessionId || ''
      const hub = api.core?.hub
      if (!sid || typeof hub?.turnHasOwner !== 'function') return false
      try { return hub.turnHasOwner(sid) === true } catch (error) { return false }
    }

    function addToCorpus(kind, text, why = '') {
      const s = S()
      const target = kind === 'bad' ? 'bad' : 'good'
      const score = target === 'bad' ? scoreBot(String(text ?? '')).score : scoreWit(String(text ?? '')).score
      return corpus.add(target, text, {
        why: String(why || '').slice(0, 80),
        score,
        source: '手动喂的',
        cap: target === 'bad' ? num(s.maxBad, 60, 10, 200) : num(s.maxGood, 60, 10, 200),
      })
    }

    api.tool(({ chat }) => {
      if (disposed || !chat || chat.kind === 'system') return []
      const tools = []
      if (S().enabled) {
        tools.push(api.defineTool({
          name: 'self_learn_now',
          description: '立刻自学一轮：去 B 站抓真人评论样本，顺便从聊天流水里学真人怎么说话。想学点东西、或者主人问「你最近学了啥」时用。',
          properties: {},
          required: [],
          execute: async () => {
            const result = await runOnce({ reason: '她自己去学' })
            return { ok: Boolean(result.ok), message: result.message || '' }
          },
        }))
      }
      tools.push(api.defineTool({
        name: 'self_learn_save',
        description: '把一句值得学的话收进自主学习库：kind 填 good（真人说的好句子）或 bad（一眼就是 AI 的发言，当反面教材）。',
        properties: {
          text: { type: 'string', description: '那句话，不超过 300 字' },
          kind: { type: 'string', description: 'good = 真人金句；bad = 人机反面教材' },
          why: { type: 'string', description: '好在哪儿、像人机在哪儿（可选）' },
        },
        required: ['text', 'kind'],
        execute: async ({ text, kind, why } = {}, exec) => {
          if (!ownerToolCall(exec)) return { ok: false, message: '这条只有主人能让我收' }
          if (typeof text !== 'string' || !text.trim() || text.length > 300) {
            return { ok: false, message: 'text 必须是 1~300 字的字符串' }
          }
          const target = String(kind ?? '').trim()
          if (target !== 'good' && target !== 'bad') return { ok: false, message: 'kind 只能是 good 或 bad' }
          const added = addToCorpus(target, text, why)
          return added
            ? { ok: true, message: target === 'bad' ? '记下了，以后我不这么说' : '收下了，这个劲儿我学学' }
            : { ok: false, message: '这句已经收过了' }
        },
      }))
      return tools
    })

    // ---------- 规则：让她知道有这回事 ----------
    api.rule(() => {
      const s = S()
      if (!s.enabled) return ''
      const lines = [
        '【别像人机】评论区里那种一眼就是 AI 的发言（客服腔、列点总结、标题加粗、表情堆砌、过度客套、一条写成长文），别学它们。',
        '自己说话正常点：想到什么说什么，短句，允许有语气、停顿、半句话。',
      ]
      if (s.tellTraits) lines.push('真人说话会有口癖、会自嘲、会讲具体细节；学的是那个劲儿，不是抄句子。')
      return lines.join('\n')
    })

    // ---------- 上下文：轮换着塞两本库里的话 ----------
    api.on('prompt', (content, info) => {
      if (disposed) return undefined
      if (!Array.isArray(content)) return undefined
      const s = S()
      if (!s.enabled || s.injectWhere === 'off') return undefined
      const kind = info?.chat?.kind
      if (kind === 'system') return undefined
      if (s.injectWhere === 'private' && kind !== 'private') return undefined
      if (s.injectWhere === 'group' && kind !== 'group') return undefined

      const blocks = []
      const bad = rotate(corpus.list('bad'), num(s.injectBad, 3, 0, 6), rotation.bad++)
      if (bad.length) {
        blocks.push([
          '【这些别学】（别人发的 AI 味发言，反面教材）',
          ...bad.map((item, index) => `${index + 1}. 「${item.text.slice(0, 90)}」 ← ${item.why || '类似人机'}`),
          '自己别用这种调子说话。',
        ].join('\n'))
      }
      const good = rotate(corpus.list('good'), num(s.injectGood, 2, 0, 6), rotation.good++)
      if (good.length) {
        blocks.push([
          '【真人怎么说的】下面这些是真人说得有意思的话，感受一下那个劲儿（学语感，别照抄）：',
          ...good.map((item, index) => `${index + 1}. 「${item.text.slice(0, 90)}」`),
        ].join('\n'))
      }
      if (!blocks.length) return undefined

      const cap = num(s.injectMaxChars, 700, 200, 2000)
      let block = blocks.join('\n\n')
      if (block.length > cap) block = block.slice(0, cap) + '…'
      return [...content, { type: 'text', text: block }]
    })

    // ---------- 面板接口 ----------
    function snapshot() {
      const s = S()
      const state = loadState()
      const stats = corpus.stats()
      const interval = num(s.intervalHours, 2, 0.5, 24) * HOUR_MS
      return {
        ok: true,
        enabled: Boolean(s.enabled),
        learnBili: Boolean(s.learnBili),
        followBiliShots: Boolean(s.followBiliShots),
        learnChatlog: Boolean(s.learnChatlog),
        onlyGroupChat: Boolean(s.onlyGroupChat),
        intervalHours: num(s.intervalHours, 2, 0.5, 24),
        maxRunsPerDay: num(s.maxRunsPerDay, 6, 1, 24),
        videosPerRun: num(s.videosPerRun, 3, 1, 8),
        commentsPerVideo: num(s.commentsPerVideo, 20, 5, 50),
        injectWhere: String(s.injectWhere || 'both'),
        busy,
        today: {
          runs: state.runs,
          bots: state.bots,
          goods: state.goods,
          chatLines: state.chatLines,
          errors: state.errors,
          lastError: state.lastError,
          lastErrorAt: state.lastErrorAt,
          lastAt: state.lastAt,
        },
        nextInMinutes: state.lastAt ? Math.max(0, Math.round((interval - (now() - state.lastAt)) / 60_000)) : 0,
        corpus: stats,
        history: state.history.slice(0, 10).map((item) => ({
          at: Number(item.at) || 0,
          reason: String(item.reason || ''),
          bots: Number(item.bots) || 0,
          goods: Number(item.goods) || 0,
          chatLines: Number(item.chatLines) || 0,
          detail: String(item.detail || ''),
        })),
        reports: listReports(10),
        chatlogSource: chatLog ? '宿主流水' : '聊天记录目录',
      }
    }

    async function readBody(req) {
      try {
        const body = await api.core?.http?.body?.(req)
        return body && typeof body === 'object' ? body : {}
      } catch (error) {
        return {}
      }
    }

    api.route('/state', async () => snapshot())

    // 面板点的「现在就学」：绕过间隔限制（每日额度仍然算）
    api.route('/now', async () => {
      const before = loadState().lastAt
      const patched = loadState()
      patched.lastAt = 0
      saveState(patched)
      const result = await runOnce({ reason: '面板点的' })
      if (!result.ok) {
        const after = loadState()
        after.lastAt = before
        saveState(after)
      }
      return {
        ...snapshot(),
        ok: Boolean(result.ok),
        message: result.message || '',
        bots: Number(result.bots) || 0,
        goods: Number(result.goods) || 0,
        chatLines: Number(result.chatLines) || 0,
      }
    })

    api.route('/make-report', async () => {
      const report = writeReport()
      return { ok: report.ok, text: report.text, file: report.file }
    })

    api.route('/report', async (req, res) => {
      const query = api.core?.http?.query?.(req) || {}
      const day = String(query.day ?? '') || today()
      const http = api.core?.http
      if (!isValidDay(day)) return http?.send?.(res, 400, '日期要写成 YYYY-MM-DD', 'text/plain; charset=utf-8')
      const text = readReportFile({ dir: reportDir, day })
      if (!text) return http?.send?.(res, 404, '这天还没写小结', 'text/plain; charset=utf-8')
      return http?.send?.(res, 200, text, 'text/markdown; charset=utf-8')
    })

    api.route('/report-text', async (req) => {
      const query = api.core?.http?.query?.(req) || {}
      const day = String(query.day ?? '') || today()
      if (!isValidDay(day)) return { ok: false, message: '日期要写成 YYYY-MM-DD' }
      const text = readReportFile({ dir: reportDir, day })
      return text ? { ok: true, day, text } : { ok: false, day, message: '这天还没写小结' }
    })

    api.route('/corpus', async (req) => {
      const query = api.core?.http?.query?.(req) || {}
      const kind = String(query.kind ?? '')
      const limit = num(query.limit, 20, 1, 100)
      const pick = (name) => corpus.list(name).slice(0, limit).map((item) => ({ ...item, kind: name }))
      if (kind === 'bad' || kind === 'good') return { ok: true, items: pick(kind), stats: corpus.stats() }
      const items = [...pick('bad'), ...pick('good')].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      return { ok: true, items: items.slice(0, limit), stats: corpus.stats() }
    })

    api.route('/corpus/del', async (req) => {
      const body = await readBody(req)
      const kind = String(body.kind ?? '')
      if (kind !== 'bad' && kind !== 'good') return { ok: false, message: 'kind 只能是 bad 或 good' }
      const removed = corpus.remove(kind, String(body.text ?? ''))
      return { ok: removed, message: removed ? '删掉了' : '没找到这一条', stats: corpus.stats() }
    })

    api.route('/classify', async (req) => {
      const body = await readBody(req)
      const text = String(body.text ?? '').slice(0, 400)
      const s = S()
      const bot = scoreBot(text)
      const wit = scoreWit(text)
      return {
        ok: true,
        botScore: bot.score,
        botHits: bot.hits,
        botlike: bot.score >= num(s.botThreshold, 4, 2, 10),
        witScore: wit.score,
        witHits: wit.hits,
        good: wit.score >= num(s.goodThreshold, 3, 1, 10),
      }
    })

    function dispose() {
      disposed = true
    }

    api.onDispose?.(dispose)
    const sources = [S().learnBili ? 'B站' : '', S().learnChatlog ? '聊天流水' : ''].filter(Boolean).join('+')
    log(`自主学习就位：${sources || '（什么来源都没开）'}｜${S().intervalHours} 小时一轮，一天最多 ${S().maxRunsPerDay} 轮`)

    return {
      version: '1.0.0',
      runOnce,
      writeReport,
      status: statusText,
      state: loadState,
      snapshot,
      corpus: { list: corpus.list, remove: corpus.remove, stats: corpus.stats },
      classify: {
        scoreBot,
        scoreWit,
        isBotlike: (text) => scoreBot(text).score >= num(S().botThreshold, 4, 2, 10),
        isGoodLine,
      },
      addLine: (text, kind = 'good', why = '') => addToCorpus(kind, text, why),
      dispose,
    }
  },
}
