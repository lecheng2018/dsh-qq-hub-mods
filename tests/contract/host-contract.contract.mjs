import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const hostDir = process.env.HOST_REPO_DIR
if (!hostDir) throw new Error('HOST_REPO_DIR must be set by scripts/host-contract.mjs')
const strict = process.env.HOST_CONTRACT_STRICT === '1'
const tempDir = mkdtempSync(join(tmpdir(), 'dsh-module-host-contract-'))
const quiet = () => {}
const logger = {
  info: quiet, warn: quiet, error: quiet, debug: quiet,
  child() { return this },
}
const hostUrl = (path) => pathToFileURL(join(hostDir, path)).href

let modulesApi
let configApi
let memoryApi
let mods
let hub
let cfg
let ledgerFile
let transportCalls
let dataRoot
let onebot
let sharedOutbox
let core
let createModularCore
let createSharedOutbox
let createGroupState
let executeGroupReaction
let createDeliveryLedger

// T4.1：REACT 走真实 SharedOutbox，网关替身只允许切换「外部 transport 结果」。
let emojiBehavior = 'ok' // 'ok' | 'noid'（接受但无 messageId）| 'fail' | 'unknown'
let modelReplyText = '今天天气不错，出去走走？'
const GID = '30001'
// 每个契约场景独占一个群：真实群闸的「engaged 窗口」是按群记账的，混用会让后续回合被判为接话。
const GROUPS = ['30001', '30002', '30003', '30004', '30005', '30006', '30007', '30008', '30010']
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const ENGAGEMENT_DEFAULTS = {
  enabled: true,
  mode: 'engage',
  allowedGroupIds: GROUPS.join(','),
  reactEnabled: true,
  textLiteEnabled: false,
  guardEnabled: false,
  feedbackEnabled: false,
  feedbackBiasEnabled: false,
  emojiIds: '66',
  reactScoreThreshold: 0.5,
  textLiteScoreThreshold: 0.4,
  reactCooldownMs: 0,
  reactFailureCircuit: 3,
  reactCircuitPauseMs: 600_000,
  textLiteMaxBubbles: 1,
  textLiteMaxChars: 80,
}

/** 只改插件设置，其余宿主配置保持本文件基线。 */
function engagementSettings(patch = {}) {
  cfg = configApi.normalize({
    ...cfg,
    ext: { ...(cfg.ext || {}), 'group-engagement': { ...ENGAGEMENT_DEFAULTS, ...patch } },
  })
}

function resetObserver() {
  globalThis.__hostContractParticipation = { results: [], replies: [], items: [] }
  return globalThis.__hostContractParticipation
}

// 台账平时只追加 WAL，主快照可能落后；flush() 是宿主自己的优雅关闭路径，先压快照再读文件。
function ledgerEntries(file = ledgerFile) {
  sharedOutbox.ledger.flush()
  return JSON.parse(readFileSync(file, 'utf8')).deliveries
}

function readFeedback() {
  const file = join(dataRoot, 'modules-data', 'group-engagement', 'feedback.json')
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 真实群消息事件（自建 id 序列，禁止真实 QQ/群号）。 */
let groupMessageId = 50_000
function groupEventFor(groupId, over = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    group_id: Number(groupId),
    self_id: 20001,
    user_id: 10002,
    message_id: ++groupMessageId,
    time: Math.floor(Date.now() / 1000),
    sender: { user_id: 10002, nickname: '乙' },
    message: [{ type: 'text', data: { text: '哈哈' } }],
    ...over,
  }
}

/** DSH 替身只提供会话/模型 transport；其余宿主机制保持真实。 */
function mkDsh() {
  const listeners = new Set()
  const session = { id: 'sess-b4' }
  const contextsMap = new Map()
  const prompts = []
  let createCalls = 0
  let turnNo = 0
  const agent = {
    id: session.id,
    ctx: { get: (name) => (name === 'contexts' ? { set: (k, v) => contextsMap.set(k, v), get: (k) => contextsMap.get(k), values: () => contextsMap.values() } : null) },
    followup() {
      const n = ++turnNo
      prompts.push('turn')
      for (const fn of [...listeners]) fn(session, { type: 'assistant/message', data: { turn: n, message: { content: [{ type: 'text', text: modelReplyText }] } } })
      for (const fn of [...listeners]) fn(session, { type: 'turn/end', data: { turn: n, reason: { kind: 'completed' } } })
      return Promise.resolve()
    },
  }
  const ctrl = {
    create: async () => { createCalls++; return { sessionId: session.id } },
    resolveAgent: async () => ({ agent }),
  }
  const ctx = {
    on(name, fn) { if (name !== 'session/event') return () => {}; listeners.add(fn); return () => listeners.delete(fn) },
    get(name) {
      if (name === 'sessionController') return ctrl
      if (name === 'workspaceRegistry') return { list: () => [{ id: 'ws-b4', path: 'ws-b4' }], create: async () => ({ id: 'ws-b4', path: 'ws-b4' }) }
      return null
    },
  }
  return { ctx, prompts, createCalls: () => createCalls }
}

function copyRealModule(id, target) {
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(join(repoDir, 'modules', id))) {
    const source = join(repoDir, 'modules', id, name)
    if (!statSync(source).isFile() || name.endsWith('.test.mjs')) continue
    writeFileSync(join(target, name), readFileSync(source))
  }
}

function inside(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

before(async () => {
  process.env.DSH_QQ_HUB_DATA_DIR = join(tempDir, 'host-data')
  dataRoot = process.env.DSH_QQ_HUB_DATA_DIR
  mkdirSync(dataRoot, { recursive: true })
  const [loadedModules, loadedConfig] = await Promise.all([
    import(hostUrl('src/core/modules.js')),
    import(hostUrl('src/core/config.js')),
  ])
  modulesApi = loadedModules
  configApi = loadedConfig
  memoryApi = await import(hostUrl('src/features/memory.js'))
  cfg = configApi.normalize({
    enabled: true,
    dryRun: false,
    ownerQQ: '10001',
    botQQ: '20001',
    allow: { private: ['10001', '10002'], groups: GROUPS },
    security: { identityGuard: { enabled: false } },
    memory: { enabled: true, recallCount: 8, dailyHour: 23, keepDays: 30, autoExtract: false },
    // 群参与契约需要真实群闸在「interject」上放行；数值只用于契约可复现，不修改宿主默认策略语义。
    merge: { waitSec: 0.02, maxSec: 0.1, groupWaitSec: 0.3, groupMaxSec: 0.8 },
    group: {
      interjectChance: 1, cooldownSec: 0, minRecentMessages: 1, activeWindowSec: 300,
      minRelevance: 0, interests: [], engagedMaxReplies: 3, engagedMaxMs: 600_000,
      // quietHours 必须是空窗口 [0,0]：[] 会被 normalize 回填默认 [1,8]，凌晨跑契约会整段静默。
      burstMax: 100, burstWindowSec: 120, maxPerHour: 100, quietHours: [0, 0],
      fishGuard: { enabled: false },
    },
    voice: { enabled: false, autoChance: 0 },
    stickers: { enabled: false, faces: false, autoChance: 0 },
    reply: { groupMaxChars: 500, maxBubbles: 3 },
  })
  transportCalls = []
  onebot = {
    async call(action, params, opts) {
      transportCalls.push({ action, params, opts })
      if (action === 'set_msg_emoji_like') {
        if (emojiBehavior === 'fail') throw new Error('gateway rejected emoji reaction')
        if (emojiBehavior === 'unknown') throw Object.assign(new Error('gateway timeout'), { unknown: true })
        if (emojiBehavior === 'noid') return {} // 接受但没有 messageId：只有 receipt=optional 才可记 sent
      }
      return { message_id: `transport-${transportCalls.length}` }
    },
  }
  ledgerFile = join(tempDir, 'deliveries.json')
  sharedOutbox = (await import(hostUrl('src/host/shared-outbox.js'))).createSharedOutbox({
    onebot,
    getConfig: () => cfg,
    log: logger,
    ledgerFile,
  })
  const egress = (await import(hostUrl('src/host/hub-egress.js'))).createHubEgress({ outbox: sharedOutbox, log: logger })
  const currentHub = (await import(hostUrl('src/host/current-hub.js'))).createCurrentHub({
    modular: { services: {} },
    chatLog: {},
    recentMedia: { get: () => null },
    inboundAudio: { transcribeLocally: async () => null },
    interactions: {
      approvals: { handleReply: () => false, clear: quiet },
      questions: { has: () => false, handleReply: quiet, ask: quiet },
    },
    stickerOf: () => null,
    stickers: { collect: async () => ({ ok: false }) },
    getConfig: () => cfg,
    log: logger,
    egress,
  })
  hub = (await import(hostUrl('src/host/module-send-bridge.js'))).createModuleSendBridge({
    hub: currentHub,
    outbox: sharedOutbox,
    log: logger,
    unified: true,
  })

  const fixture = join(repoDir, 'tests', 'contract', 'fixtures', 'contract-module.mjs')
  for (const id of ['contract-a', 'contract-b']) {
    const moduleDir = join(dataRoot, 'modules', id)
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'index.mjs'), readFileSync(fixture, 'utf8').replaceAll('__MODULE_ID__', id), 'utf8')
  }
  // T4.1：装载本仓真实模块文件（不是 mock），走真实加载器的快照与 import 路径。
  for (const id of ['group-engagement', 'group-topic-boundary']) copyRealModule(id, join(dataRoot, 'modules', id))
  // 观察者只记录真实 emit / filter 路径收到的事件，不接管任何事件。
  const observerDir = join(dataRoot, 'modules', 'group-observer')
  mkdirSync(observerDir, { recursive: true })
  writeFileSync(join(observerDir, 'index.mjs'), readFileSync(join(repoDir, 'tests', 'contract', 'fixtures', 'group-participation-observer.mjs'), 'utf8'), 'utf8')
  resetObserver()
  mods = modulesApi.createModules({
    ctx: {},
    core: { hub, onebot, logger },
    getConfig: () => cfg,
    setConfig: (next) => { cfg = next; return cfg },
    logger,
    version: 'host-contract-test',
    builtins: [],
  })
  await mods.sync()

  const [modularCoreLib, groupStateLib, reactionLib, ledgerLib] = await Promise.all([
    import(hostUrl('src/host/modular-core.js')),
    import(hostUrl('src/chat/group-state.js')),
    import(hostUrl('src/host/core/group-reaction-execution.js')),
    import(hostUrl('src/chat/delivery-ledger.js')),
  ])
  createModularCore = modularCoreLib.createModularCore
  createSharedOutbox = (await import(hostUrl('src/host/shared-outbox.js'))).createSharedOutbox
  createGroupState = groupStateLib.createGroupState
  executeGroupReaction = reactionLib.executeGroupReaction
  createDeliveryLedger = ledgerLib.createDeliveryLedger
  // 真实 createModularCore：群闸、合流、execute、reply-delivery、SharedOutbox、ledger 全部用宿主实现。
  core = createModularCore({
    dsh: mkDsh().ctx,
    onebot,
    mods: {
      contextFor: async () => '',
      commands: () => [],
      use: (id) => mods.use(id),
      emit: (event, ...args) => mods.emit(event, ...args),
    },
    getConfig: () => cfg,
    logger,
    log: logger,
    moduleHooks: {
      message: (msg) => mods.claim('message', msg),
      reply: (text, info) => mods.filter('reply', text, info),
      items: (items, info) => mods.filter('reply/items', items, info),
      groupParticipate: (decision, info) => mods.claimResult('group/participate', decision, info),
      groupResult: (result) => mods.emit('group/result', result),
    },
    sharedOutbox,
    ledgerFile,
  })
})

after(() => {
  try { core?.dispose() } catch {}
  try { mods?.dispose() } catch {}
  delete globalThis.__hostContractParticipation
  try { memoryApi?.dispose?.() } catch {}
  delete process.env.DSH_QQ_HUB_DATA_DIR
  delete globalThis.__hostContractEvents
  delete globalThis.__hostContractOffCalls
  delete globalThis.__hostContractDisposeCalls
  rmSync(tempDir, { recursive: true, force: true })
})

test('real module loader starts both fixtures and assigns distinct data directories', () => {
  assert.equal(mods.running('contract-a'), 'user')
  assert.equal(mods.running('contract-b'), 'user')
  const a = mods.use('contract-a').dataPath()
  const b = mods.use('contract-b').dataPath()
  assert.ok(inside(dataRoot, a))
  assert.ok(inside(dataRoot, b))
  assert.notEqual(resolve(a), resolve(b))
  assert.equal(readFileSync(join(a, 'owned.txt'), 'utf8'), 'contract-a')
  assert.equal(readFileSync(join(b, 'owned.txt'), 'utf8'), 'contract-b')
})

test('module sendText and raw api.onebot use the real shared Outbox and delivery ledger', async () => {
  const a = mods.use('contract-a')
  await a.sendText('private:10001', 'contract text outbound')
  await a.sendRaw('private:10001', {
    user_id: 10001,
    message: [{ type: 'text', data: { text: 'contract raw outbound' } }],
  })
  assert.deepEqual(transportCalls.map((call) => call.action), ['send_private_msg', 'send_private_msg'])
  // 现宿主台账平时只追加 WAL；先走宿主自己的 flush（优雅关闭路径）再读主快照。
  sharedOutbox.ledger.flush()
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')).deliveries
  assert.equal(ledger.length, 2)
  assert.ok(ledger.every((entry) => entry.state === 'sent'))
  // 现宿主把 api.sendText 与 api.onebot 都归因到真实模块 id（旧版 sendText 记 'module'）。
  assert.deepEqual(ledger.map((entry) => entry.sourceModuleId), ['contract-a', 'contract-a'])
  assert.ok(ledger.every((entry) => entry.gatewayMessageId?.startsWith('transport-')))
})

test('registered password field is masked; empty saves preserve and null clears', () => {
  cfg = configApi.normalize({ ...cfg, ext: { 'contract-a': { credential: 'contract-secret-value' } } })
  const publicSettings = configApi.publicConfig(cfg).ext['contract-a']
  assert.equal(publicSettings.credential, '')
  assert.equal(publicSettings.credentialSet, true)
  assert.equal(JSON.stringify(publicSettings).includes('contract-secret-value'), false)
  const unchanged = configApi.mergeFromPanel(cfg, { ext: { 'contract-a': { credential: '' } } })
  assert.equal(unchanged.ext['contract-a'].credential, 'contract-secret-value')
  const cleared = configApi.mergeFromPanel(cfg, { ext: { 'contract-a': { credential: null } } })
  assert.equal(cleared.ext['contract-a'].credential, '')
})

test('real memory store isolates two private chats and one group; unknown scope is fail-closed', (t) => {
  const store = memoryApi.createMemoryStore({
    dsh: { get: () => null },
    getConfig: () => cfg,
    hub: { ask: async () => '' },
    log: logger,
  })
  t.after(() => store.dispose())
  const privateA = { chatId: 'private:10001', kind: 'private', userId: '10001' }
  const privateB = { chatId: 'private:10002', kind: 'private', userId: '10002' }
  const group = { chatId: 'group:30001', kind: 'group', groupId: '30001' }
  store.add({ text: 'AsterionQuartz private record for user one', chat: privateA, chatId: privateA.chatId, scope: 'private:10001' })
  store.add({ text: 'BorealisCobalt private record for user two', chat: privateB, chatId: privateB.chatId, scope: 'private:10002' })
  store.add({ text: 'CinnabarJuniper group record for group one', chat: group, chatId: group.chatId, scope: 'group:30001' })
  assert.ok(store.recall('AsterionQuartz', { chat: privateA }).length > 0)
  assert.equal(store.recall('AsterionQuartz', { chat: privateB }).length, 0)
  assert.equal(store.recall('AsterionQuartz', { chat: group }).length, 0)
  assert.ok(store.recall('BorealisCobalt', { chat: privateB }).length > 0)
  assert.equal(store.recall('BorealisCobalt', { chat: privateA }).length, 0)
  assert.equal(store.recall('BorealisCobalt', { chat: group }).length, 0)
  assert.ok(store.recall('CinnabarJuniper', { chat: group }).length > 0)
  assert.equal(store.recall('CinnabarJuniper', { chat: privateA }).length, 0)
  assert.equal(store.recall('CinnabarJuniper', { chat: privateB }).length, 0)
  assert.equal(store.recall('AsterionQuartz').length, 0, 'no chat/scopes is not a chat read')
  assert.equal(store.scopeVisible('', group), false, 'legacy entries without scope are not exposed')
  assert.equal(store.scopeVisible(undefined, privateA), false, 'missing legacy scope is not exposed')
})

test('api.dataDir allows an explicit shared relative path between modules', () => {
  const aRoot = mods.use('contract-a').dataPath()
  const bRoot = mods.use('contract-b').dataPath()
  const owner = mods.use('contract-b')
  const consumer = mods.use('contract-a')
  const sharedPath = ['..', 'contract-b', 'shared', 'contract.json']
  assert.ok(inside(dataRoot, aRoot))
  assert.ok(inside(dataRoot, bRoot))
  owner.writeShared(sharedPath, JSON.stringify({ owner: 'contract-b', schema: 1 }))
  assert.deepEqual(JSON.parse(consumer.readShared(...sharedPath)), { owner: 'contract-b', schema: 1 })
  assert.equal(resolve(owner.dataPath('shared', 'contract.json')), resolve(consumer.dataPath(...sharedPath)))
})

test('disabling a loaded module removes listeners and invokes both cleanup hooks', async () => {
  globalThis.__hostContractEvents = 0
  globalThis.__hostContractOffCalls = 0
  globalThis.__hostContractDisposeCalls = 0
  mods.emit('host-contract:tick')
  assert.equal(globalThis.__hostContractEvents, 2)
  cfg = { ...cfg, modules: { ...(cfg.modules || {}), 'contract-a': { enabled: false } } }
  await mods.sync()
  assert.equal(mods.running('contract-a'), null)
  assert.equal(globalThis.__hostContractOffCalls, 1)
  assert.equal(globalThis.__hostContractDisposeCalls, 1)
  mods.emit('host-contract:tick')
  assert.equal(globalThis.__hostContractEvents, 3, 'disabled module listener no longer receives events')
  cfg = { ...cfg, modules: { ...(cfg.modules || {}), 'contract-b': { enabled: false } } }
  await mods.sync()
  assert.equal(mods.running('contract-b'), null)
  assert.equal(globalThis.__hostContractOffCalls, 2)
  assert.equal(globalThis.__hostContractDisposeCalls, 2)
})

// ─────────────────────────────────────────────────────────────────────────────
// T4.1 真实宿主群参与契约（Batch 4）
//
// 这一组测试不替换宿主任何内部机制：模块加载器、groupGate、合流窗口、
// execute、reply-delivery、SharedOutbox、delivery-ledger 全部用宿主源码；
// 只有 QQ 网关 transport 与 DSH 会话/模型 transport 是内存替身。
// ─────────────────────────────────────────────────────────────────────────────

test('T4.1-1：真实加载器启动真实模块，停用后撤销监听并停止接收新事件', async () => {
  assert.equal(mods.running('group-engagement'), 'user')
  assert.equal(mods.running('group-topic-boundary'), 'user')
  engagementSettings()
  const decision = { reply: true, mode: 'interject' }
  const info = {
    msg: { chatId: `group:${GID}`, groupId: GID, messageId: '70001', text: '哈哈' },
    policy: {},
    recentTexts: [],
    memScore: 0,
  }
  const claim = await mods.claimResult('group/participate', decision, info)
  assert.equal(claim?.id, 'group-engagement', '首个接管者必须是真实模块所有权 id')
  assert.equal(claim?.value?.level, 'react')

  cfg = configApi.normalize({ ...cfg, modules: { ...(cfg.modules || {}), 'group-engagement': { enabled: false } } })
  await mods.sync()
  assert.equal(mods.running('group-engagement'), null)
  const afterDisable = mods.claimResult('group/participate', decision, info)
  assert.equal(afterDisable, null, '停用后无监听器，必须同步返回 null')
  assert.equal(typeof afterDisable?.then, 'undefined', '无监听器时保持旧同步 offer 语义')

  cfg = configApi.normalize({ ...cfg, modules: { ...(cfg.modules || {}), 'group-engagement': { enabled: true } } })
  // 重新启用走宿主的 reload（面板开关路径）：清 userSeen 后真重载，不靠下一轮 sync 猜。
  await mods.reload('group-engagement')
  assert.equal(mods.running('group-engagement'), 'user')
  const reClaim = await mods.claimResult('group/participate', decision, info)
  assert.equal(reClaim?.value?.level, 'react', '重载后监听器与所有权必须恢复')
})

test('T4.1-2/3：REACT 固定动作经真实 SharedOutbox，chatKey 取回合、receipt 可选、deliveryId 可推导', async () => {
  engagementSettings()
  emojiBehavior = 'noid' // 网关接受但没有 messageId：只有 receipt=optional 才能记 sent
  transportCalls.length = 0
  const box = resetObserver()
  const ev = groupEventFor('30002')
  const settled = await core.dispatchLegacyEventSettled(ev)
  assert.equal(settled.handled, 'offered')
  assert.equal(settled.result.state, 'sent')
  assert.equal(settled.result.via, 'group-reaction')
  assert.equal(settled.result.deliveryId, `group-react:${settled.turnId}`)

  const emojiCalls = transportCalls.filter((call) => call.action === 'set_msg_emoji_like')
  assert.equal(emojiCalls.length, 1, 'REACT 只发一次固定动作')
  assert.deepEqual(emojiCalls[0].params, { message_id: String(ev.message_id), emoji_id: '66' })
  assert.equal(transportCalls.filter((call) => call.action === 'send_group_msg').length, 0, 'REACT 不补文本')

  const entry = ledgerEntries().find((record) => record.deliveryId === `group-react:${settled.turnId}`)
  assert.ok(entry, '台账必须存在确定性 deliveryId 记录')
  assert.equal(entry.chatKey, `group:30002`, 'chatKey 必须来自回合')
  assert.equal(entry.turnId, settled.turnId)
  assert.equal(entry.sourceModuleId, 'group-engagement', '台账必须记真实模块所有权')
  assert.equal(entry.state, 'sent')
  assert.equal(entry.gatewayMessageId, undefined, 'receipt=optional：网关无 messageId 仍记 sent')

  const result = box.results.filter((item) => item.turnId === settled.turnId).at(-1)
  assert.equal(result.state, 'sent')
  assert.equal(result.participation, 'react')
  assert.equal(result.topicMode, 'interject')
  assert.equal(result.sourceModuleId, 'group-engagement')
  assert.equal(result.deliveryId, `group-react:${settled.turnId}`)
  assert.ok(result.triggerMessageIds.map(String).includes(String(ev.message_id)))
  assert.equal(result.chatId, 'group:30002')
})

test('T4.1-4a：dryRun 与总开关关闭都取消物理动作，且不伪造 group/result', async () => {
  engagementSettings()
  emojiBehavior = 'ok'
  transportCalls.length = 0
  const box = resetObserver()

  cfg = configApi.normalize({ ...cfg, dryRun: true })
  const dry = await core.dispatchLegacyEventSettled(groupEventFor('30003'))
  assert.equal(dry.handled, 'offered')
  assert.equal(dry.result.state, 'cancelled')
  assert.equal(transportCalls.length, 0, 'dryRun 不产生任何网关调用')
  assert.equal(box.results.filter((item) => item.turnId === dry.turnId).at(-1)?.state, 'cancelled')

  cfg = configApi.normalize({ ...cfg, dryRun: false, enabled: false })
  const off = await core.dispatchLegacyEventSettled(groupEventFor('30003'))
  assert.notEqual(off.handled, 'offered')
  assert.equal(transportCalls.length, 0, '总开关关闭零物理动作')
  assert.equal(box.results.filter((item) => item.turnId === off.turnId).length, 0)

  cfg = configApi.normalize({ ...cfg, enabled: true })
})

test('T4.1-4b：failed 不补文本，连败触发插件熔断后不再声明 REACT', async () => {
  engagementSettings({ feedbackEnabled: true })
  emojiBehavior = 'fail'
  transportCalls.length = 0
  const box = resetObserver()
  const states = []
  for (let index = 0; index < 3; index++) {
    const settled = await core.dispatchLegacyEventSettled(groupEventFor('30004'))
    states.push(settled.result.state)
  }
  assert.deepEqual(states, ['failed', 'failed', 'failed'])
  assert.equal(transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length, 3)
  assert.equal(transportCalls.filter((call) => call.action === 'send_group_msg').length, 0, 'failed 绝不补文本')
  assert.equal(box.results.filter((item) => item.participation === 'react').length, 3)

  // 同一模块文件：反馈样本落盘在本模块自己的 modules-data 目录
  const feedback = readFeedback()
  const buckets = feedback.buckets || feedback.groups || feedback
  const bucket = buckets[`group:30004`] || Object.values(buckets)[0]
  assert.ok(Number(bucket.circuitUntil) > Date.now(), '连败达到阈值后插件熔断必须已开启')

  const after = await core.dispatchLegacyEventSettled(groupEventFor('30004'))
  assert.notEqual(after.result.via, 'group-reaction', '熔断期不再声明 REACT')
  assert.equal(
    transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length,
    3,
    '熔断期零表情调用',
  )
})

test('T4.1-4c：unknown 不重试不补文本；重复 turnId 与崩溃恢复都由真实台账抑制', async () => {
  engagementSettings()
  emojiBehavior = 'unknown'
  transportCalls.length = 0
  resetObserver()
  const ev = groupEventFor('30005')
  const settled = await core.dispatchLegacyEventSettled(ev)
  assert.equal(settled.result.state, 'unknown')
  assert.equal(transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length, 1, 'unknown 只尝试一次')
  assert.equal(transportCalls.filter((call) => call.action === 'send_group_msg').length, 0, 'unknown 不补文本')
  const entry = ledgerEntries().find((record) => record.deliveryId === `group-react:${settled.turnId}`)
  assert.ok(entry, '台账必须存在确定性 deliveryId 记录')
  assert.equal(entry.state, 'unknown')

  const anchor = String(ev.message_id)
  const anchorGroups = createGroupState({ log: logger })
  anchorGroups.appendMessage('30005', { t: Date.now(), uid: '10002', nick: '乙', text: '哈哈', mid: anchor })
  const io = { members: [{ messageId: anchor }], signal: { aborted: false } }
  const participation = { level: 'react', reaction: { messageId: anchor, emojiId: '66' }, sourceModuleId: 'group-engagement' }
  const replay = await executeGroupReaction({
    turn: { chatKey: 'group:30005', turnId: settled.turnId },
    io,
    offeredMode: 'interject',
    participation,
    groups: anchorGroups,
    outbox: sharedOutbox,
    log: logger,
    now: Date.now(),
  })
  assert.equal(replay.state, 'unknown')
  assert.equal(replay.reason, 'duplicate-suppressed')
  assert.equal(replay.deliveryId, `group-react:${settled.turnId}`)
  assert.equal(transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length, 1, '重入零新调用')

  // 崩溃恢复：sending 未落终态，重新打开台账必须收敛为 unknown 并永久抑制重放
  const crashFile = join(tempDir, 'deliveries-crash.json')
  const crashed = createDeliveryLedger({ file: crashFile, onError: () => {} })
  const crashId = 'group-react:crash-turn'
  crashed.enqueue({
    deliveryId: crashId,
    chatKey: 'group:30005',
    turnId: 'crash-turn',
    sourceModuleId: 'group-engagement',
    segments: [],
    action: 'set_msg_emoji_like',
    note: '[群参与] 表情回应',
  })
  crashed.mark(crashId, 'sending')
  const recovered = createDeliveryLedger({ file: crashFile, onError: () => {} })
  assert.equal(recovered.get(crashId).state, 'unknown', '启动恢复沿用 sending→unknown')

  const crashOutbox = createSharedOutbox({ onebot, getConfig: () => cfg, log: logger, ledgerFile: crashFile })
  const beforeCalls = transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length
  const replayAfterCrash = await executeGroupReaction({
    turn: { chatKey: 'group:30005', turnId: 'crash-turn' },
    io,
    offeredMode: 'interject',
    participation,
    groups: anchorGroups,
    outbox: crashOutbox,
    log: logger,
    now: Date.now(),
  })
  assert.equal(replayAfterCrash.state, 'unknown')
  assert.equal(replayAfterCrash.reason, 'duplicate-suppressed')
  assert.equal(
    transportCalls.filter((call) => call.action === 'set_msg_emoji_like').length,
    beforeCalls,
    '重启后台账仍为 unknown，零新网关调用',
  )
})

test('T4.1-5：两个 reply 钩子收到同一份冻结身份；质量门拦截记 skipped/reply-blocked', async () => {
  engagementSettings({ reactEnabled: false, textLiteEnabled: true })
  emojiBehavior = 'ok'
  modelReplyText = '今天天气不错，出去走走？'
  resetObserver()
  transportCalls.length = 0
  const ev = groupEventFor('30006', { message: [{ type: 'text', data: { text: '今天出去转了转走了好远' } }] })
  const settled = await core.dispatchLegacyEventSettled(ev)
  const box = globalThis.__hostContractParticipation
  assert.equal(box.replies.length, 1, 'reply 钩子必须被调用一次')
  assert.equal(box.items.length, 1, 'reply/items 钩子必须被调用一次')
  const reply = box.replies[0].info
  const items = box.items[0].info
  assert.ok(Object.isFrozen(reply), 'reply 身份必须冻结')
  assert.ok(Object.isFrozen(items), 'reply/items 身份必须冻结')
  assert.equal(reply.turnId, items.turnId)
  assert.equal(reply.turnId, settled.turnId, 'turnId 必须与回合一致')
  assert.equal(reply.topicMode, items.topicMode)
  assert.equal(reply.topicMode, 'interject')
  assert.equal(reply.participation, 'text_lite')
  assert.equal(items.participation, 'text_lite')
  assert.deepEqual(reply.triggerMessageIds, items.triggerMessageIds)
  assert.ok(Object.isFrozen(reply.triggerMessageIds))
  assert.ok(reply.triggerMessageIds.map(String).includes(String(ev.message_id)))
  // group/result 才是对外事件；dispatchLegacyEventSettled 的 result 是投递结果，不带参与级别。
  const emitted = box.results.filter((item) => item.turnId === settled.turnId).at(-1)
  assert.equal(emitted.participation, 'text_lite')
  assert.equal(emitted.state, 'sent')

  // 质量门：零信息附和返回 null → 记 skipped / reply-blocked，绝不记 sent
  engagementSettings({ reactEnabled: false, textLiteEnabled: false, guardEnabled: true })
  modelReplyText = '嗯嗯'
  resetObserver()
  transportCalls.length = 0
  const blocked = await core.dispatchLegacyEventSettled(groupEventFor('30007'))
  const blockedResult = globalThis.__hostContractParticipation.results.filter((item) => item.turnId === blocked.turnId).at(-1)
  assert.equal(blockedResult.state, 'skipped')
  assert.equal(blockedResult.reason, 'reply-blocked')
  assert.equal(transportCalls.filter((call) => call.action === 'send_group_msg').length, 0, '质量门拦截后零文本发送')
})

test('T4.1-6：每个进入 execute 的群回合最多一条 group/result，merging 取消零事件', async () => {
  engagementSettings()
  emojiBehavior = 'ok'
  const box = resetObserver()
  transportCalls.length = 0
  const settled = await core.dispatchLegacyEventSettled(groupEventFor('30008'))
  assert.equal(box.results.filter((item) => item.turnId === settled.turnId).length, 1)

  const dispatched = core.dispatchLegacyEvent(groupEventFor('30008')).catch(() => null)
  await sleep(40)
  const mergingId = core.controller.mergingTurnOf('group:30008')
  assert.ok(mergingId, '回合应仍在 merging 窗口')
  core.controller.cancel(mergingId)
  await dispatched
  await sleep(30)
  assert.equal(box.results.filter((item) => item.turnId === mergingId).length, 0, '未进入 execute 的取消回合不得伪造结果')
  assert.equal(core.controller.getTurn(mergingId).state, 'cancelled')
})

test('T4.1-7：group-topic-boundary 只读旧 reply 字段，在真实新宿主上行为不回归', async () => {
  engagementSettings({ reactEnabled: false, textLiteEnabled: false })
  emojiBehavior = 'ok'
  modelReplyText = '文化大革命 1966 年开始，1980 年结束。'
  resetObserver()
  transportCalls.length = 0
  const groupSettled = await core.dispatchLegacyEventSettled(groupEventFor('30010'))
  assert.equal(groupSettled.result.state, 'sent')
  const groupSends = transportCalls.filter((call) => call.action === 'send_group_msg')
  assert.equal(groupSends.length, 1)
  assert.ok(
    !JSON.stringify(groupSends[0].params).includes('文化大革命'),
    '群话题边界仍按旧 reply 字段改写回复',
  )

  modelReplyText = '文化大革命 1966 年开始，1980 年结束。'
  transportCalls.length = 0
  const privateSettled = await core.dispatchLegacyEventSettled({
    post_type: 'message',
    message_type: 'private',
    sub_type: 'friend',
    self_id: 20001,
    user_id: 10001,
    message_id: ++groupMessageId,
    time: Math.floor(Date.now() / 1000),
    sender: { user_id: 10001, nickname: '主人' },
    message: [{ type: 'text', data: { text: '聊聊那段历史' } }],
  })
  assert.equal(privateSettled.result.state, 'sent')
  const privateSends = transportCalls.filter((call) => call.action === 'send_private_msg')
  assert.equal(privateSends.length, 1)
  assert.ok(
    JSON.stringify(privateSends[0].params).includes('文化大革命'),
    '私聊不受群话题边界影响（模块只读群 reply）',
  )
})
