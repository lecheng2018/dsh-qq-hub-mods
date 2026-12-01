// 群参与分级 · 纯决策（T3.2）。零副作用：不调 LLM、不读长期记忆、不写文件、不请求网络；
// 时间 / 随机 / 反馈快照一律由调用方注入，方便固定序列测试。
//
// 输出契约（宿主 group/participate 声明式钩子）：
//   · undefined            = 不接管（宿主按 FULL 处理）
//   · { shadow: true, suggested } = Shadow 模式内部统计用 —— **入口绝不能把它当作接管对象返回给宿主**
//   · { level: 'react', reaction: { messageId, emojiId } }   声明 REACT（宿主经 Shared Outbox 执行）
//   · { level: 'text_lite', limits: { maxBubbles, maxChars } } 声明 TEXT_LITE（仍调模型，只收紧分条）
//
// Shadow 与 Engage 共用同一套硬性前置与评分口径（含有效 messageId / bias / 冷却 / 熔断 /
// emoji 校验）：Shadow 只是把候选级别包装成统计对象，绝不改变声明行为。

// 轻量回应 cue：短促共鸣词，插话发个表情很自然。
const REACT_CUES = ['哈哈', '笑死', '好耶', '可爱', '确实', '+1', '哈哈哈', '草', '牛', '赞', '太真实了', '乐']
// 需要实际内容的信号：出现即强制排除 REACT（问求助、要资料、贴代码、要解释步骤、带地址/文件）。
const CONTENT_BLOCK_RE = /[?？]|求助|帮[我忙]|怎么办|怎么弄|怎么解|请问|查一下|查查|搜一下|搜索|资料|文档|教程|代码|报错|解释一下|为什么|怎么用|步骤|攻略|地址|链接|网址|下载|文件|看看这个|帮我看看/i
// 短文本（不含标点）加分；长文本降分。
const SHORT_TEXT_CHARS = 12
const LONG_TEXT_CHARS = 40
// 与宿主 group-reaction-execution 的校验同口径：messageId 正整数、emojiId 1~10 位正整数
// （宿主会拒绝 '0' / '066'，这里同样拒绝，绝不声明会被宿主打回的形状）。
const MESSAGE_ID_RE = /^[1-9][0-9]*$/
const EMOJI_ID_RE = /^[1-9][0-9]{0,9}$/

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** 数值配置读取：仅当值是 undefined / null / 空串 / 非有限数时才回退默认 —— 显式 0 不被吞掉。 */
export function finiteNum(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** emojiIds 兼容面板字符串（'66,76'）与数组两种存法；按宿主口径过滤为 1~10 位正整数。 */
export function normalizeEmojiIds(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,，\s\n]+/)
  return raw.map((v) => String(v).trim()).filter((v) => EMOJI_ID_RE.test(v))
}

/** emojiId 只能从 settings.emojiIds（归一化后）经 random 选出，消息文本永远指定不了表情。 */
export function pickEmojiId(emojiIds, random) {
  const ids = normalizeEmojiIds(emojiIds)
  if (!ids.length) return null
  const pick = Math.floor(random() * ids.length) % ids.length
  return ids[pick]
}

/** allowedGroupIds 兼容数组与逗号分隔字符串两种存法。 */
export function normalizeAllowedGroupIds(value) {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean)
  return String(value || '').split(/[,，\s\n]+/).map((v) => v.trim()).filter(Boolean)
}

/** 评分：只做纯文本的启发式打分，0 ~ 1。 */
export function scoreReply(text) {
  const plain = String(text || '')
  const trimmed = plain.trim()
  if (!trimmed) return { score: 0, blocked: true }
  if (CONTENT_BLOCK_RE.test(plain)) return { score: 0, blocked: true, blockedBy: 'content-need' }
  let score = 0.15 // 基线：纯文本无事发生时的保守起点
  for (const cue of REACT_CUES) {
    if (trimmed.includes(cue)) { score += 0.34; break } // 命中一类 cue 即可，不逐词累加
  }
  const compact = trimmed.replace(/[\s\p{P}]/gu, '')
  if (compact.length && compact.length <= SHORT_TEXT_CHARS) score += 0.35
  if (plain.length > LONG_TEXT_CHARS) score -= 0.45
  return { score: clamp(score, 0, 1), blocked: false }
}

/**
 * 群插话参与决策。
 * @param {object} input 全部显式注入：decision / msg / recentTexts / settings / feedbackSnapshot /
 *                       lastReactAt / circuitUntil / random / now
 * @returns {undefined | {shadow: true, suggested: string, score: number} |
 *                   {level: 'react', reaction: object, score: number} |
 *                   {level: 'text_lite', limits: object, score: number}}
 */
export function decideParticipation(input = {}) {
  const decision = input.decision || {}
  const msg = input.msg || {}
  const settings = input.settings || {}
  const random = typeof input.random === 'function' ? input.random : Math.random
  const now = finiteNum(input.now, Date.now())
  const lastReactAt = finiteNum(input.lastReactAt, 0)
  const circuitUntil = finiteNum(input.circuitUntil, 0)

  // ---- 硬性前置 1~3：非 interject / 未启用 / 群不在白名单 ----
  if (decision.reply !== true || decision.mode !== 'interject') return undefined
  if (settings.enabled !== true) return undefined
  const groupId = String(msg.groupId || String(msg.chatId || '').replace(/^group:/, ''))
  const allowed = normalizeAllowedGroupIds(settings.allowedGroupIds)
  if (!allowed.includes(groupId)) return undefined

  // ---- 硬性前置 4 + 评分口径（Shadow 与 Engage 完全共用）----
  const { score: rawScore, blocked } = scoreReply(msg.text)
  // bias 生效值：仅 feedbackBiasEnabled === true 时把快照 bias 钳制后加进评分；
  // 关闭（或未传）时有效 bias 恒为 0 —— 回滚关掉反馈偏置立刻生效，且显式 0 的 limit 不被吞掉。
  const biasLimit = clamp(finiteNum(settings.feedbackBiasLimit, 0.1), 0, 1)
  const bias = settings.feedbackBiasEnabled === true
    ? clamp(finiteNum((input.feedbackSnapshot || {}).bias, 0), -biasLimit, biasLimit)
    : 0
  if (blocked) {
    // 内容信号排除：不参与 REACT / TEXT_LITE；Shadow 记一条 full 建议便于样本统计。
    return settings.mode === 'shadow' ? { shadow: true, suggested: 'full', score: rawScore } : undefined
  }
  const score = clamp(rawScore + bias, 0, 1)

  const reactEnabled = settings.reactEnabled === true
  const textLiteEnabled = settings.textLiteEnabled === true
  const hasValidMessageId = MESSAGE_ID_RE.test(String(msg.messageId ?? '')) // '0' / '066' / 空全部拒绝
  const cooldownMs = Math.max(0, finiteNum(settings.reactCooldownMs, 90000))
  const cooldownDone = !lastReactAt || now - lastReactAt >= cooldownMs
  const circuitOpen = circuitUntil > now
  const emojiReady = normalizeEmojiIds(settings.emojiIds).length > 0
  // 评分候选：Shadow 用纯评分意见（硬性前置含 messageId / 冷却 / 熔断 / emoji，不含 reactEnabled /
  // textLiteEnabled 开关 —— 那两个开关只决定 Engage 是否真实声明）
  const reactCandidate = hasValidMessageId && !circuitOpen && cooldownDone
    && score >= finiteNum(settings.reactScoreThreshold, 0.72) && emojiReady
  const textLiteCandidate = score >= finiteNum(settings.textLiteScoreThreshold, 0.4)

  let candidate = 'full'
  if (reactCandidate) candidate = 'react'
  else if (textLiteCandidate) candidate = 'text_lite'

  // ---- Shadow：只把候选级别包装成统计对象，绝不当接管对象 ----
  if (settings.mode === 'shadow') return { shadow: true, suggested: candidate, score }

  // ---- Engage：reactEnabled / textLiteEnabled 决定真实声明 ----
  // reactEnabled=false 时 candidate='react' 落到 text_lite（分数仍达 text_lite 阈值）
  if (candidate === 'react' && reactEnabled) {
    const emojiId = pickEmojiId(settings.emojiIds, random)
    if (emojiId) {
      return { level: 'react', reaction: { messageId: String(msg.messageId), emojiId }, score }
    }
  }
  if (textLiteEnabled && (candidate === 'text_lite' || (candidate === 'react' && !reactEnabled))
    && score >= finiteNum(settings.textLiteScoreThreshold, 0.4)) {
    return {
      level: 'text_lite',
      limits: {
        maxBubbles: clamp(Math.round(finiteNum(settings.textLiteMaxBubbles, 1)), 1, 12),
        maxChars: clamp(Math.round(finiteNum(settings.textLiteMaxChars, 80)), 10, 500),
      },
      score,
    }
  }
  return undefined
}
