// GitHub 助手单测：假 api + mock fetch，不联网、不发真消息。
// 覆盖：命令接管、三档状态卡、冷却、权限、首次巡检只记账、CI/待审/@ 去重、免打扰、token 不回显、到点巡检。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import def from './index.mjs'

const OWNER = '10000001'
const OTHER = '30000003'
const GROUP = '44444444'
const REPO = 'acme/widget'
const NOW = new Date().toISOString()

const repoInfo = {
  full_name: REPO,
  private: false,
  description: '一个小工具',
  default_branch: 'main',
  open_issues_count: 5,
  stargazers_count: 12,
  pushed_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
}

const commitInfo = {
  sha: 'abcdef1234567890',
  commit: { message: 'feat: 加个按钮\n\n详细说明', author: { name: 'HDB', date: NOW } },
  author: { login: 'HDB-Studio' },
}

const pull = (patch = {}) => ({
  id: 11, number: 7, title: '修好打包', user: { login: 'alice' }, html_url: `https://github.com/${REPO}/pull/7`, ...patch,
})

const run = (patch = {}) => ({
  id: 1, name: 'tests', conclusion: 'success', status: 'completed',
  run_number: 3, head_branch: 'main', created_at: NOW,
  html_url: `https://github.com/${REPO}/actions/runs/1`, ...patch,
})

/** 按去掉域名和查询串的路径路由；handler 可以是响应体，也可以是 () => 响应体 / { status, body }。 */
function mockFetch(routes = {}) {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    const path = href.replace('https://api.github.com', '')
    const base = path.split('?')[0]
    calls.push({ href, path: base, query: path.includes('?') ? path.slice(path.indexOf('?')) : '', headers: options.headers || {} })
    const handler = routes[base] ?? routes[path]
    if (handler === undefined) return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) }
    const value = typeof handler === 'function' ? handler(path) : handler
    if (value && value.status && value.status >= 400) {
      return { ok: false, status: value.status, json: async () => value.body || { message: 'error' } }
    }
    return { ok: true, status: 200, json: async () => value }
  }
  return calls
}

const statusRoutes = (extra = {}) => ({
  [`/repos/${REPO}`]: repoInfo,
  [`/repos/${REPO}/commits/main`]: commitInfo,
  [`/repos/${REPO}/actions/runs`]: { workflow_runs: [run()] },
  [`/repos/${REPO}/pulls`]: [pull()],
  [`/repos/${REPO}/releases/latest`]: { tag_name: 'v1.0.0' },
  ...extra,
})

function makeEnv({ settings = {}, config = {} } = {}) {
  delete process.env.GITHUB_TOKEN
  const dir = mkdtempSync(join(tmpdir(), 'qqhub-gh-assistant-'))
  const current = { ...def.defaults, repos: REPO, ...settings }
  const sent = []
  const replies = []
  const logs = []
  const listeners = {}
  let every = null

  const api = {
    settings: () => current,
    dataDir: (name = '') => join(dir, name),
    every: (ms, fn, label) => { every = { ms, fn, label }; return () => {} },
    on: (name, fn) => { (listeners[name] = listeners[name] || []).push(fn) },
    config: () => ({ ownerQQ: OWNER, enabled: true, dryRun: false, allow: { private: [OWNER], groups: [GROUP] }, ...config }),
    isOwner: (userId) => String(userId) === OWNER,
    sendText: async (chatId, text) => { sent.push({ chatId, text }) },
    reply: async (msg, text) => { replies.push({ chatId: msg.chatId, text }) },
    log: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      error: (...args) => logs.push(['error', ...args]),
      debug: (...args) => logs.push(['debug', ...args]),
    },
  }

  const service = def.setup(api)
  const emit = async (msg) => Promise.all((listeners.message || []).map((fn) => fn(msg)))
  return { api, dir, every, emit, sent, replies, logs, poll: service.poll, settings: () => current }
}

const message = (patch = {}) => ({
  kind: 'private', chatId: `private:${OWNER}`, userId: OWNER, groupId: '', role: '',
  text: '', messageId: '1', nickname: '主人', ...patch,
})

const groupMessage = (patch = {}) => message({ kind: 'group', chatId: `group:${GROUP}`, groupId: GROUP, userId: OTHER, ...patch })

const shanghaiHour = () => Number(new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23',
}).format(new Date()))

test('注册了 1 分钟巡检和消息钩子', () => {
  const env = makeEnv()
  assert.equal(typeof env.poll, 'function')
  assert.equal(env.every.ms, 60_000)
  assert.equal(env.every.label, 'GitHub 助手巡检')
  assert.equal(typeof env.every.fn, 'function')
})

test('普通聊天不接管', async () => {
  const env = makeEnv()
  const result = await env.emit(message({ text: '今天吃啥' }))
  assert.deepEqual(result, [false])
  assert.equal(env.replies.length, 0)
})

test('群里 #项目 按别名查 normal 档，带提交和 PR 数', async () => {
  const calls = mockFetch(statusRoutes())
  const env = makeEnv({ settings: { groupRepos: `widget=${REPO}`, groupDetail: 'normal' } })
  const result = await env.emit(groupMessage({ text: '#项目 widget' }))
  assert.equal(result[0], true)
  assert.equal(calls.length, 4, '仓库信息 + 提交 + CI + PR（normal 不查 release）')
  const text = env.replies[0].text
  assert.equal(env.replies[0].chatId, `group:${GROUP}`)
  assert.match(text, /acme\/widget/)
  assert.match(text, /CI: 通过（main）/)
  assert.match(text, /最新提交: abcdef1 feat: 加个按钮/)
  assert.match(text, /开放: PR 1 · Issue 4 · Star 12/)
  assert.doesNotMatch(text, /待合并 PR/, 'normal 档不列 PR 标题')
})

test('detail 档追加待合并 PR、最近 CI 和 Release', async () => {
  mockFetch(statusRoutes())
  const env = makeEnv({ settings: { groupRepos: REPO, groupDetail: 'detail' } })
  await env.emit(groupMessage({ text: '/项目' }))
  const text = env.replies[0].text
  assert.match(text, /待合并 PR:/)
  assert.match(text, /#7 修好打包（@alice）/)
  assert.match(text, /最新发布: v1\.0\.0/)
  assert.match(text, /最近 CI: 通过 tests/)
})

test('brief 档不查 PR，也不显示提交', async () => {
  const calls = mockFetch(statusRoutes())
  const env = makeEnv({ settings: { groupRepos: REPO, groupDetail: 'brief' } })
  await env.emit(groupMessage({ text: '#项目' }))
  assert.doesNotMatch(env.replies[0].text, /最新提交/)
  assert.equal(calls.filter((call) => call.path.includes('/pulls')).length, 0)
})

test('群里一个仓库没写别名也能查；未知别名给出可查列表', async () => {
  mockFetch(statusRoutes())
  const env = makeEnv({ settings: { groupRepos: REPO } })
  await env.emit(groupMessage({ text: '#项目' }))
  assert.match(env.replies[0].text, /CI: 通过/)

  const wrong = makeEnv({ settings: { groupRepos: REPO } })
  await wrong.emit(groupMessage({ text: '#项目 不存在' }))
  assert.match(wrong.replies[0].text, /没有「不存在」这个项目。能查的：widget/)
})

test('群查询有冷却时间', async () => {
  mockFetch(statusRoutes())
  const env = makeEnv({ settings: { groupRepos: REPO, groupCooldown: 60 } })
  const msg = groupMessage({ text: '#项目' })
  await env.emit(msg)
  assert.equal(env.replies.length, 1)
  const second = await env.emit(msg)
  assert.equal(second[0], true, '冷却期内也接管，避免她再答一遍')
  assert.equal(env.replies.length, 1)
})

test('私聊只有主人能用；非主人不联网', async () => {
  globalThis.fetch = async () => { throw new Error('不该联网') }
  const env = makeEnv()
  await env.emit(message({ userId: OTHER, chatId: `private:${OTHER}`, text: '#项目' }))
  assert.match(env.replies[0].text, /只有主人/)
})

test('第一次巡检只记账，之后 CI 失败只提醒一次', async () => {
  let failing = false
  mockFetch({
    [`/repos/${REPO}/actions/runs`]: () => ({ workflow_runs: [run({ id: failing ? 2 : 1, conclusion: failing ? 'failure' : 'success' })] }),
  })
  const env = makeEnv({ settings: { notifyReview: false, notifyMention: false } })

  await env.poll()
  assert.equal(env.sent.length, 0, '首次只记录现状')

  failing = true
  await env.poll()
  assert.equal(env.sent.length, 1)
  assert.equal(env.sent[0].chatId, `private:${OWNER}`)
  assert.match(env.sent[0].text, /\[CI 失败\] acme\/widget · tests/)

  await env.poll()
  assert.equal(env.sent.length, 1, '同一条 run 不重复提醒')

  const state = JSON.parse(readFileSync(join(env.dir, 'state.json'), 'utf8'))
  assert.equal(state.repos[REPO].seeded, true)
  assert.deepEqual(state.repos[REPO].ci, ['1', '2'])
})

test('待审 PR 和 @ 提醒汇总成一条私聊', async () => {
  const phase = { value: 0 }
  mockFetch({
    '/user': { login: 'HDB-Studio' },
    [`/repos/${REPO}/pulls`]: () => [{ ...pull({ id: 20 + phase.value, requested_reviewers: [{ login: 'hdb-studio' }] }) }],
    '/search/issues': () => ({
      items: [{ id: 30 + phase.value, number: 9, title: '@HDB-Studio 这个怎么弄', user: { login: 'carol' }, html_url: `https://github.com/${REPO}/issues/9` }],
    }),
  })
  const env = makeEnv({ settings: { notifyCi: false } })

  await env.poll()
  assert.equal(env.sent.length, 0, '首次只记录')

  phase.value = 1
  await env.poll()
  assert.equal(env.sent.length, 1)
  assert.match(env.sent[0].text, /\[等你审\] acme\/widget #7 修好打包/)
  assert.match(env.sent[0].text, /\[@ 你\] acme\/widget Issue #9/)
  assert.match(env.sent[0].text, /有新动静（2 条）/)
})

test('免打扰时段不巡检也不联网', async () => {
  const hour = shanghaiHour()
  const env = makeEnv({ settings: { quietStart: hour, quietEnd: (hour + 2) % 24 } })
  const calls = mockFetch({})
  await env.poll()
  assert.equal(calls.length, 0)
  assert.equal(env.sent.length, 0)
})

test('试运行只记日志，不发私聊', async () => {
  let failing = false
  mockFetch({
    [`/repos/${REPO}/actions/runs`]: () => ({ workflow_runs: [run({ id: failing ? 6 : 5, conclusion: failing ? 'failure' : 'success' })] }),
  })
  const env = makeEnv({ settings: { notifyReview: false, notifyMention: false }, config: { dryRun: true } })
  await env.poll()
  failing = true
  await env.poll()
  assert.equal(env.sent.length, 0)
  assert.ok(env.logs.some(([level, text]) => level === 'info' && /试运行，未发送/.test(text)))
})

test('仓库不存在时给出人话，不抛异常', async () => {
  mockFetch({})
  const env = makeEnv({ settings: { groupRepos: 'ghost=acme/ghost' } })
  await env.emit(groupMessage({ text: '#项目 ghost' }))
  assert.match(env.replies[0].text, /查不到 acme\/ghost：仓库不存在，或 token 没有它的权限/)
})

test('token 只进 Authorization 头，不出现在消息和日志里', async () => {
  const token = ['fake','token'].join('-')
  const calls = mockFetch(statusRoutes())
  const env = makeEnv({ settings: { token, groupRepos: REPO } })
  await env.emit(groupMessage({ text: '#项目' }))
  assert.equal(calls[0].headers.Authorization, `Bearer ${token}`)
  assert.ok(!env.replies.map((item) => item.text).join('\n').includes(token))
  assert.ok(!JSON.stringify(env.logs).includes(token))
})

test('无效仓库行被忽略，注释可用', async () => {
  const calls = mockFetch({
    [`/repos/${REPO}/actions/runs`]: { workflow_runs: [] },
  })
  const env = makeEnv({
    settings: { repos: `不是一个仓库\n${REPO} # 注释\n`, notifyReview: false, notifyMention: false },
  })
  await env.poll()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, `/repos/${REPO}/actions/runs`)
})

test('定时任务按检查间隔到点才巡检', async () => {
  const realNow = Date.now
  const base = 1_700_000_000_000
  const calls = mockFetch({
    [`/repos/${REPO}/actions/runs`]: { workflow_runs: [] },
  })
  const env = makeEnv({ settings: { notifyReview: false, notifyMention: false, pollMinutes: 5 } })
  try {
    Date.now = () => base
    await env.every.fn()
    assert.equal(calls.length, 1, '启动后第一轮到点巡检')

    Date.now = () => base + 60_000
    await env.every.fn()
    assert.equal(calls.length, 1, '没到 5 分钟不再巡检')

    Date.now = () => base + 5 * 60_000
    await env.every.fn()
    assert.equal(calls.length, 2, '到点再巡检')
  } finally {
    Date.now = realNow
  }
})
