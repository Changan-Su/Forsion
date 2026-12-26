import { WebContentsView, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { firstBootAppearance } from './startupAppearance'
import type { UnitLook } from '../shared/unitSwitch'

/** Leave the window's own webContents unloaded until seeding and IPC registration finish. */
export function openFirstBootSplash(win: BrowserWindow, present: (win: BrowserWindow) => boolean, look?: UnitLook | null) {
  const view = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const web = view.webContents
  const blockNavigation = (event: Electron.Event) => event.preventDefault()
  win.webContents.on('will-navigate', blockNavigation)
  let shown = false
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const resize = () => {
    const [width, height] = win.getContentSize()
    view.setBounds({ x: 0, y: 0, width, height })
  }
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    win.off('resize', resize)
    win.off('closed', close)
    web.off('will-navigate', blockNavigation)
    web.off('render-process-gone', close)
    if (!win.isDestroyed()) {
      win.webContents.off('dom-ready', reveal)
      win.contentView.removeChildView(view)
    }
    if (!web.isDestroyed()) web.close()
  }

  async function reveal() {
    try {
      // dom-ready precedes React mounting. Wait for paint unless the handoff watchdog closes the view.
      const painted = await win.webContents.executeJavaScript(`new Promise(resolve => {
        const root = document.getElementById('root')
        const deadline = performance.now() + 10000
        const check = () => {
          if (root?.firstChild) requestAnimationFrame(() => resolve(true))
          else if (performance.now() >= deadline) resolve(false)
          else requestAnimationFrame(check)
        }
        requestAnimationFrame(check)
      })`)
      if (painted && !closed) await web.executeJavaScript('window.finishSplash()')
    } catch { /* The main page can reload during handoff. */ }
    finally { close() }
  }

  async function paint() {
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    web.on('will-navigate', blockNavigation)
    web.once('render-process-gone', close)
    view.setBackgroundColor('#00000000')
    win.contentView.addChildView(view)
    resize()
    win.on('resize', resize)
    win.once('closed', close)
    await web.loadFile(join(__dirname, '../renderer/firstBoot.html'))
    if (closed) return
    await web.executeJavaScript(`window.paintSplash(${JSON.stringify(firstBootAppearance())}, ${JSON.stringify(look ?? null)})`)
    if (closed || win.isDestroyed() || !present(win)) return close()
    shown = true
    await web.executeJavaScript('window.splashShown?.(Date.now())')
  }
  void paint().catch(close)

  // The app can be ready before the splash paints. In that case keep the normal first frame.
  return {
    win,
    shown: () => shown && !closed && !win.isDestroyed(),
    dispose() {
      if (!win.isDestroyed()) win.webContents.off('will-navigate', blockNavigation)
      close()
    },
    handoff(hidden: boolean) {
      if (!win.isDestroyed()) win.webContents.off('will-navigate', blockNavigation)
      if (hidden || closed || !shown) { close(); return false }
      timer = setTimeout(close, 10_000)
      win.webContents.once('dom-ready', reveal)
      return true
    },
  }
}
