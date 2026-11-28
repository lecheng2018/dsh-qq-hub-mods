// 群参与分级 · 反馈观察与一次性结算（T3.5）。
//
// 红线：
//   · group/result 只读观察，绝不当成执行事实源（Outbox 台账才是）；
//   · ${chatId}:${turnId} 有界去重，同一条结果绝不重复结算（结果计数 / pending / REACT
//     熔断账全部在同一次 mutate 内完成，重复结果零副作用）；
//   · 仅 sent / partial + interject + feedbackEnabled 建 pending；failed / unknown /
//     cancelled / skipped 只记结果计数；REACT 的 unknown 额外谨慎计数（绝不当作
//     ignored / 成功 / 失败），文本回合 unknown 不污染 REACT 账；
//   · REACT 熔断账（reactUnknownCount / consecutiveFailures / circuitUntil / lastReactAt）
//     收口在 onReactResult 一处，无论 feedbackEnabled 开或关都恰好记一次；
//   · message 观察始终返回 undefined（绝不接管消息），只统计同群 live pending 的
//     followup —— 无 pending 的群零写盘零建桶；
//   · 每 turnId 至多一次终态结算与一次 bias 调整（recentTurnIds 有界去重）；
//   · feedbackBiasEnabled=false 时仍统计但不调整 bias；
//   · 重启恢复后按 expiresAt 结算持久化的 pending，不重放未落盘事件、不重复调 bias。

export function resultKey(chatId, turnId) {
  return `${chatId}:${turnId}`
}

export function clampBias(value, limit) {
  const min = -Math.abs(Number(limit) || 0)
  const max = Math.abs(Number(limit) || 0)
  return Math.min(max, Math.max(min, Number(value) || 0))
}

export function outcomeFor(pending) {
  const speakers = new Set(Array.isArray(pending.followupSpeakerIds) ? pending.followupSpeakerIds : [])
  if ((Number(pending.followupCount) || 0) >= 2 || speakers.size >= 2) return 'extended'
  if ((Number(pending.followupCount) || 0) === 1) return 'connected'
  return 'ignored'
}

/** 终态 → bias 方向：connected / extended 加步长，ignored 减步长。 */
const BIAS_DIRECTION = { connected: 1, extended: 1, ignored: -1 }

/**
 * @param {object} o
 * @param {object} o.store createGroupEngagementStore 的实例
 * @param {() => object} o.settings 只读设置快照（feedbackWindowMs / feedbackBiasStep /
 *        feedbackBiasLimit / feedbackBiasEnabled / maxRecentTurnIdsPerGroup /
 *        maxPendingPerGroup / maxGroups / reactFailureCircuit / reactCircuitPauseMs）
 * @param {string | (() => string)} [o.botId] 机器人 QQ（函数 = 实时读取当前 botQQ，排除自发消息）
 */
export function createFeedbackEngine({ store, settings, botId = '' }) {
  const seenMessageIds = new Map() // chatId -> Set<messageId>（纯内存去重，外层按群有界，不持久化）
  const MAX_SEEN_MESSAGE_IDS = 512

  const settingsOf = () => {
    const s = settings ? (typeof settings === 'function' ? settings() : settings) : {}
    return {
      feedbackWindowMs: Math.max(1000, Number(s.feedbackWindowMs) || 180_000),
      feedbackBiasStep: Math.max(0, Number(s.feedbackBiasStep) || 0.02),
      feedbackBiasLimit: Math.abs(Number(s.feedbackBiasLimit) || 0.1),
      feedbackBiasEnabled: s.feedbackBiasEnabled === true,
      maxRecentTurnIdsPerGroup: Math.max(16, Number(s.maxRecentTurnIdsPerGroup) || 128),
      maxPendingPerGroup: Math.max(4, Number(s.maxPendingPerGroup) || 32),
      maxGroups: Math.max(1, Number(s.maxGroups) || 200),
      reactFailureCircuit: Math.max(1, Number(s.reactFailureCircuit) || 3),
      reactCircuitPauseMs: Math.max(0, Number(s.reactCircuitPauseMs) || 600_000),
      feedbackEnabled: s.feedbackEnabled === true,
    }
  }

  const botIdOf = () => (typeof botId === 'function' ? String(botId() || '') : String(botId || ''))

  function trimSeen(chatId) {
    const set = seenMessageIds.get(chatId)
    if (!set) return
    while (set.size > MAX_SEEN_MESSAGE_IDS) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      set.delete(oldest)
    }
  }

  return {
    /** 消费 group/result：去重 + 结果计数 + pending（feedbackEnabled）+ REACT 熔断账，
     *  全部在同一次 mutate 内按同一 dedupeKey 完成 —— 重复结果零副作用、REACT 账恰好一次。 */
    onGroupResult(result) {
      if (!result || typeof result !== 'object') return
      const chatId = String(result.chatId || '')
      const turnId = String(result.turnId || '')
      if (!chatId || !turnId) return
      const s = settingsOf()
      store.mutate(chatId, (bucket) => {
        const key = resultKey(chatId, turnId)
        if (bucket.recentResultKeys.includes(key)) return // 有界去重：同一条结果绝不重复处理
        bucket.recentResultKeys.push(key)
        if (bucket.recentResultKeys.length > s.maxRecentTurnIdsPerGroup) {
          bucket.recentResultKeys = bucket.recentResultKeys.slice(-s.maxRecentTurnIdsPerGroup)
        }
        const state = String(result.state || '')
        bucket.resultCounts[state] = (bucket.resultCounts[state] || 0) + 1
        // ---- REACT 熔断账（唯一收口）：仅本模块声明的 REACT 回合 ----
        if (result.participation === 'react' && result.sourceModuleId === 'group-engagement') {
          if (state === 'failed') {
            bucket.consecutiveFailures = (Number(bucket.consecutiveFailures) || 0) + 1
            if (bucket.consecutiveFailures >= s.reactFailureCircuit) {
              bucket.circuitUntil = (Number(result.at) || Date.now()) + s.reactCircuitPauseMs
              bucket.consecutiveFailures = 0
            }
          } else if (state === 'unknown') {
            bucket.reactUnknownCount = (Number(bucket.reactUnknownCount) || 0) + 1 // 谨慎计数：不当失败也不当成功
          } else if (state === 'sent') {
            bucket.consecutiveFailures = 0
            bucket.lastReactAt = Number(result.at) || Date.now()
          }
        }
        // ---- pending：仅 sent / partial + interject + feedbackEnabled ----
        if (s.feedbackEnabled && (state === 'sent' || state === 'partial') && result.topicMode === 'interject') {
          const now = Number(result.at) || Date.now()
          bucket.pending.push({
            turnId,
            chatId,
            participation: String(result.participation || 'full'),
            triggerMessageIds: Array.isArray(result.triggerMessageIds) ? result.triggerMessageIds.map(String) : [],
            createdAt: now,
            expiresAt: now + s.feedbackWindowMs,
            followupCount: 0,
            followupSpeakerIds: [],
          })
          if (bucket.pending.length > s.maxPendingPerGroup) bucket.pending = bucket.pending.slice(-s.maxPendingPerGroup)
        }
        bucket.lastActiveAt = Date.now()
      })
    },

    /** 消费 REACT 终态：独立于 feedbackEnabled 的熔断去重账（reactResultKeys 有界持久）。 */
    onReactResult(result) {
      if (!result || typeof result !== 'object') return
      if (result.participation !== 'react' || result.sourceModuleId !== 'group-engagement') return
      const chatId = String(result.chatId || '')
      const turnId = String(result.turnId || '')
      if (!chatId || !turnId) return
      const s = settingsOf()
      store.mutate(chatId, (bucket) => {
        const key = resultKey(chatId, turnId)
        if (bucket.reactResultKeys.includes(key)) return // 熔断账去重：同回合结果只记一次
        bucket.reactResultKeys.push(key)
        if (bucket.reactResultKeys.length > s.maxRecentTurnIdsPerGroup) {
          bucket.reactResultKeys = bucket.reactResultKeys.slice(-s.maxRecentTurnIdsPerGroup)
        }
      })
    },

    /** 消费 message：只观察，始终返回 undefined，绝不接管消息。
     *  无 pending 的群零写盘零建桶；有 live pending 且 messageId 未见过才 mutate。 */
    onMessage(msg) {
      if (!msg || typeof msg !== 'object') return undefined
      const chatId = String(msg.chatId || '')
      if (!chatId.startsWith('group:')) return undefined
      const messageId = String(msg.messageId || '')
      if (!messageId) return undefined
      const senderId = String(msg.userId || msg.sender?.userId || '')
      if (msg.self === true) return undefined
      const bot = botIdOf()
      if (bot && senderId === bot) return undefined // 机器人自发消息（botQQ 实时读取）
      const s = settingsOf()
      const now = Date.now()
      // 预读（getBucket 是深拷贝副本）：无 pending 的群直接返回，绝不建桶触发写盘
      const snapshot = store.getBucket(chatId)
      if (!snapshot.pending.length) return undefined
      const live = snapshot.pending.filter((p) => Number(p.expiresAt) > now)
      if (!live.length) return undefined // 全部过期：由结算负责，本条消息不计数
      const triggersOnly = live.every((p) => Array.isArray(p.triggerMessageIds) && p.triggerMessageIds.includes(messageId))
      if (triggersOnly) return undefined // 全是本回合触发消息：无 followup 可计
      let set = seenMessageIds.get(chatId)
      if (!set) {
        // 外层按群有界：超过 maxGroups 淘汰最旧插入的群键
        while (seenMessageIds.size >= s.maxGroups) {
          const oldest = seenMessageIds.keys().next().value
          if (oldest === undefined) break
          seenMessageIds.delete(oldest)
        }
        set = new Set()
        seenMessageIds.set(chatId, set)
      }
      if (set.has(messageId)) return undefined // 重复 messageId 不重复计数
      store.mutate(chatId, (bucket) => {
        set.add(messageId)
        trimSeen(chatId)
        for (const pending of bucket.pending) {
          if (Number(pending.expiresAt) <= now) continue // 过期的由结算负责
          if (Array.isArray(pending.triggerMessageIds) && pending.triggerMessageIds.includes(messageId)) continue
          pending.followupCount = (Number(pending.followupCount) || 0) + 1
          const speakers = Array.isArray(pending.followupSpeakerIds) ? pending.followupSpeakerIds : []
          if (senderId && !speakers.includes(senderId) && speakers.length < 16) speakers.push(senderId)
          pending.followupSpeakerIds = speakers
        }
        bucket.lastActiveAt = Date.now()
      })
      // 新事件到来顺手扫描过期 pending（settleExpired 对无过期项零写盘）
      this.settleExpired(now)
      return undefined
    },

    /** 结算过期 pending：每 turnId 至多一次终态 + 一次 bias 调整。
     *  无过期 pending 的群绝不触发 mutate（零写盘、零 lastActiveAt 刷新）。 */
    settleExpired(now = Date.now()) {
      const s = settingsOf()
      const settled = []
      for (const chatId of store.groupIds()) {
        const bucket = store.getBucket(chatId)
        const expired = bucket.pending.filter((p) => Number(p.expiresAt) <= now)
          .filter((p) => !bucket.recentTurnIds.includes(String(p.turnId || '')))
        if (!expired.length) continue // 无过期项：零写盘
        store.mutate(chatId, (b) => {
          const still = []
          for (const pending of b.pending) {
            const turnId = String(pending.turnId || '')
            if (Number(pending.expiresAt) > now) { still.push(pending); continue }
            if (b.recentTurnIds.includes(turnId)) continue // 每 turnId 至多结算一次
            const outcome = outcomeFor(pending)
            b.recentTurnIds.push(turnId)
            if (b.recentTurnIds.length > s.maxRecentTurnIdsPerGroup) {
              b.recentTurnIds = b.recentTurnIds.slice(-s.maxRecentTurnIdsPerGroup)
            }
            b.feedbackCounts[outcome] = (b.feedbackCounts[outcome] || 0) + 1
            if (s.feedbackBiasEnabled && BIAS_DIRECTION[outcome]) {
              b.bias = clampBias((Number(b.bias) || 0) + BIAS_DIRECTION[outcome] * s.feedbackBiasStep, s.feedbackBiasLimit)
            }
            settled.push({ chatId, turnId, outcome })
          }
          b.pending = still
        })
      }
      return settled
    },

    dispose() {
      seenMessageIds.clear()
    },
  }
}
