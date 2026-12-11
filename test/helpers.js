// 测试公用：临时目录、假工具服务、假执行上下文。
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url))
export const ARTICLE = join(FIXTURES, 'article.html')

export async function tempDir(prefix = 'dsh-defuddle-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

/**
 * 假 tools 服务：record 记录每次嵌套调用，reply 决定返回。
 * 同时提供 get/execute（新版 ToolRuntime 形状）。
 */
export function fakeTools({ tools = {}, reply, throwOnExecute } = {}) {
  const calls = []
  return {
    calls,
    get(name) {
      return name in tools ? tools[name] : undefined
    },
    async execute(input) {
      calls.push(input)
      if (throwOnExecute) throw throwOnExecute
      if (!(input.name in tools)) {
        return { isError: true, error: { code: 'UNKNOWN_TOOL', message: `unknown tool "${input.name}"` }, content: [] }
      }
      if (typeof reply === 'function') return reply(input)
      if (input.arguments?.tool === 'knowledge_artifact_archive') {
        return { isError: false, value: JSON.stringify({ saved: true, action: 'created', entryId: 'artifact-1', bytes: 128 }), content: [] }
      }
      return {
        isError: false,
        value: '已登记外链文档：测试页面\nentryId：entry-1\n知识库：default\n源文件：/tmp/x.md',
        content: [],
      }
    },
  }
}

export function fakeExec({ cwd, agent = true } = {}) {
  return {
    signal: AbortSignal.timeout(30_000),
    ...(agent
      ? { agent: { session: { header: cwd ? { cwd } : {} } } }
      : {}),
    token: Symbol('test-token'),
    rootCallId: 'root-test',
  }
}

/**
 * 假 Cordis 上下文：get('tools') 返回假的工具运行时，effect 立即执行并返回 disposer。
 */
export function fakeContext({ tools, extra = {} } = {}) {
  const registered = new Map()
  const service = {
    register(definition) {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
    ...tools,
  }
  const ctx = {
    registered,
    get(name) {
      if (name === 'tools') return service
      return extra[name]
    },
    effect(callback) {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    logger: { info() {} },
  }
  return { ctx, service, registered }
}
