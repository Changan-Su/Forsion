/** 原地切换的窗口动作:量自己在哪、收起、摆到对方的位置。流程在 unitSwitch.ts。 */
import { app, BrowserWindow, screen } from 'electron'
import type { Display, Rectangle } from 'electron'
import type { UnitWindowPlace } from '../shared/unitSwitch'
import type { ArrivalContent } from './arrivalContent'

/** 等一个窗口事件,最多等 ms(系统没发这个事件时不卡住切换)。 */
const once = (win: BrowserWindow, event: 'enter-full-screen' | 'leave-full-screen', ms: number): Promise<void> => new Promise((resolve) => {
  const done = (): void => { clearTimeout(timer); if (!win.isDestroyed()) win.removeListener(event as 'enter-full-screen', done); resolve() }
  const timer = setTimeout(done, ms)
  win.once(event as 'enter-full-screen', done)
})
const FULLSCREEN_MS = 3_000
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 与界面的 --duration-fast 一样长。 */
const FADE_MS = 150
const STEP_MS = 8
/** 完全透明时先等画面:出两帧就开始,最多等这么久。 */
const FRAMES_MS = 120
/** 减少动态效果时也淡入:只变透明度,不移动。窗口透明度只在 macOS 上用:Linux 不支持;Windows 的窗口带背景材质,不在上面叠透明度。 */
const canFade = (win: BrowserWindow, place: UnitWindowPlace): boolean =>
  process.platform === 'darwin' && place.state === 'normal' && !win.isVisible() && !win.isFullScreen()

/** 叠在对方的窗口上淡进来。对方这时还没收起;不管哪一步出错,自己都回到完全不透明。 */
async function fadeIn(win: BrowserWindow, present: (win: BrowserWindow) => void): Promise<void> {
  try {
    win.setOpacity(0)
    present(win)
    await Promise.race([
      win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))').catch(() => {}),
      sleep(FRAMES_MS),
    ])
    // 不用 Date.now:系统时钟会被往回拨。每步至少也前进一点,钟不走也会结束
    const start = performance.now()
    for (let i = 1, p = 0; p < 1 && !win.isDestroyed(); p = Math.max(p, (i++ * STEP_MS) / FADE_MS, (performance.now() - start) / FADE_MS)) {
      win.setOpacity(1 - (1 - p) ** 3)
      await sleep(STEP_MS)
    }
  } finally { if (!win.isDestroyed()) win.setOpacity(1) }
}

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
  if (canFade(win, place)) await fadeIn(win, present)
  else present(win)
  if (place.state === 'fullscreen' && !win.isFullScreen()) {
    const entered = once(win, 'enter-full-screen', FULLSCREEN_MS)
    win.setFullScreen(true)
    await entered
  }
  if (win.isDestroyed() || !win.isVisible() || win.webContents.isCrashed()) throw new Error('the main window did not come up')
}

export interface TakeOverDeps {
  /** 这一份锁了或正在锁:不能亮正常窗口。 */
  blocked(): boolean
  /** 现在的主窗和它的内容;没有窗口就建一个。 */
  main(): { win: BrowserWindow; content: ArrivalContent }
  /** 主窗的渲染层第一次挂好。 */
  rendererUp: Promise<unknown>
  /** 马上要露面。 */
  reveal(): void
  present(win: BrowserWindow): void
  limitMs?: number
}
/** 对方要切过来:等内容好了,摆到对方的位置显示出来。抛错 = 没显示,对方不收起。 */
export async function takeOver(place: UnitWindowPlace, d: TakeOverDeps): Promise<void> {
  const unlocked = (): void => { if (d.blocked()) throw new Error('locked') }
  unlocked()
  let late = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<void>((r) => { timer = setTimeout(() => { late = true; r() }, d.limitMs ?? 15_000) }) // 到这时候还没好也显示
  try {
    await Promise.race([d.rendererUp, limit]) // 应用可能还在启动:主窗由启动流程建,别抢在前面
    let at = d.main()
    const first = at.win
    for (;;) {
      const was = at.win
      let onClosed!: () => void
      const closed = new Promise<false>((r) => { onClosed = () => r(false) })
      was.once('closed', onClosed)
      let ready: boolean
      try {
        ready = await Promise.race([at.content.wait(limit), closed])
      } finally {
        if (!was.isDestroyed()) was.removeListener('closed', onClosed)
      }
      unlocked() // 等的时候可能锁了
      at = d.main()
      if (at.win === was && (ready || was === first)) break
      // 换了窗口:等新窗口的内容,时限还是原来那个。到时限还没好就当没接成:自己照样露面,对方也留着
      if (late) throw new Error('the rebuilt main window did not load in time')
    }
    d.reveal()
    await showAt(at.win, place, (w) => { unlocked(); d.present(w) }) // 摆窗时会等退出全屏,露面前再看一次
  } finally { clearTimeout(timer) }
}
