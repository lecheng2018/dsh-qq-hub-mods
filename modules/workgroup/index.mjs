// 指挥台（QQ Hub 版）：把「一个只有主人和机器人两个人的 QQ 群」变成随时能派活的工作台——
//   1. 群内每条消息必回（group/decide 强制 must），不用 @，也不会用 [沉默] 躲开；
//   2. 这个群可以单独指定模型和思考强度（model 钩子，留空跟随全局）；
//   3. 注入「小步汇报、改动先等点头」的工作方式规则，并按轮补一条上下文；
//   4. 群里不发任何表情/贴图（硬拦，不靠她自觉）。
//
// 和上游 aureth-labs/dsh-aurabot-qq-mods 的 modules/workgroup 相比，QQ Hub 宿主的两处硬边界
// 决定了这一版必须收窄（详见 README「与上游的差异」）：
//   · 宿主 access.levelFor 规定「群聊永远不超过 social」——群里的工具层是社交工具，不是本机完整工具；
//   · qq_send_file 只在主人私聊（full 档）挂载——群里没有把本机文件发进群文件的工具。
// 所以本模块不碰 group.ownerTools / group.workGroups（QQ Hub 没有这两个配置字段），
// 也不绕过宿主去直发文件；它只管「判定哪些群是工作群」和「在这些群里怎么回」。
//
// 判定：群在宿主群白名单里，主人必须在成员里，且每个成员都在「模块白名单 + 主人 + 机器人自己」里。
// 两人群最省事：成员天然满足，白名单留空即可。
// 读成员失败时沿用上一轮判定，连续 3 轮都读不到才摘掉——一次超时不该让「必回」当场失效，
// 但网关长期不通也不能一直给待遇。

/** 只留数字。QQ 号从网关回来可能是数字也可能是字符串，统一成字符串再比。 */
export const digits = (v) => String(v ?? '').replace(/\D/g, '')

/** 面板里的白名单文本 → 去重后的 QQ 号数组。逗号、分号、空白都算分隔，太短的不收。 */
export const parseWhitelist = (raw) =>
  [...new Set(String(raw || '').split(/[\s,，;；]+/).map(digits).filter((s) => s.length >= 5))]

/**
 * 一个群算不算指挥台：主人必须在成员里，且每个成员都在「白名单 + 主人 + 机器人自己」里。
 * 空成员表一律不算——读不到成员就不是「确认全员自己人」，宁可不给。
 */
export const isWorkGroupMembers = (memberIds, allowed, owner) => {
  const ids = [...new Set((memberIds || []).map(digits).filter(Boolean))]
  if (!ids.length) return false
  const me = digits(owner)
  if (!me || !ids.includes(me)) return false
  return ids.every((u) => allowed.has(u))
}

/** 最省事的形态：群里只有主人和机器人两个人。 */
export const isPairPost = (memberIds, owner, bot) => {
  const ids = [...new Set((memberIds || []).map(digits).filter(Boolean))]
  const me = digits(owner)
  const b = digits(bot)
  return Boolean(me && b) && ids.length === 2 && ids.includes(me) && ids.includes(b)
}

/** 扫描间隔下限：太小会频繁打网关。 */
export const scanInterval = (v) => Math.max(30, Math.floor(Number(v) || 120))

/** 群号列表 → 稳定的名单文本（面板、日志、规则共用一份口径）。 */
export const groupListText = (ids) => (ids.length ? ids.join('、') : '（无）')

/** 工作方式规则。群号名单钉死在文字里，避免「别人群也照着做」。 */
export const workGroupRule = (ids) => {
  const list = groupListText(ids)
  if (!ids.length) return ''
  return `【指挥台】名单：${list}。你当前所在的群，只要群号在上面这份名单里，你就在「指挥台」上班——主人随手一句话就是派活，那时必须做到：每条消息都要回，不许用 [沉默] 躲开；不发表情、不贴图、不用颜文字和网络热梗；不要插科打诨、不要卖萌闲聊，说话简短直接，先给结论再给细节；做一小步就汇报一小步，不要攒一大坨再交；要改动任何东西，先说想改什么，等主人点头再动手；结果直接说清楚，别只报一个对方拿不到的路径。当前群号不在名单里时，按普通群聊照常来，这条不作数。`
}

/** 每轮上下文：比规则更贴近当下这一条消息。 */
export const WORK_CONTEXT =
  '【工作状态】这个群是指挥台：每条消息都要回应，但只谈事——不发表情、不卖萌、不说闲话。做一小步就汇报一小步，别攒一大坨再交；有任何改动，先说想改什么，等主人点头再动手；结论和产出直接写清楚，别让主人再追问。'

/** 表情段判定：本地表情图是 image + sub_type=1，商城表情是 image + emoji_id；真图片不碰。 */
export const isStickerSeg = (seg) => {
  if (!seg || seg.type !== 'image') return false
  const d = seg.data || {}
  return d.emoji_id != null || String(d.sub_type ?? '') === '1'
}

const HEARTBEAT_MS = 20_000
const ONEBOT_TIMEOUT_MS = 15_000
const STALE_LIMIT = 3

export default {
  id: 'workgroup',
  name: '指挥台',
  version: '1.0.0',
  api: 1,
  description:
    '把只有你和机器人两个人的 QQ 群变成她的工作台：群内每条消息必回、可单独指定模型与思考强度、按工作方式回复、群内不发任何表情。',
  defaults: {
    enabled: true,
    whitelist: '',
    intervalSec: 120,
    provider: '',
    model: '',
    reasoningEffort: '',
  },
  settings: [
    { key: 'enabled', label: '开启指挥台判定', type: 'switch' },
    {
      key: 'whitelist',
      label: '白名单 QQ（两个人的群不用填；人多一点的群才要）',
      type: 'textarea',
      hint: '主人自己（ownerQQ）永远算在内，不用写。只有「成员全在这份名单 + 主人」的群才会被判成指挥台；只放你和机器人两个人的群天然满足，留空即可',
    },
    {
      key: 'intervalSec',
      label: '群成员扫描间隔（秒）',
      type: 'number',
      min: 30,
      max: 3600,
      step: 10,
      hint: '默认 120，最小 30；太小会频繁请求网关。只扫描宿主群白名单里的群',
    },
    {
      key: 'provider',
      label: '指挥台模型 provider（留空跟随全局）',
      type: 'text',
      hint: 'provider 和模型名要同时填才生效；只填一个等于没填',
    },
    { key: 'model', label: '指挥台模型名（留空跟随全局）', type: 'text' },
    {
      key: 'reasoningEffort',
      label: '指挥台思考强度',
      type: 'select',
      options: [
        { value: '', label: '跟随全局' },
        { value: 'low', label: 'low' },
        { value: 'medium', label: 'medium' },
        { value: 'high', label: 'high' },
        { value: 'highest', label: 'highest' },
      ],
      hint: '模型不支持这个强度时由宿主自行忽略',
    },
  ],

  async setup(api) {
    // 判定结果只放内存：重启后靠 setup 末尾那次立即扫描补回来。
    // 不落盘的原因：这份名单是「当前群成员快照推出来的结论」，存下来就会变成另一种真相。
    let lastWork = new Set()
    let lastPair = new Set()
    let lastScan = ''
    let scanning = false
    let acc = Number.MAX_SAFE_INTEGER // 启动先扫一次
    const warned = new Set()
    const failCount = new Map()

    const config = () => api.config() || {}
    const settings = () => api.settings() || {}

    // onebot.state 是字符串（'connected' / 'connecting' / 'disconnected' / ...），不是对象。
    // 按对象读会恒为 undefined，等于永远放行，网关断了也照扫一遍。
    const onebotOk = () => {
      const st = api.core?.onebot?.state
      if (!st) return true
      if (typeof st === 'string') return st === 'connected'
      return st.status === 'ok' || st.ready !== false
    }

    const warnOnce = (key, line) => {
      if (warned.has(key)) return
      warned.add(key)
      api.log.warn(line)
    }

    /** 当前该扫哪些群：宿主群白名单。不在宿主白名单里的群，入站消息根本到不了这里。 */
    const candidateGroups = () => {
      const raw = config().allow?.groups
      return [...new Set((Array.isArray(raw) ? raw : []).map(digits).filter(Boolean))]
    }

    const readMembers = async (gid) => {
      const r = await api.onebot('get_group_member_list', { group_id: Number(gid) }, { timeoutMs: ONEBOT_TIMEOUT_MS })
      const list = Array.isArray(r) ? r : (r?.members || [])
      return [...new Set(list.map((m) => digits(m?.user_id)).filter(Boolean))]
    }

    async function scanOnce(force = false) {
      if (scanning) return
      scanning = true
      try {
        const s = settings()
        if (!s.enabled && !force) return
        const c = config()
        if (!force && c.enabled === false) return
        const owner = digits(c.ownerQQ)
        const bot = digits(c.botQQ)
        if (!owner) {
          warnOnce('owner', '指挥台：ownerQQ 没配置，判定暂停')
          return
        }
        if (!onebotOk()) return

        const allowed = new Set([...parseWhitelist(s.whitelist), owner, bot].filter(Boolean))
        const groups = candidateGroups()
        if (!groups.length) {
          // 宿主群白名单是空的：没有群消息会进来，判定结果只能是空，不算「读失败」。
          warnOnce('no-groups', '指挥台：宿主群白名单是空的，先到面板「访问」里把工作群加进去')
          lastWork = new Set()
          lastPair = new Set()
          failCount.clear()
          return
        }
        warned.delete('no-groups')

        const work = []
        const pair = []
        for (const gid of groups) {
          let ids = []
          let readErr = ''
          try {
            ids = await readMembers(gid)
          } catch (error) {
            readErr = error?.message || String(error)
          }
          if (!ids.length) {
            // 读不到成员（超时 / 空表）：沿用上一轮判定。
            // 连续 STALE_LIMIT 轮都读不到才摘掉，这是安全上限——不能因为网关长期不通，
            // 就让一个早就混进外人的群继续享受指挥台待遇。
            const n = (failCount.get(gid) || 0) + 1
            failCount.set(gid, n)
            const keep = lastWork.has(gid) && n <= STALE_LIMIT
            if (keep) work.push(gid)
            if (n === 1 || n === STALE_LIMIT || n % 5 === 0) {
              const why = readErr ? `读成员失败（${readErr}）` : '读到空成员表'
              api.log.warn(
                `指挥台：群 ${gid} ${why}，第 ${n} 轮——${
                  keep ? `沿用上一轮判定（最多 ${STALE_LIMIT} 轮）` : '已摘掉，不再算指挥台'
                }`,
              )
            }
            continue
          }
          failCount.delete(gid)
          if (isWorkGroupMembers(ids, allowed, owner)) work.push(gid)
          if (isPairPost(ids, owner, bot)) pair.push(gid)
        }

        const next = [...new Set(work)].sort()
        lastWork = new Set(next)
        lastPair = new Set(pair)
        // 宿主群白名单里已经删掉的群，不再占着失败计数
        for (const gid of failCount.keys()) if (!groups.includes(gid)) failCount.delete(gid)

        const key = next.join(',')
        if (key !== lastScan) {
          lastScan = key
          api.log.info(`指挥台名单更新：${groupListText(next)}（扫了 ${groups.length} 个群）`)
        }
      } catch (error) {
        api.log.warn('指挥台扫描出错：' + (error?.message || error))
      } finally {
        scanning = false
      }
    }

    // 20 秒心跳，攒到 intervalSec 才真扫；改设置里的间隔即时生效，不用重载模块。
    api.every(
      HEARTBEAT_MS,
      async () => {
        if (!settings().enabled || !onebotOk()) return
        acc += HEARTBEAT_MS / 1000
        const want = scanInterval(settings().intervalSec)
        if (acc < want) return
        acc = 0
        await scanOnce()
      },
      'workgroup-scan',
    )

    const isWork = (groupId) => {
      if (!settings().enabled) return false
      const id = String(groupId || '')
      return Boolean(id) && lastWork.has(id)
    }

    // ---- 必回：指挥台里所有消息都算被叫到 ----
    // 注意：这里不改写已有决定，也不返回 null（宿主把 null 当「拦下整份决定」）。
    api.on('group/decide', (decision, { msg } = {}) => {
      const gid = String(msg?.groupId || '') || String(msg?.chatId || '').replace(/^group:/, '')
      if (!isWork(gid)) return undefined
      if (decision?.reply) return undefined // 本来就要回，不抢功
      return { reply: true, mode: 'must', reason: '指挥台必回' }
    })

    // ---- 独立模型（留空跟随全局；provider 和 model 必须同时有）----
    api.on('model', (sel, chat) => {
      if (chat?.kind !== 'group' || !isWork(chat.groupId)) return undefined
      const s = settings()
      const provider = String(s.provider || '').trim()
      const model = String(s.model || '').trim()
      if (!provider || !model) return undefined
      return { provider, model, reasoningEffort: String(s.reasoningEffort || '') }
    })

    // ---- 工作方式：规则（system 层）+ 每轮上下文（能精确判群）----
    // QQ Hub 的 rule kind 只有 private / social；工作群属于 social。
    api.rule((kind) => {
      if (!settings().enabled || kind !== 'social') return ''
      return workGroupRule([...lastWork])
    })

    api.context(({ chat } = {}) => {
      if (!chat || chat.kind !== 'group' || !isWork(chat.groupId)) return ''
      return WORK_CONTEXT
    })

    // ---- 不发任何表情：两个出口都拦 ----
    // reply/items 管她正常的回复（表情是拆段之后才补的，所以这里拦得住）；
    // send 管绕过前者的发送（工具直发、模块代发），那一路只到得了最终 OneBot 段。
    const workChat = (chatId) => {
      const id = String(chatId || '')
      return id.startsWith('group:') && isWork(id.slice(6))
    }

    api.on('reply/items', (items, info = {}) => {
      if (!Array.isArray(items) || !workChat(info.chatId)) return undefined
      const kept = items.filter((it) => it?.kind !== 'sticker')
      if (kept.length === items.length) return undefined
      api.log.debug(`指挥台 ${info.chatId}：摘掉 ${items.length - kept.length} 张表情`)
      return kept // 全被摘光就返回空数组：这一轮不发，别拿表情凑数
    })

    api.on('send', (message, info = {}) => {
      if (!Array.isArray(message) || !workChat(info.chatId)) return undefined
      const kept = message.filter((seg) => !isStickerSeg(seg))
      if (kept.length === message.length) return undefined
      api.log.debug(`指挥台 ${info.chatId}：最终出口又拦下 ${message.length - kept.length} 段表情`)
      return kept.length ? kept : null
    })

    // ---- 沉默兜底监控：规则已明说指挥台里不许 [沉默]，真出现就记日志，方便回头看 ----
    api.on('reply', (text, info = {}) => {
      const gid = String(info.chatId || '').replace(/^group:/, '')
      if (!gid || !isWork(gid)) return undefined
      const t = String(text || '').trim()
      if (!t || /\[沉默\]/.test(t)) api.log.warn(`指挥台 ${gid} 里她这轮想沉默，已记录（正常情况不该发生）`)
      return undefined
    })

    // ---- 主人的查询命令（宿主只认主人）----
    api.command({
      name: '指挥台',
      desc: '看哪些群是指挥台、两个人的群是哪几个、当前用的是哪个模型',
      async run(arg) {
        const wantRescan = /^(重扫|重新扫描|rescan)$/i.test(String(arg || '').trim())
        if (wantRescan) {
          failCount.clear()
          await scanOnce(true)
          acc = 0
        }
        const s = settings()
        const wl = parseWhitelist(s.whitelist)
        const groups = [...lastWork]
        const hostGroups = candidateGroups()
        const model = String(s.provider || '').trim() && String(s.model || '').trim()
          ? `${String(s.provider).trim()} / ${String(s.model).trim()}${s.reasoningEffort ? `（思考 ${s.reasoningEffort}）` : ''}`
          : '跟随全局'
        const head = [
          `白名单：主人 + ${wl.join('、') || '（空，两个人的群不用填）'}`,
          `指挥台模型：${model}`,
          `宿主群白名单：${groupListText(hostGroups)}`,
        ].join('\n')
        if (!hostGroups.length) {
          return `现在没有群被判成指挥台。\n宿主群白名单是空的：机器人不会处理任何群消息，先在面板「访问」里把工作群加进去。\n${head}`
        }
        if (!groups.length) return `现在没有群被判成指挥台。\n${head}`
        const lines = []
        for (const gid of groups) {
          let name = ''
          try {
            const r = await api.onebot('get_group_info', { group_id: Number(gid) }, { timeoutMs: ONEBOT_TIMEOUT_MS })
            name = String(r?.group_name || r?.data?.group_name || '')
          } catch {}
          lines.push(`· ${gid}${name ? `（${name}）` : ''}${lastPair.has(gid) ? ' ← 只有你和机器人' : ''}`)
        }
        return `指挥台：\n${lines.join('\n')}\n${head}`
      },
    })

    // 启动即扫：判定结果只在内存里，不补这一下要空等到下一个间隔。
    await scanOnce()
    acc = 0 // 启动这次已经扫过，别让第一个心跳立刻再扫一遍

    return {
      list: () => [...lastWork],
      pairs: () => [...lastPair],
      rescan: () => scanOnce(true),
      status: () => ({ groups: [...lastWork], pairs: [...lastPair], enabled: Boolean(settings().enabled) }),
    }
  },
}
