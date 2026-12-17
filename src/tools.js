// 暴露给 DSH Agent 的两张工具：只读抽取、保存（可选同步知识库）。
import { jsonSafe } from './json.js'
import { previewOf } from './markdown.js'
import { publicPage } from './runtime.js'

function requireString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} 必须是非空字符串`)
  return value.trim()
}

function clampInteger(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function textBlock(text) {
  return [{ type: 'text', text }]
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function pageLine(page) {
  const parts = []
  if (page.site && page.site !== page.title) parts.push(page.site)
  else if (page.domain) parts.push(page.domain)
  if (page.author) parts.push(page.author)
  if (page.wordCount) parts.push(`${page.wordCount} 词`)
  parts.push(`Markdown ${page.markdownChars} 字`)
  return parts.join(' · ')
}

function knowledgeLine(knowledge) {
  switch (knowledge?.status) {
    case 'linked':
      return `知识库：已登记外链文档${knowledge.entryId ? `（entryId ${knowledge.entryId}` : ''}${knowledge.entryId && knowledge.knowledgeBase ? `，知识库 ${knowledge.knowledgeBase}` : ''}${knowledge.entryId ? '）' : ''}`
    case 'skipped':
      return `知识库：跳过（${knowledge.reason ?? '未开启'}）`
    case 'unsupported':
      return `知识库：当前知识库后端不支持外链本地文件（${knowledge.reason ?? 'linked source unavailable'}）`
    case 'unavailable':
      return `知识库：未登记（${knowledge.reason ?? 'dsh-knowledge 不可用'}）`
    case 'failed':
      return `知识库：登记失败（${knowledge.reason ?? '未知错误'}）`
    case 'auto':
      return `知识库：由资料库在本轮结束后自动归档（${knowledge.reason ?? '无需手动登记'}）`
    default:
      return '知识库：未联动'
  }
}

/** 保存回执：文件、页面、知识库三段，模型照着念也清楚。 */
export function saveReceipt(result) {
  const action = { created: '新建', updated: '更新', copied: '另存' }[result.file.action] ?? result.file.action
  const lines = [
    `已保存：${result.file.displayPath ?? result.file.path}（${action}，${formatBytes(result.file.bytes)}）`,
    `《${result.page.title}》— ${pageLine(result.page)}`,
    knowledgeLine(result.knowledge),
  ]
  if (result.htmlFile !== undefined) {
    const html = result.knowledgeHtml
    const status = html?.status === 'archived'
      ? `已入库${html.entryId ? `（entryId ${html.entryId}）` : ''}`
      : html?.status === 'auto'
        ? '由资料库自动归档'
      : html?.status === 'skipped'
        ? `未入库（${html.reason ?? '跳过'}）`
        : html?.status === 'unavailable'
          ? `未入库（${html.reason ?? '知识库不可用'}）`
          : html?.status === 'failed'
            ? `入库失败（${html.reason ?? '未知错误'}）`
            : '仅本地'
    lines.push(`HTML 原文：${result.htmlFile.displayPath ?? result.htmlFile.path}（${formatBytes(result.htmlFile.bytes)}，${status}）`)
  }
  return lines.join('\n')
}

const EXTRACT = {
  name: 'defuddle_extract',
  description: [
    '读取一个网页链接，抽取结构化页面数据（标题、作者、发布时间、站点、摘要、语言、封面、词数、JSON-LD 精简信息）和干净正文 Markdown。',
    '基于 defuddle 的正文识别，会去掉导航、广告和页脚。只读、不落盘；要保存成 md 文件请用 defuddle_save。',
    '支持 http(s) 链接；也支持本地 HTML 文件路径（离线/测试）。',
  ].join(' '),
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '网页链接（http/https），或本地 HTML 文件路径。' },
      includeMarkdown: { type: 'boolean', description: '是否在结果里带正文 Markdown；默认 false，只给 preview。' },
      maxCharacters: { type: 'integer', description: 'Markdown 最多返回多少字符，默认 6000，上限 100000。' },
      language: { type: 'string', description: '偏好语言（BCP 47，如 zh、en），用于抓取头和部分站点的字幕选择。' },
      contentSelector: { type: 'string', description: '手动指定正文 CSS 选择器，跳过自动识别。' },
      removeImages: { type: 'boolean', description: '去掉正文里的图片，默认 false。' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        page: { type: 'object', additionalProperties: true },
        preview: { type: 'string' },
        markdown: { type: 'string' },
        truncated: { type: 'boolean' },
      },
      additionalProperties: true,
    },
    render: (_args, value) => textBlock(value?.page ? `已提取《${value.page.title}》（${pageLine(value.page)}）` : '已提取'),
  },
  timeoutMs: 60_000,
}

const SAVE = {
  name: 'defuddle_save',
  description: [
    '把网页保存成 Markdown 文件。安装 dsh-knowledge 时，保存的文件由资料库在本轮结束后自动归档、解析并编译 Wiki（新版只读资料库模式下无需再手动登记；旧版知识库会登记为外链知识文档）。',
    '用户说「保存这个链接 / 存成 md / 整理进知识库」时用它；只要读取内容用 defuddle_extract。',
    '默认写到会话工作目录的 documents/web-clips；同一 URL 再次保存会更新原文件，不同 URL 同名会另存 -2。',
    'knowledge=false 可跳过本插件的旧版登记；新版资料库仍按轮末自动归档规则处理保存的文件。',
  ].join(' '),
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '网页链接（http/https），或本地 HTML 文件路径。' },
      path: { type: 'string', description: '保存位置：以 .md 结尾当完整文件路径，否则当目录；相对路径按会话工作目录解析。省略用配置的 outputDir。' },
      name: { type: 'string', description: '文件名（不含 .md），省略时用网页标题。' },
      overwrite: { type: 'boolean', description: '同名且 URL 不同时也覆盖，默认 false（另存 -2）。' },
      knowledge: { type: 'boolean', description: '是否登记到 dsh-knowledge，默认 true。' },
      saveHtml: { type: 'boolean', description: '是否同时保存原始 HTML 并存进知识库制品库，默认 false（HTML 噪声大，默认不保存）。' },
      knowledgeBaseId: { type: 'string', description: '指定知识库 id；省略用 default 知识库或插件配置。' },
      knowledgeBaseName: { type: 'string', description: '按名字指定知识库；不存在时自动创建。knowledgeBaseId 优先。' },
      tags: { type: 'array', items: { type: 'string' }, description: 'frontmatter 标签，最多 20 个。' },
      language: { type: 'string', description: '偏好语言（BCP 47）。' },
      contentSelector: { type: 'string', description: '手动指定正文 CSS 选择器。' },
      previewChars: { type: 'integer', description: '回执里附带的正文预览字符数，默认 600。' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        receipt: { type: 'string' },
        page: { type: 'object', additionalProperties: true },
        file: { type: 'object', additionalProperties: true },
        knowledge: { type: 'object', additionalProperties: true },
        markdownChars: { type: 'integer' },
        preview: { type: 'string' },
      },
      additionalProperties: true,
    },
    render: (_args, value) => textBlock(value?.receipt ?? '已保存'),
  },
  timeoutMs: 120_000,
}

/**
 * 注册两张工具。返回 disposer，插件卸载时自动摘掉。
 * @param {object} ctx - Cordis 上下文。
 * @param {object} runtime - createRuntime 的返回值。
 */
export function registerTools(ctx, runtime) {
  const tools = typeof ctx?.get === 'function' ? ctx.get('tools') : ctx?.tools
  if (typeof tools?.register !== 'function') return () => {}

  const extract = {
    ...EXTRACT,
    async execute(args, exec) {
      const url = requireString(args?.url, 'url')
      const maxCharacters = clampInteger(args?.maxCharacters, 6_000, 200, 100_000)
      const page = await runtime.extract(url, {
        language: typeof args?.language === 'string' ? args.language.trim() : undefined,
        contentSelector: typeof args?.contentSelector === 'string' ? args.contentSelector.trim() : undefined,
        removeImages: args?.removeImages === true,
        cwd: runtime.baseDirFor(exec),
        signal: exec?.signal,
      })
      const full = previewOf(page.markdown, maxCharacters)
      const preview = previewOf(page.markdown, 1_200)
      const value = {
        page: publicPage(page),
        preview: preview.text,
        truncated: full.truncated,
      }
      if (args?.includeMarkdown === true) value.markdown = full.text
      return jsonSafe(value)
    },
  }

  const save = {
    ...SAVE,
    async execute(args, exec) {
      const url = requireString(args?.url, 'url')
      const result = await runtime.save({
        url,
        path: typeof args?.path === 'string' ? args.path.trim() : undefined,
        name: typeof args?.name === 'string' ? args.name.trim() : undefined,
        overwrite: args?.overwrite === true,
        knowledge: args?.knowledge !== false,
        saveHtml: typeof args?.saveHtml === 'boolean' ? args.saveHtml : undefined,
        knowledgeBaseId: typeof args?.knowledgeBaseId === 'string' ? args.knowledgeBaseId.trim() : undefined,
        knowledgeBaseName: typeof args?.knowledgeBaseName === 'string' ? args.knowledgeBaseName.trim() : undefined,
        tags: Array.isArray(args?.tags) ? args.tags : [],
        language: typeof args?.language === 'string' ? args.language.trim() : undefined,
        contentSelector: typeof args?.contentSelector === 'string' ? args.contentSelector.trim() : undefined,
        previewChars: args?.previewChars,
      }, exec)
      const receipt = saveReceipt(result)
      return jsonSafe({ receipt, ...result })
    },
  }

  const disposers = [extract, save].map(definition => tools.register(definition))
  return () => {
    for (const dispose of disposers) {
      try { dispose?.() } catch { /* 卸载阶段忽略 */ }
    }
  }
}
