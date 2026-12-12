import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileTanguCode, prepareTanguCode } from '../frontend/src/coreTangu/compile'
import { windowStandby } from './windowStandby'

function setup(separate = false) {
  vi.useFakeTimers()
  const enabled = vi.fn(() => true)
  const create = vi.fn((_frame: string) => {
    const webContents = Object.assign(new EventEmitter(), { ipc: new EventEmitter(), isCrashed: () => false })
    const win = Object.assign(new EventEmitter(), {
      webContents, isDestroyed: () => false, destroy: vi.fn(() => win.emit('closed')),
    })
    return win as unknown as BrowserWindow
  })
  const load = vi.fn()
  const pool = windowStandby(enabled, create, load, separate)
  const last = () => create.mock.results.at(-1)!.value as BrowserWindow
  pool.schedule()
  return { pool, enabled, create, load, last }
}

describe('desktop window standby', () => {
  afterEach(() => vi.useRealTimers())

  it('never blocks a cold open, holds one unused renderer and never recycles a used one', () => {
    const { pool, create, last } = setup()
    pool.schedule()
    vi.advanceTimersByTime(1200)
    expect(pool.take('floating')).toBeUndefined()
    expect(create).toHaveBeenCalledOnce()
    const first = last()
    first.webContents.ipc.emit('window:standbyReady')
    expect(pool.take('detached')).toBe(first)
    expect(pool.take('floating')).toBeUndefined()
    vi.advanceTimersByTime(500)
    const second = last()
    expect(second).not.toBe(first)
    first.emit('closed')
    second.webContents.ipc.emit('window:standbyReady')
    vi.advanceTimersByTime(25000)
    expect(pool.take('floating')).toBe(second)
    expect(second.destroy).not.toHaveBeenCalled()
    expect(first.destroy).not.toHaveBeenCalled()
  })

  it('rechecks visibility at creation, cancels timers and discards on hide', () => {
    const { pool, enabled, create, last } = setup()
    enabled.mockReturnValue(false)
    vi.runAllTimers()
    expect(create).not.toHaveBeenCalled()
    enabled.mockReturnValue(true)
    pool.schedule()
    pool.clear()
    vi.runAllTimers()
    expect(create).not.toHaveBeenCalled()
    pool.schedule()
    vi.advanceTimersByTime(1200)
    pool.clear()
    expect(last().destroy).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('discards failed, stalled or unexpectedly reloaded windows', () => {
    const { pool, last } = setup()
    vi.advanceTimersByTime(1200)
    last().webContents.emit('did-fail-load', {}, -1, '', '', false)
    expect(last().destroy).not.toHaveBeenCalled()
    last().webContents.emit('did-fail-load', {}, -1, '', '', true)
    expect(last().destroy).toHaveBeenCalledOnce()
    pool.schedule()
    vi.advanceTimersByTime(1200)
    last().webContents.emit('render-process-gone')
    expect(last().destroy).toHaveBeenCalledOnce()
    pool.schedule()
    vi.runAllTimers()
    expect(last().destroy).toHaveBeenCalledOnce()
    pool.schedule()
    vi.advanceTimersByTime(1200)
    last().webContents.ipc.emit('window:standbyReady')
    last().webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(last().destroy).toHaveBeenCalledOnce()
    expect(pool.take('detached')).toBeUndefined()
  })

  it('never substitutes a native title bar for a Windows caption overlay', () => {
    const { pool, last, create } = setup(true)
    vi.advanceTimersByTime(1200)
    last().webContents.ipc.emit('window:standbyReady')
    expect(pool.take('detached')).toBeUndefined()
    expect(last().destroy).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1200)
    expect(create).toHaveBeenLastCalledWith('detached')
    last().webContents.ipc.emit('window:standbyReady')
    expect(pool.take('detached')).toBe(last())
  })

  it('never evaluates the hint and always runs the currently selected source', () => {
    const code = 'return require("test")'
    const require = vi.fn(() => 42)
    prepareTanguCode(code)
    expect(require).not.toHaveBeenCalled()
    expect(compileTanguCode(code)(require)).toBe(42)
    prepareTanguCode('throw new Error("outdated")')
    expect(compileTanguCode(code)(require)).toBe(42)
    prepareTanguCode('bad syntax')
    expect(() => compileTanguCode('bad syntax')).toThrow(SyntaxError)
  })
})
