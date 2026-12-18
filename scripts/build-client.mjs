// 构建浏览器半片：client/index.js → client/client.js
// DSH 客户端 bundle 是“懒 CommonJS 模块”：脚本执行时只注册 factory，
// React 等基座模块由宿主通过 require 注入，因此留 external。
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'

await rm('client/client.js', { force: true })
const result = await build({
  entryPoints: ['client/index.js'],
  outfile: 'client/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'chrome120',
  external: ['react'],
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'warning',
  banner: {
    js: 'window.__ModuleLoader__.load({id:"@cmjt/dsh-defuddle",factory:(require)=>{const module={exports:{}};const exports=module.exports;',
  },
  footer: {
    js: 'return module.exports}})',
  },
})
if (result.errors?.length) process.exit(1)
console.log('built client/client.js')
