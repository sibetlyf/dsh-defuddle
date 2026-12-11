import test from 'node:test'
import assert from 'node:assert/strict'
import { hostnameOf, shortHash, slugify, truncate } from '../src/filename.js'

test('slugify 保留中文与空格', () => {
  assert.equal(slugify('把网页变成 Markdown 的三种取舍', 'https://example.com/a'), '把网页变成 Markdown 的三种取舍')
})

test('slugify 清掉 Windows 非法字符', () => {
  const name = slugify('a<b>c:d"e/f\\g|h?i*j', 'https://example.com')
  assert.ok(!/[<>:"/\\|?*]/.test(name), name)
  assert.ok(name.startsWith('a b c'), name)
})

test('slugify 处理保留名与空白标题', () => {
  assert.equal(slugify('CON'), 'CON-page')
  const empty = slugify('', 'https://www.example.com/path')
  assert.equal(empty, `example.com-${shortHash('https://www.example.com/path')}`)
  const untitled = slugify('   ', 'https://example.com/x')
  assert.equal(untitled, `example.com-${shortHash('https://example.com/x')}`)
  assert.match(slugify('', '不是一个链接'), /^untitled-[0-9a-f]{8}$/)
})

test('slugify 截断到默认长度且不切断 emoji', () => {
  const name = slugify('标题'.repeat(100), 'https://example.com')
  assert.ok([...name].length <= 80, String([...name].length))
  const emoji = slugify('😀'.repeat(120), 'https://example.com')
  assert.ok(emoji.length > 0)
  assert.ok(!emoji.includes('\uFFFD'))
})

test('truncate 按码点而不是 UTF-16 单元', () => {
  assert.equal(truncate('😀😀😀', 2), '😀😀')
})

test('hostnameOf 去掉 www，非法 URL 返回空串', () => {
  assert.equal(hostnameOf('https://www.example.com/a'), 'example.com')
  assert.equal(hostnameOf('not a url'), '')
})
