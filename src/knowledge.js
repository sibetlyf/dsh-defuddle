// 与 dsh-knowledge 联动：把刚保存的 Markdown 登记成「外链知识文档」。
// 不 import 知识库内部模块，只通过宿主公共的 tools 服务调它的 knowledge_doc_link 工具。
// 好处是知识库换本地/远程实现、换版本都不影响这里；没装知识库时安静降级。
import { randomUUID } from 'node:crypto'

const LINK_TOOL = 'knowledge_doc_link'

/** 取宿主的 tools 服务（invoke 时拿，插件加载顺序不影响）。 */
export function toolsServiceOf(ctx) {
  if (!ctx) return null
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
  return tools && typeof tools.execute === 'function' ? tools : null
}

function textOfContent(content) {
  return (Array.isArray(content) ? content : [])
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function messageOf(result) {
  const error = result?.error
  return String(error?.message ?? textOfContent(result?.content) ?? '知识库工具调用失败').slice(0, 500)
}

/** 解析 knowledge_doc_link 的中文回执，尽量给出 entryId 和知识库 id。 */
export function parseLinkReceipt(value) {
  const text = String(value ?? '')
  return {
    title: /^(?:已登记|已刷新)外链文档[：:]\s*(.+)$/m.exec(text)?.[1]?.trim(),
    entryId: /entryId[：:]\s*([^\s]+)/i.exec(text)?.[1],
    knowledgeBase: /知识库[：:]\s*([^\s]+)/i.exec(text)?.[1],
    refreshed: /^已刷新外链文档/m.test(text),
    text: text.slice(0, 800),
  }
}

function isUnsupported(text) {
  return /does not support linked local files|不支持.*外链|不支持.*linked/i.test(String(text ?? ''))
}

function combineSignal(caller, timeoutMs) {
  const timeout = AbortSignal.timeout(Math.max(1_000, timeoutMs))
  return caller ? AbortSignal.any([caller, timeout]) : timeout
}

/**
 * 调知识库的 knowledge_doc_link。
 * @param {object} options
 * @param {object} options.tools - 宿主 tools 服务。
 * @param {object} options.exec - 当前工具执行上下文（带 agent/ token / signal）。
 * @param {string} options.filePath - 绝对路径。
 * @param {string} [options.title]
 * @param {string} [options.knowledgeBaseId]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{status: 'linked'|'unavailable'|'unsupported'|'failed', entryId?: string, knowledgeBase?: string, title?: string, reason?: string, message?: string}>}
 */
export async function linkToKnowledge({ tools, exec, filePath, title, knowledgeBaseId, timeoutMs = 20_000 }) {
  if (!tools) return { status: 'unavailable', reason: '当前宿主没有可调用的 tools 服务，知识库未联动' }
  if (!exec?.agent) return { status: 'unavailable', reason: '调用上下文里没有会话 agent，知识库登记需要它' }

  const args = {
    path: filePath,
    ...(title && String(title).trim() ? { title: String(title).trim().slice(0, 200) } : {}),
    ...(knowledgeBaseId && String(knowledgeBaseId).trim() ? { knowledgeBaseId: String(knowledgeBaseId).trim() } : {}),
  }

  // 新版宿主：ToolRuntime.execute(单次调用)。先查定义，能区分「没装知识库」和「调用失败」。
  if (typeof tools.get === 'function') {
    let definition
    try {
      definition = tools.get(LINK_TOOL, exec.agent)
    } catch {
      definition = undefined
    }
    if (!definition) {
      return { status: 'unavailable', reason: `没有找到 dsh-knowledge 的 ${LINK_TOOL} 工具（未安装或未启用知识库插件）` }
    }
    let result
    try {
      result = await tools.execute({
        callId: `dsh-defuddle:${randomUUID()}`,
        name: LINK_TOOL,
        arguments: args,
        signal: combineSignal(exec.signal, timeoutMs),
        agent: exec.agent,
        ...(exec.token !== undefined ? { parent: exec.token } : {}),
        ...(exec.rootCallId !== undefined ? { rootCallId: exec.rootCallId } : {}),
      })
    } catch (error) {
      return { status: 'failed', reason: `知识库登记失败：${error?.message ?? error}` }
    }
    if (result?.isError) {
      const reason = messageOf(result)
      if (isUnsupported(reason)) return { status: 'unsupported', reason }
      return { status: 'failed', reason }
    }
    const text = typeof result?.value === 'string' ? result.value : textOfContent(result?.content)
    if (isUnsupported(text)) return { status: 'unsupported', reason: String(text).slice(0, 300) }
    return { status: 'linked', ...parseLinkReceipt(text) }
  }

  // 旧版宿主的批量执行接口：同样只走公共方法，不做任何内部 import。
  if (typeof tools.executable === 'function') {
    const definition = tools.executable(LINK_TOOL)
    if (!definition) return { status: 'unavailable', reason: `没有找到 dsh-knowledge 的 ${LINK_TOOL} 工具` }
    const id = `dsh-defuddle:${randomUUID()}`
    let batch
    try {
      batch = await tools.execute({
        calls: [{ type: 'tool-call', id, name: LINK_TOOL, arguments: JSON.stringify(args) }],
        signal: combineSignal(exec.signal, timeoutMs),
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
      })
    } catch (error) {
      return { status: 'failed', reason: `知识库登记失败：${error?.message ?? error}` }
    }
    const result = batch?.results?.find(entry => entry.callId === id)?.result
    if (result?.isError) return { status: 'failed', reason: String(result?.error?.message ?? '知识库工具调用失败').slice(0, 500) }
    const value = result?.value
    const text = typeof value === 'string' ? value : textOfContent(result?.content)
    if (isUnsupported(text)) return { status: 'unsupported', reason: String(text).slice(0, 300) }
    return { status: 'linked', ...parseLinkReceipt(text) }
  }

  return { status: 'unavailable', reason: '宿主 tools 服务不支持直接调用其它插件的工具' }
}
