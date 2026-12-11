import test from 'node:test'
import assert from 'node:assert/strict'
import { previewOf, renderDocument } from '../src/markdown.js'

const page = {
  title: '标题',
  url: 'https://example.com/a',
  finalUrl: 'https://example.com/a',
  site: '示例站点',
  author: '作者',
  published: '2026-01-02',
  description: '一段摘要',
  language: 'zh-CN',
  image: 'https://example.com/cover.png',
  favicon: '',
  wordCount: 12,
  extractor: 'generic',
  markdown: '正文第一段。\n\n## 小节\n\n更多内容。',
}

test('frontmatter 含索引字段，正文在分隔线之后', () => {
  const doc = renderDocument(page, { tags: ['web', 'md'], savedAt: new Date('2026-12-11T08:00:00Z') })
  assert.ok(doc.startsWith('---\n'))
  assert.match(doc, /^title: "标题"$/m)
  assert.match(doc, /^url: "https:\/\/example\.com\/a"$/m)
  assert.match(doc, /^word_count: 12$/m)
  assert.match(doc, /^clipped_at: "2026-12-11T08:00:00\.000Z"$/m)
  assert.match(doc, /^tags: \["web", "md"\]$/m)
  assert.match(doc, /^---$/m)
  assert.ok(doc.includes('# 标题'))
  assert.ok(doc.includes('正文第一段。'))
})

test('空字段不写进 frontmatter', () => {
  const doc = renderDocument({ ...page, favicon: '', author: '', image: '' })
  assert.doesNotMatch(doc, /^author:/m)
  assert.doesNotMatch(doc, /^favicon:/m)
  assert.doesNotMatch(doc, /^tags:/m)
  assert.doesNotMatch(doc, /^resolved_url:/m)
})

test('引号与换行按 YAML 双引号转义', () => {
  const doc = renderDocument({ ...page, title: '带"引号"的\\标题', description: '第一行\n第二行' })
  assert.ok(doc.includes('title: "带\\"引号\\"的\\\\标题"'), doc.split('\n')[1])
  assert.ok(doc.includes('description: "第一行\\n第二行"'))
})

test('正文已有一级标题时不重复添加', () => {
  const doc = renderDocument({ ...page, markdown: '# 标题\n\n正文。' })
  assert.equal((doc.match(/^# 标题$/gm) ?? []).length, 1)
})

test('发生跳转时写 resolved_url', () => {
  const doc = renderDocument({ ...page, finalUrl: 'https://example.com/final' })
  assert.match(doc, /^resolved_url: "https:\/\/example\.com\/final"$/m)
})

test('previewOf 截断并标记', () => {
  assert.deepEqual(previewOf('abcdef', 4), { text: 'abcd', truncated: true })
  assert.deepEqual(previewOf('abc', 4), { text: 'abc', truncated: false })
  assert.deepEqual(previewOf('abc', 0), { text: 'abc', truncated: false })
})
