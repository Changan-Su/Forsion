import type { BrowserWindow } from 'electron'
import { normalizeFloatingPanelOpenOptions, type FloatingPanelOpenOptions } from '../shared/floatingPanel'

// One speculative renderer, never a cache of panels the user has closed.
export function floatingWarmup(create: (target: FloatingPanelOpenOptions) => BrowserWindow) {
  let slot: { target: FloatingPanelOpenOptions; win: BrowserWindow; opened: Promise<void>; release: () => void } | undefined

  function prepare(id: unknown): void {
    if (id !== 'settings' && id !== 'market' && id !== 'achievements' && id !== 'feedback') return
    if (slot?.target.id === id) return
    slot?.win.destroy()
    const target = normalizeFloatingPanelOpenOptions({ id, builtin: id, title: id })!
    const win = create(target)
    let resolve!: () => void
    const opened = new Promise<void>((done) => { resolve = done })
    const timer = setTimeout(() => win.destroy(), 5000)
    const release = (): void => {
      clearTimeout(timer)
      if (slot?.win === win) slot = undefined
      resolve()
    }
    slot = { target, win, opened, release }
    win.once('closed', release)
    const discard = (): void => { if (slot?.win === win) win.destroy() }
    win.webContents.once('render-process-gone', discard)
    win.webContents.once('did-fail-load', (_event, _code, _description, _url, mainFrame) => { if (mainFrame) discard() })
  }

  function take(target: FloatingPanelOpenOptions): BrowserWindow | undefined {
    if (!slot || slot.target.id !== target.id) return
    const { win, target: planned, release } = slot
    release()
    if (win.isDestroyed()) return
    if (win.webContents.isCrashed() || target.sessionId || planned.builtin !== target.builtin
      || planned.width !== target.width || planned.height !== target.height
      || planned.minWidth !== target.minWidth || planned.minHeight !== target.minHeight) {
      win.destroy()
      return
    }
    return win
  }

  return { prepare, take, wait: (sender: Electron.WebContents) => slot?.win.webContents === sender ? slot.opened : undefined }
}
