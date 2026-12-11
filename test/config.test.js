import test from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, DEFAULT_CONFIG, normalizeConfig, resolveBaseDir } from '../src/runtime.js'
import { fakeExec } from './helpers.js'

test('normalizeConfig 未知字段忽略，越界值收敛', () => {
  const config = normalizeConfig({
    outputDir: '  clips  ',
    requestTimeoutMs: 999_999,
    maxHtmlBytes: 1,
    allowPrivateHosts: 'yes',
    allowLocalFiles: false,
    knowledgeLink: false,
    unknownField: true,
  })
  assert.equal(config.outputDir, 'clips')
  assert.equal(config.requestTimeoutMs, 120_000)
  assert.equal(config.maxHtmlBytes, 64 * 1024)
  assert.equal(config.allowPrivateHosts, false)
  assert.equal(config.allowLocalFiles, false)
  assert.equal(config.knowledgeLink, false)
  assert.equal(Object.hasOwn(config, 'unknownField'), false)
})

test('空配置等于默认配置', () => {
  assert.deepEqual(normalizeConfig(), normalizeConfig(DEFAULT_CONFIG))
})

test('resolveBaseDir 优先用 fs 服务的 cwd', () => {
  const ctx = { get: name => (name === 'fs' ? { config: { cwd: 'C:\\work' } } : undefined) }
  assert.equal(resolveBaseDir(ctx), 'C:\\work')
  assert.equal(resolveBaseDir({}), process.cwd())
})

test('resolveBaseDir 在未 inject fs 的宿主里不抛错', () => {
  const ctx = {
    get() {
      throw new Error('cannot get property "fs" without inject')
    },
    get fs() {
      throw new Error('cannot get property "fs" without inject')
    },
  }
  assert.equal(resolveBaseDir(ctx), process.cwd())
})

test('baseDirFor 优先用会话 cwd，回退到插件 base', () => {
  const ctx = { get: name => (name === 'fs' ? { config: { cwd: 'C:\\base' } } : undefined) }
  const runtime = createRuntime(ctx, {})
  assert.equal(runtime.baseDirFor(fakeExec({ cwd: 'C:\\session' })), 'C:\\session')
  assert.equal(runtime.baseDirFor(fakeExec()), 'C:\\base')
  assert.equal(runtime.baseDirFor(undefined), 'C:\\base')
})

test('拒绝 ftp 等非 http 协议，并把错误说清楚', async () => {
  const runtime = createRuntime({ get: () => undefined }, {})
  await assert.rejects(() => runtime.extract('ftp://example.com/a'), /只支持 http\/https/)
})
