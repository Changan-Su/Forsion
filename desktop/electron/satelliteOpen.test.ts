import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import { onRendererLoss, satelliteOpens } from './satelliteOpen'

function setup() {
  const opens = satelliteOpens()
  const send = vi.fn()
  const sender = { send } as unknown as WebContents
  const win = { webContents: { getURL: () => '' }, destroy: vi.fn() } as unknown as BrowserWindow
  const url = 'file:///app/index.html?window=floating&id=settings'
  const options = { show: false, width: 1040 }
  const open = vi.fn((win?: BrowserWindow) => win ? 'adopted' : 'separate')
  const result = opens.request(sender, 'settings', url, options, open)
  const frameName = send.mock.calls[0][2]
  const details = { url, frameName, features: '' }
  return { opens, sender, win, url, options, open, result, frameName, details }
}

afterEach(() => vi.useRealTimers())

it('allows one named GET from the requester, with native options from main and no parent', async () => {
  const { opens, sender, win, url, options, open, result, frameName, details } = setup()
  expect(opens.handle(sender, { ...details, frameName: 'other' })).toBeNull()
  expect(opens.handle(win.webContents, details)?.action).toBe('deny')
  expect(opens.handle(sender, { ...details, url: url + '&x=1' })?.action).toBe('deny')
  expect(opens.handle(sender, { ...details, features: 'width=200' })?.action).toBe('deny')
  expect(opens.handle(sender, { ...details, postBody: { data: [], contentType: 'application/x-www-form-urlencoded' } })?.action).toBe('deny')
  expect(opens.handle(sender, details)).toEqual({ action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: options })
  expect(opens.handle(sender, details)?.action).toBe('deny')
  expect(opens.created(sender, win, frameName)).toBe(true)
  expect(await result).toBe('adopted')
  expect(opens.initialNavigation(sender, url)).toBe(false)
  expect(opens.initialNavigation(win.webContents, url)).toBe(true)
  expect(opens.initialNavigation(win.webContents, url)).toBe(false)
  opens.missed(sender, frameName)
  expect(open).toHaveBeenCalledTimes(1)
})

it('does not admit a different initial destination', async () => {
  const { opens, sender, win, url, result, frameName, details } = setup()
  opens.handle(sender, details)
  opens.created(sender, win, frameName)
  expect(await result).toBe('adopted')
  expect(opens.initialNavigation(win.webContents, 'file:///other')).toBe(false)
  expect(opens.initialNavigation(win.webContents, url)).toBe(false)
})

it.each(['timeout', 'miss', 'repeat'])('falls back only once on %s and rejects a late child', async reason => {
  vi.useFakeTimers()
  const { opens, sender, win, open, result, frameName, details } = setup()
  opens.missed(win.webContents, frameName)
  expect(open).not.toHaveBeenCalled()
  if (reason === 'repeat') opens.flush('settings')
  if (reason === 'miss') opens.missed(sender, frameName)
  if (reason !== 'timeout') expect(open).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(2000)
  expect(await result).toBe('separate')
  expect(opens.handle(sender, details)?.action).toBe('deny')
  expect(opens.created(sender, win, frameName)).toBe(true)
  expect(win.destroy).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})

it('waits until process teardown finishes, skipping recovered or closing windows', () => {
  vi.useFakeTimers()
  const recover = vi.fn()
  const wc = Object.assign(new EventEmitter(), { isCrashed: vi.fn(() => true) })
  const win = { webContents: wc, isDestroyed: () => false } as unknown as BrowserWindow
  let quitting = false
  onRendererLoss(win, () => quitting, recover)
  const exit = (reason: string) => wc.emit('render-process-gone', {}, { reason })
  exit('killed')
  expect(recover).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(recover).toHaveBeenCalledWith('killed')
  exit('clean-exit')
  vi.runAllTimers()
  exit('crashed')
  wc.isCrashed.mockReturnValue(false)
  vi.runAllTimers()
  wc.isCrashed.mockReturnValue(true)
  exit('oom')
  quitting = true
  vi.runAllTimers()
  expect(recover).toHaveBeenCalledOnce()
})
