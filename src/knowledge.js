// 与 dsh-knowledge 联动：把刚保存的 Markdown 登记成「外链知识文档」。
// 不 import 知识库内部模块，只通过宿主公共的 tools 服务调它的 knowledge_doc_link。
//
// 兼容两种暴露方式：
//   - 新版 dsh-knowledge 只有一个 knowledge 工具，操作用 action/tool/arguments 派发；
//   - 旧版把 knowledge_doc_link 作为独立工具注册。
// 没装知识库、后端不支持或调用失败都只降级，不影响文件保存。
import { randomUUID } from 'node:crypto'

const LINK_TOOL = 'knowledge_doc_link'
const ENTRY_TOOL = 'knowledge'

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

function isUnknownTool(text) {
  return /unknown tool|not registered|not found/i.test(String(text ?? ''))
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

function visible(tools, name, agent) {
  if (typeof tools.get !== 'function') return undefined
  try {
    return tools.get(name, agent)
  } catch {
    return undefined
  }
}

/** 新版 dsh-knowledge 只向模型暴露 kb_search / kb_read，并在回合结束后自动归档保存的文件。 */
function minimalKnowledgeVisible(tools, agent) {
  return Boolean(visible(tools, 'kb_search', agent) || visible(tools, 'kb_read', agent))
}

/** 统一发起一次嵌套工具调用，返回 { ok, value, reason, unknown }。 */
async function invoke(tools, exec, name, args, timeoutMs) {
  try {
    const result = await tools.execute({
      callId: `dsh-defuddle:${randomUUID()}`,
      name,
      arguments: args,
      signal: combineSignal(exec.signal, timeoutMs),
      agent: exec.agent,
      ...(exec.token !== undefined ? { parent: exec.token } : {}),
      ...(exec.rootCallId !== undefined ? { rootCallId: exec.rootCallId } : {}),
    })
    if (result?.isError) {
      const reason = messageOf(result)
      return { ok: false, reason, unknown: isUnknownTool(reason) }
    }
    const value = typeof result?.value === 'string' ? result.value : textOfContent(result?.content)
    return { ok: true, value }
  } catch (error) {
    const reason = String(error?.message ?? error)
    return { ok: false, reason, unknown: isUnknownTool(reason) }
  }
}

function decode(value) {
  if (isUnsupported(value)) return { status: 'unsupported', reason: String(value).slice(0, 300) }
  return { status: 'linked', ...parseLinkReceipt(value) }
}

/**
 * 调知识库的 knowledge_doc_link。
 * @param {object} options
 * @param {object} options.tools - 宿主 tools 服务。
 * @param {object} options.exec - 当前工具执行上下文（带 agent / token / signal）。
 * @param {string} options.filePath - 绝对路径。
 * @param {string} [options.title]
 * @param {string} [options.knowledgeBaseId]
 * @param {string} [options.knowledgeBaseName]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{status: 'linked'|'auto'|'unavailable'|'unsupported'|'failed', entryId?: string, knowledgeBase?: string, title?: string, reason?: string, message?: string}>}
 */
export async function linkToKnowledge({ tools, exec, filePath, title, knowledgeBaseId, knowledgeBaseName, timeoutMs = 20_000 }) {
  if (!tools) return { status: 'unavailable', reason: '当前宿主没有可调用的 tools 服务，知识库未联动' }
  if (!exec?.agent) return { status: 'unavailable', reason: '调用上下文里没有会话 agent，知识库登记需要它' }

  const base = {
    path: filePath,
    ...(title && String(title).trim() ? { title: String(title).trim().slice(0, 200) } : {}),
    ...(knowledgeBaseId && String(knowledgeBaseId).trim()
      ? { knowledgeBaseId: String(knowledgeBaseId).trim() }
      : knowledgeBaseName && String(knowledgeBaseName).trim()
        ? { knowledgeBaseName: String(knowledgeBaseName).trim().slice(0, 100) }
        : {}),
  }

  // 新版宿主：ToolRuntime.execute(单次调用)。先按可见性排顺序，看不到就都试一次。
  if (typeof tools.execute === 'function' && typeof tools.get === 'function') {
    // 新版 dsh-knowledge：知识库对主会话只读（kb_search / kb_read），保存的文件由资料库在轮末自动归档。
    // 不再尝试调用已经下线的 knowledge / knowledge_doc_link，避免出现 “Tool batch execution failed”。
    if (minimalKnowledgeVisible(tools, exec.agent)) {
      return { status: 'auto', reason: 'dsh-knowledge 新版会在本轮结束后自动归档保存的文件（只读模式 kb_search / kb_read）' }
    }
    const modes = []
    if (visible(tools, ENTRY_TOOL, exec.agent)) modes.push('entry')
    if (visible(tools, LINK_TOOL, exec.agent)) modes.push('direct')
    if (!modes.length) modes.push('entry', 'direct')

    let lastReason = ''
    for (const mode of modes) {
      const attempt = mode === 'entry'
        ? await invoke(tools, exec, ENTRY_TOOL, { action: 'call', tool: LINK_TOOL, arguments: base }, timeoutMs)
        : await invoke(tools, exec, LINK_TOOL, base, timeoutMs)
      if (attempt.ok) return decode(attempt.value)
      lastReason = attempt.reason
      if (!attempt.unknown) return isUnsupported(attempt.reason) ? { status: 'unsupported', reason: attempt.reason } : { status: 'failed', reason: attempt.reason }
    }
    return {
      status: 'unavailable',
      reason: `没有找到 dsh-knowledge 的 ${LINK_TOOL}（未安装、未启用，或宿主不允许插件调用其它工具）${lastReason ? `：${lastReason}` : ''}`,
    }
  }

  // 旧版宿主的批量执行接口：同样只走公共方法，不做任何内部 import。
  if (typeof tools.executable === 'function') {
    const definition = tools.executable(ENTRY_TOOL) ?? tools.executable(LINK_TOOL)
    if (!definition) return { status: 'unavailable', reason: `没有找到 dsh-knowledge 的 ${LINK_TOOL} 工具` }
    const id = `dsh-defuddle:${randomUUID()}`
    const composite = definition.name === ENTRY_TOOL
    let batch
    try {
      batch = await tools.execute({
        calls: [{
          type: 'tool-call',
          id,
          name: definition.name,
          arguments: JSON.stringify(composite ? { action: 'call', tool: LINK_TOOL, arguments: base } : base),
        }],
        signal: combineSignal(exec.signal, timeoutMs),
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
      })
    } catch (error) {
      return { status: 'failed', reason: `知识库登记失败：${error?.message ?? error}` }
    }
    const result = batch?.results?.find(entry => entry.callId === id)?.result
    if (result?.isError) {
      const reason = String(result?.error?.message ?? '知识库工具调用失败').slice(0, 500)
      if (isUnknownTool(reason)) return { status: 'unavailable', reason }
      return isUnsupported(reason) ? { status: 'unsupported', reason } : { status: 'failed', reason }
    }
    const value = typeof result?.value === 'string' ? result.value : textOfContent(result?.content)
    return decode(value)
  }

  return { status: 'unavailable', reason: '宿主 tools 服务不支持直接调用其它插件的工具' }
}

const ARCHIVE_TOOL = 'knowledge_artifact_archive'

function decodeArchive(value) {
  let parsed
  try {
    parsed = JSON.parse(String(value ?? ''))
  } catch {
    return { status: 'failed', reason: String(value ?? '').slice(0, 300) }
  }
  if (parsed?.saved === true) {
    return {
      status: 'archived',
      ...(typeof parsed.entryId === 'string' ? { entryId: parsed.entryId } : {}),
      ...(typeof parsed.knowledgeBaseId === 'string' ? { knowledgeBaseId: parsed.knowledgeBaseId } : {}),
      ...(typeof parsed.bytes === 'number' ? { bytes: parsed.bytes } : {}),
      action: String(parsed.action ?? 'created'),
    }
  }
  return { status: 'skipped', reason: String(parsed?.reason ?? '归档被跳过').slice(0, 300) }
}

/**
 * 把原始 HTML 作为制品归档进知识库（blob + 索引记录）。
 * 新版走 knowledge 组合工具的操作派发，旧版回退到独立工具。
 */
export async function archiveToKnowledge({ tools, exec, filePath, title, knowledgeBaseName, timeoutMs = 20_000 }) {
  if (!tools) return { status: 'unavailable', reason: '当前宿主没有可调用的 tools 服务' }
  if (!exec?.agent) return { status: 'unavailable', reason: '调用上下文里没有会话 agent' }
  const args = {
    path: filePath,
    ...(title && String(title).trim() ? { title: String(title).trim().slice(0, 200) } : {}),
    ...(knowledgeBaseName && String(knowledgeBaseName).trim() ? { knowledgeBaseName: String(knowledgeBaseName).trim().slice(0, 100) } : {}),
  }
  if (typeof tools.execute === 'function' && typeof tools.get === 'function') {
    if (minimalKnowledgeVisible(tools, exec.agent)) {
      return { status: 'auto', reason: 'HTML 原文将随保存的文件由资料库在本轮结束后自动归档' }
    }
    const modes = []
    if (visible(tools, ENTRY_TOOL, exec.agent)) modes.push('entry')
    if (visible(tools, ARCHIVE_TOOL, exec.agent)) modes.push('direct')
    if (!modes.length) modes.push('entry')
    let lastReason = ''
    for (const mode of modes) {
      const attempt = mode === 'entry'
        ? await invoke(tools, exec, ENTRY_TOOL, { action: 'call', tool: ARCHIVE_TOOL, arguments: args }, timeoutMs)
        : await invoke(tools, exec, ARCHIVE_TOOL, args, timeoutMs)
      if (attempt.ok) return decodeArchive(attempt.value)
      lastReason = attempt.reason
      if (!attempt.unknown) return { status: 'failed', reason: attempt.reason }
    }
    return { status: 'unavailable', reason: `知识库没有提供 ${ARCHIVE_TOOL}${lastReason ? `：${lastReason}` : ''}` }
  }
  if (typeof tools.executable === 'function') {
    const definition = tools.executable(ENTRY_TOOL) ?? tools.executable(ARCHIVE_TOOL)
    if (!definition) return { status: 'unavailable', reason: `没有找到 dsh-knowledge 的 ${ARCHIVE_TOOL}` }
    const id = `dsh-defuddle:${randomUUID()}`
    const composite = definition.name === ENTRY_TOOL
    let batch
    try {
      batch = await tools.execute({
        calls: [{
          type: 'tool-call',
          id,
          name: definition.name,
          arguments: JSON.stringify(composite ? { action: 'call', tool: ARCHIVE_TOOL, arguments: args } : args),
        }],
        signal: combineSignal(exec.signal, timeoutMs),
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
      })
    } catch (error) {
      return { status: 'failed', reason: `HTML 归档失败：${error?.message ?? error}` }
    }
    const result = batch?.results?.find(entry => entry.callId === id)?.result
    if (result?.isError) return { status: 'failed', reason: String(result?.error?.message ?? '归档失败').slice(0, 500) }
    return decodeArchive(typeof result?.value === 'string' ? result.value : textOfContent(result?.content))
  }
  return { status: 'unavailable', reason: '宿主 tools 服务不支持直接调用其它插件的工具' }
}
