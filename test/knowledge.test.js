import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeExec, fakeTools } from './helpers.js'
import { archiveToKnowledge, linkToKnowledge, parseLinkReceipt, toolsServiceOf } from '../src/knowledge.js'

const FILE = '/tmp/clip.md'

test('成功登记：走 knowledge 组合工具，解析 entryId / 知识库，并带上 agent 与 parent', async () => {
  const tools = fakeTools({ tools: { knowledge: {} } })
  const exec = fakeExec()
  const result = await linkToKnowledge({ tools, exec, filePath: FILE, title: '测试页面' })
  assert.equal(result.status, 'linked')
  assert.equal(result.entryId, 'entry-1')
  assert.equal(result.knowledgeBase, 'default')
  assert.equal(tools.calls.length, 1)
  const call = tools.calls[0]
  assert.equal(call.name, 'knowledge')
  assert.deepEqual(call.arguments, {
    action: 'call',
    tool: 'knowledge_doc_link',
    arguments: { path: FILE, title: '测试页面' },
  })
  assert.equal(call.agent, exec.agent)
  assert.equal(call.parent, exec.token)
  assert.ok(call.signal)
})

test('旧版独立工具：直接调 knowledge_doc_link', async () => {
  const tools = fakeTools({ tools: { knowledge_doc_link: {} } })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE, title: '旧版' })
  assert.equal(result.status, 'linked')
  assert.equal(tools.calls[0].name, 'knowledge_doc_link')
  assert.deepEqual(tools.calls[0].arguments, { path: FILE, title: '旧版' })
})

test('知识库没装：两种入口都试过后返回 unavailable，不抛错', async () => {
  const tools = fakeTools({ tools: {} })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /knowledge_doc_link/)
  assert.equal(tools.calls.length, 2)
})

test('后端不支持外链本地文件时返回 unsupported', async () => {
  const tools = fakeTools({
    tools: { knowledge: {} },
    reply: () => ({ isError: false, value: 'This knowledge provider does not support linked local files.', content: [] }),
  })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'unsupported')
})

test('工具报错时返回 failed 并保留原因', async () => {
  const tools = fakeTools({
    tools: { knowledge: {} },
    reply: () => ({ isError: true, error: { message: 'default 知识库不存在' }, content: [] }),
  })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /知识库不存在/)
})

test('执行器直接抛错也不影响主流程', async () => {
  const tools = fakeTools({ tools: { knowledge: {} }, throwOnExecute: new Error('nested denied') })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /nested denied/)
})

test('没有 agent 时不调知识库', async () => {
  const tools = fakeTools({ tools: { knowledge: {} } })
  const result = await linkToKnowledge({ tools, exec: fakeExec({ agent: false }), filePath: FILE })
  assert.equal(result.status, 'unavailable')
  assert.equal(tools.calls.length, 0)
})

test('get 看不到但 execute 能派发时仍然登记（作用域差异）', async () => {
  const calls = []
  const tools = {
    get: () => undefined,
    async execute(input) {
      calls.push(input)
      return input.name === 'knowledge'
        ? { isError: false, value: '已登记外链文档：作用域页面\nentryId：scoped-1\n知识库：default', content: [] }
        : { isError: true, error: { code: 'UNKNOWN_TOOL', message: 'unknown tool' }, content: [] }
    },
  }
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE, title: '作用域页面' })
  assert.equal(result.status, 'linked')
  assert.equal(result.entryId, 'scoped-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'knowledge')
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

test('新版极简知识库：检测到 kb_search/kb_read 时直接交给轮末自动归档，不调用旧登记工具', async () => {
  const tools = fakeTools({ tools: { kb_search: {}, kb_read: {} } })
  const result = await linkToKnowledge({ tools, exec: fakeExec(), filePath: FILE, title: '新版' })
  assert.equal(result.status, 'auto')
  assert.match(result.reason, /自动归档/)
  assert.equal(tools.calls.length, 0)
})

test('新版极简知识库：HTML 原文同样交给轮末自动归档', async () => {
  const tools = fakeTools({ tools: { kb_search: {}, kb_read: {} } })
  const result = await archiveToKnowledge({ tools, exec: fakeExec(), filePath: '/tmp/clip.html', title: '原文' })
  assert.equal(result.status, 'auto')
  assert.match(result.reason, /自动归档/)
  assert.equal(tools.calls.length, 0)
})
