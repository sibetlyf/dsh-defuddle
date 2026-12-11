// dsh-defuddle：把网页链接变成结构化数据 + Markdown，并可与 dsh-knowledge 联动。
// 只注册 Agent 工具，不碰 UI；工具调用和界面操作走同一条 runtime 主流程。
import { createRuntime } from './runtime.js'
import { registerTools } from './tools.js'
import { VERSION } from './version.js'

export const name = 'dsh-defuddle'

/** 工具注册依赖 tools 与 fs；knowledge 按「在就用」处理，缺了不影响主流程。 */
export const inject = ['tools', 'fs']

export function apply(ctx, config = {}) {
  const runtime = createRuntime(ctx, config)
  ctx.logger?.info?.(`dsh-defuddle v${VERSION} 已加载：输出目录 ${runtime.config.outputDir}`)
  ctx.effect(() => registerTools(ctx, runtime), 'dsh-defuddle: agent tools')
}
