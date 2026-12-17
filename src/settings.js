// 插件自己的轻量设置（不依赖宿主配置，改了即时生效）。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const FILE = join(HOME, 'defuddle', 'settings.json')

export const DEFAULTS = { clipboardWatch: false }

export async function readSettings() {
  try {
    const parsed = JSON.parse(await readFile(FILE, 'utf8'))
    return { ...DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
  } catch {
    return { ...DEFAULTS }
  }
}

export async function writeSettings(patch) {
  const current = await readSettings()
  const next = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) }
  await mkdir(dirname(FILE), { recursive: true })
  await writeFile(FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}
