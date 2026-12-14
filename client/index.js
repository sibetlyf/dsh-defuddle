// dsh-defuddle client half: clipboard URL watcher + a settings switch.
// The host reads the Windows clipboard; this half polls the local endpoint only
// while the page is focused with a visible composer.
import React from 'react'

export const name = 'dsh-defuddle'
export const inject = ['slots']

const POLL_MS = 4_000
const URL_RE = /https?:\/\/[^\s"'<>）)】]+/i
const DISMISSED_KEY = 'defuddle:dismissedUrls'

function dismissedUrls() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) || '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function dismissUrl(url) {
  try {
    const urls = dismissedUrls()
    urls.add(url)
    const list = [...urls].slice(-300)
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(list))
  } catch {
    // localStorage unavailable: the in-page lastPrompted guard still applies.
  }
}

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
  saveButton.onclick = () => { root.remove(); void onSave() }
  actions.append(cancel, saveButton)
  root.append(title, text, actions)
}

function showError(label, error) {
  const root = toastOf()
  const line = document.createElement('div')
  line.textContent = `${label}：${String(error?.message ?? error).slice(0, 120)}`
  line.style.cssText = 'color:#c0392b;margin-top:8px'
  root.append(line)
}

const knownFiles = new Map()

function closePreview() {
  document.getElementById('defuddle-preview')?.remove()
  document.removeEventListener('keydown', onPreviewKey)
}

function onPreviewKey(event) {
  if (event.key === 'Escape') closePreview()
}

function showPreview(name) {
  closePreview()
  const text = knownFiles.get(name)
  if (text === undefined) return
  const overlay = document.createElement('div')
  overlay.id = 'defuddle-preview'
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483001;background:rgba(12,18,30,.45);display:flex;align-items:center;justify-content:center;padding:32px'
  overlay.onclick = event => { if (event.target === overlay) closePreview() }
  const panel = document.createElement('div')
  panel.style.cssText = 'width:min(860px,92vw);max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#172033);border-radius:14px;box-shadow:0 18px 60px rgba(0,0,0,.3);overflow:hidden'
  const header = document.createElement('div')
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#dfe3eb)'
  const title = document.createElement('div')
  title.textContent = name
  title.style.cssText = 'font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
  const close = document.createElement('button')
  close.textContent = '关闭'
  close.style.cssText = 'padding:4px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#dfe3eb);background:transparent;color:inherit;cursor:pointer;flex:none'
  close.onclick = closePreview
  header.append(title, close)
  const body = document.createElement('pre')
  body.textContent = text
  body.style.cssText = 'margin:0;padding:16px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:13px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;flex:1'
  panel.append(header, body)
  overlay.append(panel)
  document.body.append(overlay)
  document.addEventListener('keydown', onPreviewKey)
}

async function attachFile(path) {
  const composer = activeComposer()
  if (composer === undefined) return false
  const response = await fetch(`/defuddle-api/file?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
  if (!response.ok) return false
  const blob = await response.blob()
  const fileName = String(path).split(/[\\/]/u).pop() || 'clip.md'
  knownFiles.set(fileName, await blob.text())
  const file = new File([blob], fileName, { type: 'text/markdown' })
  const data = new DataTransfer()
  data.items.add(file)
  composer.focus()
  composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  return true
}

function renderSaved(filePath, attached) {
  const root = toastOf()
  root.replaceChildren()
  const line = document.createElement('div')
  line.textContent = attached ? '抓取完成，已添加为附件' : '抓取完成，已保存到网页抓取'
  line.style.cssText = 'font-weight:600'
  root.append(line)
  if (attached) {
    const view = document.createElement('button')
    view.textContent = '查看'
    view.style.cssText = 'margin-top:8px;padding:5px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#dfe3eb);background:transparent;color:inherit;cursor:pointer'
    view.onclick = () => showPreview(String(filePath).split(/[\\/]/u).pop() || 'clip.md')
    root.append(view)
  }
  setTimeout(() => root.remove(), 6_000)
}

async function saveUrl(url) {
  const response = await fetch('/defuddle-api/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  })
  const payload = await response.json()
  if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || `HTTP ${response.status}`)
  const attached = payload?.file?.path ? await attachFile(payload.file.path) : false
  renderSaved(payload?.file?.path, attached)
}

function SettingsSection() {
  const [enabled, setEnabled] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    let live = true
    fetch('/defuddle-api/settings', { cache: 'no-store' })
      .then(response => response.json())
      .then(payload => { if (live) setEnabled(payload?.settings?.clipboardWatch !== false) })
      .catch(() => {})
    return () => { live = false }
  }, [])
  const toggle = async () => {
    if (busy) return
    const next = !enabled
    setBusy(true)
    setEnabled(next)
    try {
      await fetch('/defuddle-api/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clipboardWatch: next }),
      })
    } catch {
      setEnabled(!next)
    } finally {
      setBusy(false)
    }
  }
  return React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '4px 0' } },
    React.createElement('div', null,
      React.createElement('div', { style: { fontWeight: 600 } }, '剪贴板链接检测'),
      React.createElement('div', { style: { opacity: 0.65, fontSize: 12, marginTop: 2 } }, '复制网页链接后，在会话里弹出抓取确认；关闭后不再检测。'),
    ),
    React.createElement('button', {
      type: 'button',
      onClick: toggle,
      disabled: busy,
      style: {
        minWidth: 72, padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l2,#dfe3eb)',
        background: enabled ? '#4f5fe7' : 'transparent',
        color: enabled ? '#fff' : 'inherit', fontWeight: 600,
      },
    }, enabled ? '已开启' : '已关闭'),
  )
}

export function apply(ctx) {
  if (typeof window === 'undefined') return
  let lastClipboard = ''
  let lastPrompted = ''
  let enabled = true
  let timer

  const check = async () => {
    if (!enabled || document.hidden || !document.hasFocus() || activeComposer() === undefined) return
    let payload
    try {
      const response = await fetch('/defuddle-api/clipboard', { cache: 'no-store' })
      if (!response.ok) return
      payload = await response.json()
    } catch {
      return
    }
    if (payload?.enabled === false) { enabled = false; return }
    const text = typeof payload?.text === 'string' ? payload.text : ''
    if (!text.trim() || text === lastClipboard) return
    lastClipboard = text
    const url = URL_RE.exec(text)?.[0]
    if (url === undefined || url === lastPrompted || dismissedUrls().has(url)) return
    lastPrompted = url
    renderPrompt(url, async () => {
      try {
        await saveUrl(url)
      } catch (error) {
        showError('抓取失败', error)
        setTimeout(() => document.getElementById('defuddle-clip-toast')?.remove(), 6_000)
      }
    }, () => { dismissUrl(url) })
  }

  timer = window.setInterval(() => { void check() }, POLL_MS)

  const onDocumentClick = (event) => {
    const target = event.target
    if (!(target instanceof Element) || target.closest('button') !== null) return
    const text = (target.textContent ?? '').trim()
    if (text.length === 0 || text.length > 300) return
    for (const [name] of knownFiles) {
      if (text.includes(name)) {
        event.preventDefault()
        event.stopPropagation()
        showPreview(name)
        return
      }
    }
  }
  document.addEventListener('click', onDocumentClick, true)

  if (typeof ctx?.slots?.inject === 'function') {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'defuddle-clipboard',
      order: 60,
      label: () => '网页剪贴板',
    }, SettingsSection))
  }

  const dispose = () => {
    window.clearInterval(timer)
    document.removeEventListener('click', onDocumentClick, true)
    document.getElementById('defuddle-clip-toast')?.remove()
    closePreview()
  }
  if (typeof ctx?.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx?.on === 'function') ctx.on('dispose', dispose)
}
