// 两本语料库：反面教材（一眼人机的话）和真人金句。
//
// 一个文件一本，都是 { version, items: [{ at, text, why, score, source }] }。
// 规矩：
//   · 只写 api.dataDir() 里的两个文件，不读别处；
//   · 入库前去重（折叠空白 + 小写取前 80 字当键），有上限，超了丢最旧的；
//   · 写盘先写 .tmp 再 rename，崩了也不会留下半个文件；
//   · 条目只存白名单字段，不存聊天原文之外的东西（没有 msg、raw、堆栈）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const CORPUS_VERSION = 1

/** kind → 文件名。只有这两本，别的 kind 一律拒绝。 */
export const CORPUS_FILES = Object.freeze({ bad: 'reverses.json', good: 'goods.json' })

/** 一条最多存多少字。 */
const TEXT_LIMIT = 300

/** 去重用的键：折叠空白、小写、取前 80 字。 */
export function keyOf(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase()
}

function fileOf(kind) {
  const name = CORPUS_FILES[kind]
  if (!name) throw new TypeError(`未知的语料库：${JSON.stringify(kind)}`)
  return name
}

/** 读一个库；文件坏了/格式不对就当空库，绝不把坏数据写回去。 */
export function readCorpusFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const items = Array.isArray(parsed?.items) ? parsed.items : []
    return {
      version: CORPUS_VERSION,
      items: items.filter((item) => item && typeof item.text === 'string' && item.text.trim())
        .map((item) => ({
          at: Number(item.at) || 0,
          text: String(item.text).slice(0, TEXT_LIMIT),
          why: String(item.why || '').slice(0, 80),
          score: Number(item.score) || 0,
          source: String(item.source || '').slice(0, 80),
        })),
    }
  } catch (error) {
    return { version: CORPUS_VERSION, items: [] }
  }
}

function writeCorpusFile(file, data, fsOps, onError) {
  try {
    fsOps.mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fsOps.writeFileSync(tmp, JSON.stringify(data), 'utf8')
    fsOps.renameSync(tmp, file)
    return true
  } catch (error) {
    onError?.(`写语料库失败（旧文件已保留）：${error?.message || error}`)
    return false
  }
}

const realFsOps = { mkdirSync, readFileSync, renameSync, writeFileSync }

/**
 * 建两本库。
 * @param {object} o
 * @param {string} o.dir 数据目录（api.dataDir()）
 * @param {(msg: string) => void} [o.log]
 * @param {object} [o.fsOps] 测试可注入的文件系统
 */
export function createCorpus({ dir, log = () => {}, fsOps = realFsOps } = {}) {
  if (!dir) throw new TypeError('createCorpus 需要 dir')
  const pathOf = (kind) => join(dir, fileOf(kind))

  function load(kind) {
    return readCorpusFile(pathOf(kind))
  }

  function save(kind, data) {
    return writeCorpusFile(pathOf(kind), data, fsOps, log)
  }

  /**
   * 收一条。重复或空行返回 false（调用方据此计数）。
   * cap 由调用方给，默认 60，最少 10 条。
   */
  function add(kind, text, { why = '', source = '', score = 0, cap = 60, at = Date.now() } = {}) {
    const t = String(text ?? '').replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT)
    if (!t) return false
    const data = load(kind)
    const key = keyOf(t)
    if (data.items.some((item) => keyOf(item.text) === key)) return false
    data.items.unshift({ at: Number(at) || Date.now(), text: t, why: String(why || '').slice(0, 80), score: Number(score) || 0, source: String(source || '').slice(0, 80) })
    const limit = Math.max(10, Math.round(Number(cap) || 60))
    if (data.items.length > limit) data.items = data.items.slice(0, limit)
    return save(kind, data)
  }

  function list(kind) {
    return load(kind).items
  }

  function remove(kind, text) {
    const key = keyOf(text)
    if (!key) return false
    const data = load(kind)
    const before = data.items.length
    data.items = data.items.filter((item) => keyOf(item.text) !== key)
    if (data.items.length === before) return false
    save(kind, data)
    return true
  }

  /** 清掉 at 早于 cutoff 的条目；返回清掉几条。days ≤ 0 表示不自动清。 */
  function prune(cutoff) {
    const limit = Number(cutoff)
    if (!Number.isFinite(limit) || limit <= 0) return { bad: 0, good: 0 }
    const out = { bad: 0, good: 0 }
    for (const kind of Object.keys(CORPUS_FILES)) {
      const data = load(kind)
      const before = data.items.length
      data.items = data.items.filter((item) => (Number(item.at) || 0) >= limit)
      out[kind] = before - data.items.length
      if (out[kind] > 0) save(kind, data)
    }
    return out
  }

  function stats() {
    const dayAgo = Date.now() - 86_400_000
    const bad = load('bad').items
    const good = load('good').items
    return {
      bad: bad.length,
      good: good.length,
      badToday: bad.filter((item) => (Number(item.at) || 0) >= dayAgo).length,
      goodToday: good.filter((item) => (Number(item.at) || 0) >= dayAgo).length,
    }
  }

  return { add, list, remove, prune, stats, load, save, pathOf }
}

/** 从 items 里轮换取 n 条，起点按 cursor 推进：每轮别老塞同几条，不然只会背那两句。 */
export function rotate(items, n, cursor = 0) {
  const list = Array.isArray(items) ? items : []
  const count = Math.max(0, Math.round(Number(n) || 0))
  if (!list.length || count <= 0) return []
  const start = Math.abs(Math.round(Number(cursor) || 0)) % list.length
  const out = []
  for (let i = 0; i < Math.min(count, list.length); i++) out.push(list[(start + i) % list.length])
  return out
}
