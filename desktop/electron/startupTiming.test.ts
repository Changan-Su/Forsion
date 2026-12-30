// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendStatus } from './backendManager'
import { createStartupTiming } from './startupTiming'

function mainWindow() {
  const send = vi.fn()
  const visible = vi.fn(() => false)
  const minimized = vi.fn(() => false)
  const ipc = new EventEmitter()
  const wc = Object.assign(new EventEmitter(), { ipc, send, isDestroyed: () => false, mainFrame: {} })
  const event = { sender: wc, senderFrame: wc.mainFrame }
  const win = Object.assign(new EventEmitter(), {
    isVisible: visible, isMinimized: minimized, isDestroyed: () => false, webContents: wc,
  })
  const panel = () => ipc.emit('window:mainPanelReady', event)
  const stage = (name: string, id: number) => ipc.emit('window:startupStage', event, name, id)
  return { win: win as unknown as BrowserWindow, visible, minimized, send, wc, ipc, event, panel, stage }
}

function engine() {
  const events = new EventEmitter()
  return {
    onStatus(cb: (status: BackendStatus) => void) {
      events.on('status', cb)
      return () => { events.off('status', cb) }
    },
    emit: (state: BackendStatus['state']) => events.emit('status', { state }),
  }
}

const renderer = Object.assign(new EventEmitter(), { send: vi.fn(), sendSync: vi.fn(), invoke: vi.fn(() => new Promise(() => {})) })
const bridge: Record<string, unknown> = {}
const workspace = new EventEmitter()
let mode: 'desktop' | 'mobile' = 'desktop'

vi.mock('electron', () => ({
  ipcRenderer: renderer,
  contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { bridge[key] = value } },
  webUtils: {},
}))
vi.mock('@lcl/engine', () => ({
  get UI_MODE() { return mode },
  useWorkspace: { subscribe: (cb: () => void) => workspace.on('state', cb), getState: () => ({ api: mode === 'desktop' ? {} : null }) },
  subscribeViews: vi.fn(), setDetachApi: vi.fn(),
}))
vi.mock('@lcl/engine/WorkspaceHost', () => ({ acceptCrossWindowDrop: vi.fn(), previewCrossWindowDrop: vi.fn() }))
vi.mock('../frontend/src/stores/appStore', () => ({ useApp: { subscribe: vi.fn(), getState: () => ({ activeId: null }) } }))
vi.mock('../frontend/src/spaceShortcut', () => ({ addSpaceToDesktop: vi.fn() }))
vi.mock('../frontend/src/amadeus/plugins/tanguSeam', () => ({ readTangu: vi.fn() }))

describe('local desktop startup timing', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    workspace.removeAllListeners()
    document.body.replaceChildren()
  })

  it('attaches timing to the main window and the managed engine at startup', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main).toContain('startupTiming.watchWindow(mainWindow, () => mainWindow, isTrustedSender)')
    expect(main).toContain('startupTiming.watchEngine(PRODUCT.agentBackend && !SANDBOX ? backend : null)')
    expect(main).toMatch(/if \(stored\.mode !== 'managed' && !stored\.unitHostEnabled\) \{\s*startupTiming\.noEngine\(\)/)
    expect(main).toMatch(/startupTiming\.noEngine\(\)\s*console\.error\('\[tangu-desktop\] ensureBackend failed/)
  })

  it.each(['desktop', 'mobile'] as const)('records window and engine events through the %s host and preload IPC', async host => {
    mode = host
    await import('./preload')
    const { installMultiWindow } = await import('../frontend/src/multiWindow')
    vi.stubGlobal('tangu', bridge.tangu)
    const { win, visible, send, ipc, event } = mainWindow()
    const backend = engine()
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    let ms = 46
    const timing = createStartupTiming(write, () => ms)
    timing.watchEngine(backend)
    timing.watchWindow(win, () => win, () => true)
    send.mockImplementation((channel, ...args) => renderer.emit(channel, {}, ...args))
    renderer.send.mockClear().mockImplementation((channel, ...args) => ipc.emit(channel, event, ...args))
    const root = document.body.appendChild(document.createElement('div'))
    root.id = 'root'
    const shell = root.appendChild(document.createElement('div'))
    shell.className = 'shell-host'
    shell.dataset.guideAnchor = 'chat-composer'
    const field = shell.appendChild(document.createElement('textarea'))
    field.className = 't2c-ta'
    Object.defineProperty(field, 'checkVisibility', { value: () => shell.style.visibility !== 'hidden' })
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(field)
    let intersect!: () => void
    const disconnect = vi.fn()
    const observed = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
      observe(target: Element) {
        observed()
        intersect = () => this.callback([{ target, isIntersecting: true, intersectionRect: new DOMRect(0, 0, 60, 20) }])
      }
      unobserve() {}
      disconnect = disconnect
    })
    installMultiWindow()
    ms = 172
    win.emit('ready-to-show')
    visible.mockReturnValue(true)
    win.emit('show')
    workspace.emit('state', { api: null, defaultBuilder: null })
    expect(send).not.toHaveBeenCalled()
    ms = 1500
    const mounted = { api: host === 'desktop' ? {} : null, defaultBuilder: () => {} }
    workspace.emit('state', mounted)
    workspace.emit('state', mounted)
    expect(renderer.send.mock.calls.filter(([c]) => c === 'window:mainPanelReady')).toHaveLength(host === 'desktop' ? 1 : 0)
    expect(send).toHaveBeenCalledTimes(1)
    backend.emit('stopped')
    backend.emit('starting')
    await vi.advanceTimersByTimeAsync(63_500)
    expect(disconnect).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    ms = 65_000
    backend.emit('ready')
    if (host === 'desktop') {
      visible.mockReturnValue(false)
      win.emit('hide')
      expect(disconnect).toHaveBeenCalledTimes(1)
      ms = 65_500
      visible.mockReturnValue(true)
      win.emit('show')
    } else {
      shell.style.visibility = 'hidden'
      intersect()
      await vi.advanceTimersByTimeAsync(70_000)
      expect(write).not.toHaveBeenCalled()
      shell.style.removeProperty('visibility')
      await vi.waitFor(() => expect(observed).toHaveBeenCalledTimes(2))
    }
    ms = host === 'mobile' ? 135_100 : 66_100
    intersect()
    expect(write).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(write.mock.calls).toEqual([[[
      { stage: 'processStart', ms: 0 }, { stage: 'windowCreated', ms: 46 },
      { stage: 'firstFrame', ms: 172 }, { stage: 'clickable', ms: 1500 },
      { stage: 'engineReady', ms: 65000 }, { stage: 'inputReady', ms: host === 'mobile' ? 135100 : 66100 },
    ]]])
    expect(disconnect).toHaveBeenCalledTimes(host === 'desktop' ? 2 : 1)
    expect(ipc.listenerCount('window:startupStage')).toBe(0)
  })

  it('records all six milestones from process start and defers a single write', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const times = [47, 131.6, 1500, 1883, 2117]
    const clock = vi.fn(() => times.shift()!)
    const { mark } = createStartupTiming(write, clock)
    mark('windowCreated')
    mark('firstFrame')
    mark('clickable')
    mark('engineReady')
    await vi.advanceTimersByTimeAsync(0)
    expect(write).not.toHaveBeenCalled()
    mark('inputReady')
    expect(write).not.toHaveBeenCalled()
    mark('windowCreated')
    mark('firstFrame')
    mark('engineReady')
    mark('inputReady')
    await vi.runAllTimersAsync()

    expect(clock).toHaveBeenCalledTimes(5)
    expect(write).toHaveBeenCalledTimes(1)
    const [samples] = write.mock.calls[0]
    expect(samples.map(s => s.stage)).toEqual(['processStart', 'windowCreated', 'firstFrame', 'clickable', 'engineReady', 'inputReady'])
    expect(samples.map(s => s.ms)).toEqual([0, 47, 132, 1500, 1883, 2117])
    for (const [index, sample] of samples.entries()) {
      expect(Number.isInteger(sample.ms)).toBe(true)
      if (index) expect(sample.ms).toBeGreaterThanOrEqual(samples[index - 1].ms!)
    }
  })

  it('keeps an early engine timestamp even when the splash still covers the window', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const times = [43, 117, 130, 1500, 1593]
    const { mark } = createStartupTiming(write, () => times.shift()!)
    mark('windowCreated')
    mark('engineReady')
    mark('firstFrame')
    mark('engineReady')
    mark('clickable')
    mark('inputReady')
    await vi.runAllTimersAsync()
    const [samples] = write.mock.calls[0]
    expect(samples.map(s => s.stage)).toEqual(['processStart', 'windowCreated', 'engineReady', 'firstFrame', 'clickable', 'inputReady'])
    const offsets = samples.map(s => s.ms!)
    expect(offsets).toEqual([0, 43, 117, 130, 1500, 1593])
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
  })

  it('keeps sampling while the managed engine retries its health check', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const times = [47, 132, 1500, 65000, 66100]
    const { mark } = createStartupTiming(write, () => times.shift()!)
    mark('windowCreated')
    mark('firstFrame')
    mark('clickable')
    await vi.advanceTimersByTimeAsync(63_500)
    expect(write).not.toHaveBeenCalled()
    mark('engineReady')
    mark('inputReady')
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].slice(-2)).toEqual([
      { stage: 'engineReady', ms: 65000 }, { stage: 'inputReady', ms: 66100 },
    ])
  })

  it('waits for first paint and an actual show on a hidden launch', async () => {
    const { win, visible, send, panel } = mainWindow()
    const timing = createStartupTiming(async () => {})
    timing.watchWindow(win, () => win, () => true)
    panel()
    expect(send).not.toHaveBeenCalled()
    win.emit('ready-to-show')
    await vi.runAllTimersAsync()
    expect(send).not.toHaveBeenCalled()
    visible.mockReturnValue(true)
    win.emit('show')
    expect(send.mock.calls).toEqual([['window:observeStartup', 1]])
  })

  it('ignores a replaced window and observes a visible main window with an earlier first frame', () => {
    const old = mainWindow()
    const next = mainWindow()
    const timing = createStartupTiming(async () => {})
    let current = old.win
    timing.watchWindow(old.win, () => current, () => true)
    old.win.emit('ready-to-show')
    old.panel()
    current = next.win
    timing.watchWindow(next.win, () => current, () => true)
    old.visible.mockReturnValue(true)
    old.win.emit('show')
    expect(old.send).not.toHaveBeenCalled()
    next.visible.mockReturnValue(true)
    next.win.emit('ready-to-show')
    next.panel()
    expect(next.send).toHaveBeenCalledTimes(1)
  })

  it.each(['hide', 'minimize'])('rejects stages during %s and checks again on return', async action => {
    const { win, visible, minimized, send, panel, stage } = mainWindow()
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    let ms = 80
    const timing = createStartupTiming(write, () => ms)
    timing.watchWindow(win, () => win, () => true)
    visible.mockReturnValue(true)
    ms = 200
    win.emit('ready-to-show')
    timing.mark('engineReady')
    panel()
    const toggle = (away: boolean) => action === 'hide' ? visible.mockReturnValue(!away) : minimized.mockReturnValue(away)
    const resume = action === 'hide' ? 'show' : 'restore'
    toggle(true)
    stage('clickable', 1)
    win.emit(action)
    toggle(false)
    ms = 1200
    win.emit(resume)
    stage('clickable', 2)
    toggle(true)
    stage('inputReady', 2)
    win.emit(action)
    await vi.advanceTimersByTimeAsync(70_000)
    expect(write).not.toHaveBeenCalled()
    toggle(false)
    win.emit(resume)
    expect(send).toHaveBeenLastCalledWith('window:observeStartup', 3)
    ms = 72_000
    stage('clickable', 3)
    stage('inputReady', 2)
    ms = 72_100
    stage('inputReady', 3)
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].slice(-2)).toEqual([
      { stage: 'clickable', ms: 1200 }, { stage: 'inputReady', ms: 72100 },
    ])
  })

  it('requires the current top frame and request after a main-frame reload', async () => {
    const { win, visible, send, wc, ipc, event, panel, stage } = mainWindow()
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const trusted = vi.fn(() => true)
    let ms = 50
    const timing = createStartupTiming(write, () => ms)
    timing.watchWindow(win, () => win, trusted)
    visible.mockReturnValue(true)
    win.emit('ready-to-show')
    ipc.emit('window:mainPanelReady', { ...event, senderFrame: null })
    expect(send).not.toHaveBeenCalled()
    panel()
    wc.emit('did-navigate-in-page')
    wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(send).toHaveBeenCalledTimes(1)
    wc.emit('did-navigate')
    stage('clickable', 1)
    panel()
    expect(send).toHaveBeenLastCalledWith('window:observeStartup', 2)
    stage('clickable', 1)
    for (const senderFrame of [null, {}]) ipc.emit('window:startupStage', { ...event, senderFrame }, 'clickable', 2)
    trusted.mockReturnValueOnce(false)
    stage('clickable', 2)
    stage('engineReady', 2)
    ms = 350
    stage('clickable', 2)
    stage('inputReady', 1)
    ms = 400
    stage('inputReady', 2)
    timing.noEngine()
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].slice(-3)).toEqual([
      { stage: 'clickable', ms: 350 }, { stage: 'inputReady', ms: 400 }, { stage: 'engineReady', ms: null },
    ])
  })

  it.each(['crashed', 'external'] as const)('allows a missing engine only after a terminal result (%s)', async result => {
    const backend = engine()
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const timing = createStartupTiming(write, () => 200)
    timing.watchEngine(backend)
    timing.mark('windowCreated')
    timing.mark('firstFrame')
    timing.mark('clickable')
    timing.mark('inputReady')
    await vi.runAllTimersAsync()
    expect(write).not.toHaveBeenCalled()
    if (result === 'external') timing.noEngine()
    else backend.emit('crashed')
    backend.emit('ready')
    expect(write).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].at(-1)).toEqual({ stage: 'engineReady', ms: null })
  })

  it('stops observing a page without a composer only after the engine settles', async () => {
    const { win, visible, send, panel, stage } = mainWindow()
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const timing = createStartupTiming(write, () => 350)
    timing.watchWindow(win, () => win, () => true)
    visible.mockReturnValue(true)
    win.emit('ready-to-show')
    panel()
    stage('clickable', 1)
    await vi.advanceTimersByTimeAsync(90_000)
    timing.mark('engineReady')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(write).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(send).toHaveBeenLastCalledWith('window:observeStartup', null)
    expect(write.mock.calls[0][0].at(-1)).toEqual({ stage: 'inputReady', ms: null })
  })

  it('starts the timeout after interaction is possible and leaves missing observations unknown', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const timing = createStartupTiming(write)
    timing.watchEngine(null)
    timing.mark('windowCreated')
    timing.mark('clickable')
    timing.mark('firstFrame')
    timing.mark('inputReady')
    await vi.runAllTimersAsync()
    expect(write).not.toHaveBeenCalled()
    timing.mark('clickable')
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].slice(-2)).toEqual([
      { stage: 'engineReady', ms: null }, { stage: 'inputReady', ms: null },
    ])
    const { win, visible, send, panel } = mainWindow()
    visible.mockReturnValue(true)
    timing.watchWindow(win, () => win, () => true)
    win.emit('ready-to-show')
    panel()
    expect(send).not.toHaveBeenCalled()
  })

  it('discards a failed local write without retrying on later signals', async () => {
    const write = vi.fn(async () => { throw new Error('unavailable') })
    const { mark, noEngine } = createStartupTiming(write)
    noEngine()
    mark('windowCreated')
    mark('firstFrame')
    mark('clickable')
    await vi.runAllTimersAsync()
    mark('inputReady')
    mark('engineReady')
    await vi.runAllTimersAsync()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('does not interrupt window startup if the renderer has gone away', () => {
    const { win, send, visible, panel } = mainWindow()
    const timing = createStartupTiming(async () => {})
    timing.watchWindow(win, () => win, () => true)
    win.emit('ready-to-show')
    visible.mockReturnValue(true)
    send.mockImplementation(() => { throw new Error('unavailable') })
    expect(panel).not.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })
})
