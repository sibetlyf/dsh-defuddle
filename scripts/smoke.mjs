// 冒烟脚本：不经过 DSH，直接跑「抓取 → 抽取 → 存 Markdown」，
// 用来确认网络、defuddle 和落盘链路是通的。知识库联动需要宿主，不在这个脚本里测。
//   node scripts/smoke.mjs https://stephango.com/saw
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRuntime } from '../src/runtime.js'

const urls = process.argv.slice(2)
if (!urls.length) {
  console.error('用法：node scripts/smoke.mjs <url> [url...]')
  process.exit(1)
}

const outputDir = resolve('test/.tmp/smoke')
await mkdir(outputDir, { recursive: true })
const runtime = createRuntime({ get: () => undefined }, { outputDir, knowledgeLink: false })

let failed = 0
for (const url of urls) {
  try {
    const result = await runtime.save({ url, knowledge: false }, undefined)
    const head = (await readFile(result.file.path, 'utf8')).slice(0, 400).replace(/\n/g, ' ')
    console.log(`✔ ${result.page.title}`)
    console.log(`  ${result.page.domain || result.page.url} · ${result.page.wordCount} 词 · ${result.markdownChars} 字`)
    console.log(`  ${result.file.path}`)
    console.log(`  ${head.slice(0, 160)}…`)
  } catch (error) {
    failed += 1
    console.error(`✖ ${url}\n  ${error?.message ?? error}`)
  }
}
if (failed) process.exitCode = 1
