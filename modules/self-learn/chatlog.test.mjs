// 聊天流水测试：只读真人说的实在句子，跳过机器人/占位符/太短；宿主流水与流水目录两条路。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dayKey, isLearnableLine, isValidDay, parseJsonl, readChatLines } from './lib/chatlog.mjs'

const TODAY = dayKey()
const line = (record) => JSON.stringify(record) + '\n'

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'self-learn-chatlog-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

const ROWS = [
  { t: 1, chatId: 'group:1', who: '阿三', text: '这个也太离谱了吧兄弟们' },
  { t: 2, chatId: 'group:1', who: 'bot', text: '我觉得这个视频表达了创作者对生活的热爱' },
  { t: 3, chatId: 'private:9', who: '主人', text: '私聊这句不该被学进去' },
  { t: 4, chatId: 'group:1', who: '阿三', text: '[图片]' },
  { t: 5, chatId: 'group:1', who: '阿三', text: '短的' },
  { t: 6, chatId: 'group:1', who: '阿三', text: '这个也太离谱了吧兄弟们' },
  { t: 7, chatId: 'group:1', who: '老李', text: '笑死，结果我妈说这不就是我吗' },
]

test('只学群聊里真人说的实在句子：跳过机器人、占位符、太短、重复', () => withDir((dir) => {
  writeFileSync(join(dir, `${TODAY}.jsonl`), ROWS.map(line).join(''), 'utf8')
  const result = readChatLines({ dir })
  assert.equal(result.source, 'file')
  assert.equal(result.day, TODAY)
  assert.deepEqual(result.lines, ['这个也太离谱了吧兄弟们', '笑死，结果我妈说这不就是我吗'])
}))

test('打开「也看私聊」才会读到私聊', () => withDir((dir) => {
  writeFileSync(join(dir, `${TODAY}.jsonl`), ROWS.map(line).join(''), 'utf8')
  const lines = readChatLines({ dir, onlyGroup: false }).lines
  assert.ok(lines.includes('私聊这句不该被学进去'))
}))

test('今天的流水没有就读最近一天；日期不合法不拼路径', () => withDir((dir) => {
  writeFileSync(join(dir, '2026-01-02.jsonl'), line({ chatId: 'group:1', who: '阿三', text: '这是昨天说的好玩的话' }), 'utf8')
  assert.equal(readChatLines({ dir }).day, '2026-01-02')
  assert.deepEqual(readChatLines({ dir }).lines, ['这是昨天说的好玩的话'])
  // 不合法的日期回落今天；今天没流水就还是读最近一天，绝不会把越界字符串拼进路径
  assert.equal(readChatLines({ dir, day: '../../etc/passwd' }).day, '2026-01-02')
  assert.equal(isValidDay('2026-02-30'), true, '形状合法就交给宿主/文件名规则，这里只挡拼接')
  assert.equal(isValidDay('../2026-01-01'), false)
}))

test('有宿主 core.chatLog 就优先用它；它坏了才退回流水目录', () => withDir((dir) => {
  writeFileSync(join(dir, `${TODAY}.jsonl`), line(ROWS[0]), 'utf8')
  const chatLog = {
    listDays: () => [TODAY],
    readDay: () => [ROWS[6]],
  }
  const fromHost = readChatLines({ dir, chatLog })
  assert.equal(fromHost.source, 'chatlog')
  assert.deepEqual(fromHost.lines, ['笑死，结果我妈说这不就是我吗'])

  const broken = { listDays: () => [TODAY], readDay: () => { throw new Error('流水坏了') } }
  const logs = []
  const fallback = readChatLines({ dir, chatLog: broken, log: (m) => logs.push(m) })
  assert.equal(fallback.source, 'file')
  assert.deepEqual(fallback.lines, ['这个也太离谱了吧兄弟们'])
  assert.ok(logs[0].includes('流水坏了'))
}))

test('字数上限从最新往前数，读满就停', () => withDir((dir) => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ chatId: 'group:1', who: '阿三', text: `第 ${i} 句：这个真的好离谱啊` }))
  writeFileSync(join(dir, `${TODAY}.jsonl`), rows.map(line).join(''), 'utf8')
  const lines = readChatLines({ dir, maxChars: 1000 }).lines
  assert.ok(lines.length >= 1)
  assert.ok(lines.length < rows.length, '不会把整天的流水都读进来')
  assert.ok(lines.at(-1).startsWith('第 99 句'), '最新的那条一定要在')
}))

test('坏行跳过，不影响同一天其他行', () => withDir((dir) => {
  writeFileSync(join(dir, `${TODAY}.jsonl`), `{ broken\n${line(ROWS[0])}`, 'utf8')
  assert.equal(parseJsonl(`{ broken\n${line(ROWS[0])}`).length, 1)
  assert.deepEqual(readChatLines({ dir }).lines, ['这个也太离谱了吧兄弟们'])
}))

test('目录不存在 = 没有可学的，不报错', () => {
  const result = readChatLines({ dir: join(tmpdir(), 'self-learn-missing-' + Date.now()) })
  assert.deepEqual(result, { day: TODAY, lines: [], source: 'none' })
  assert.equal(isLearnableLine('这个也太离谱了吧兄弟们', { chatId: 'group:1' }), true)
  assert.equal(isLearnableLine('这个也太离谱了吧兄弟们', { chatId: 'private:1' }), false)
  assert.equal(isLearnableLine('这个也太离谱了吧兄弟们', { chatId: 'group:1', who: 'bot' }), false)
  assert.equal(isLearnableLine(undefined), false)
})
