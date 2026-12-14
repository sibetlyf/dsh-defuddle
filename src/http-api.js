// 不走 Agent 的直接保存接口：POST /defuddle-api/save
// 只监听本机回环请求；抓取/落盘复用 runtime，知识库联动走本机 knowledge HTTP API，
// 因此不经过模型，也不消耗一次对话轮次。
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { readSettings, writeSettings } from './settings.js'

const run = promisify(execFile)

const CLIENT_HEADERS = { 'x-dsh-knowledge-client': 'management-web', accept: 'application/json' }
const clipboardCache = { at: 0, text: '' }

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readJson(req, limit = 1_000_000) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function originOf(req) {
  const host = req.headers.host
  return typeof host === 'string' && host.length > 0 ? `http://${host}` : 'http://127.0.0.1'
}

/** Minimal knowledge HTTP client used by the no-agent path. */
function createKnowledgeClient(origin, timeoutMs = 20_000) {
  const base = `${origin}/knowledge-local/v1`
  const call = async (path, init = {}) => {
    const response = await fetch(`${base}/${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { ...CLIENT_HEADERS, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(init.headers ?? {}) },
    })
    const text = await response.text()
    let payload
    try {
      payload = text ? JSON.parse(text) : undefined
    } catch {
      payload = text
    }
    if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `knowledge API ${response.status}`)
    return payload
  }

  const resolveBaseId = async (name) => {
    if (!name) return undefined
    const bases = await call('knowledge-bases')
    const found = Array.isArray(bases) ? bases.find(base => base.name === name && base.status === 'active') : undefined
    if (found !== undefined) return found.id
    const created = await call('knowledge-bases', {
      method: 'POST',
      body: JSON.stringify({ draft: {
        name,
        description: '网页抓取：Markdown 正文与原始 HTML。',
        defaultTags: ['web-clip'],
        extractionInstructions: '',
        writebackPolicy: 'conservative',
      } }),
    })
    return created?.id
  }

  return {
    async link({ filePath, title, knowledgeBaseId, knowledgeBaseName }) {
      const baseId = knowledgeBaseId || await resolveBaseId(knowledgeBaseName)
      const result = await call('doc-link', {
        method: 'POST',
        body: JSON.stringify({
          path: filePath,
          ...(title ? { title } : {}),
          ...(baseId ? { knowledgeBaseId: baseId } : {}),
        }),
      })
      return {
        status: 'linked',
        entryId: result?.entryId,
        knowledgeBase: result?.knowledgeBaseId ?? baseId,
        title: result?.title ?? title,
        text: `已${result?.refreshed ? '刷新' : '登记'}外链文档：${result?.title ?? title}`,
      }
    },
    async archive() {
      // 制品归档暂不暴露 HTTP 路由；HTML 默认关闭，这里保持可解释的降级。
      return { status: 'unavailable', reason: '直接接口暂不支持 HTML 制品归档，请用 saveHtml:false' }
    },
  }
}

/**
 * 注册 /defuddle-api 路由。仅接受本机回环请求。
 * @param {object} scope - 带 webServer 的 Cordis 上下文。
 * @param {object} runtime - createRuntime 返回值。
 */
export function registerHttp(scope, runtime) {
  const webServer = scope.webServer ?? scope.get?.('webServer')
  if (typeof webServer?.register !== 'function') return () => {}

  return webServer.register({
    kind: 'prefix',
    path: '/defuddle-api',
    handler: async (req, res) => {
      if (!isLoopback(req)) return json(res, 403, { ok: false, error: '只接受本机请求' })
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/defuddle-api/health') {
        return json(res, 200, { ok: true, outputDir: runtime.config.outputDir })
      }
      if (req.method === 'GET' && url.pathname === '/defuddle-api/settings') {
        return json(res, 200, { ok: true, settings: await readSettings() })
      }
      if (req.method === 'POST' && url.pathname === '/defuddle-api/settings') {
        try {
          const body = await readJson(req)
          const settings = await writeSettings(typeof body?.clipboardWatch === 'boolean' ? { clipboardWatch: body.clipboardWatch } : {})
          return json(res, 200, { ok: true, settings })
        } catch (error) {
          return json(res, 400, { ok: false, error: String(error?.message ?? error).slice(0, 200) })
        }
      }
      if (req.method === 'GET' && url.pathname === '/defuddle-api/clipboard') {
        const settings = await readSettings()
        if (settings.clipboardWatch !== true) return json(res, 200, { ok: true, enabled: false, text: '' })
        if (Date.now() - clipboardCache.at < 2_000) return json(res, 200, { ok: true, enabled: true, text: clipboardCache.text })
        try {
          const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'], { timeout: 3_000, windowsHide: true })
          clipboardCache.at = Date.now()
          clipboardCache.text = String(stdout ?? '').slice(0, 20_000)
          return json(res, 200, { ok: true, enabled: true, text: clipboardCache.text })
        } catch (error) {
          return json(res, 200, { ok: false, enabled: true, text: '', error: String(error?.message ?? error).slice(0, 200) })
        }
      }
      if (req.method === 'GET' && url.pathname === '/defuddle-api/file') {
        const target = resolve(url.searchParams.get('path') ?? '')
        const root = resolve(runtime.baseDir, runtime.config.outputDir)
        if (target !== root && !target.startsWith(root + sep)) return json(res, 403, { ok: false, error: '只允许读取剪辑目录内的文件' })
        try {
          const bytes = await readFile(target)
          res.statusCode = 200
          res.setHeader('content-type', 'application/octet-stream')
          res.setHeader('cache-control', 'no-store')
          res.end(bytes)
          return
        } catch {
          return json(res, 404, { ok: false, error: '文件不存在' })
        }
      }
      if (req.method !== 'POST' || url.pathname !== '/defuddle-api/save') {
        return json(res, 404, { ok: false, error: 'not found' })
      }
      try {
        const body = await readJson(req)
        if (typeof body.url !== 'string' || !body.url.trim()) return json(res, 400, { ok: false, error: 'url is required' })
        const knowledge = createKnowledgeClient(originOf(req), runtime.config.knowledgeTimeoutMs)
        const result = await runtime.save({
          url: body.url.trim(),
          path: typeof body.path === 'string' ? body.path : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
          tags: Array.isArray(body.tags) ? body.tags : [],
          knowledge: body.knowledge !== false,
          saveHtml: body.saveHtml === true,
          knowledgeBaseId: typeof body.knowledgeBaseId === 'string' ? body.knowledgeBaseId : undefined,
          knowledgeBaseName: typeof body.knowledgeBaseName === 'string' ? body.knowledgeBaseName : undefined,
          previewChars: body.previewChars,
        }, undefined, {
          link: options => knowledge.link(options),
          archive: options => knowledge.archive(options),
        })
        return json(res, 200, { ok: true, requestId: randomUUID(), ...result })
      } catch (error) {
        return json(res, 500, { ok: false, error: String(error?.message ?? error).slice(0, 500) })
      }
    },
  })
}
