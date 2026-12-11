import test from 'node:test'
import assert from 'node:assert/strict'
import { jsonSafe } from '../src/json.js'

test('去掉 undefined、非有限数字与函数，保留嵌套结构', () => {
  const value = jsonSafe({
    a: 1,
    b: undefined,
    c: Number.NaN,
    d: Infinity,
    e: () => {},
    nested: { keep: 'x', drop: undefined },
    list: [1, undefined, { deep: undefined, ok: true }],
    nil: null,
    when: new Date('2026-01-01T00:00:00Z'),
  })
  assert.deepEqual(value, {
    a: 1,
    c: null,
    d: null,
    nested: { keep: 'x' },
    list: [1, { ok: true }],
    nil: null,
    when: {},
  })
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value)
})

test('标量与数组', () => {
  assert.equal(jsonSafe('文本'), '文本')
  assert.equal(jsonSafe(3), 3)
  assert.equal(jsonSafe(undefined), undefined)
  assert.deepEqual(jsonSafe([undefined, 2]), [2])
})
