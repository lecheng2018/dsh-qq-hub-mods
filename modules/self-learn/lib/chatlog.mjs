// 聊天流水：读宿主共享流水，挑出「真人怎么说话」的句子。
//
// 优先走宿主 core.chatLog（会校验日期、过滤坏行）；宿主没给这个能力时退回按天读
// modules-data 旁边的 chatlog 目录（和 distill 模块同一套兜底做法）。
// 只读、只取文字：不写流水、不删流水，占位符（[图片]、[合并转发]）和纯表情直接扔掉。

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { meaningfulChars } from './classify.mjs'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** 本机日期键（YYYY-MM-DD）；流水文件名就是它。 */
export function dayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function isValidDay(day) {
  return DAY_RE.test(String(day ?? ''))
}

/** 一条流水记录算不算「真人说的话」。 */
export function isLearnableLine(text, { onlyGroup = true, chatId = '', who = '' } = {}) {
  if (!text || typeof text !== 'string') return false
  if (String(who || '') === 'bot') return false
  if (onlyGroup && !String(chatId || '').startsWith('group:')) return false
  const t = text.trim()
  if (t.length < 8) return false
  return meaningfulChars(t) >= 4
}

/**
 * 读某一天（默认今天）的真人发言。
 * @param {object} o
 * @param {string} [o.dir] 流水目录（宿主没给 core.chatLog 时用）
 * @param {object} [o.chatLog] 宿主 core.chatLog（有 listDays/readDay 就用它）
 * @param {string} [o.day] 哪一天；缺省今天
 * @param {number} [o.maxChars] 最多读多少字的原文（从最新往前数）
 * @param {boolean} [o.onlyGroup] 只学群聊
 * @param {(msg: string) => void} [o.log]
 * @returns {{ day: string, lines: string[], source: 'chatlog'|'file'|'none' }}
 */
export function readChatLines({ dir = '', chatLog = null, day = '', maxChars = 8000, onlyGroup = true, log = () => {} } = {}) {
  const wantDay = isValidDay(day) ? String(day) : dayKey()
  const budget = Math.max(1000, Math.round(Number(maxChars) || 8000))

  let records = []
  let source = 'none'
  let usedDay = wantDay

  if (chatLog && typeof chatLog.listDays === 'function' && typeof chatLog.readDay === 'function') {
    try {
      const days = chatLog.listDays()
      usedDay = days.includes(wantDay) ? wantDay : (days[days.length - 1] || wantDay)
      records = chatLog.readDay(usedDay) || []
      source = 'chatlog'
    } catch (error) {
      log(`读聊天流水失败（改看聊天记录目录）：${error?.message || error}`)
      records = []
    }
  }

  if (!records.length && dir) {
    const file = pickFile(dir, wantDay)
    if (file) {
      usedDay = file.day
      try {
        records = parseJsonl(readFileSync(file.path, 'utf8'))
        source = 'file'
      } catch (error) {
        log(`读聊天流水失败：${error?.message || error}`)
        records = []
      }
    }
  }

  const lines = []
  const seen = new Set()
  let used = 0
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i]
    if (!isLearnableLine(record?.text, { onlyGroup, chatId: record?.chatId, who: record?.who })) continue
    const text = String(record.text).replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim()
    if (seen.has(text)) continue
    seen.add(text)
    lines.push(text)
    used += text.length
    if (used >= budget) break
  }
  lines.reverse()
  return { day: usedDay, lines, source }
}

/** 找这一天（或最近一天）的流水文件。 */
function pickFile(dir, day) {
  const today = join(dir, `${day}.jsonl`)
  try {
    readFileSync(today)
    return { path: today, day }
  } catch (error) {}
  try {
    const names = readdirSync(dir)
      .map((name) => (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) ? name.slice(0, 10) : ''))
      .filter(Boolean)
      .sort()
    const latest = names[names.length - 1]
    return latest ? { path: join(dir, `${latest}.jsonl`), day: latest } : null
  } catch (error) {
    return null
  }
}

/** 一行一个 JSON；坏行跳过，不让一整天的流水因为一行坏了就白读。 */
export function parseJsonl(raw) {
  const out = []
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value)
    } catch (error) {}
  }
  return out
}
