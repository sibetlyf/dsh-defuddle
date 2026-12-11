import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tempDir } from './helpers.js'
import { frontmatterUrl, resolveClipTarget, writeClip } from '../src/store.js'

const DOC = url => `---\ntitle: "t"\nurl: "${url}"\n---\n\n正文\n`

test('新建、同 URL 更新、不同 URL 另存', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const target = resolveClipTarget({ baseDir: dir, outputDir: 'clips', title: '同一标题', url: 'https://example.com/a' })
    assert.equal(target.filePath, join(dir, 'clips', '同一标题.md'))

    const first = await writeClip({ target, content: DOC('https://example.com/a'), url: 'https://example.com/a' })
    assert.equal(first.action, 'created')

    const second = await writeClip({ target, content: DOC('https://example.com/a') + '更新', url: 'https://example.com/a' })
    assert.equal(second.action, 'updated')
    assert.equal(second.path, first.path)
    assert.match(await readFile(first.path, 'utf8'), /更新/)

    const other = await writeClip({ target, content: DOC('https://example.com/b'), url: 'https://example.com/b' })
    assert.equal(other.action, 'copied')
    assert.match(other.path, /同一标题-2\.md$/)
  } finally {
    await cleanup()
  }
})

test('overwrite 覆盖不同 URL 的同名文件', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const target = resolveClipTarget({ baseDir: dir, outputDir: 'clips', name: 'fixed', url: 'https://example.com/a' })
    await writeClip({ target, content: DOC('https://example.com/a'), url: 'https://example.com/a' })
    const result = await writeClip({ target, content: DOC('https://example.com/b'), url: 'https://example.com/b', overwrite: true })
    assert.equal(result.action, 'updated')
    assert.match(await readFile(result.path, 'utf8'), /example\.com\/b/)
  } finally {
    await cleanup()
  }
})

test('显式 .md 路径按文件处理，目录路径按目录处理', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const file = resolveClipTarget({ baseDir: dir, path: 'out/custom.md', title: '忽略', url: 'https://example.com/a' })
    assert.equal(file.filePath, join(dir, 'out', 'custom.md'))
    assert.equal(file.explicitFile, true)

    const dirTarget = resolveClipTarget({ baseDir: dir, path: 'out', name: '我的 页面', url: 'https://example.com/a' })
    assert.equal(dirTarget.filePath, join(dir, 'out', '我的 页面.md'))
  } finally {
    await cleanup()
  }
})

test('frontmatterUrl 读回 URL，坏 frontmatter 返回空串', () => {
  assert.equal(frontmatterUrl(DOC('https://example.com/a')), 'https://example.com/a')
  assert.equal(frontmatterUrl('没有 frontmatter'), '')
  assert.equal(frontmatterUrl('---\nurl: not-json\n---\n'), '')
})

test('空内容拒绝写入', async () => {
  const { dir, cleanup } = await tempDir()
  try {
    const target = resolveClipTarget({ baseDir: dir, title: 'x', url: 'https://example.com/a' })
    await assert.rejects(() => writeClip({ target, content: '   ', url: 'https://example.com/a' }), /内容是空的/)
  } finally {
    await cleanup()
  }
})
