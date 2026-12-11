// 每天一份「今天学了什么」，给主人看得见进展。
// 只读状态、只写 reports/<日期>.md 一个文件；日期先校验，绝不让外部字符串拼进路径。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isValidDay } from './chatlog.mjs'

const TIME = (at) => {
  const n = Number(at)
  if (!Number.isFinite(n) || n <= 0) return '--:--'
  const d = new Date(n)
  const pad = (x) => String(x).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 生成小结正文（纯函数，好测）。 */
export function buildReport({ day, state = {}, settings = {} } = {}) {
  const runs = Number(state.runs) || 0
  const maxRuns = Number(settings.maxRunsPerDay) || 0
  const history = (Array.isArray(state.history) ? state.history : []).slice(0, 12)
  const lines = [
    `# ${String(day || '')} 学到的东西`,
    '',
    `跑了 ${runs} 轮${maxRuns ? `（上限 ${maxRuns}）` : ''}`,
    `收进人机反例：${Number(state.bots) || 0} 条`,
    `收进真人金句：${Number(state.goods) || 0} 条`,
    `从聊天流水里学到的真人发言：${Number(state.chatLines) || 0} 条`,
  ]
  if (state.lastError) lines.push(`最近一次出错：${String(state.lastError).slice(0, 120)}`)
  lines.push('', '## 这一天的每一轮')
  if (!history.length) lines.push('（今天还没跑过）')
  for (const item of history) {
    const detail = item?.detail ? `｜${String(item.detail).slice(0, 160)}` : ''
    lines.push(`- ${TIME(item?.at)} ${String(item?.reason || '定时')}｜反例 ${Number(item?.bots) || 0}｜金句 ${Number(item?.goods) || 0}｜真人 ${Number(item?.chatLines) || 0}${detail}`)
  }
  return lines.join('\n')
}

export function reportPath(dir, day) {
  if (!isValidDay(day)) throw new TypeError(`无效的日期：${JSON.stringify(day)}`)
  return join(dir, `${day}.md`)
}

/** 写小结；返回写到了哪儿。写盘失败不抛，交给调用方记日志。 */
export function writeReportFile({ dir, day, text, fsOps = { mkdirSync, writeFileSync } } = {}) {
  const file = reportPath(dir, day)
  try {
    fsOps.mkdirSync(dir, { recursive: true })
    fsOps.writeFileSync(file, String(text ?? ''), 'utf8')
    return { ok: true, file }
  } catch (error) {
    return { ok: false, file, error: error?.message || String(error) }
  }
}

/** 读某天的小结；没有就返回空字符串。 */
export function readReportFile({ dir, day, fsOps = { readFileSync } } = {}) {
  try {
    return fsOps.readFileSync(reportPath(dir, day), 'utf8')
  } catch (error) {
    return ''
  }
}
