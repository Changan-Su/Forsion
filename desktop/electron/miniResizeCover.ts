import { BaseWindow, ImageView, type BrowserWindow, screen } from 'electron'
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
  let cover: BaseWindow | undefined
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
    cover = new BaseWindow({
      ...rect, parent: owner, frame: false, transparent: true, show: false,
      focusable: false, skipTaskbar: true, resizable: false, hasShadow: false,
      alwaysOnTop: owner.isAlwaysOnTop(), backgroundColor: '#00000000',
    })
    const view = new ImageView()
    const size = image.getSize()
    view.setImage(size.width === rect.width && size.height === rect.height
      ? image : image.resize({ width: rect.width, height: rect.height }))
    cover.setContentView(view)
    cover.setIgnoreMouseEvents(true)
    cover.setContentBounds(rect)
    cover.setShape(miniResizeShape(rect.width, rect.height, radius))
    cover.showInactive()
    // The bitmap lives in native Views, so there is no renderer to navigate or
    // schedule. Allow two display refreshes before changing the owner's bounds.
    const refreshRate = screen.getDisplayMatching(rect).displayFrequency || 60
    await delay(Math.ceil(2000 / refreshRate), undefined, { signal })
    if (!released && canShow()) return release
    release()
  } catch {
    release()
    return undefined
  }
}
