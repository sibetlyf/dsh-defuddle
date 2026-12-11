import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeExec, fakeTools } from './helpers.js'
import { linkToKnowledge, parseLinkReceipt, toolsServiceOf } from '../src/knowledge.js'

const FILE = '/tmp/clip.md'

test('成功登记：解析 entryId / 知识库，并带上 agent 与 parent', async () => {
  const tools = fakeTools({ tools: { knowledge_doc_link: {} } })
  const exec = fakeExec()
  const result = await linkToKnowledge({ tools, exec, filePath: FILE, title: '测试页面' })
  assert.equal(result.status, 'linked')
  assert.equal(result.entryId, 'entry-1')
  assert.equal(result.knowledgeBase, 'default')
  assert.equal(tools.calls.length, 1)
  const call = tools.calls[0]
  assert.equal(call.name, 'knowledge_doc_link')
  assert.deepEqual(call.arguments, { path: FILE, title: '测试页面' })
  assert.equal(call.agent, exec.agent)
  assert.equal(call.parent, exec.token)
  assert.ok(call.signal)
})

test('知识库没装：明确返回 unavailable，不抛错', async () => {
  const tools = fakeTools({ tools: {} })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /knowledge_doc_link/)
})

test('后端不支持外链本地文件时返回 unsupported', async () => {
  const tools = fakeTools({
    tools: { knowledge_doc_link: {} },
    reply: () => ({ isError: false, value: 'This knowledge provider does not support linked local files.', content: [] }),
  })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'unsupported')
})

test('工具报错时返回 failed 并保留原因', async () => {
  const tools = fakeTools({
    tools: { knowledge_doc_link: {} },
    reply: () => ({ isError: true, error: { message: 'default 知识库不存在' }, content: [] }),
  })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /知识库不存在/)
})

test('执行器直接抛错也不影响主流程', async () => {
  const tools = fakeTools({ tools: { knowledge_doc_link: {} }, throwOnExecute: new Error('nested denied') })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /nested denied/)
})

test('没有 agent 时不调知识库', async () => {
  const tools = fakeTools({ tools: { knowledge_doc_link: {} } })
  const result = await linkToKnowledge({ tools, exec: fakeExec({ agent: false }), filePath: FILE })
  assert.equal(result.status, 'unavailable')
  assert.equal(tools.calls.length, 0)
})

test('toolsServiceOf 兼容 ctx.get 与 ctx.tools', () => {
  const service = { execute() {} }
  assert.equal(toolsServiceOf({ get: name => (name === 'tools' ? service : undefined) }), service)
  assert.equal(toolsServiceOf({ tools: service }), service)
  assert.equal(toolsServiceOf({}), null)
})

test('parseLinkReceipt 解析刷新与新建两种回执', () => {
  const created = parseLinkReceipt('已登记外链文档：标题\nentryId：e1\n知识库：default')
  assert.equal(created.entryId, 'e1')
  assert.equal(created.knowledgeBase, 'default')
  assert.equal(created.refreshed, false)
  const refreshed = parseLinkReceipt('已刷新外链文档：旧标题\nentryId：e2\n知识库：kb')
  assert.equal(refreshed.refreshed, true)
  assert.equal(refreshed.title, '旧标题')
})
