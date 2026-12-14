// dsh-defuddle client half: watch the system clipboard through the host endpoint.
// When the window is focused and a session composer exists, a newly copied URL
// raises a small confirm card; confirming saves the page without the agent and
// drops the resulting Markdown into the composer as an attachment.
export const name = 'dsh-defuddle'

const POLL_MS = 4_000
const URL_RE = /https?:\/\/[^\s"'<>）)】]+/i

function activeComposer() {
  const nodes = [...document.querySelectorAll('[contenteditable="true"]')]
  return nodes.find(node => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
}

function toastOf() {
  let root = document.getElementById('defuddle-clip-toast')
  if (root) return root
  root = document.createElement('div')
  root.id = 'defuddle-clip-toast'
  root.style.cssText = [
    'position:fixed', 'right:20px', 'bottom:96px', 'z-index:2147483000',
    'width:340px', 'padding:14px 14px 12px', 'border-radius:14px',
    'background:var(--dsw-alias-bg-base,#fff)', 'color:var(--dsw-alias-label-primary,#172033)',
    'border:1px solid var(--dsw-alias-border-l2,#dfe3eb)',
    'box-shadow:0 12px 36px rgba(13,22,38,.22)', 'font:13px/1.5 system-ui,sans-serif',
  ].join(';')
  document.body.append(root)
  return root
}

function renderPrompt(url, onSave, onDismiss) {
  const root = toastOf()
  root.replaceChildren()
  const title = document.createElement('div')
  title.textContent = '检测到剪贴板里的链接'
  title.style.cssText = 'font-weight:650;margin-bottom:4px'
  const text = document.createElement('div')
  text.textContent = url
  text.style.cssText = 'color:var(--dsw-alias-label-secondary,#566174);word-break:break-all;max-height:52px;overflow:hidden'
  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px'
  const cancel = document.createElement('button')
  cancel.textContent = '忽略'
  cancel.style.cssText = 'padding:5px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#dfe3eb);background:transparent;color:inherit;cursor:pointer'
  cancel.onclick = () => { root.remove(); onDismiss() }
  const saveButton = document.createElement('button')
  saveButton.textContent = '抓取并添加附件'
  saveButton.style.cssText = 'padding:5px 10px;border-radius:8px;border:0;background:#4f5fe7;color:#fff;cursor:pointer;font-weight:600'
  saveButton.onclick = () => { saveButton.disabled = true; saveButton.textContent = '抓取中…'; void onSave(saveButton) }
  actions.append(cancel, saveButton)
  root.append(title, text, actions)
}

function messageOf(error) {
  return String(error?.message ?? error).slice(0, 120)
}

export function apply(ctx) {
  if (typeof window === 'undefined') return
  let lastClipboard = ''
  let lastPrompted = ''
  let timer
  let stopped = false

  const showError = (label, error) => {
    const root = toastOf()
    const line = document.createElement('div')
    line.textContent = `${label}：${messageOf(error)}`
    line.style.cssText = 'color:#c0392b;margin-top:8px'
    root.append(line)
  }

  const attachFile = async (path) => {
    const composer = activeComposer()
    if (composer === undefined) return false
    const response = await fetch(`/defuddle-api/file?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
    if (!response.ok) return false
    const blob = await response.blob()
    const fileName = String(path).split(/[\\/]/u).pop() || 'clip.md'
    const file = new File([blob], fileName, { type: 'text/markdown' })
    const data = new DataTransfer()
    data.items.add(file)
    composer.focus()
    composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    return true
  }

  const save = async (url, button) => {
    const response = await fetch('/defuddle-api/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const payload = await response.json()
    if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || `HTTP ${response.status}`)
    const attached = payload?.file?.path ? await attachFile(payload.file.path) : false
    button.textContent = attached ? '已添加附件' : '已保存到网页抓取'
    setTimeout(() => toastOf().remove(), 1_800)
  }

  const check = async () => {
    if (stopped || document.hidden || !document.hasFocus() || activeComposer() === undefined) return
    let text = ''
    try {
      const response = await fetch('/defuddle-api/clipboard', { cache: 'no-store' })
      if (!response.ok) return
      const payload = await response.json()
      text = typeof payload?.text === 'string' ? payload.text : ''
    } catch {
      return
    }
    if (!text.trim() || text === lastClipboard) return
    lastClipboard = text
    const url = URL_RE.exec(text)?.[0]
    if (url === undefined || url === lastPrompted) return
    lastPrompted = url
    renderPrompt(url, async (button) => {
      try {
        await save(url, button)
      } catch (error) {
        button.disabled = false
        button.textContent = '重试'
        showError('抓取失败', error)
      }
    }, () => {})
  }

  timer = window.setInterval(() => { void check() }, POLL_MS)
  const dispose = () => {
    stopped = true
    window.clearInterval(timer)
    document.getElementById('defuddle-clip-toast')?.remove()
  }
  if (typeof ctx?.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx?.on === 'function') ctx.on('dispose', dispose)
}
