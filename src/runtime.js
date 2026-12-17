// 运行时：配置归一化 + 「链接 → 结构化数据 → Markdown → 文件/知识库」的主流程。
import { writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { readLocalPage, fetchPage } from './net.js'
import { extractPage } from './extract.js'
import { previewOf, renderDocument } from './markdown.js'
import { displayPath, resolveClipTarget, writeClip } from './store.js'
import { archiveToKnowledge, linkToKnowledge, toolsServiceOf } from './knowledge.js'
import { VERSION } from './version.js'

export const DEFAULT_CONFIG = {
  outputDir: 'documents/web-clips',
  requestTimeoutMs: 20_000,
  maxHtmlBytes: 20_000_000,
  userAgent: '',
  acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
  allowPrivateHosts: false,
  allowLocalFiles: true,
  useAsyncExtractors: false,
  saveHtml: false,
  knowledgeLink: true,
  knowledgeBaseId: '',
  knowledgeBaseName: '',
  knowledgeTimeoutMs: 20_000,
  filenameMaxLength: 80,
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function positiveInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function stringOf(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

/** 用户配置只覆盖认识的字段；越界值收敛到安全区间，不让插件被一个坏配置拖挂。 */
export function normalizeConfig(config = {}) {
  const input = config && typeof config === 'object' ? config : {}
  return {
    outputDir: stringOf(input.outputDir, DEFAULT_CONFIG.outputDir) || DEFAULT_CONFIG.outputDir,
    requestTimeoutMs: positiveInt(input.requestTimeoutMs, DEFAULT_CONFIG.requestTimeoutMs, 1_000, 120_000),
    maxHtmlBytes: positiveInt(input.maxHtmlBytes, DEFAULT_CONFIG.maxHtmlBytes, 64 * 1024, 40_000_000),
    userAgent: stringOf(input.userAgent, DEFAULT_CONFIG.userAgent),
    acceptLanguage: stringOf(input.acceptLanguage, DEFAULT_CONFIG.acceptLanguage),
    allowPrivateHosts: bool(input.allowPrivateHosts, DEFAULT_CONFIG.allowPrivateHosts),
    allowLocalFiles: bool(input.allowLocalFiles, DEFAULT_CONFIG.allowLocalFiles),
    useAsyncExtractors: bool(input.useAsyncExtractors, DEFAULT_CONFIG.useAsyncExtractors),
    saveHtml: bool(input.saveHtml, DEFAULT_CONFIG.saveHtml),
    knowledgeLink: bool(input.knowledgeLink, DEFAULT_CONFIG.knowledgeLink),
    knowledgeBaseId: stringOf(input.knowledgeBaseId, DEFAULT_CONFIG.knowledgeBaseId),
    knowledgeBaseName: stringOf(input.knowledgeBaseName, DEFAULT_CONFIG.knowledgeBaseName),
    knowledgeTimeoutMs: positiveInt(input.knowledgeTimeoutMs, DEFAULT_CONFIG.knowledgeTimeoutMs, 1_000, 120_000),
    filenameMaxLength: positiveInt(input.filenameMaxLength, DEFAULT_CONFIG.filenameMaxLength, 8, 120),
  }
}

/** DSH 的 fs 服务把「相对路径」解释成会话工作目录；取不到就退回进程 cwd。 */
export function resolveBaseDir(ctx) {
  // cordis 里访问未 inject 的服务会直接抛错；这里做兜底，测试上下文/精简宿主也能跑
  let fs
  try {
    fs = typeof ctx?.get === 'function' ? ctx.get('fs') : undefined
  } catch {
    fs = undefined
  }
  if (!fs) {
    try {
      fs = ctx?.fs
    } catch {
      fs = undefined
    }
  }
  const cwd = fs?.config?.cwd
  return typeof cwd === 'string' && cwd.trim() ? cwd : process.cwd()
}

function looksLikeUrl(value) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
}

function isHttp(value) {
  return /^https?:\/\//i.test(value)
}

/** 只挑给模型看的字段，不把 metaTags 整包返回。 */
export function publicPage(page) {
  return {
    title: page.title,
    url: page.url,
    finalUrl: page.finalUrl,
    site: page.site,
    domain: page.domain,
    author: page.author,
    published: page.published,
    description: page.description,
    language: page.language,
    image: page.image,
    favicon: page.favicon,
    wordCount: page.wordCount,
    extractor: page.extractor,
    markdownChars: page.markdownChars,
    schema: page.schema,
  }
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  return [...new Set(tags.map(tag => String(tag ?? '').trim()).filter(Boolean))].slice(0, 20)
}

/**
 * 创建插件运行时。ctx 用来取 fs/tools 服务，配置来自 cordis.patch.yml。
 */
export function createRuntime(ctx, config = {}) {
  const settings = normalizeConfig(config)
  const baseDir = resolveBaseDir(ctx)

  /** 工具调用发生在某个会话里：相对路径优先按会话工作目录解析。 */
  function baseDirFor(exec) {
    const cwd = exec?.agent?.session?.header?.cwd
    return typeof cwd === 'string' && cwd.trim() ? cwd : baseDir
  }

  /** 读页面：http(s) 走网络，file:// 或本地路径走磁盘。 */
  async function readSource(source, { signal, cwd } = {}) {
    const raw = String(source ?? '').trim()
    if (!raw) throw new Error('链接是空的')
    if (isHttp(raw)) {
      return fetchPage(raw, {
        timeoutMs: settings.requestTimeoutMs,
        maxBytes: settings.maxHtmlBytes,
        userAgent: settings.userAgent || undefined,
        acceptLanguage: settings.acceptLanguage || undefined,
        allowPrivateHosts: settings.allowPrivateHosts,
        signal,
      })
    }
    if (/^file:/i.test(raw)) {
      if (!settings.allowLocalFiles) throw new Error('本地文件读取被配置关掉了（allowLocalFiles=false）')
      return readLocalPage(raw, { maxBytes: settings.maxHtmlBytes })
    }
    if (looksLikeUrl(raw)) throw new Error(`只支持 http/https 链接，收到的是 ${raw.split(':')[0]}://`)
    if (!settings.allowLocalFiles) throw new Error('不是 http(s) 链接；本地 HTML 文件读取又被配置关掉了')
    const filePath = isAbsolute(raw) ? raw : resolve(cwd || baseDir, raw)
    return readLocalPage(filePath, { maxBytes: settings.maxHtmlBytes })
  }

  /**
   * 抽取一个页面。
   * @param {string} source - URL 或本地 HTML 路径。
   * @param {{language?: string, contentSelector?: string, removeImages?: boolean, cwd?: string, signal?: AbortSignal}} options
   */
  async function extract(source, options = {}) {
    const page = await readSource(source, { signal: options.signal, cwd: options.cwd })
    const pageUrl = options.baseUrl || page.finalUrl || page.url
    const data = await extractPage(page.html, pageUrl, {
      language: options.language,
      contentSelector: options.contentSelector,
      removeImages: options.removeImages === true,
      useAsync: settings.useAsyncExtractors,
    })
    data.finalUrl = page.finalUrl || pageUrl
    // 本地文件没有 http 地址：url 保留文件路径，frontmatter 里仍能溯源
    data.url = page.url
    data.bytes = page.bytes
    data.charset = page.charset
    // 原始 HTML 只给 save 用，不进入工具返回值
    data.rawHtml = page.html
    return data
  }

  /**
   * 保存一个页面：Markdown 落盘，再按配置登记到 dsh-knowledge。
   * @param {object} input
   * @param {object} exec - 工具执行上下文（agent / token / signal）。
   */
  async function save(input, exec, connectors = {}) {
    const source = String(input?.url ?? '').trim()
    if (!source) throw new Error('请提供要保存的链接')
    const base = baseDirFor(exec)
    const page = await extract(source, {
      language: input.language,
      contentSelector: input.contentSelector,
      cwd: base,
      signal: exec?.signal,
    })
    const markdown = renderDocument(page, {
      tags: normalizeTags(input.tags),
      savedAt: new Date(),
      generator: `dsh-defuddle v${VERSION}`,
    })
    const target = resolveClipTarget({
      baseDir: base,
      outputDir: settings.outputDir,
      path: input.path,
      name: input.name,
      title: page.title,
      url: page.url,
    })
    const written = await writeClip({
      target,
      content: markdown,
      url: page.url,
      overwrite: input.overwrite === true,
    })

    // 原始 HTML 与 Markdown 并排保存，并作为制品归档进知识库，保留可回溯的原文。
    let htmlFile
    let knowledgeHtml = { status: 'skipped', reason: '未保存 HTML' }
    const wantHtml = input.saveHtml === true ? true : input.saveHtml === false ? false : settings.saveHtml
    if (wantHtml && typeof page.rawHtml === 'string' && page.rawHtml.trim()) {
      const htmlPath = written.path.replace(/\.md$/i, '.html')
      await writeFile(htmlPath, page.rawHtml, 'utf8')
      htmlFile = {
        path: htmlPath,
        displayPath: displayPath(htmlPath, base),
        bytes: Buffer.byteLength(page.rawHtml, 'utf8'),
      }
      if (input.knowledge !== false && settings.knowledgeLink) {
        // 先登记 Markdown（可检索正文），再归档 HTML 原文；顺序对用户可见的回执更自然。
        knowledgeHtml = { status: 'pending' }
      }
    }

    let knowledge = { status: 'skipped', reason: '本次调用要求只存文件（knowledge=false）' }
    if (input.knowledge !== false && settings.knowledgeLink) {
      const options = {
        filePath: written.path,
        title: page.title,
        knowledgeBaseId: input.knowledgeBaseId || settings.knowledgeBaseId,
        knowledgeBaseName: input.knowledgeBaseName || settings.knowledgeBaseName,
        timeoutMs: settings.knowledgeTimeoutMs,
      }
      knowledge = connectors.link !== undefined
        ? await connectors.link(options)
        : await linkToKnowledge({ tools: toolsServiceOf(ctx), exec, ...options })
    }
    if (knowledgeHtml.status === 'pending' && htmlFile !== undefined) {
      const options = {
        filePath: htmlFile.path,
        title: `${page.title}（HTML 原文）`,
        knowledgeBaseName: input.knowledgeBaseName || settings.knowledgeBaseName,
        timeoutMs: settings.knowledgeTimeoutMs,
      }
      knowledgeHtml = connectors.archive !== undefined
        ? await connectors.archive(options)
        : await archiveToKnowledge({ tools: toolsServiceOf(ctx), exec, ...options })
    }

    const preview = previewOf(markdown, Math.min(1200, Math.max(280, Number(input.previewChars) || 600)))
    return {
      page: publicPage(page),
      file: {
        path: written.path,
        displayPath: displayPath(written.path, base),
        bytes: written.bytes,
        action: written.action,
      },
      knowledge,
      ...(htmlFile === undefined ? {} : { htmlFile }),
      knowledgeHtml,
      markdownChars: markdown.length,
      preview: preview.text,
      previewTruncated: preview.truncated,
    }
  }

  return { config: settings, baseDir, baseDirFor, extract, save }
}
