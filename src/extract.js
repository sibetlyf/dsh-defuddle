// 正文抽取：defuddle 负责「哪块是正文」，这里只做归一化、兜底元数据和精简 JSON-LD。
import { Defuddle } from 'defuddle/node'
import { parseHTML } from 'linkedom'

const IMAGE_KEYS = ['image', 'thumbnailUrl', 'contentUrl']

function textOf(node) {
  return String(node?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function metaOf(document, selectors) {
  for (const selector of selectors) {
    const node = document.querySelector(selector)
    const value = node?.getAttribute('content') ?? node?.getAttribute('href')
    if (value && String(value).trim()) return String(value).trim()
  }
  return ''
}

function absoluteUrl(value, baseUrl) {
  if (!value) return ''
  try {
    return new URL(String(value), baseUrl || undefined).href
  } catch {
    return String(value)
  }
}

/** 把 JSON-LD 压成模型和人一眼能看懂的几条，不把整棵 schema.org 树塞进结果。 */
export function compactStructuredData(data, baseUrl = '') {
  if (!data || typeof data !== 'object') return undefined
  const rows = (Array.isArray(data) ? data : [data]).filter(row => row && typeof row === 'object')
  const picked = []
  for (const row of rows.slice(0, 5)) {
    const item = {}
    const type = row['@type'] ?? row.type
    if (typeof type === 'string') item.type = type
    for (const key of ['headline', 'name', 'datePublished', 'dateModified', 'articleSection', 'keywords']) {
      const value = row[key]
      if (typeof value === 'string' && value.trim()) item[key] = value.trim()
      else if (Array.isArray(value) && value.length) item[key] = value.filter(entry => typeof entry === 'string').slice(0, 10)
    }
    const author = row.author ?? row.creator
    const authorName = Array.isArray(author) ? author[0]?.name : author?.name
    if (typeof authorName === 'string' && authorName.trim()) item.author = authorName.trim()
    const publisher = row.publisher
    const publisherName = Array.isArray(publisher) ? publisher[0]?.name : publisher?.name
    if (typeof publisherName === 'string' && publisherName.trim()) item.publisher = publisherName.trim()
    if (typeof row.url === 'string') item.url = absoluteUrl(row.url, baseUrl)
    if (typeof row.mainEntityOfPage === 'string') item.mainEntityOfPage = absoluteUrl(row.mainEntityOfPage, baseUrl)
    if (Object.keys(item).length) picked.push(item)
  }
  if (!picked.length) return undefined
  return { items: picked, count: rows.length }
}

/** 中英文混排的粗略词数：CJK 按字算，其余按空白分词。 */
export function countWords(markdown) {
  const text = String(markdown ?? '')
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length
  const latin = (text.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9][A-Za-z0-9'’_-]*/g) ?? []).length
  return cjk + latin
}

function firstParagraph(markdown) {
  const blocks = String(markdown ?? '').split(/\n{2,}/)
  for (const block of blocks) {
    const text = block
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .trim()
    if (text.length >= 12) return text.slice(0, 300)
  }
  return ''
}

/** 轻量整理：统一换行、压缩空行，不碰行尾两个空格的 Markdown 硬换行。 */
function tidyMarkdown(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n{3,}/g, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 从 HTML 抽正文与元数据。
 * @param {string} html
 * @param {string} url - 页面地址，用于解析相对链接和站点规则
 * @param {{useAsync?: boolean, contentSelector?: string, removeImages?: boolean, language?: string}} [options]
 */
export async function extractPage(html, url, options = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('页面是空的，没有可抽取的 HTML')
  }
  const { document } = parseHTML(html)
  try {
    document.URL = url
  } catch {
    // linkedom 允许写 URL；其它 DOM 实现只读时忽略，不影响正文
  }

  let result
  try {
    result = await Defuddle(document, url, {
      markdown: true,
      useAsync: options.useAsync === true,
      ...(options.contentSelector ? { contentSelector: options.contentSelector } : {}),
      ...(options.removeImages ? { removeImages: true } : {}),
      ...(options.language ? { language: options.language } : {}),
    })
  } catch (error) {
    throw new Error(`正文抽取失败：${error?.message ?? error}`)
  }

  const markdown = tidyMarkdown(result?.content)
  if (!markdown) {
    throw new Error('没有抽到正文：页面可能是需要登录的纯前端应用，或内容被反爬脚本挡住')
  }

  const htmlLang = document.documentElement?.getAttribute?.('lang') ?? ''
  const title = String(result?.title ?? '').trim()
    || textOf(document.querySelector('title'))
    || metaOf(document, ['meta[property="og:title"]', 'meta[name="twitter:title"]'])
    || url
  const description = String(result?.description ?? '').trim()
    || metaOf(document, ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]'])
    || firstParagraph(markdown)
  const author = String(result?.author ?? '').trim()
    || metaOf(document, ['meta[name="author"]', 'meta[property="article:author"]'])
  const published = String(result?.published ?? '').trim()
    || metaOf(document, ['meta[property="article:published_time"]', 'meta[name="date"]', 'time[datetime]'])
  const site = String(result?.site ?? '').trim()
    || metaOf(document, ['meta[property="og:site_name"]'])
    || (() => { try { return new URL(url).hostname.replace(/^www\./i, '') } catch { return '' } })()
  const domain = String(result?.domain ?? '').trim()
    || (() => { try { return new URL(url).hostname } catch { return '' } })()
  const image = absoluteUrl(String(result?.image ?? '').trim() || metaOf(document, ['meta[property="og:image"]', 'meta[name="twitter:image"]']), url)
  const favicon = absoluteUrl(String(result?.favicon ?? '').trim(), url)
  const wordCount = Number(result?.wordCount) > 0 ? Number(result.wordCount) : countWords(markdown)

  return {
    url,
    finalUrl: url,
    title,
    description,
    author,
    published,
    site,
    domain,
    language: String(result?.language ?? '').trim() || String(htmlLang).trim(),
    image,
    favicon,
    wordCount,
    extractor: String(result?.extractorType ?? '').trim() || 'generic',
    markdown,
    markdownChars: markdown.length,
    schema: compactStructuredData(result?.schemaOrgData, url),
    metaTags: Array.isArray(result?.metaTags) ? result.metaTags : undefined,
  }
}
