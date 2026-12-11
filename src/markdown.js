// Markdown 文档：YAML frontmatter + 正文。
// frontmatter 是给人和知识库看的索引，正文保持 defuddle 抽出来的干净 Markdown。

const GENERATOR = 'dsh-defuddle'

/**
 * YAML 双引号标量。JSON 字符串正好是合法的 YAML double-quoted scalar，
 * 换行、引号、反斜杠都能安全转义，不用自己维护一套转义表。
 */
function yamlScalar(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return JSON.stringify(String(value))
}

function yamlList(values) {
  return `[${values.map(value => yamlScalar(value)).join(', ')}]`
}

/** 只保留有值的字段；空字符串、空数组、undefined 都不写进 frontmatter。 */
function entriesOf(fields) {
  return Object.entries(fields).filter(([, value]) => {
    if (value === undefined || value === null) return false
    if (typeof value === 'string' && value.trim() === '') return false
    if (Array.isArray(value) && value.length === 0) return false
    return true
  })
}

/**
 * 把抽取结果渲染成最终交给文件/知识库的 Markdown。
 * @param {object} page - extract.js 的 PageData。
 * @param {{tags?: string[], savedAt?: Date, generator?: string}} [options]
 * @returns {string}
 */
export function renderDocument(page, options = {}) {
  const savedAt = options.savedAt instanceof Date ? options.savedAt : new Date()
  const tags = Array.isArray(options.tags) ? options.tags.map(tag => String(tag).trim()).filter(Boolean) : []
  const fields = {
    title: page.title,
    url: page.url,
    // 发生跳转时保存最终地址，原始地址留在 url 里
    resolved_url: page.finalUrl && page.finalUrl !== page.url ? page.finalUrl : undefined,
    site: page.site,
    author: page.author,
    published: page.published,
    description: page.description,
    language: page.language,
    image: page.image,
    favicon: page.favicon,
    word_count: page.wordCount > 0 ? page.wordCount : undefined,
    extractor: page.extractor,
    clipped_at: savedAt.toISOString(),
    generator: `${options.generator || GENERATOR} ${page.version ? `v${page.version}` : ''}`.trim(),
    tags: tags.length ? tags : undefined,
  }

  const frontmatter = entriesOf(fields)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? yamlList(value) : yamlScalar(value)}`)
    .join('\n')

  const body = String(page.markdown ?? '').trim()
  const heading = page.title ? `# ${page.title.replace(/\s+/g, ' ').trim()}` : ''
  // defuddle 通常已经去掉正文里的 h1；如果正文自带一级标题就不重复加
  const hasHeading = /^#\s+\S/.test(body)
  const parts = [`---\n${frontmatter}\n---`]
  if (heading && !hasHeading) parts.push(heading)
  if (body) parts.push(body)
  return `${parts.join('\n\n')}\n`
}

/** 供工具预览用：截断到 maxChars，明确告诉调用方是否被截断。 */
export function previewOf(markdown, maxChars) {
  const text = String(markdown ?? '')
  const limit = Math.max(0, Number(maxChars) || 0)
  if (!limit || text.length <= limit) return { text, truncated: false }
  return { text: text.slice(0, limit), truncated: true }
}
