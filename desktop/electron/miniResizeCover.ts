import { BrowserWindow } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { miniResizeShape } from './miniResizeShape'
import type { Rect } from './windowGeometry'

export type ReleaseMiniResizeCover = () => void

/**
 * Keep the last complete card visible while DWM switches the owner's native
 * viewport. The temporary owned window has no input and is never activated.
 */
export async function showMiniResizeCover(
  owner: BrowserWindow, rect: Rect, backing: Rect, radius: number, signal: AbortSignal,
): Promise<ReleaseMiniResizeCover | undefined> {
  if (signal.aborted || owner.isDestroyed() || !owner.isVisible()) return
  const contents = owner.webContents
  const frame = contents.mainFrame
  const canShow = (): boolean => {
    if (signal.aborted || owner.isDestroyed() || !owner.isVisible() || contents.isCrashed() || contents.mainFrame !== frame) return false
    const actual = owner.getContentBounds()
    return actual.x === backing.x && actual.y === backing.y && actual.width === backing.width && actual.height === backing.height
  }
  const before = contents.getBackgroundThrottling()
  let cover: BrowserWindow | undefined
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    signal.removeEventListener('abort', release)
    if (cover && !cover.isDestroyed()) cover.destroy()
    if (!contents.isDestroyed()) contents.setBackgroundThrottling(before)
  }
  signal.addEventListener('abort', release, { once: true })
  // Even a non-activating cover can occlude its renderer during the handoff.
  contents.setBackgroundThrottling(false)
  try {
    const image = await contents.capturePage({ ...rect, x: rect.x - backing.x, y: rect.y - backing.y })
    if (released || image.isEmpty() || !canShow()) {
      release()
      return
    }
    cover = new BrowserWindow({
      ...rect, parent: owner, frame: false, transparent: true, show: false,
      focusable: false, skipTaskbar: true, resizable: false, hasShadow: false,
      alwaysOnTop: owner.isAlwaysOnTop(), backgroundColor: '#00000000',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    cover.setIgnoreMouseEvents(true)
    cover.setContentBounds(rect)
    cover.setShape(miniResizeShape(rect.width, rect.height, radius))
    const html = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;">' +
      '<style>html,body{margin:0;overflow:hidden;background:transparent}img{display:block;width:100vw;height:100vh}</style>' +
      '<img src="' + image.toDataURL() + '">'
    await cover.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
    await cover.webContents.executeJavaScript('document.images[0].decode()')
    if (released || !canShow()) {
      release()
      return
    }
    cover.showInactive()
    const ready = await Promise.race([
      cover.webContents.executeJavaScript('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))') as Promise<boolean>,
      delay(85, false, { signal }),
    ])
    await delay(32, undefined, { signal })
    if (!released && ready && canShow()) return release
    release()
  } catch {
    release()
    return undefined
  }
}
