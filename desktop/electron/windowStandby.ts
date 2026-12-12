import type { BrowserWindow } from 'electron'

type Frame = 'floating' | 'detached'

/** One disposable, unassigned renderer. A cold open never waits on it. */
export function windowStandby(
  enabled: () => boolean,
  create: (frame: Frame) => BrowserWindow,
  load: (win: BrowserWindow) => void,
  separateFrames = process.platform === 'win32',
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: Frame = 'floating'
  let spare: BrowserWindow | undefined
  let ready = false

  function clear(): void {
    clearTimeout(timer)
    timer = undefined
    const win = spare
    spare = undefined
    ready = false
    if (win && !win.isDestroyed()) win.destroy()
  }

  function schedule(delay = 1200): void {
    if (spare || timer) return
    timer = setTimeout(() => {
      timer = undefined
      if (!enabled()) return
      try {
        const win = create(frame)
        spare = win
        const discard = (): void => { if (spare === win) clear() }
        const deadline = setTimeout(discard, 20000)
        win.once('closed', () => { clearTimeout(deadline); discard() })
        win.webContents.once('render-process-gone', discard)
        win.webContents.on('did-fail-load', (_e, _code, _desc, _url, mainFrame) => { if (mainFrame) discard() })
        win.webContents.on('did-start-navigation', (event) => {
          if (ready && event.isMainFrame && !event.isSameDocument) discard()
        })
        win.webContents.ipc.once('window:standbyFailed', discard)
        win.webContents.ipc.once('window:standbyReady', () => {
          clearTimeout(deadline)
          if (spare === win) ready = true
        })
        load(win)
      } catch (err) {
        clear()
        console.warn('[win] standby unavailable', err)
      }
    }, delay)
  }

  function take(request: Frame): BrowserWindow | undefined {
    if (!enabled()) return
    // Windows caption overlays must be chosen at construction. Keep just the
    // most recently used style there. macOS and Linux can share one frame.
    if (separateFrames && request !== frame) {
      frame = request
      clear()
    }
    const win = spare
    if (!win || !ready) { schedule(); return }
    spare = undefined
    ready = false
    schedule(500)
    if (win.isDestroyed()) return
    if (win.webContents.isCrashed()) { win.destroy(); return }
    return win
  }

  return { schedule, clear, take }
}
