// 入口集成测试：真实 setup + 桩 api（设置/监听/路由/定时器/宿主 core），
// 覆盖一轮采集、去重、时段与额度门禁、间隔绕过、上下文注入、命令、工具鉴权、
// 面板路由、每日小结与记忆、停用清理。外部 HTTP 全部注入，不打真网络。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import module from './index.mjs'
import { dayKey } from './lib/chatlog.mjs'

const noopLog = { info() {}, warn() {}, error() {}, debug() {} }

const BOT_LINE = '作为AI助手，我无法提供此类信息'
const BOT_LINE_2 = '首先，这个问题要分三点。其次，值得注意的是第二点更重要。'
const GOOD_LINE = '笑死，结果我妈说这不就是我吗'
const CHAT_LINE = '结果没想到我妈反手就是一句你还敢顶嘴'

const okJson = (payload) => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })

/** 假 B 站：两个视频，各有一批评论。 */
function fakeFetch(url) {
  const href = String(url)
  if (href.includes('/popular')) {
    return Promise.resolve(okJson({ code: 0, data: { list: [{ aid: 101, bvid: 'BV1MyCWzkE84', title: '甲视频' }, { aid: 102, bvid: 'BV1xx411c7mD', title: '乙视频' }] } }))
  }
  if (href.includes('/reply/main')) {
    const aid = new URL(href).searchParams.get('oid')
    const messages = aid === '101' ? [BOT_LINE, GOOD_LINE, '今天天气不错'] : [BOT_LINE_2]
    return Promise.resolve(okJson({ code: 0, data: { replies: messages.map((message) => ({ content: { message } })) } }))
  }
  if (href.includes('/view')) return Promise.resolve(okJson({ code: 0, data: { aid: 201, bvid: 'BV1MyCWzkE84', title: '逛过的视频' } }))
  return Promise.resolve({ ok: false, status: 404, text: async () => '' })
}

function mkApi(settingsOver = {}, { hour = 10, chatlogRows = [], ownerSessions = ['owner-session'] } = {}) {
  const listeners = new Map()
  const routes = new Map()
  const timers = []
  const commands = []
  let toolFactory = null
  const disposers = []
  const memoryEvents = []
  const sent = []
  let clock = new Date(2026, 0, 2, hour, 0, 0).getTime()

  const dir = mkdtempSync(join(tmpdir(), 'self-learn-index-'))
  const chatlogDir = join(dir, 'chatlog')
  mkdirSync(chatlogDir, { recursive: true })
  if (chatlogRows.length) {
    writeFileSync(join(chatlogDir, `${dayKey(new Date(clock))}.jsonl`), chatlogRows.map((row) => JSON.stringify(row)).join('\n'), 'utf8')
  }

  const settings = { ...module.defaults, ...settingsOver }
  const hooks = {
    fetch: fakeFetch,
    sleep: async () => {},
    now: () => clock,
    chatlogDir,
  }
  const http = {
    query: (req) => (req && req.query) || {},
    body: async (req) => (req && req.body) || {},
    send: (res, status, body, type) => ({ status, body, type, res }),
  }
  const api = {
    log: noopLog,
    settings: () => settings,
    dataDir: (...parts) => join(dir, 'modules-data', 'self-learn', ...parts),
    lib: () => ({ dataDir: (...parts) => join(dir, ...parts) }),
    use: (id) => (id === 'memory' ? { addEvent: (event) => memoryEvents.push(event) } : null),
    core: {
      http,
      chatLog: null,
      hub: { turnHasOwner: (sid) => ownerSessions.includes(sid) },
    },
    on: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => { const list = listeners.get(event) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1) }
    },
    rule: (fn) => { (api._rules || (api._rules = [])).push(fn); return () => {} },
    command: (command) => { commands.push(command); return () => {} },
    tool: (factory) => { toolFactory = factory; return () => {} },
    defineTool: (definition) => definition,
    every: (ms, fn, label) => { timers.push({ ms, fn, label }); return () => {} },
    later: (ms, fn) => { timers.push({ ms, fn, label: 'later' }); return () => {} },
    route: (path, handler) => { routes.set(path, handler); return () => routes.delete(path) },
    onDispose: (fn) => { disposers.push(fn) },
    sendText: (chatId, text) => sent.push({ chatId, text }),
    __selfLearnTestHooks: hooks,
    // 测试驱动
    fire: (event, ...args) => (listeners.get(event) || []).map((fn) => fn(...args)),
    routes,
    timers,
    commands,
    memoryEvents,
    dir,
    setHour: (value) => { clock = new Date(2026, 0, 2, value, 0, 0).getTime() },
    tools: (chat = { kind: 'private', chatId: 'private:1', userId: '1' }, level = 'full') => (toolFactory ? [].concat(toolFactory({ chat, level }) || []) : []),
    runTimers: () => timers.forEach((timer) => timer.fn()),
    disposeAll: () => disposers.forEach((fn) => fn()),
  }
  return api
}

const chatRows = [
  { chatId: 'group:1', who: '阿三', text: CHAT_LINE },
  { chatId: 'group:1', who: 'bot', text: '这个视频表达了创作者对生活的热爱' },
  { chatId: 'group:1', who: '阿三', text: '[图片]' },
]

function cleanup(api) {
  api.disposeAll()
  try { rmSync(api.dir, { recursive: true, force: true }) } catch (error) {}
}

test('一轮采集：B 站评论 + 聊天流水两头收，状态落盘', async () => {
  const api = mkApi({}, { chatlogRows: chatRows })
  const exports = module.setup(api)
  try {
    const result = await exports.runOnce({ reason: '测试' })
    assert.equal(result.ok, true, result.message)
    assert.deepEqual({ bots: result.bots, goods: result.goods, chatLines: result.chatLines }, { bots: 2, goods: 1, chatLines: 1 })

    const state = JSON.parse(readFileSync(join(api.dir, 'modules-data', 'self-learn', 'state.json'), 'utf8'))
    assert.equal(state.runs, 1)
    assert.equal(state.bots, 2)
    assert.equal(state.goods, 1)
    assert.equal(state.chatLines, 1)
    assert.equal(state.errors, 0)
    assert.ok(state.history[0].detail.includes('甲视频'))

    const corpus = exports.corpus.stats()
    assert.equal(corpus.bad, 2)
    assert.equal(corpus.good, 2, 'B 站一条金句 + 聊天流水一条金句')

    // 第二轮（绕开间隔后）同样的样本全部去重，不会越攒越多
    const again = await exports.runOnce({ reason: '再来一轮' })
    assert.equal(again.ok, false)
    assert.ok(again.message.includes('还没到下次'))
    const bypass = api.routes.get('/now')
    const second = await bypass({})
    assert.equal(second.ok, true, second.message)
    assert.deepEqual({ bots: second.bots, goods: second.goods, chatLines: second.chatLines }, { bots: 0, goods: 0, chatLines: 0 })
    assert.equal(exports.corpus.stats().bad, 2)
  } finally {
    cleanup(api)
  }
})

test('门禁：活跃时段、每日额度、上一轮还在跑', async () => {
  const api = mkApi({}, { hour: 3, chatlogRows: chatRows })
  try {
    const exports = module.setup(api)
    const offHours = await exports.runOnce({})
    assert.equal(offHours.ok, false)
    assert.ok(offHours.message.includes('不在活跃时段'))

    api.setHour(10)
    mkdirSync(join(api.dir, 'modules-data', 'self-learn'), { recursive: true })
    const stateFile = join(api.dir, 'modules-data', 'self-learn', 'state.json')
    writeFileSync(stateFile, JSON.stringify({ day: dayKey(new Date(api.__selfLearnTestHooks.now())), runs: 6, bots: 0, goods: 0, chatLines: 0, errors: 0, lastAt: 0, history: [] }), 'utf8')
    const full = await exports.runOnce({})
    assert.equal(full.ok, false)
    assert.ok(full.message.includes('今天跑满了'))
  } finally {
    cleanup(api)
  }
})

test('重入保护：上一轮还没跑完时，第二个触发直接拒绝', async () => {
  let releaseFetch = null
  const api = mkApi({ learnChatlog: false }, {})
  api.__selfLearnTestHooks.fetch = () => new Promise((resolve) => { releaseFetch = resolve })
  try {
    const exports = module.setup(api)
    const first = exports.runOnce({ reason: '第一个' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = await exports.runOnce({ reason: '第二个' })
    assert.equal(second.ok, false)
    assert.ok(second.message.includes('上一轮还在跑'))
    assert.equal(typeof releaseFetch, 'function', '第一轮应该卡在网络上')
    releaseFetch({ ok: false, status: 500, text: async () => '' })
    const settled = await first
    assert.equal(settled.ok, true, '抓不到视频不算失败，这一轮照样记数')
  } finally {
    cleanup(api)
  }
})

test('一次失败不清零当天进度，连错后定时任务自己歇着', async () => {
  const api = mkApi({ learnChatlog: false }, {})
  api.__selfLearnTestHooks.fetch = async () => { throw new Error('网络断了') }
  try {
    // 抓不到视频只记日志，这一轮照样算成功（只是没学到东西）
    const exports = module.setup(api)
    const result = await exports.runOnce({ reason: '断网' })
    assert.equal(result.ok, true)
    assert.deepEqual({ bots: result.bots, goods: result.goods }, { bots: 0, goods: 0 })
    assert.equal(exports.state().runs, 1)
  } finally {
    cleanup(api)
  }
})

test('连错退避：出错先歇 6 小时，过了再自动试，成功后退避清零', async () => {
  const api = mkApi({ learnChatlog: false }, {})
  try {
    const exports = module.setup(api)
    // 第一次真出错：语料库写盘失败（用只读目录模拟不了，这里让 sleep 抛）
    api.__selfLearnTestHooks.sleep = async () => { throw new Error('sleep 炸了') }
    const failed = await exports.runOnce({ reason: '会失败的一轮' })
    assert.equal(failed.ok, false)
    assert.ok(failed.message.includes('sleep 炸了'))
    assert.equal(exports.state().errors, 1)
    assert.ok(exports.state().lastErrorAt > 0)

    // 把连错数拉到门槛，并把最近出错时间设成 1 小时前：定时任务歇着，不跑
    const stateFile = join(api.dir, 'modules-data', 'self-learn', 'state.json')
    const state = JSON.parse(readFileSync(stateFile, 'utf8'))
    mkdirSync(join(api.dir, 'modules-data', 'self-learn'), { recursive: true })
    writeFileSync(stateFile, JSON.stringify({ ...state, errors: 3, lastAt: 0, lastErrorAt: api.__selfLearnTestHooks.now() - 3_600_000 }), 'utf8')
    api.runTimers()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(exports.state().runs, 0, '还在 6 小时退避里，不该再跑')

    // 过 7 小时：自动再试一次，这一轮成功后退避清零
    api.__selfLearnTestHooks.sleep = async () => {}
    writeFileSync(stateFile, JSON.stringify({ ...state, errors: 3, lastAt: 0, lastErrorAt: api.__selfLearnTestHooks.now() - 7 * 3_600_000 }), 'utf8')
    api.runTimers()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(exports.state().errors, 0)
    assert.equal(exports.state().runs, 1)
  } finally {
    cleanup(api)
  }
})

test('上下文注入：两本库轮换着塞，字数有上限，按聊天类型过滤', async () => {
  const api = mkApi({ awakeTo: 24 }, {})
  try {
    const exports = module.setup(api)
    assert.equal(exports.addLine(BOT_LINE, 'bad'), true)
    assert.equal(exports.addLine(BOT_LINE_2, 'bad'), true)
    assert.equal(exports.addLine(GOOD_LINE, 'good'), true)

    const content = [{ type: 'text', text: '她该看到的话' }]
    const [injected] = api.fire('prompt', content, { chat: { kind: 'private', chatId: 'private:1' } })
    assert.equal(injected.length, 2)
    assert.equal(injected[0], content[0], '原来的内容还在，学到的追加在后面')
    const block = injected[1].text
    assert.ok(block.includes('这些别学'))
    assert.ok(block.includes(BOT_LINE.slice(0, 8)))
    assert.ok(block.includes('真人怎么说的'))
    assert.ok(block.includes(GOOD_LINE.slice(0, 8)))

    // 轮换：金句只有 1 条时追加一条，注入条数改成 1 后每轮换着来
    const api2 = mkApi({ injectGood: 1, injectBad: 0 }, {})
    try {
      const exports2 = module.setup(api2)
      exports2.addLine(GOOD_LINE, 'good')
      exports2.addLine('结果没想到我妈反手就是一句你还敢顶嘴', 'good')
      const first = api2.fire('prompt', content, { chat: { kind: 'group', chatId: 'group:1' } })[0][1].text
      const second = api2.fire('prompt', content, { chat: { kind: 'group', chatId: 'group:1' } })[0][1].text
      assert.notEqual(first, second)
      assert.ok(first.includes(GOOD_LINE.slice(0, 8)) !== second.includes(GOOD_LINE.slice(0, 8)))
    } finally {
      cleanup(api2)
    }

    // 字数上限
    const capped = mkApi({ injectMaxChars: 200, injectBad: 6, injectGood: 6 }, {})
    try {
      const exports3 = module.setup(capped)
      for (let i = 0; i < 6; i++) exports3.addLine(`第 ${i} 条反面教材：作为AI助手我无法提供此类信息`, 'bad')
      const text = capped.fire('prompt', content, { chat: { kind: 'private' } })[0][1].text
      assert.ok(text.length <= 201, `注入长度 ${text.length} 超过上限`)
    } finally {
      cleanup(capped)
    }

    // 不注入的情形
    assert.equal(api.fire('prompt', content, { chat: { kind: 'system' } })[0], undefined)
    assert.equal(api.fire('prompt', '不是数组')[0], undefined)
    const offApi = mkApi({ injectWhere: 'off' }, {})
    try {
      const exports4 = module.setup(offApi)
      exports4.addLine(GOOD_LINE, 'good')
      assert.equal(offApi.fire('prompt', content, { chat: { kind: 'private' } })[0], undefined)
    } finally {
      cleanup(offApi)
    }
    const groupOnly = mkApi({ injectWhere: 'group' }, {})
    try {
      const exports5 = module.setup(groupOnly)
      exports5.addLine(GOOD_LINE, 'good')
      assert.equal(groupOnly.fire('prompt', content, { chat: { kind: 'private' } })[0], undefined)
      assert.equal(groupOnly.fire('prompt', content, { chat: { kind: 'group' } })[0].length, 2)
    } finally {
      cleanup(groupOnly)
    }
  } finally {
    cleanup(api)
  }
})

test('命令：/学 状态看进度，/学 立刻学一轮但受间隔限制', async () => {
  const api = mkApi({}, { chatlogRows: chatRows })
  try {
    module.setup(api)
    const command = api.commands.find((item) => item.name === '学')
    assert.ok(command)
    assert.deepEqual(command.aliases, ['自学', 'learn'])
    const status = await command.run('状态')
    assert.ok(status.includes('今天跑了 0/6 轮'))
    assert.ok(status.includes('库里反例 0 条'))

    const learned = await command.run('')
    assert.ok(learned.includes('学了'))
    assert.ok(learned.includes('反例 2'))

    const blocked = await command.run('')
    assert.ok(blocked.includes('还没到下次'))
  } finally {
    cleanup(api)
  }
})

test('工具：自学工具谁都能用，手动收库只认主人', async () => {
  const api = mkApi({}, { chatlogRows: chatRows })
  try {
    const exports = module.setup(api)
    const names = api.tools().map((tool) => tool.name)
    assert.deepEqual(names, ['self_learn_now', 'self_learn_save'])
    assert.deepEqual(api.tools({ kind: 'system' }), [])

    const learnNow = api.tools()[0]
    const learned = await learnNow.execute({})
    assert.equal(learned.ok, true)
    assert.ok(learned.message.includes('反例 2'))

    const save = api.tools()[1]
    const owned = await save.execute({ text: '很高兴为您服务，请问还有什么可以帮您', kind: 'bad' }, { sessionId: 'owner-session' })
    assert.equal(owned.ok, true)
    const duplicate = await save.execute({ text: '很高兴为您服务，请问还有什么可以帮您', kind: 'bad' }, { sessionId: 'owner-session' })
    assert.equal(duplicate.ok, false)
    const denied = await save.execute({ text: '这句话我想收', kind: 'good' }, { sessionId: 'guest-session' })
    assert.equal(denied.ok, false)
    assert.ok(denied.message.includes('只有主人'))
    const badKind = await save.execute({ text: '随便一句', kind: 'weird' }, { sessionId: 'owner-session' })
    assert.equal(badKind.ok, false)
    const tooLong = await save.execute({ text: 'x'.repeat(301), kind: 'good' }, { sessionId: 'owner-session' })
    assert.equal(tooLong.ok, false)
    assert.ok(exports.corpus.stats().bad >= 1)
  } finally {
    cleanup(api)
  }
})

test('面板路由：状态、立即跑、语料库、试判定、小结读写', async () => {
  const api = mkApi({}, { chatlogRows: chatRows })
  try {
    const exports = module.setup(api)
    const state = await api.routes.get('/state')({})
    assert.equal(state.ok, true)
    assert.equal(state.enabled, true)
    assert.equal(state.today.runs, 0)
    assert.equal(state.corpus.bad, 0)
    assert.equal(state.chatlogSource, '聊天记录目录')

    const ran = await api.routes.get('/now')({})
    assert.equal(ran.ok, true)
    assert.equal(ran.today.runs, 1)

    const corpus = await api.routes.get('/corpus')({ query: { kind: 'bad' } })
    assert.equal(corpus.ok, true)
    assert.equal(corpus.items.length, 2)
    assert.ok(corpus.items.every((item) => item.kind === 'bad'))
    assert.equal(corpus.items[0].text.length > 0, true)

    const removed = await api.routes.get('/corpus/del')({ body: { kind: 'bad', text: BOT_LINE } })
    assert.equal(removed.ok, true)
    const badKind = await api.routes.get('/corpus/del')({ body: { kind: 'weird', text: 'x' } })
    assert.equal(badKind.ok, false)

    const verdict = await api.routes.get('/classify')({ body: { text: BOT_LINE } })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.botlike, true)
    const goodVerdict = await api.routes.get('/classify')({ body: { text: GOOD_LINE } })
    assert.equal(goodVerdict.good, true)

    const made = await api.routes.get('/make-report')({})
    assert.equal(made.ok, true)
    assert.ok(made.text.includes('学到的东西'))

    const day = dayKey(new Date(api.__selfLearnTestHooks.now()))
    const reportText = await api.routes.get('/report-text')({ query: { day } })
    assert.equal(reportText.ok, true)
    assert.ok(reportText.text.includes('学到的东西'))
    const missing = await api.routes.get('/report-text')({ query: { day: '2000-01-01' } })
    assert.equal(missing.ok, false)
    const badDay = await api.routes.get('/report-text')({ query: { day: '../etc' } })
    assert.equal(badDay.ok, false)

    const sent = await api.routes.get('/report')({ query: { day } }, {})
    assert.equal(sent.status, 200)
    assert.equal(sent.type, 'text/markdown; charset=utf-8')
    const notFound = await api.routes.get('/report')({ query: { day: '2000-01-01' } }, {})
    assert.equal(notFound.status, 404)
    const invalid = await api.routes.get('/report')({ query: { day: 'nope' } }, {})
    assert.equal(invalid.status, 400)

    // 小结里不出现聊天原文之外的敏感串：这里确认没把整段流水塞进小结
    assert.equal(made.text.includes('[图片]'), false)
    assert.ok(exports.state().runs >= 1)
  } finally {
    cleanup(api)
  }
})

test('每日小结：到点写文件并塞一条记忆，同一天只写一次', async () => {
  const api = mkApi({ reportAt: 23 }, { chatlogRows: chatRows })
  api.setHour(23)
  try {
    module.setup(api)
    api.runTimers()
    await new Promise((resolve) => setTimeout(resolve, 10))

    const day = dayKey(new Date(api.__selfLearnTestHooks.now()))
    const file = join(api.dir, 'modules-data', 'self-learn', 'reports', `${day}.md`)
    assert.equal(existsSync(file), true)
    assert.ok(readFileSync(file, 'utf8').includes('学到的东西'))
    assert.equal(api.memoryEvents.length, 1)
    assert.ok(api.memoryEvents[0].text.startsWith('今天自学了：'))
    assert.deepEqual(api.memoryEvents[0].tags, ['自学'])

    api.runTimers()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(api.memoryEvents.length, 1, '同一天不再重复写')
  } finally {
    cleanup(api)
  }
})

test('停用后不再跑：定时器与主动调用都停', async () => {
  const api = mkApi({}, { chatlogRows: chatRows })
  try {
    const exports = module.setup(api)
    exports.dispose()
    const result = await exports.runOnce({})
    assert.equal(result.ok, false)
    assert.ok(result.message.includes('已经停了'))
    api.runTimers()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(exports.state().runs, 0)
  } finally {
    cleanup(api)
  }
})
