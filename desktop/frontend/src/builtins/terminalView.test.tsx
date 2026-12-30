// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { ViewProps } from '@lcl/engine'
import { TerminalView } from './terminalView'

const h = vi.hoisted(() => ({ mode: 'light', theme: vi.fn(), fit: vi.fn(), dispose: vi.fn() }))
vi.mock('../stores/themeStore', () => ({ useVisualTheme: (read: (s: typeof h) => unknown) => read(h) }))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options = { set theme(value: unknown) { h.theme(value) } }
    loadAddon(addon: { activate: (tm: unknown) => void }) { addon.activate(this) }
    open() {}
    onData() { return { dispose() {} } }
    dispose = h.dispose
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    tm!: { cols: number; rows: number }
    activate(tm: typeof this.tm) { this.tm = tm }
    fit() { Object.assign(this.tm, h.fit()) }
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  { initial: 720, before: 960, notified: false },
  { initial: 720, before: 960, notified: true },
  { initial: 720, before: 720, notified: false },
  { initial: 0, before: 960, notified: false },
  { initial: 0, before: 0, notified: false },
])('sends current size on PTY reply ($initial → $before, ResizeObserver notified: $notified)', async ({ initial, before, notified }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  h.mode = 'light'
  let changed!: () => void, ready!: (value: { id: string }) => void
  let width = initial
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { changed = callback }
    observe() {}
    disconnect = disconnect
  })
  const size = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220)
  h.fit.mockImplementation(() => ({ cols: width / 8, rows: 12 }))
  const pty = {
    spawn: vi.fn(() => new Promise(resolve => { ready = resolve })),
    resize: vi.fn(), kill: vi.fn(), onData: () => () => {}, onExit: () => () => {},
  }
  vi.stubGlobal('tangu', { pty })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const render = () => act(() => root.render(<TerminalView leaf={{} as ViewProps['leaf']} params={{}} />))
  try {
    render()
    expect(pty.spawn).toHaveBeenCalledWith(expect.objectContaining(initial ? { cols: 90, rows: 12 } : { cols: 80, rows: 24 }))
    expect(size).toHaveBeenCalledTimes(1)
    width = before
    if (notified) changed()
    await act(async () => { ready({ id: 'one' }) })
    expect(pty.resize).toHaveBeenNthCalledWith(1, 'one', before ? before / 8 : 80, before ? 12 : 24)
    if (!before) expect(h.fit).not.toHaveBeenCalled()
    h.fit.mockClear()
    width = 0
    changed()
    expect(h.fit).not.toHaveBeenCalled()
    width = 1040
    size.mockClear()
    changed()
    expect(size).toHaveBeenCalledTimes(1)
    expect(pty.resize).toHaveBeenLastCalledWith('one', 130, 12)
    expect(h.theme).not.toHaveBeenCalled()
    h.mode = 'dark'
    render()
    expect(h.theme).toHaveBeenCalledTimes(1)
    expect(pty.spawn).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    host.remove()
  }
  expect(disconnect).toHaveBeenCalledOnce()
  expect(pty.kill).toHaveBeenCalledWith('one')
  expect(h.dispose).toHaveBeenCalledOnce()
})
