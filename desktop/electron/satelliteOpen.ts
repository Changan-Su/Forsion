import { randomUUID } from 'node:crypto'
import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents, WindowOpenHandlerResponse } from 'electron'

// Only a request from the main window may use its renderer. Every request still
// gets a top-level native window with its own document and isolated bridge.
const prefix = 'app-satellite-'
interface Request {
  sender: WebContents
  url: string
  options: BrowserWindowConstructorOptions
  claimed: boolean
  finish(win?: BrowserWindow): void
}

export function satelliteOpens() {
  const pending = new Map<string, Request>()
  const initial = new WeakMap<WebContents, string>()
  const byKey = new Map<string, Request>()

  // Finish an in-flight open before a second action retargets the same id.
  const flush = (key: string): void => byKey.get(key)?.finish()

  function request<T>(sender: WebContents, key: string, url: string, options: BrowserWindowConstructorOptions,
    open: (win?: BrowserWindow) => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const name = prefix + randomUUID()
      const timer = setTimeout(() => finish(), 1000)
      function finish(win?: BrowserWindow): void {
        if (!pending.delete(name)) return
        clearTimeout(timer)
        byKey.delete(key)
        try { resolve(open(win)) } catch (err) { reject(err) }
      }
      const req = { sender, url, options, claimed: false, finish }
      pending.set(name, req)
      byKey.set(key, req)
      try { sender.send('window:createSatellite', url, name) } catch { finish() }
    })
  }

  function handle(sender: WebContents, details: Pick<Electron.HandlerDetails, 'frameName' | 'url' | 'features' | 'postBody'>): WindowOpenHandlerResponse | null {
    if (!details.frameName.startsWith(prefix)) return null
    const req = pending.get(details.frameName)
    if (!req || req.sender !== sender || req.claimed || details.url !== req.url || details.features || details.postBody) return { action: 'deny' }
    req.claimed = true
    return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: req.options }
  }

  function created(sender: WebContents, win: BrowserWindow, name: string): boolean {
    if (!name.startsWith(prefix)) return false
    const req = pending.get(name)
    if (req?.sender === sender && req.claimed) {
      initial.set(win.webContents, req.url)
      req.finish(win)
    } else win.destroy()
    return true
  }

  function missed(sender: WebContents, name: string): void {
    const req = pending.get(name)
    if (req?.sender === sender) req.finish()
  }

  // Unlike loadURL(), window.open() triggers will-navigate on the empty
  // document. Permit exactly that initial GET to the main-selected entry.
  function initialNavigation(wc: WebContents, url: string): boolean {
    const expected = initial.get(wc)
    initial.delete(wc)
    return expected === url && !wc.getURL()
  }
  return { request, handle, created, missed, flush, initialNavigation }
}

// Chromium is still tearing down the shared process while dispatching
// render-process-gone. Navigating synchronously can crash the browser process.
export function onRendererLoss(win: BrowserWindow, isQuitting: () => boolean, recover: (reason: string) => void): void {
  win.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit') return
    setImmediate(() => {
      if (!isQuitting() && !win.isDestroyed() && win.webContents.isCrashed()) recover(reason)
    })
  })
}
