import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeFloatingPanelOpenOptions } from '../shared/floatingPanel'
import { floatingWarmup } from './floatingWarmup'

function setup() {
  vi.useFakeTimers()
  const create = vi.fn(() => {
    const webContents = Object.assign(new EventEmitter(), { isCrashed: () => false })
    const win = Object.assign(new EventEmitter(), {
      webContents, isDestroyed: () => false, destroy: vi.fn(() => win.emit('closed')),
    })
    return win as unknown as BrowserWindow
  })
  const warm = floatingWarmup(create)
  return { warm, create, last: () => create.mock.results.at(-1)!.value as BrowserWindow }
}
const settings = normalizeFloatingPanelOpenOptions({ id: 'settings', builtin: 'settings', title: 'Settings' })!

describe('floating panel warmup', () => {
  afterEach(() => vi.useRealTimers())

  it('blocks only the spare renderer until a real open, then cancels expiry', async () => {
    const { warm, create, last } = setup()
    warm.prepare('plugin:x')
    warm.prepare('btw')
    expect(create).not.toHaveBeenCalled()
    warm.prepare('settings')
    warm.prepare('settings')
    expect(create).toHaveBeenCalledTimes(1)
    const win = last()
    expect(warm.wait({} as Electron.WebContents)).toBeUndefined()
    const ready = vi.fn()
    const waiting = warm.wait(win.webContents)!.then(ready)
    await Promise.resolve()
    expect(ready).not.toHaveBeenCalled()
    expect(warm.take({ ...settings, params: { tab: 'general' } })).toBe(win)
    await waiting
    expect(ready).toHaveBeenCalledOnce()
    expect(warm.take(settings)).toBeUndefined()
    vi.runAllTimers()
    expect(win.destroy).not.toHaveBeenCalled()
  })

  it('discards speculative windows on replacement, expiry and renderer failure', () => {
    const { warm, last } = setup()
    warm.prepare('market')
    const market = last()
    warm.prepare('settings')
    expect(market.destroy).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(5000)
    expect(last().destroy).toHaveBeenCalledOnce()
    expect(warm.take(settings)).toBeUndefined()
    warm.prepare('settings')
    last().webContents.emit('render-process-gone', {}, {})
    expect(warm.take(settings)).toBeUndefined()
  })

  it('does not adopt an incompatible request with a matching id', () => {
    const { warm, last } = setup()
    for (const change of [{ sessionId: 'a' }, { width: 880 }, { builtin: 'feedback' as const }]) {
      warm.prepare('settings')
      expect(warm.take({ ...settings, ...change })).toBeUndefined()
      expect(last().destroy).toHaveBeenCalledOnce()
    }
  })
})
