// dsh-defuddle：把网页链接变成结构化数据 + Markdown，并可与 dsh-knowledge 联动。
// 注册 Agent 工具 + 一个本机 HTTP 直存接口（不经模型）；两条路径共用同一 runtime。
import { createRuntime } from './runtime.js'
import { registerHttp } from './http-api.js'
import { registerTools } from './tools.js'
import { VERSION } from './version.js'

export const name = '@cmjt/dsh-defuddle'

/** 工具注册依赖 tools 与 fs；knowledge 按「在就用」处理，缺了不影响主流程。 */
export const inject = ['tools', 'fs']

export function apply(ctx, config = {}) {
  const runtime = createRuntime(ctx, config)
  ctx.logger?.info?.(`dsh-defuddle v${VERSION} 已加载：输出目录 ${runtime.config.outputDir}`)
  ctx.effect(() => registerTools(ctx, runtime), 'dsh-defuddle: agent tools')
  // webServer 在 headless 里可能不存在，所以在有它的时候再挂 /defuddle-api。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scope => {
      scope.effect(() => registerHttp(scope, runtime), 'dsh-defuddle: http api')
    })
  }
}
