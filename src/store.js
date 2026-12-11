// 落盘：决定文件放哪、怎么命名、同名同 URL 时更新而不是堆副本。
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { slugify } from './filename.js'

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/

/** 从已有 Markdown 的 frontmatter 里读 url，用来判断「同一个页面」。 */
export function frontmatterUrl(text) {
  const match = FRONTMATTER.exec(String(text ?? ''))
  if (!match) return ''
  const line = /^url:\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(match[1])
  if (!line) return ''
  try {
    return String(JSON.parse(line[1]))
  } catch {
    return ''
  }
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function normalizeFileName(value) {
  const name = String(value ?? '').trim()
  return name.replace(/\.md$/i, '').trim() || 'clip'
}

/**
 * 解析保存目标。
 * - path 以 .md 结尾 → 当完整文件路径
 * - path 其它情况 → 当目录
 * - 只给 name → 目录用 outputDir，名字用 name
 * - 都没给 → outputDir + 标题
 */
export function resolveClipTarget({ baseDir, outputDir = 'documents/web-clips', path, name, title, url }) {
  const cwd = baseDir || process.cwd()
  const defaultDir = isAbsolute(outputDir) ? outputDir : resolve(cwd, outputDir)
  if (path && String(path).trim()) {
    const raw = String(path).trim()
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw)
    if (/\.md$/i.test(abs)) {
      return { filePath: abs, dir: dirname(abs), stem: basename(abs, '.md'), explicitFile: true }
    }
    const stem = slugify(normalizeFileName(name || title), url)
    return { filePath: join(abs, `${stem}.md`), dir: abs, stem, explicitFile: false }
  }
  const stem = slugify(normalizeFileName(name || title), url)
  return { filePath: join(defaultDir, `${stem}.md`), dir: defaultDir, stem, explicitFile: false }
}

/** 在同目录下找一个不冲突的名字：标题.md、标题-2.md、标题-3.md…… */
async function freeCandidate(target, stem) {
  for (let index = 2; index <= 99; index += 1) {
    const candidate = join(target.dir, `${stem}-${index}.md`)
    if (!(await exists(candidate))) return candidate
  }
  return join(target.dir, `${stem}-${Date.now()}.md`)
}

/**
 * 写 Markdown。返回值说明这次是新建、更新（同 URL）还是另存了副本。
 * @returns {Promise<{path: string, bytes: number, action: 'created'|'updated'|'copied'}>}
 */
export async function writeClip({ target, content, url, overwrite = false }) {
  if (typeof content !== 'string' || !content.trim()) throw new Error('Markdown 内容是空的，拒绝写入')
  await mkdir(target.dir, { recursive: true })

  let filePath = target.filePath
  let action = 'created'

  if (await exists(filePath)) {
    let existingUrl = ''
    try {
      existingUrl = frontmatterUrl(await readFile(filePath, { encoding: 'utf8' }))
    } catch {
      existingUrl = ''
    }
    if (existingUrl && url && existingUrl === url) {
      action = 'updated'
    } else if (overwrite || target.explicitFile) {
      action = 'updated'
    } else {
      filePath = await freeCandidate(target, target.stem)
      action = 'copied'
    }
  }

  if (action === 'created') {
    try {
      await writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      // 并发下别人刚写了一个：让位并重试一次
      filePath = await freeCandidate(target, target.stem)
      await writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' })
      action = 'copied'
    }
  } else {
    await writeFile(filePath, content, { encoding: 'utf8' })
  }

  return { path: filePath, bytes: Buffer.byteLength(content, 'utf8'), action }
}

/** 给工具回执用的相对显示路径。 */
export function displayPath(filePath, baseDir) {
  if (!baseDir) return filePath
  const root = resolve(baseDir).replace(/[\\/]+$/, '')
  const full = resolve(filePath)
  if (full === root) return '.'
  return full.startsWith(root + sep) ? full.slice(root.length + 1) : full
}
