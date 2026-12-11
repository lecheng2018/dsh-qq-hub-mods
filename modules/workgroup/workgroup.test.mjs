// 指挥台的离线测试：判定规则、扫描降级、四类钩子与两个表情出口。
// 不连 QQ、不写文件、不装依赖；OneBot 全部用内存替身。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import mod, {
  digits,
  groupListText,
  isPairPost,
  isStickerSeg,
  isWorkGroupMembers,
  parseWhitelist,
  scanInterval,
  workGroupRule,
  WORK_CONTEXT,
} from './index.mjs'

const OWNER = '10001'
const BOT = '20002'
const WORK = '100100100'
const OTHER = '200200200'

const allowedOf = (...extra) => new Set([...extra.map(digits), OWNER, BOT].filter(Boolean))

const baseSettings = (over = {}) => ({
  enabled: true,
  whitelist: '',
  intervalSec: 120,
  provider: '',
  model: '',
  reasoningEffort: '',
  ...over,
})

function fakeHost({ owner = OWNER, bot = BOT, groups = [WORK, OTHER], members = {}, settings = baseSettings(), hostEnabled = true } = {}) {
  const hooks = {}
  const rules = []
  const contexts = []
  const commands = {}
  const logs = []
  const calls = []
  let heartbeat = null
  const state = { members: { ...members } }

  const memberRows = (ids) => ids.map((user_id) => ({ user_id }))
  const api = {
    config: () => ({ enabled: hostEnabled, ownerQQ: owner, botQQ: bot, allow: { groups: [...groups] } }),
    settings: () => settings,
    on: (name, fn) => { hooks[name] = fn; return () => {} },
    rule: (fn) => { rules.push(fn); return () => {} },
    context: (fn) => { contexts.push(fn); return () => {} },
    command: (def) => { commands[def.name] = def; return () => {} },
    every: (_ms, fn) => { heartbeat = fn; return () => {} },
    onebot: async (action, params, opts) => {
      calls.push({ action, params, opts })
      if (action === 'get_group_member_list') {
        const value = state.members[String(params.group_id)]
        if (value instanceof Error) throw value
        return memberRows(Array.isArray(value) ? value : [])
      }
      if (action === 'get_group_info') return { group_name: `群${params.group_id}` }
      throw new Error(`unexpected onebot action: ${action}`)
    },
    log: {
      debug: (line) => logs.push(`debug:${line}`),
      info: (line) => logs.push(`info:${line}`),
      warn: (line) => logs.push(`warn:${line}`),
      error: (line) => logs.push(`error:${line}`),
    },
    core: { onebot: { state: 'connected' } },
    setConfig: () => { throw new Error('模块不应写宿主配置') },
  }
  return { api, hooks, rules, contexts, commands, logs, calls, state, settings, fireHeartbeat: () => heartbeat?.() }
}

async function setup(host) {
  const service = await mod.setup(host.api)
  return service
}

test('清单与入口对得上，且源码里没有硬编码 QQ 号', () => {
  assert.equal(mod.id, 'workgroup')
  assert.equal(mod.api, 1)
  assert.equal(mod.name, '指挥台')
  assert.match(mod.version, /^\d+\.\d+\.\d+$/)
  assert.equal(typeof mod.setup, 'function')
  assert.equal(mod.defaults.whitelist, '')
  assert.equal(mod.defaults.enabled, true)

  const source = readFileSync(new URL('./index.mjs', import.meta.url), 'utf8')
  const hits = source.match(/(?<!\d)\d{6,11}(?!\d)/g) || []
  assert.deepEqual(hits, [], `源码里出现了疑似 QQ 号：${hits.join(', ')}`)
})

test('digits 只留数字', () => {
  assert.equal(digits(' 123-456 '), '123456')
  assert.equal(digits(123456), '123456')
  assert.equal(digits(null), '')
  assert.equal(digits(undefined), '')
})

test('白名单：多种分隔符、去重、太短的丢掉', () => {
  assert.deepEqual(parseWhitelist('10001\n20002'), ['10001', '20002'])
  assert.deepEqual(parseWhitelist('10001,20002，30003;40004；50005'), ['10001', '20002', '30003', '40004', '50005'])
  assert.deepEqual(parseWhitelist('10001 10001  20002'), ['10001', '20002'])
  assert.deepEqual(parseWhitelist('1234\n10001'), ['10001'])
  assert.deepEqual(parseWhitelist(''), [])
  assert.deepEqual(parseWhitelist(null), [])
})

test('全员自己人的群才判成指挥台', () => {
  const allowed = allowedOf('30003', '40004')
  assert.equal(isWorkGroupMembers([OWNER, '30003', '40004', BOT], allowed, OWNER), true)
  assert.equal(isWorkGroupMembers([OWNER, '30003', '99999'], allowed, OWNER), false)
  assert.equal(isWorkGroupMembers(['30003', '40004'], allowed, OWNER), false)
  assert.equal(isWorkGroupMembers([], allowed, OWNER), false)
  assert.equal(isWorkGroupMembers(null, allowed, OWNER), false)
  assert.equal(isWorkGroupMembers([OWNER, '30003'], allowed, ''), false)
  // 脏数据按数字比较
  assert.equal(isWorkGroupMembers([OWNER, ' 30003 ', '', null, BOT], allowed, OWNER), true)
  assert.equal(isWorkGroupMembers([Number(OWNER), Number(BOT)], allowedOf(), OWNER), true)
})

test('两人群识别只需要主人和机器人，白名单不用填', () => {
  assert.equal(isPairPost([OWNER, BOT], OWNER, BOT), true)
  assert.equal(isPairPost([BOT, OWNER], OWNER, BOT), true)
  assert.equal(isPairPost([OWNER, BOT, '30003'], OWNER, BOT), false)
  assert.equal(isPairPost([OWNER], OWNER, BOT), false)
  assert.equal(isPairPost([OWNER, BOT], OWNER, ''), false)
  assert.equal(isPairPost([OWNER, BOT], '', BOT), false)
})

test('扫描间隔有下限，非法值回默认', () => {
  assert.equal(scanInterval(undefined), 120)
  assert.equal(scanInterval('abc'), 120)
  assert.equal(scanInterval(0), 120)
  assert.equal(scanInterval(10), 30)
  assert.equal(scanInterval('45'), 45)
  assert.equal(scanInterval(120.9), 120)
  assert.equal(scanInterval(-5), 30)
})

test('规则与名单文本：空名单不产生规则', () => {
  assert.equal(groupListText([]), '（无）')
  assert.equal(groupListText(['1', '2']), '1、2')
  assert.equal(workGroupRule([]), '')
  const rule = workGroupRule([WORK, OTHER])
  assert.ok(rule.includes(WORK) && rule.includes(OTHER))
  for (const word of ['每条消息都要回', '不发表情', '先给结论', '等主人点头', '别只报一个对方拿不到的路径']) {
    assert.ok(rule.includes(word), word)
  }
})

test('表情段只认本地表情与商城表情，真图片不误伤', () => {
  assert.equal(isStickerSeg({ type: 'image', data: { file: 'x.jpg' } }), false)
  assert.equal(isStickerSeg({ type: 'image', data: { file: 'x.jpg', sub_type: 0 } }), false)
  assert.equal(isStickerSeg({ type: 'image', data: { file: 'x.jpg', sub_type: '1' } }), true)
  assert.equal(isStickerSeg({ type: 'image', data: { file: 'x.jpg', emoji_id: '123' } }), true)
  assert.equal(isStickerSeg({ type: 'text', data: { text: 'hi' } }), false)
  assert.equal(isStickerSeg(null), false)
})

test('启动扫描：两人群判成指挥台，混进外人的群不算，且不写宿主配置', async () => {
  const host = fakeHost({
    members: {
      [WORK]: [OWNER, BOT],
      [OTHER]: [OWNER, BOT, '30003'],
    },
  })
  const service = await setup(host)
  assert.deepEqual(service.list(), [WORK])
  assert.deepEqual(service.pairs(), [WORK])
  assert.deepEqual(host.calls.map((c) => c.action), ['get_group_member_list', 'get_group_member_list'])
  assert.equal(host.calls[0].params.group_id, Number(WORK))
  assert.equal(host.calls[0].opts.timeoutMs, 15000)
})

test('白名单里的成员可以留在人多一点的群', async () => {
  const host = fakeHost({
    members: { [WORK]: [OWNER, BOT, '30003'] },
    settings: baseSettings({ whitelist: '30003' }),
  })
  const service = await setup(host)
  assert.deepEqual(service.list(), [WORK])
  assert.deepEqual(service.pairs(), [])
})

test('机器人 QQ 没配时两人群不算指挥台（fail-closed）', async () => {
  const host = fakeHost({ bot: '', members: { [WORK]: [OWNER, BOT] } })
  const service = await setup(host)
  assert.deepEqual(service.list(), [])
})

test('主人 QQ 没配时判定暂停，并留一条 warn', async () => {
  const host = fakeHost({ owner: '', members: { [WORK]: [OWNER, BOT] } })
  const service = await setup(host)
  assert.deepEqual(service.list(), [])
  assert.ok(host.logs.some((line) => line.startsWith('warn:') && line.includes('ownerQQ')))
})

test('宿主群白名单为空时不打网关，只提示一次', async () => {
  const host = fakeHost({ groups: [], members: {} })
  const service = await setup(host)
  assert.deepEqual(service.list(), [])
  assert.deepEqual(host.calls, [])
  assert.equal(host.logs.filter((line) => line.includes('宿主群白名单是空的')).length, 1)
})

test('必回：只认判定出的群，不覆盖宿主本来就要回的决定', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  const decide = host.hooks['group/decide']
  assert.deepEqual(decide({ reply: false, mode: 'interject', reason: 'x' }, { msg: { groupId: WORK } }), {
    reply: true,
    mode: 'must',
    reason: '指挥台必回',
  })
  assert.equal(decide({ reply: false }, { msg: { groupId: OTHER } }), undefined)
  assert.equal(decide({ reply: true, mode: 'must' }, { msg: { groupId: WORK } }), undefined)
  // 没有 msg 也不应炸，也不改写
  assert.equal(decide({ reply: false }, {}), undefined)

  host.settings.enabled = false
  assert.equal(decide({ reply: false }, { msg: { groupId: WORK } }), undefined)
})

test('独立模型：两个字段都填才生效，只对指挥台群生效', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  const model = host.hooks.model
  assert.equal(model({ provider: 'p', model: 'm' }, { kind: 'group', groupId: WORK }), undefined)

  Object.assign(host.settings, { provider: ' deepseek ', model: ' deepseek-chat ', reasoningEffort: 'high' })
  assert.deepEqual(model({ provider: 'x', model: 'y' }, { kind: 'group', groupId: WORK }), {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  })
  assert.equal(model(null, { kind: 'group', groupId: OTHER }), undefined)
  assert.equal(model(null, { kind: 'private', groupId: '' }), undefined)

  host.settings.model = ''
  assert.equal(model(null, { kind: 'group', groupId: WORK }), undefined)
})

test('规则只写 social 档，上下文只写指挥台群', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  assert.equal(host.rules.length, 1)
  assert.ok(host.rules[0]('social').includes(WORK))
  assert.equal(host.rules[0]('private'), '')

  assert.equal(host.contexts.length, 1)
  assert.equal(host.contexts[0]({ chat: { kind: 'group', groupId: WORK } }), WORK_CONTEXT)
  assert.equal(host.contexts[0]({ chat: { kind: 'group', groupId: OTHER } }), '')
  assert.equal(host.contexts[0]({ chat: { kind: 'private', userId: OWNER } }), '')
  assert.equal(host.contexts[0]({}), '')

  host.settings.enabled = false
  assert.equal(host.rules[0]('social'), '')
  assert.equal(host.contexts[0]({ chat: { kind: 'group', groupId: WORK } }), '')
})

test('reply/items：摘掉表情，其他条目原样保留；没表情时不改写', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  const items = host.hooks['reply/items']
  const text = { kind: 'text', value: '干活' }
  const voice = { kind: 'voice', value: '干活' }
  const sticker = { kind: 'sticker', value: { md5: 'x' } }

  assert.deepEqual(items([text, sticker, voice], { chatId: `group:${WORK}` }), [text, voice])
  assert.equal(items([text, voice], { chatId: `group:${WORK}` }), undefined)
  assert.equal(items([text, sticker], { chatId: `group:${OTHER}` }), undefined)
  assert.equal(items([text, sticker], { chatId: `private:${OWNER}` }), undefined)
  assert.equal(items('nope', { chatId: `group:${WORK}` }), undefined)
  // 全被摘光：返回空数组，宿主这一轮就不发
  assert.deepEqual(items([sticker], { chatId: `group:${WORK}` }), [])
})

test('send：最终出口拦两种表情段，全被拦下时返回 null', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  const send = host.hooks.send
  const text = { type: 'text', data: { text: '结论' } }
  const localSticker = { type: 'image', data: { file: 'a.gif', sub_type: 1 } }
  const marketSticker = { type: 'image', data: { file: 'b.gif', emoji_id: '123' } }
  const photo = { type: 'image', data: { file: 'c.jpg', sub_type: 0 } }
  const photoNoMarker = { type: 'image', data: { file: 'd.jpg' } }

  assert.deepEqual(send([text, localSticker, marketSticker, photo, photoNoMarker], { chatId: `group:${WORK}` }), [text, photo, photoNoMarker])
  assert.equal(send([text, photo], { chatId: `group:${WORK}` }), undefined)
  assert.equal(send([localSticker], { chatId: `group:${WORK}` }), null)
  assert.equal(send([localSticker], { chatId: `group:${OTHER}` }), undefined)
  assert.equal(send([localSticker], { chatId: `private:${OWNER}` }), undefined)
  assert.equal(send('nope', { chatId: `group:${WORK}` }), undefined)
})

test('读成员失败沿用上一轮，连续 3 轮才摘掉', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  const service = await setup(host)
  assert.deepEqual(service.list(), [WORK])

  host.state.members[WORK] = new Error('timeout')
  await service.rescan()
  assert.deepEqual(service.list(), [WORK], '第 1 轮沿用')
  await service.rescan()
  assert.deepEqual(service.list(), [WORK], '第 2 轮沿用')
  await service.rescan()
  assert.deepEqual(service.list(), [WORK], '第 3 轮仍沿用')
  await service.rescan()
  assert.deepEqual(service.list(), [], '第 4 轮摘掉')

  // 恢复后立刻重新判上
  host.state.members[WORK] = [OWNER, BOT]
  await service.rescan()
  assert.deepEqual(service.list(), [WORK])
})

test('空成员表与读失败同样按失败轮次处理', async () => {
  const host = fakeHost({ members: { [WORK]: [OWNER, BOT] } })
  const service = await setup(host)
  host.state.members[WORK] = []
  for (let i = 0; i < 3; i++) await service.rescan()
  assert.deepEqual(service.list(), [WORK])
  await service.rescan()
  assert.deepEqual(service.list(), [])
})

test('/指挥台 列出群名、两人群与宿主白名单；重扫会立刻打网关', async () => {
  const host = fakeHost({ groups: [WORK], members: { [WORK]: [OWNER, BOT] } })
  await setup(host)
  const command = host.commands['指挥台']
  assert.equal(typeof command.run, 'function')

  const before = host.calls.length
  const text = await command.run('')
  assert.ok(text.includes(WORK))
  assert.ok(text.includes('群100100100'))
  assert.ok(text.includes('只有你和机器人'))
  assert.ok(text.includes('宿主群白名单'))
  assert.ok(text.includes('跟随全局'))
  assert.ok(host.calls.slice(before).some((c) => c.action === 'get_group_info'))

  const rescans = host.calls.filter((c) => c.action === 'get_group_member_list').length
  const after = await command.run('重扫')
  assert.ok(after.includes(WORK))
  const now = host.calls.filter((c) => c.action === 'get_group_member_list').length
  assert.ok(now > rescans, '重扫应立刻再读一次成员')
})

test('/指挥台 在宿主白名单为空时给出明确原因，而不是假装没有群', async () => {
  const host = fakeHost({ groups: [], members: {} })
  await setup(host)
  const text = await host.commands['指挥台'].run('')
  assert.ok(text.includes('宿主群白名单是空的'))
  assert.ok(text.includes('没有群被判成指挥台'))
})

test('心跳按间隔累积，不每 20 秒打一次网关', async () => {
  const host = fakeHost({ groups: [WORK], members: { [WORK]: [OWNER, BOT] }, settings: baseSettings({ intervalSec: 30 }) })
  await setup(host)
  const baseline = host.calls.length
  await host.fireHeartbeat() // 20 秒
  assert.equal(host.calls.length, baseline)
  await host.fireHeartbeat() // 40 秒 ≥ 30
  assert.equal(host.calls.length, baseline + 1)
})
