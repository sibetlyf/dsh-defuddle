// 工具输出必须是无损 JSON：undefined、NaN、Infinity、函数都会被宿主判为非法。
// 这里统一清洗一次，避免某个可选字段（比如没有 JSON-LD 时的 schema）把整次调用打挂。
export function jsonSafe(value) {
  if (value === null) return null
  const type = typeof value
  if (type === 'string' || type === 'boolean') return value
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type === 'bigint') return value.toString()
  if (Array.isArray(value)) {
    return value.map(item => jsonSafe(item)).filter(item => item !== undefined)
  }
  if (type === 'object') {
    const output = {}
    for (const [key, item] of Object.entries(value)) {
      const safe = jsonSafe(item)
      if (safe !== undefined) output[key] = safe
    }
    return output
  }
  return undefined
}
