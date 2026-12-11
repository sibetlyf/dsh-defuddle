// 把 host 端源码打成单文件 dist/host.js，并额外生成带版本号的文件。
// 为什么要 bundle：DSH 的 ESM 模块缓存按文件 URL 生效，改源码后热重载仍会拿到旧模块；
// 每次构建产出 dist/host-<version>.js，package.json 的 main 指向它，就能拿到全新的模块图。
// 依赖保持 external（defuddle / linkedom / turndown / iconv-lite 仍从 node_modules 解析）。
import { copyFile, readFile, rm } from 'node:fs/promises'
import { build } from 'esbuild'

const versionSource = await readFile('src/version.js', 'utf8')
const version = /VERSION\s*=\s*'([^']+)'/.exec(versionSource)?.[1]
if (!version) throw new Error('cannot read VERSION from src/version.js')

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
const versioned = `dist/host-${version}.js`
await copyFile('dist/host.js', versioned)
console.log(`built dist/host.js and ${versioned}`)
