// 抓网页：只接受 http(s) 与本地 HTML 文件；限制大小、超时，并默认挡住内网地址。
// 编码单独处理：Node 的 response.text() 只按 UTF-8 解，中文站点常见 GBK/GB18030。
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { fileURLToPath } from 'node:url'
import iconv from 'iconv-lite'

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])

export class PageFetchError extends Error {
  constructor(message, { code = 'FETCH_FAILED', status } = {}) {
    super(message)
    this.name = 'PageFetchError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

function ipv4IsPrivate(address) {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) // CGNAT
    || a >= 224
}

function ipv6IsPrivate(address) {
  const value = address.toLowerCase().replace(/^\[|\]$/g, '')
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value)
  if (mapped) return ipv4IsPrivate(mapped[1])
  return value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80')
}

/** 主机名是否指向本机/内网。域名只做字面判断，不做 DNS 解析（代理环境会误杀）。 */
export function isPrivateHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host === 'metadata.google.internal') return true
  if (isIP(host) === 4) return ipv4IsPrivate(host)
  if (isIP(host) === 6) return ipv6IsPrivate(host)
  return false
}

/** 校验一个 http(s) URL；协议、用户名密码和内网地址都在这里拦。 */
export function assertHttpUrl(raw, { allowPrivateHosts = false } = {}) {
  let url
  try {
    url = new URL(String(raw ?? '').trim())
  } catch {
    throw new PageFetchError(`不是合法的链接：${raw}`, { code: 'INVALID_URL' })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PageFetchError(`只支持 http/https 链接，收到的是 ${url.protocol}`, { code: 'INVALID_URL' })
  }
  if (url.username || url.password) {
    throw new PageFetchError('链接里带账号密码，拒绝抓取', { code: 'INVALID_URL' })
  }
  if (!allowPrivateHosts && isPrivateHost(url.hostname)) {
    throw new PageFetchError(`拒绝抓取内网地址 ${url.hostname}；如确需抓取请把 allowPrivateHosts 打开`, { code: 'PRIVATE_HOST' })
  }
  return url
}

/** 从 Content-Type 头或 <meta charset> 里判断编码。 */
export function detectCharset(contentType, bytes) {
  const header = /charset\s*=\s*["']?([\w-]+)/i.exec(String(contentType ?? ''))
  if (header) return header[1].toLowerCase()
  // 先用 latin1 把前 4KB 读成字符串，只为找 meta，不用于正文
  const head = Buffer.from(bytes.subarray(0, 4096)).toString('latin1')
  const meta = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)
  if (meta) return meta[1].toLowerCase()
  const equiv = /<meta[^>]+http-equiv\s*=\s*["']content-type["'][^>]*content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)/i.exec(head)
  if (equiv) return equiv[1].toLowerCase()
  return 'utf-8'
}

/** 按编码解码；不认识的编码退回 UTF-8，坏字节用替换字符而不是抛错。 */
export function decodePage(bytes, charset) {
  const encoding = iconv.encodingExists(charset) ? charset : 'utf-8'
  return { html: iconv.decode(Buffer.from(bytes), encoding), charset: encoding }
}

/** 分块读响应，边读边计数，超限立即取消，不把整站拖进内存。 */
async function readCapped(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new PageFetchError(`页面有 ${declared} 字节，超过上限 ${maxBytes} 字节（可在插件配置里把 maxHtmlBytes 调大，最大 40000000）`, { code: 'TOO_LARGE', status: response.status })
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new PageFetchError(`页面超过 ${maxBytes} 字节，已停止读取（可在插件配置里把 maxHtmlBytes 调大，最大 40000000）`, { code: 'TOO_LARGE', status: response.status })
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/**
 * 抓一个 http(s) 页面。
 * @param {string} input
 * @param {{timeoutMs?: number, maxBytes?: number, userAgent?: string, acceptLanguage?: string, allowPrivateHosts?: boolean, signal?: AbortSignal}} options
 * @returns {Promise<{html: string, url: string, finalUrl: string, status: number, contentType: string, charset: string, bytes: number}>}
 */
export async function fetchPage(input, options = {}) {
  const timeoutMs = Math.max(1_000, Number(options.timeoutMs) || 20_000)
  const maxBytes = Math.max(64 * 1024, Number(options.maxBytes) || 20_000_000)
  const url = assertHttpUrl(input, options)
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout

  let response
  try {
    response = await fetch(url, {
      redirect: 'follow',
      signal,
      headers: {
        'user-agent': options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': options.acceptLanguage || 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    })
  } catch (error) {
    if (error instanceof PageFetchError) throw error
    if (signal.aborted) throw new PageFetchError(`抓取超时（${timeoutMs}ms）：${url.href}`, { code: 'TIMEOUT' })
    throw new PageFetchError(`抓取失败：${error?.message ?? error}`, { code: 'NETWORK' })
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new PageFetchError(`页面返回 HTTP ${response.status}`, { code: 'HTTP_STATUS', status: response.status })
  }
  // 跳转后的地址也要过一遍内网检查，防止公网域名 302 到 127.0.0.1
  assertHttpUrl(response.url || url.href, options)

  const contentType = String(response.headers.get('content-type') ?? '').toLowerCase()
  const mime = contentType.split(';')[0].trim()
  if (mime && !HTML_TYPES.has(mime)) {
    await response.body?.cancel().catch(() => {})
    throw new PageFetchError(`返回的是 ${mime}，不是 HTML 页面；暂不支持 PDF、图片等二进制内容`, { code: 'NOT_HTML', status: response.status })
  }

  const bytes = await readCapped(response, maxBytes)
  const charset = detectCharset(contentType, bytes)
  const { html } = decodePage(bytes, charset)
  return { html, url: url.href, finalUrl: response.url || url.href, status: response.status, contentType: mime || 'text/html', charset, bytes: bytes.byteLength }
}

/** 读本地 HTML 文件（离线调试、自建页面、测试）。 */
export async function readLocalPage(input, { maxBytes = 20_000_000 } = {}) {
  const raw = String(input ?? '')
  const path = /^file:/i.test(raw) ? fileURLToPath(raw) : raw
  let bytes
  try {
    bytes = await readFile(path)
  } catch (error) {
    throw new PageFetchError(`读不到本地文件 ${path}：${error?.message ?? error}`, { code: 'LOCAL_FILE' })
  }
  if (bytes.byteLength > maxBytes) throw new PageFetchError(`本地文件超过 ${maxBytes} 字节`, { code: 'TOO_LARGE' })
  const charset = detectCharset('', bytes)
  const { html } = decodePage(bytes, charset)
  return { html, url: `file:///${path.replace(/\\/g, '/')}`, finalUrl: `file:///${path.replace(/\\/g, '/')}`, status: 0, contentType: 'text/html', charset, bytes: bytes.byteLength }
}
