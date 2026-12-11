// webdig 的地址闸：把「只翻公网公开站」这条规矩写成可单测的纯函数。
//
// 拦什么：
//   · 非 http(s) 协议（data: / file: / gopher: 这类一律拒绝）
//   · URL 里带凭证（http://user:pass@host——那是登录态，不该碰）
//   · 本机与内网字面地址（127./10./172.16-31./192.168./169.254./100.64-127./0.、
//     ::1、fe80::/10、fc00::/7、组播与保留段），以及 localhost / *.local / *.internal 这类名字
//   · 重定向的每一跳都重新过闸（公开站 302 到内网也算越界）
//
// 拦不住什么（如实写清，别当成沙箱）：
//   · 域名解析到内网 IP（DNS rebinding / 站方自己指到 127.0.0.1）——这里不做解析层校验。
//     真在意的部署请把出网本身做 ACL；模块层闸只管「字面可见」的越界。

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.localdomain']

// IPv4 四段（允许 0177 之类由 URL 规范化兜底，这里只做十进制段判断）
function privateV4(a, b) {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true // 链路本地，含 169.254.169.254 元数据地址
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a >= 224) return true // 组播与保留
  return false
}

/** 主机名是否属于本机/内网/保留地址（按字面判断，不做 DNS）。 */
export function isPrivateHost(hostname) {
  let h = String(hostname || '').toLowerCase()
  if (!h) return true
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1) // IPv6 字面量的方括号
  if (h === 'localhost') return true
  for (const s of LOCAL_SUFFIXES) if (h.endsWith(s)) return true
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (v4) return privateV4(Number(v4[1]), Number(v4[2]))
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return true // fc00::/7 唯一本地
    if (/^fe[89abc][0-9a-f]:/.test(h)) return true // fe80::/10 链路本地
    // ::ffff:a.b.c.d 这类内嵌 IPv4：WHATWG 会规范化成 ::ffff:HHHH:LLLL 十六进制两段
    const embedded = h.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (embedded) {
      const hi = Number.parseInt(embedded[1], 16)
      return privateV4((hi >> 8) & 255, hi & 255)
    }
    const mapped = h.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/) // 原样带点分的写法
    if (mapped) return privateV4(Number(mapped[1][1]), Number(mapped[1][2]))
    return false
  }
  return false
}

/**
 * 校验一个要抓的网址。返回 { ok, url } 或 { ok: false, reason }。
 * allowPrivate 仅供脚本本地自测时放开回环；模块工具入口永远传 false。
 */
export function parseTarget(raw, { allowPrivate = false } = {}) {
  let u
  try { u = new URL(String(raw || '').trim()) } catch { return { ok: false, reason: '网址不合法，要给完整的 http(s) 地址' } }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: '只允许 http(s) 协议' }
  if (u.username || u.password) return { ok: false, reason: '不接受带账号密码的网址，本模块不碰登录态' }
  if (!allowPrivate && isPrivateHost(u.hostname)) return { ok: false, reason: '拒绝本机与内网地址（`' + u.hostname + '`），只翻公网' }
  return { ok: true, url: u }
}
