import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ARTICLE } from './helpers.js'
import { compactStructuredData, countWords, extractPage } from '../src/extract.js'

const BASE = 'https://example.com/articles/web-to-markdown'

async function fixturePage() {
  return extractPage(await readFile(ARTICLE, 'utf8'), BASE)
}

test('抽取标题、作者、站点、时间、语言和摘要', async () => {
  const page = await fixturePage()
  assert.equal(page.title, '把网页变成 Markdown 的三种取舍')
  assert.equal(page.author, '李亚峰')
  assert.equal(page.site, '示例站点')
  assert.equal(page.published, '2026-03-04T09:30:00+08:00')
  assert.equal(page.language, 'zh-CN')
  assert.match(page.description, /正文抽取不是把 HTML 拍平/)
  assert.ok(page.wordCount > 100)
  assert.equal(page.extractor, 'generic')
})

test('正文保留结构，去掉导航/广告/页脚/侧栏/脚本', async () => {
  const page = await fixturePage()
  assert.match(page.markdown, /正文抽取不是把 HTML 拍平/)
  assert.match(page.markdown, /## 一、先判断哪块是正文/)
  assert.match(page.markdown, /```js\nconst page = await defuddle/)
  assert.match(page.markdown, /^> 抽取的目标不是完整，而是让人愿意读完。/m)
  assert.match(page.markdown, /\| 方案 \| 优点 \| 代价 \|/)
  assert.match(page.markdown, /\[抽取流程示意图\]/)

  assert.doesNotMatch(page.markdown, /双十一/)
  assert.doesNotMatch(page.markdown, /备案号/)
  assert.doesNotMatch(page.markdown, /相关文章/)
  assert.doesNotMatch(page.markdown, /另一篇不该出现的文章/)
  assert.doesNotMatch(page.markdown, /__TRACKING__/)
  assert.doesNotMatch(page.markdown, /首页.*归档.*关于/)
})

test('相对图片地址按页面 URL 解析', async () => {
  const page = await fixturePage()
  assert.equal(page.image, 'https://example.com/images/cover.png')
  assert.match(page.markdown, /https:\/\/example\.com\/images\/diagram\.png/)
})

test('JSON-LD 精简成可读条目', async () => {
  const page = await fixturePage()
  assert.equal(page.schema.count, 1)
  assert.deepEqual(page.schema.items[0], {
    type: 'Article',
    headline: '把网页变成 Markdown 的三种取舍',
    datePublished: '2026-03-04T09:30:00+08:00',
    articleSection: '工程实践',
    author: '李亚峰',
    publisher: '示例站点',
  })
})

test('没有正文时给出可操作的错误', async () => {
  await assert.rejects(
    () => extractPage('<html><head><title>空</title></head><body><nav>只有导航</nav></body></html>', BASE),
    /没有抽到正文/,
  )
})

test('compactStructuredData 处理数组和空值', () => {
  assert.equal(compactStructuredData(null), undefined)
  assert.equal(compactStructuredData([]), undefined)
  const data = compactStructuredData([
    { '@type': 'NewsArticle', headline: '一', author: [{ name: '甲' }], keywords: ['a', 'b'] },
    { '@type': 'WebPage', name: '二', url: '/two' },
  ], 'https://example.com/x')
  assert.equal(data.count, 2)
  assert.equal(data.items[0].author, '甲')
  assert.deepEqual(data.items[0].keywords, ['a', 'b'])
  assert.equal(data.items[1].url, 'https://example.com/two')
})

test('countWords 中英文混排', () => {
  assert.equal(countWords('你好 world'), 3)
  assert.equal(countWords(''), 0)
})
