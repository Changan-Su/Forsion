/** 原地切换的窗口动作:量自己在哪、收起、摆到对方的位置。流程在 unitSwitch.ts。 */
import { app, BrowserWindow, screen } from 'electron'
import type { Display, Rectangle } from 'electron'
import type { UnitWindowPlace } from '../shared/unitSwitch'

/** 等一个窗口事件,最多等 ms(系统没发这个事件时不卡住切换)。 */
const once = (win: BrowserWindow, event: 'enter-full-screen' | 'leave-full-screen', ms: number): Promise<void> => new Promise((resolve) => {
  const done = (): void => { clearTimeout(timer); if (!win.isDestroyed()) win.removeListener(event as 'enter-full-screen', done); resolve() }
  const timer = setTimeout(done, ms)
  win.once(event as 'enter-full-screen', done)
})
const FULLSCREEN_MS = 3_000

const normalPlaces = new WeakMap<BrowserWindow, { display: Display; requested: Rectangle; observed: Rectangle }>()
const restoreFullscreenOnShow = new WeakMap<BrowserWindow, () => void>()

function sameBounds(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function sameDisplay(a: Display, b: Display): boolean {
  return a.id === b.id && a.scaleFactor === b.scaleFactor && sameBounds(a.bounds, b.bounds) && sameBounds(a.workArea, b.workArea)
}

function linuxX11(): boolean {
  if (process.platform !== 'linux') return false
  const ozone = app.commandLine.getSwitchValue('ozone-platform')
  return ozone === 'x11' || (ozone !== 'wayland' && process.env.XDG_SESSION_TYPE !== 'wayland' && !process.env.WAYLAND_DISPLAY)
}

function fractionalDisplay(display: Display): boolean {
  return display.scaleFactor > 1 && !Number.isInteger(display.scaleFactor)
}

// A device-pixel round trip at a scale above 1 can expand each DIP edge by at most one.
// Keep a window-manager clamp or a minimum size as the actual placement.
function roundedBounds(requested: Rectangle, observed: Rectangle): boolean {
  return Math.abs(requested.x - observed.x) <= 1 && Math.abs(requested.y - observed.y) <= 1
    && Math.abs((requested.x + requested.width) - (observed.x + observed.width)) <= 1
    && Math.abs((requested.y + requested.height) - (observed.y + observed.height)) <= 1
}

// At fractional X11 scaling, setBounds can round the requested DIP rectangle on readback.
// Carry the request through the next switch only while the observed window and display still match.
function normalPlace(win: BrowserWindow, observed: Rectangle, display: Display): Rectangle {
  if (!fractionalDisplay(display)) {
    normalPlaces.delete(win)
    return observed
  }
  const prior = normalPlaces.get(win)
  if (prior && sameDisplay(prior.display, display) && sameBounds(prior.observed, observed)) return prior.requested
  normalPlaces.set(win, { display, requested: observed, observed })
  return observed
}

function placeNormalWindow(win: BrowserWindow, requested: Rectangle, display: Display): void {
  const before = win.getNormalBounds()
  const sourceDisplay = screen.getDisplayMatching(before)
  if (sameDisplay(sourceDisplay, display) && sameBounds(normalPlace(win, before, sourceDisplay), requested)) return
  normalPlaces.delete(win)
  win.setBounds(requested)
  const observed = win.getNormalBounds()
  if (!sameBounds(before, observed) && roundedBounds(requested, observed) && sameDisplay(screen.getDisplayMatching(observed), display)) {
    normalPlaces.set(win, { display, requested, observed })
  }
}

export function windowPlace(win: BrowserWindow): UnitWindowPlace {
  const observed = win.getNormalBounds()
  const state = win.isFullScreen() ? 'fullscreen' : win.isMaximized() ? 'maximized' : 'normal'
  const bounds = state === 'normal' && linuxX11() ? normalPlace(win, observed, screen.getDisplayMatching(observed)) : observed
  return { bounds, state }
}

/** 收起看得见的窗口,回收起了哪些(主窗除外):放回来时照这份放。 */
export async function hideWindows(main: BrowserWindow | null): Promise<BrowserWindow[]> {
  const others = BrowserWindow.getAllWindows().filter((w) => w !== main && !w.isDestroyed() && w.isVisible())
  for (const w of others) w.hide()
  if (main && !main.isDestroyed()) {
    const linuxFullscreen = linuxX11() && main.isVisible() && !main.isFocused() && main.isFullScreen()
    // 全屏着直接 hide,macOS 会留下一块空的全屏桌面:先退全屏
    // An unfocused X11 window can leave fullscreen before hiding without resizing the active window.
    if (linuxFullscreen || (process.platform === 'darwin' && main.isFullScreen())) {
      const left = once(main, 'leave-full-screen', FULLSCREEN_MS)
      main.setFullScreen(false)
      await left
    }
    if (!main.isDestroyed()) {
      main.hide()
      if (linuxFullscreen && !main.isFullScreen()) {
        const restore = () => { restoreFullscreenOnShow.delete(main); main.setFullScreen(true) }
        restoreFullscreenOnShow.set(main, restore)
        main.once('show', restore)
      }
    }
  }
  return others
}

export async function showAt(win: BrowserWindow, place: UnitWindowPlace, present: (win: BrowserWindow) => void): Promise<void> {
  // A direct show restores the old fullscreen state. A hand-off uses the source's state.
  const restore = restoreFullscreenOnShow.get(win)
  if (restore) {
    restoreFullscreenOnShow.delete(win)
    win.removeListener('show', restore)
  }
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
    const display = screen.getDisplayMatching(place.bounds)
    const area = display.bounds
    const b = place.bounds
    if (b.x < area.x + area.width && b.x + b.width > area.x && b.y < area.y + area.height && b.y + b.height > area.y) {
      if (place.state === 'normal' && linuxX11() && fractionalDisplay(display)) placeNormalWindow(win, b, display)
      else {
        normalPlaces.delete(win)
        win.setBounds(b)
      }
    }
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
