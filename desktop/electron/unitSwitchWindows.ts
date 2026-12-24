/** 原地切换的窗口动作:量自己在哪、收起、摆到对方的位置。流程在 unitSwitch.ts。 */
import { BrowserWindow, screen } from 'electron'
import type { UnitWindowPlace } from '../shared/unitSwitch'

/** 等一个窗口事件,最多等 ms(系统没发这个事件时不卡住切换)。 */
const once = (win: BrowserWindow, event: 'enter-full-screen' | 'leave-full-screen', ms: number): Promise<void> => new Promise((resolve) => {
  const done = (): void => { clearTimeout(timer); if (!win.isDestroyed()) win.removeListener(event as 'enter-full-screen', done); resolve() }
  const timer = setTimeout(done, ms)
  win.once(event as 'enter-full-screen', done)
})
const FULLSCREEN_MS = 3_000

export function windowPlace(win: BrowserWindow): UnitWindowPlace {
  return { bounds: win.getNormalBounds(), state: win.isFullScreen() ? 'fullscreen' : win.isMaximized() ? 'maximized' : 'normal' }
}

/** 收起看得见的窗口,回收起了哪些(主窗除外):放回来时照这份放。 */
export async function hideWindows(main: BrowserWindow | null): Promise<BrowserWindow[]> {
  const others = BrowserWindow.getAllWindows().filter((w) => w !== main && !w.isDestroyed() && w.isVisible())
  for (const w of others) w.hide()
  if (main && !main.isDestroyed()) {
    // 全屏着直接 hide,macOS 会留下一块空的全屏桌面:先退全屏
    if (process.platform === 'darwin' && main.isFullScreen()) {
      const left = once(main, 'leave-full-screen', FULLSCREEN_MS)
      main.setFullScreen(false)
      await left
    }
    if (!main.isDestroyed()) main.hide()
  }
  return others
}

export async function showAt(win: BrowserWindow, place: UnitWindowPlace, present: (win: BrowserWindow) => void): Promise<void> {
  if (win.isMinimized()) win.restore()
  const elsewhere = screen.getDisplayMatching(win.getBounds()).id !== screen.getDisplayMatching(place.bounds).id
  if (win.isFullScreen() && (place.state !== 'fullscreen' || elsewhere)) {
    const left = once(win, 'leave-full-screen', FULLSCREEN_MS)
    win.setFullScreen(false)
    await left
  }
  if (win.isDestroyed()) throw new Error('the main window is gone')
  if (!win.isFullScreen()) {
    if (win.isMaximized() && (place.state !== 'maximized' || elsewhere)) win.unmaximize()
    // 那块屏幕已经拔了:留在自己原来的位置
    const area = screen.getDisplayMatching(place.bounds).bounds
    const b = place.bounds
    if (b.x < area.x + area.width && b.x + b.width > area.x && b.y < area.y + area.height && b.y + b.height > area.y) win.setBounds(b)
    if (place.state === 'maximized' && !win.isMaximized()) win.maximize()
  }
  present(win)
  if (place.state === 'fullscreen' && !win.isFullScreen()) {
    const entered = once(win, 'enter-full-screen', FULLSCREEN_MS)
    win.setFullScreen(true)
    await entered
  }
  if (win.isDestroyed() || !win.isVisible() || win.webContents.isCrashed()) throw new Error('the main window did not come up')
}
