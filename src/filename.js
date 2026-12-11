// 文件名：把网页标题变成跨平台安全的 Markdown 文件名。
// 保留中文和重音字符（utf8 文件名没问题），只清掉 Windows 不允许的字符与保留名。
import { createHash } from 'node:crypto'

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_STEM = 80

/** 按码点截断，避免把 emoji / 代理对切成半个字符。 */
export function truncate(value, max) {
  const chars = [...String(value)]
  if (chars.length <= max) return String(value)
  return chars.slice(0, max).join('')
}

function trimEdges(value) {
  return value.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '')
}

/** 从 URL 里取主机名，取不到时返回空串。 */
export function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/** URL 的短哈希：用于标题重复或没有标题时保持文件名唯一。 */
export function shortHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 8)
}

/**
 * 标题 → 文件名主干。标题为空或全是非法字符时退回域名，并带短哈希避免同名。
 * @param {string} title
 * @param {string} [url]
 * @param {{maxLength?: number}} [options]
 * @returns {string}
 */
export function slugify(title, url = '', options = {}) {
  const max = Math.max(8, Math.min(120, Number(options.maxLength) || MAX_STEM))
  let base = String(title ?? '')
    .normalize('NFKC')
    .replace(ILLEGAL, ' ')
    .replace(/[\s\u3000]+/g, ' ')
    .trim()
  base = trimEdges(base)
  const fallback = hostnameOf(url)
  const hadOwnTitle = Boolean(base)
  if (!base) base = fallback || 'untitled'
  // 文件名以点结尾在 Windows 上会被悄悄吃掉，保留名会被系统占用
  if (RESERVED.test(base)) base = `${base}-page`
  base = truncate(base, max)
  base = trimEdges(base)
  if (!base) base = `page-${shortHash(url)}`
  // 用域名兜底时补短哈希：同一站点不同页面的标题可能都为空
  if (!hadOwnTitle) base = `${base}-${shortHash(url)}`
  return base
}
