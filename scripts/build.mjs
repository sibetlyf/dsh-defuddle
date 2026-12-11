// 把 host 端源码打成单文件 dist/host.js。
// 为什么要 bundle：DSH 的 ESM 模块缓存按文件 URL 生效，改源码后热重载仍会拿到旧模块；
// 重新构建会让 dist/host.js 成为一个新的模块图，重启/热重载都能拿到新代码。
// 依赖保持 external（defuddle / linkedom / turndown / iconv-lite 仍从 node_modules 解析）。
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'

await rm('dist', { recursive: true, force: true })
const result = await build({
  entryPoints: ['src/host.js'],
  outfile: 'dist/host.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'warning',
})
if (result.errors?.length) process.exit(1)
console.log('built dist/host.js')
