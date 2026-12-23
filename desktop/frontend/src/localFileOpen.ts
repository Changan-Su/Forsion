import { addCommand, removeCommand, useWorkspace } from '@lcl/engine'
import { registerMessages, translate } from './i18n'

registerMessages({
  'file.openLocal': { zh: '打开本地文件', en: 'Open local file' },
})

// Only the background itself accepts a file. In particular, a note, a chat
// composer or a widget inside the same main panel keeps its own drop handler.
function openSurface(el: Element): Element | null {
  const bar = el.closest('.dv-tabs-and-actions-container')
  if (bar) return bar.querySelector('.dv-new-tab') ? bar : null
  const view = el.closest('.wb-view')
  if (!view?.classList.contains('wb-view--main')) return null
  // Composer2 owns the entire conversation, including blank space between messages.
  if (el.closest('.t2-chat-view, .agent-desk, .agent-desk-card, .human-desk-card, [data-plugin-view-host]')) return null
  if (el.closest('button, a, input, textarea, [contenteditable]')) return null
  if (el.closest('.wb-home, .newtab, .amx-welcome')) return view
  return el.matches('.wb-view, .hp-root, .hp-stack, .wsfile-body, .wsmd-edit, .wsmd-scope') ? view : null
}

export function installLocalFileOpen(pathForFile: (file: File) => string, open: (paths: string[]) => void): () => void {
  // Resolve the paths synchronously. Chromium clears the drag data store as
  // soon as the drop listener returns. Never treat a file name or URL as a path.
  const accept = (files: File[]): void => {
    const paths = new Set<string>()
    for (const file of files) {
      try {
        const path = pathForFile(file)
        if (path) paths.add(path)
      } catch { /* A virtual file has no local target. */ }
    }
    if (paths.size) open([...paths])
  }

  const picker = document.createElement('input')
  picker.type = 'file'
  picker.multiple = true
  picker.hidden = true
  picker.onchange = () => {
    const files = Array.from(picker.files ?? [])
    picker.value = ''
    accept(files)
  }
  document.body.appendChild(picker)
  addCommand({
    id: 'open-local-file', title: () => translate('file.openLocal'), hotkey: 'mod+o', shortcutOnly: true,
    run: () => picker.click(),
  })

  const root = document.documentElement
  const hasFiles = (e: DragEvent): boolean =>
    !root.hasAttribute('data-dv-dragging') && !!e.dataTransfer?.types.includes('Files')
  const enter = (e: DragEvent): void => {
    if (hasFiles(e)) root.setAttribute('data-local-file-drag', '')
  }
  const clear = (): void => root.removeAttribute('data-local-file-drag')
  const leave = (e: DragEvent): void => { if (!e.relatedTarget) clear() }
  // Dockview consumes native file drops even with its drag controller disabled.
  // Claim just these surfaces before Dockview, leaving all other events alone.
  const handle = (e: DragEvent): void => {
    if (e.type === 'drop') clear()
    if (e.defaultPrevented || !hasFiles(e) || !e.dataTransfer || !(e.target instanceof Element)) return
    const surface = openSurface(e.target)
    if (!surface) return
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'dragover') {
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    const items = Array.from(e.dataTransfer.items).filter(item => item.kind === 'file')
    const files = Array.from(e.dataTransfer.files).filter((_, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory)
    if (!files.length) return
    const api = useWorkspace.getState().api
    // Dockview renders view bodies in overlays outside their group's element.
    const leafId = surface.getAttribute('data-leaf-id')
    const group = leafId ? api?.getPanel(leafId)?.group : api?.groups.find(g => g.element.contains(surface))
    group?.api.setActive()
    accept(files)
  }
  window.addEventListener('dragenter', enter, true)
  window.addEventListener('dragleave', leave, true)
  window.addEventListener('dragover', handle, true)
  window.addEventListener('drop', handle, true)
  window.addEventListener('dragend', clear, true)
  window.addEventListener('blur', clear)
  return () => {
    clear()
    removeCommand('open-local-file')
    picker.remove()
    window.removeEventListener('dragenter', enter, true)
    window.removeEventListener('dragleave', leave, true)
    window.removeEventListener('dragover', handle, true)
    window.removeEventListener('drop', handle, true)
    window.removeEventListener('dragend', clear, true)
    window.removeEventListener('blur', clear)
  }
}
