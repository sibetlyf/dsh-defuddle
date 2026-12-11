import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { apply } from '../src/host.js'
import { ARTICLE, fakeContext, fakeExec, fakeTools, tempDir } from './helpers.js'

function setup(options = {}) {
  const tools = fakeTools({ tools: { knowledge: {} }, ...options.tools })
  const { ctx, registered } = fakeContext({ tools })
  apply(ctx, { outputDir: 'documents/web-clips', ...options.config })
  return { tools, registered, ctx }
}

test('插件注册两张工具，卸载时摘掉', () => {
  const tools = fakeTools({ tools: {} })
  const { ctx, registered } = fakeContext({ tools })
  const disposers = []
  ctx.effect = callback => {
    const dispose = callback()
    disposers.push(dispose)
    return dispose
  }
  apply(ctx, {})
  assert.deepEqual([...registered.keys()].sort(), ['defuddle_extract', 'defuddle_save'])
  for (const dispose of disposers) dispose?.()
  assert.equal(registered.size, 0)
})

test('defuddle_extract 返回结构化数据和可选 Markdown', async () => {
  const { registered } = setup()
  const tool = registered.get('defuddle_extract')
  const value = await tool.execute({ url: ARTICLE, includeMarkdown: true }, fakeExec())
  assert.equal(value.page.title, '把网页变成 Markdown 的三种取舍')
  assert.match(value.markdown, /正文抽取不是把 HTML 拍平/)
  assert.match(value.preview, /正文抽取/)
  assert.equal(value.truncated, false)
  assert.equal(value.page.schema.items[0].type, 'Article')
  // 宿主会校验工具输出是无损 JSON
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value)
})

test('defuddle_extract 默认只给 preview，并遵守 maxCharacters', async () => {
  const { registered } = setup()
  const tool = registered.get('defuddle_extract')
  const value = await tool.execute({ url: ARTICLE, maxCharacters: 80 }, fakeExec())
  assert.ok(value.markdown === undefined)
  assert.ok(value.truncated === true)
  assert.ok(value.preview.length <= 1200)
})

test('defuddle_save 落盘并自动登记知识库', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const { registered, tools } = setup()
    const tool = registered.get('defuddle_save')
    const exec = fakeExec({ cwd: dir })
    const value = await tool.execute({ url: ARTICLE, tags: ['web'], saveHtml: true }, exec)

    assert.equal(value.knowledge.status, 'linked')
    assert.equal(value.knowledge.entryId, 'entry-1')
    assert.equal(value.file.action, 'created')
    assert.ok(value.file.path.startsWith(dir))

    const content = await readFile(value.file.path, 'utf8')
    assert.match(content, /^---\ntitle: "把网页变成 Markdown 的三种取舍"/)
    assert.match(content, /^tags: \["web"\]$/m)
    assert.match(content, /# 把网页变成 Markdown 的三种取舍/)

    assert.match(value.receipt, /已保存/)
    assert.match(value.receipt, /知识库：已登记外链文档/)
    assert.ok(value.htmlFile, '应同时保存 HTML')
    assert.match(await readFile(value.htmlFile.path, 'utf8'), /<article>/)
    assert.match(value.receipt, /HTML 原文：/)
    assert.equal(tools.calls.length, 2)
    assert.equal(tools.calls[0].name, 'knowledge')
    assert.equal(tools.calls[0].arguments.tool, 'knowledge_doc_link')
    assert.equal(tools.calls[0].arguments.arguments.path, value.file.path)
    assert.equal(tools.calls[0].arguments.arguments.title, '把网页变成 Markdown 的三种取舍')
    assert.equal(tools.calls[1].arguments.tool, 'knowledge_artifact_archive')
    assert.equal(tools.calls[1].arguments.arguments.path, value.htmlFile.path)
    assert.deepEqual(JSON.parse(JSON.stringify(value)), value)
  } finally {
    await cleanup()
  }
})

test('默认不保存 HTML', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const { registered, tools } = setup()
    const value = await registered.get('defuddle_save').execute({ url: ARTICLE }, fakeExec({ cwd: dir }))
    assert.equal(value.htmlFile, undefined)
    assert.doesNotMatch(value.receipt, /HTML 原文/)
    assert.equal(tools.calls.length, 1)
  } finally {
    await cleanup()
  }
})

test('defuddle_save knowledge=false 只存文件', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const { registered, tools } = setup()
    const tool = registered.get('defuddle_save')
    const value = await tool.execute({ url: ARTICLE, knowledge: false, path: join(dir, 'custom') }, fakeExec({ cwd: dir }))
    assert.equal(value.knowledge.status, 'skipped')
    assert.equal(tools.calls.length, 0)
    assert.match(value.file.path, /custom[\\/]把网页变成 Markdown 的三种取舍\.md$/)
    assert.match(value.receipt, /知识库：跳过/)
  } finally {
    await cleanup()
  }
})

test('知识库不可用时保存仍然成功，并在回执里说明', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const { registered } = setup({ tools: { tools: {} } })
    const tool = registered.get('defuddle_save')
    const value = await tool.execute({ url: ARTICLE }, fakeExec({ cwd: dir }))
    assert.equal(value.file.action, 'created')
    assert.equal(value.knowledge.status, 'unavailable')
    assert.match(value.receipt, /知识库：未登记（.*knowledge_doc_link/)
  } finally {
    await cleanup()
  }
})

test('参数校验：缺 url 直接报错', async () => {
  const { registered } = setup()
  await assert.rejects(() => registered.get('defuddle_extract').execute({}, fakeExec()), /url 必须是非空字符串/)
  await assert.rejects(() => registered.get('defuddle_save').execute({ url: '   ' }, fakeExec()), /url 必须是非空字符串/)
})
