import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import iconv from 'iconv-lite'
import { decodePage, detectCharset, fetchPage, isPrivateHost, PageFetchError } from '../src/net.js'

const GBK_HTML = '<!doctype html><html><head><meta charset="gbk"><title>中文页面</title></head><body><p>你好，世界。</p></body></html>'

async function withServer(handler, fn) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

const handler = (req, res) => {
  if (req.url === '/gbk') {
    res.writeHead(200, { 'content-type': 'text/html; charset=gbk' })
    res.end(iconv.encode(GBK_HTML, 'gbk'))
    return
  }
  if (req.url === '/big') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><body>' + 'x'.repeat(200_000) + '</body></html>')
    return
  }
  if (req.url === '/pdf') {
    res.writeHead(200, { 'content-type': 'application/pdf' })
    res.end('%PDF-1.7')
    return
  }
  if (req.url === '/redirect') {
    res.writeHead(302, { location: '/gbk' })
    res.end()
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html><body><p>ok</p></body></html>')
}

test('默认拒绝内网地址', async () => {
  await withServer(handler, async base => {
    await assert.rejects(
      () => fetchPage(`${base}/ok`),
      error => error instanceof PageFetchError && error.code === 'PRIVATE_HOST',
    )
  })
})

test('allowPrivateHosts 打开后按 GBK 解码中文', async () => {
  await withServer(handler, async base => {
    const page = await fetchPage(`${base}/gbk`, { allowPrivateHosts: true })
    assert.equal(page.charset, 'gbk')
    assert.match(page.html, /你好，世界。/)
    assert.equal(page.status, 200)
    assert.ok(page.bytes > 0)
  })
})

test('非 HTML 内容直接拒绝并说明原因', async () => {
  await withServer(handler, async base => {
    await assert.rejects(
      () => fetchPage(`${base}/pdf`, { allowPrivateHosts: true }),
      error => error instanceof PageFetchError && error.code === 'NOT_HTML' && /PDF|application\/pdf/.test(error.message),
    )
  })
})

test('超过大小上限时停止读取', async () => {
  await withServer(handler, async base => {
    await assert.rejects(
      () => fetchPage(`${base}/big`, { allowPrivateHosts: true, maxBytes: 64 * 1024 }),
      error => error instanceof PageFetchError && error.code === 'TOO_LARGE',
    )
  })
})

test('跟随跳转并记录最终地址', async () => {
  await withServer(handler, async base => {
    const page = await fetchPage(`${base}/redirect`, { allowPrivateHosts: true })
    assert.match(page.finalUrl, /\/gbk$/)
    assert.match(page.html, /你好，世界。/)
  })
})

test('HTTPS 之外的协议在入口就拦掉', async () => {
  await assert.rejects(() => fetchPage('ftp://example.com/a'), /只支持 http\/https/)
  await assert.rejects(() => fetchPage('not-a-url'), /不是合法的链接/)
  await assert.rejects(() => fetchPage('https://user:pass@example.com/a'), /账号密码/)
})

test('isPrivateHost 覆盖常见内网写法', () => {
  for (const host of ['localhost', 'foo.localhost', 'a.local', 'x.internal', '127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '[::1]', 'fd00::1']) {
    assert.equal(isPrivateHost(host), true, host)
  }
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateHost(host), false, host)
  }
})

test('detectCharset 从 meta 兜底，decodePage 不认识的编码退回 UTF-8', () => {
  const bytes = Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=GB18030"><p>中文</p>')
  assert.equal(detectCharset('text/html', bytes), 'gb18030')
  const decoded = decodePage(Buffer.from('你好', 'utf8'), 'no-such-charset')
  assert.equal(decoded.charset, 'utf-8')
  assert.equal(decoded.html, '你好')
})
