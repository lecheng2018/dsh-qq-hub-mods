// 代理感知的 fetch 兼容层（仅本模块出站请求用）
//
// 背景：QQ Hub 市场已经支持 modules.market.httpProxy（如 http://proxy.example.com:7890），
// 但 DSH 进程本身通常没有 HTTPS_PROXY 环境变量，globalThis.fetch 会直连 GitHub。
// 实测同一台机器直连下载 1.4 MB Release 包要 29 秒，走代理 3.2 秒——「准备更新」卡住就是它。
//
// 约束：模块不引入第三方依赖（undici 在模块目录解析不到），所以这里用 node:http 的
// CONNECT 隧道 + node:tls 自己发 HTTP/1.1 请求，并把结果包装成 fetch Response 的最小子集，
// 让上层 fetchTextWithLimit / downloadAndVerifyTarball 一行都不用改。

import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import{  Buffer } from 'node:buffer'

const MAX_REDIRECTS = 5
const MAX_HEADER_BYTES = 64 * 1024
const MAX_BODY_BYTES = 64 * 1024 * 1024
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])

/** 规范化代理地址：只接受不带路径/查询/哈希的 http(s) 代理；非法返回空串（视为直连）。 */
export function normalizeProxy(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  let u
  try {
    u = new URL(raw)
  } catch (error) {
    return ''
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return ''
  if (!u.hostname) return ''
  return u.toString().replace(/\/+$/, '')
}

/** 去掉代理 URL 中的账号密码，仅保留协议与主机端口，用于界面展示与报错脱敏。 */
export function redactProxy(value) {
  const normalized = normalizeProxy(value)
  if (!normalized) return ''
  const u = new URL(normalized)
  u.username = ''
  u.password = ''
  return u.toString().replace(/\/+$/, '')
}

/** 判断规范化后的代理 URL 是否包含账号或密码。 */
export function hasProxyAuth(value) {
  const normalized = normalizeProxy(value)
  if (!normalized) return false
  const u = new URL(normalized)
  return Boolean(u.username || u.password)
}

/** 用 CONNECT 打开到目标站点的 TLS 隧道。 */
function openTunnel(proxyUrl, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl)
    const secureProxy = proxy.protocol === 'https:'
    const proxyPort = Number(proxy.port || (secureProxy ? 443 : 80))
    const authority = host + ':' + port
    const headers ={  Host: authority, 'Proxy-Connection': 'keep-alive' }
    if (proxy.username) {
      const user = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)
      headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(user, 'utf8').toString('base64')
    }
    const lib = secureProxy ? https : http
    const options ={  host: proxy.hostname, port: proxyPort, method: 'CONNECT', path: authority, headers, timeout: timeoutMs }
    if (secureProxy) options.servername = proxy.hostname
    const req = lib.request(options)
    const fail = (error) => {
      try{  req.destroy() } catch (ignored) {}
      reject(error)
    }
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        try{  socket.destroy() } catch (ignored) {}
        reject(new Error('代理拒绝连接（HTTP ' + res.statusCode + '）'))
        return
      }
      const tlsOptions ={  socket: socket, servername: host }
      const secure = tls.connect(tlsOptions)
      secure.once('secureConnect', () => resolve(secure))
      secure.once('error', fail)
    })
    req.once('timeout', () => fail(new Error('连代理超时')))
    req.once('error', (error) => reject(new Error('连不上代理 ' + (redactProxy(proxyUrl) || '（无效代理）') + '：' + error.message)))
    req.end()
  })
}

/** 解析响应头块；返回 null 表示还没收全。 */
function parseHead(buf) {
  const end = buf.indexOf('\r\n\r\n')
  if (end < 0) return null
  const text = buf.subarray(0, end).toString('latin1')
  const lines = text.split('\r\n')
  const statusLine = lines.shift() || ''
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(statusLine)
  if (!m) return null
  const headers = {}
  for (const line of lines) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const name = line.slice(0, i).trim().toLowerCase()
    const value = line.slice(i + 1).trim()
    headers[name] = headers[name] ? headers[name] + ',' + value : value
  }
  return{  status: Number(m[1]), headers: headers, headBytes: end + 4 }
}

/** 增量解码 chunked 正文；返回{ bytes, done }。 */
export function decodeChunked(buf) {
  const out = []
  let p = 0
  for (;;) {
    const lineEnd = buf.indexOf('\r\n', p)
    if (lineEnd < 0) break
    const sizeLine = buf.subarray(p, lineEnd).toString('latin1').split(';')[0].trim()
    const size = parseInt(sizeLine, 16)
    if (!Number.isFinite(size) || size < 0) throw new Error('分块编码损坏')
    const start = lineEnd + 2
    if (size === 0) {
      const twin = buf.indexOf('\r\n', start)
      const consumed = twin >= 0 ? twin + 2 : buf.length
      return{  bytes: Buffer.concat(out), done: true, consumed: consumed }
    }
    if (buf.length < start + size + 2) break
    out.push(buf.subarray(start, start + size))
    p = start + size + 2
  }
  return{  bytes: Buffer.concat(out), done: false, consumed: p }
}

/** 一次具体的 HTTPS GET（经隧道），返回{ status, headers, buffer }。 */
async function tunnelGet(url, options) {
  const opts = options || {}
  const timeoutMs = opts.timeoutMs || 30000
  const maxBytes = opts.maxBytes || MAX_BODY_BYTES
  const target = new URL(url)
  if (target.protocol !== 'https:') throw new Error('只支持 https 目标')
  const host = target.hostname
  const port = Number(target.port || 443)
  const socket = await openTunnel(opts.proxy, host, port, timeoutMs)

  return new Promise((resolve, reject) => {
    let settled = false
    let received = 0
    let buf = Buffer.alloc(0)
    let head = null
    const finish = (error, value) => {
      if (settled) return
      settled = true
      try{  socket.destroy() } catch (ignored) {}
      if (opts.signal && opts.signal.removeEventListener) opts.signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    const onAbort = () => finish(new Error('请求已取消'))
    if (opts.signal) {
      if (opts.signal.aborted) {
        finish(new Error('请求已取消'))
        return
      }
      opts.signal.addEventListener('abort', onAbort,{  once: true })
    }
    socket.setTimeout(timeoutMs, () => finish(new Error('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）')))
    socket.on('error', (error) => finish(new Error('下载连接出错：' + error.message)))

    const lines = [
      'GET ' + target.pathname + (target.search || '') + ' HTTP/1.1',
      'Host: ' + host,
      'User-Agent: dsh-qq-hub-updater',
      'Accept: */*',
      'Accept-Encoding: identity',
      'Connection: close',
    ]
    const extra = opts.headers || {}
    for (const key of Object.keys(extra)) lines.push(key + ': ' + extra[key])
    socket.write(lines.join('\r\n') + '\r\n\r\n')

    const tryComplete = () => {
      if (!head) {
        head = parseHead(buf)
        if (!head) {
          if (buf.length > MAX_HEADER_BYTES) finish(new Error('响应头过大'))
          return
        }
      }
      const raw = buf.subarray(head.headBytes)
      const chunked = /chunked/i.test(head.headers['transfer-encoding'] || '')
      if (chunked) {
        const decoded = decodeChunked(raw)
        if (decoded.done) finish(null,{  status: head.status, headers: head.headers, buffer: decoded.bytes })
        return
      }
      const len = Number(head.headers['content-length'] || 0)
      if (len && raw.length >= len) finish(null,{  status: head.status, headers: head.headers, buffer: raw.subarray(0, len) })
    }

    socket.on('data', (chunk) => {
      received += chunk.length
      if (received > maxBytes) {
        finish(new Error('响应体超过上限'))
        return
      }
      if (opts.onProgress) opts.onProgress(received)
      buf = Buffer.concat([buf, chunk])
      tryComplete()
    })
    socket.on('end', () => {
      if (!head) {
        finish(new Error('连接被提前关闭'))
        return
      }
      const raw = buf.subarray(head.headBytes)
      const chunked = /chunked/i.test(head.headers['transfer-encoding'] || '')
      finish(null,{  status: head.status, headers: head.headers, buffer: chunked ? decodeChunked(raw).bytes : raw })
    })
  })
}

/** 把隧道结果包装成 fetch Response 的最小子集。 */
class TunnelResponse {
  constructor(status, headers, buffer) {
    this.status = status
    this.statusText = ''
    this.url = ''
    this._headers = headers
    this._buffer = buffer
  }

  get ok() {
    return this.status >= 200 && this.status < 300
  }

  get headers() {
    const map = this._headers
    return{  get: (name) =>{  const v = map[String(name || '').toLowerCase()]; return v === undefined ? null : v } }
  }

  get body() {
    let sent = false
    const data = this._buffer
    return {
      getReader: () => ({
        read: async () => {
          if (sent) return{  done: true, value: undefined }
          sent = true
          return{  done: false, value: data }
        },
        cancel: async () => {},
      }),
    }
  }

  async arrayBuffer() {
    return this._buffer.buffer.slice(this._buffer.byteOffset, this._buffer.byteOffset + this._buffer.byteLength)
  }

  async text() {
    return this._buffer.toString('utf8')
  }

  async json() {
    return JSON.parse(this._buffer.toString('utf8'))
  }
}

/**
 * 造一个 fetch 兼容函数：有代理走 CONNECT 隧道，没代理直接用 globalThis.fetch。
 * 额外支持的选项：onProgress(receivedBytes)、maxBytes。
 */
export function createFetcher(options) {
  const opts = options || {}
  const normalized = normalizeProxy(opts.proxy)
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  const defaultTimeout = opts.timeoutMs || 30000
  const log = opts.log || null
  if (!normalized) {
    return async function directFetch(url, init) {
      return fetchImpl(url, init)
    }
  }
  return async function proxiedFetch(url, init) {
    let current = String(url)
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await tunnelGet(current,{  proxy: normalized, headers: init && init.headers, timeoutMs: (init && init.timeoutMs) || defaultTimeout, maxBytes: init && init.maxBytes, onProgress: init && init.onProgress, signal: init && init.signal })
      if (!REDIRECT_STATUS.has(res.status)) {
        const out = new TunnelResponse(res.status, res.headers, res.buffer)
        out.url = current
        return out
      }
      const location = res.headers.location
      if (!location) return new TunnelResponse(res.status, res.headers, res.buffer)
      current = new URL(location, current).toString()
      if (log && log.debug) log.debug('代理请求跟随跳转：', current)
    }
    throw new Error('跳转次数过多')
  }
}
