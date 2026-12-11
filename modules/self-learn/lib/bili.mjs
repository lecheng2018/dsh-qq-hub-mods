// B 站这边：热门榜、视频信息、评论。只读，不用登录、不写任何东西。
//
// 两条接口都是匿名可用的，不带 cookie、不签名（2026-12 实测 code:0）：
//   · 热门：x/web-interface/popular
//   · 评论：x/v2/reply/main（mode=3 热门评论）
// 每个请求都有超时和响应体上限，失败只记一条日志、不重试（下一轮自然再试）。

import { readFileSync } from 'node:fs'

export const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const ACCEPT = 'application/json, text/plain, */*'
/** 响应体上限：热门榜和评论的正常返回都远小于这个数，超了就是异常。 */
export const MAX_BODY_BYTES = 2 * 1024 * 1024

export const POPULAR_URL = 'https://api.bilibili.com/x/web-interface/popular?ps=12&pn=1'
export const commentsUrl = (aid) => `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${encodeURIComponent(String(aid))}&mode=3&plat=1&web_location=1315875`
export const videoUrl = (bvid) => `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(String(bvid))}`

const BVID_RE = /^BV[0-9A-Za-z]{10}$/

export function isBvid(value) {
  return BVID_RE.test(String(value ?? ''))
}

/** 评论正文：折叠换行、去掉纯空白。 */
export function cleanComment(value) {
  return String(value ?? '').replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * 读 bili 模块留下来的截图索引，把「它最近逛过的视频」拿回来。
 * 这是双方约定的 modules-data 相对路径（bili/bili-shots/index.json），
 * 只认 bvid / title / at 三个字段；文件不在、坏了都不算错，返回空数组。
 */
export function readVisitedVideos(file, limit = 20) {
  if (!file) return []
  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return []
  }
  const items = Array.isArray(parsed?.items) ? parsed.items : []
  const seen = new Set()
  const out = []
  for (const item of items) {
    const bvid = String(item?.bvid ?? '')
    if (!isBvid(bvid) || seen.has(bvid)) continue
    seen.add(bvid)
    out.push({ bvid, title: String(item?.title || '').slice(0, 60) })
    if (out.length >= Math.max(1, Math.round(Number(limit) || 20))) break
  }
  return out
}

/**
 * 建一个 B 站客户端。fetchImpl 可注入（测试用），默认 Node 自带 fetch。
 */
export function createBiliClient({ fetchImpl = globalThis.fetch, log = () => {}, timeoutMs = 20_000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('createBiliClient 需要可用的 fetch')

  async function getJson(url) {
    const response = await fetchImpl(url, {
      headers: { 'user-agent': BILI_UA, referer: REFERER, accept: ACCEPT },
      signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 20_000)),
    })
    if (!response?.ok) throw new Error(`HTTP ${response?.status ?? '?'}`)
    const body = typeof response.text === 'function' ? await response.text() : ''
    if (body.length > MAX_BODY_BYTES) throw new Error(`响应过大（${body.length} 字节）`)
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch (error) {
      throw new Error('返回不是 JSON')
    }
    if (Number(parsed?.code) !== 0) throw new Error(`B站返回 ${parsed?.code}${parsed?.message ? ' ' + parsed.message : ''}`)
    return parsed?.data ?? {}
  }

  /** 热门榜：返回 [{ bvid, aid, title }]，条数有上限。 */
  async function popular(limit = 12) {
    const data = await getJson(POPULAR_URL)
    const list = Array.isArray(data?.list) ? data.list : []
    const out = []
    for (const item of list) {
      const aid = Number(item?.aid) || 0
      const bvid = String(item?.bvid || '')
      if (!aid) continue
      out.push({ bvid, aid, title: String(item?.title || '').slice(0, 60) })
      if (out.length >= Math.max(1, Math.round(Number(limit) || 12))) break
    }
    return out
  }

  /** 一条视频的热门评论正文。 */
  async function comments(aid, limit = 20) {
    const data = await getJson(commentsUrl(aid))
    const replies = Array.isArray(data?.replies) ? data.replies : []
    const out = []
    for (const reply of replies) {
      const text = cleanComment(reply?.content?.message)
      if (text) out.push(text)
      if (out.length >= Math.max(1, Math.round(Number(limit) || 20))) break
    }
    return out
  }

  /** bvid → { bvid, aid, title }；查不到返回 null。 */
  async function videoOf(bvid) {
    if (!isBvid(bvid)) return null
    const data = await getJson(videoUrl(bvid))
    const aid = Number(data?.aid) || 0
    if (!aid) return null
    return { bvid: String(data?.bvid || bvid), aid, title: String(data?.title || '').slice(0, 60) }
  }

  return { popular, comments, videoOf }
}

/**
 * 挑这一轮要看哪几个视频：先跟着逛过的走，不够再用热门补（按轮次错开，别每轮都看同一批）。
 * @returns {Promise<Array<{ bvid: string, aid: number, title: string }>>}
 */
export async function chooseVideos({ client, count = 3, visited = [], offset = 0, log = () => {} } = {}) {
  const want = Math.max(1, Math.round(Number(count) || 3))
  const out = []
  for (const item of (Array.isArray(visited) ? visited : []).slice(0, want)) {
    if (out.some((v) => v.bvid === item.bvid)) continue
    try {
      const video = await client.videoOf(item.bvid)
      if (video?.aid) out.push({ ...video, title: video.title || item.title || '' })
    } catch (error) {
      log(`查《${String(item.title || item.bvid).slice(0, 24)}》的视频信息失败（改用热门补）：${error?.message || error}`)
    }
  }
  if (out.length >= want) return out.slice(0, want)

  let popularList = []
  try {
    popularList = await client.popular(12)
  } catch (error) {
    log(`抓热门失败：${error?.message || error}`)
    return out.slice(0, want)
  }
  const fresh = popularList.filter((video) => video?.aid && !out.some((v) => v.bvid === video.bvid))
  if (!fresh.length) return out.slice(0, want)
  const start = Math.abs(Math.round(Number(offset) || 0)) % fresh.length
  for (let i = 0; out.length < want && i < fresh.length; i++) {
    out.push(fresh[(start + i) % fresh.length])
  }
  return out.slice(0, want)
}
