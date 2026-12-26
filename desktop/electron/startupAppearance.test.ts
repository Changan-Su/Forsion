import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { transform } from 'esbuild'
import { Window } from 'happy-dom'
import { BrowserWindow, WebContentsView } from 'electron'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const mock = vi.hoisted(() => ({
  dir: '', handlers: new Map<string, (...args: any[]) => any>(), listeners: new Map<string, (...args: any[]) => any>(),
  dock: vi.fn(), windowIcon: vi.fn(), send: vi.fn(), packaged: false, keepMac: vi.fn(async () => {}), keepWindows: vi.fn(async () => {}),
  animation: vi.fn(() => ({ prefersReducedMotion: false })),
  gpu: vi.fn(() => ({ gpu_compositing: 'disabled_software' })),
}))
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir, get isPackaged() { return mock.packaged }, dock: { setIcon: mock.dock }, on: (key: string, cb: any) => mock.listeners.set(key, cb), getGPUFeatureStatus: mock.gpu },
  ipcMain: { on: (key: string, cb: any) => mock.listeners.set(key, cb), handle: (key: string, cb: any) => mock.handlers.set(key, cb) },
  systemPreferences: { getAnimationSettings: mock.animation },
  shell: { tag: 'shell' },
  WebContentsView: vi.fn(),
  BrowserWindow: { fromWebContents: vi.fn(), getAllWindows: vi.fn(() => [{ isDestroyed: () => false, setIcon: mock.windowIcon, webContents: { send: mock.send } }]) },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false, tag: 'default' }),
    createFromDataURL: (url: string) => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), tag: url, toBitmap: () => Object.assign(Buffer.from([255, 255, 255, 255]), { tag: url }) }),
    createFromBitmap: (bitmap: Buffer & { tag: string }) => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toPNG: () => Buffer.from(bitmap.tag), tag: bitmap.tag }),
  },
}))
vi.mock('./systemIcon', () => ({
  keepMacIcon: mock.keepMac,
  keepWindowsIcon: mock.keepWindows,
  windowsProgramsFolders: async () => ['redirected-programs'],
  windowsTaskbarFolders: async () => ['taskbar', 'implicit-taskbar'],
}))
import { registerStartupAppearance } from './startupAppearance'
import { prefetchOnFirstBoot } from './corePluginUpdates'
import { unitSecondInstance } from './orgLockExit'
import { createUnitSideCompanion } from './unitCompanion'
import { createUnitLinkClient } from './unitLink'
import { createUnitSwitch, type UnitSwitch } from './unitSwitch'
import { createRendererQuitGateUi, createSyncQuitGate, type SyncQuitGate } from './syncQuitGate'
vi.mock('./unitLink', () => ({ createUnitLinkClient: vi.fn() }))
import { openFirstBootSplash } from './firstBootSplash'
import { startupAppearanceHtml } from '../frontend/startupAppearancePlugin'
import { setHostRole } from './hostRole'
// Registered when the module loads, before beforeEach clears the map.
const gpuReports = mock.listeners.get('gpu-info-update')!
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII='
const asset = { id: 'plugin:probe:one', label: 'Probe', pluginId: 'probe', image: png }
const platform = process.platform, execPath = process.execPath
const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
beforeEach(async () => {
  mock.dir = await mkdtemp(join(tmpdir(), 'appearance-test-'))
  mock.handlers.clear(); mock.listeners.clear(); vi.clearAllMocks(); mock.packaged = false
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform }); Object.defineProperty(process, 'execPath', { value: execPath })
  if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath)
  else Reflect.deleteProperty(process, 'resourcesPath')
  await rm(mock.dir, { recursive: true, force: true })
})
const update = (patch: unknown, owner?: string) => mock.handlers.get('appearance:update')!({ trusted: true }, patch, owner)
const initial = () => { const event = { returnValue: undefined }; mock.listeners.get('appearance:initial')!(event); return event.returnValue as any }
describe('first-boot splash', () => {
  afterEach(() => { vi.useRealTimers(); vi.mocked(WebContentsView).mockReset() })

  function windowStub(load = Promise.resolve()) {
    const web = Object.assign(new EventEmitter(), {
      loadFile: vi.fn(() => load), executeJavaScript: vi.fn(async (_code: string) => true),
      setWindowOpenHandler: vi.fn(), close: vi.fn(), isDestroyed: () => false,
    })
    const view = { webContents: web, setBounds: vi.fn(), setBackgroundColor: vi.fn() }
    vi.mocked(WebContentsView).mockImplementationOnce(function () { return view as unknown as WebContentsView })
    let visible = false, destroyed = false
    const win = Object.assign(new EventEmitter(), {
      getContentSize: () => [1200, 820], isDestroyed: () => destroyed,
      destroy: vi.fn(() => { visible = false; destroyed = true; win.emit('closed') }),
      show: vi.fn(() => { visible = true }), focus: vi.fn(), hide: () => { visible = false },
      isVisible: () => visible, isMinimized: () => false, loadFile: vi.fn(), loadURL: vi.fn(),
      webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), executeJavaScript: vi.fn(async (_code: string) => true) }),
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    })
    return { win, web }
  }

  function frame(load = Promise.resolve()) {
    const { win, web } = windowStub(load)
    const present = vi.fn(() => true)
    const splash = openFirstBootSplash(win as unknown as BrowserWindow, present)
    return { win, present, web, splash }
  }

  // Execute the startup and window code without importing unrelated services that touch the user's profile.
  async function boot(org = false, request?: 'look' | 'switch' | 'unreadable', skip?: 'development' | 'sandbox' | 'marked') {
    const source = (await readFile(join(__dirname, 'main.ts'), 'utf8')).replaceAll('\r\n', '\n')
    let offset = 0
    const part = (start: string, end: string) => {
      const i = source.indexOf(start, offset), j = source.indexOf(end, i)
      if (i < 0 || j < i) throw new Error(`Missing startup code near ${start}`)
      offset = j
      return source.slice(i, j)
    }
    const { code } = await transform([
      part("ipcMain.on('unitSwitch:launchLook'", '\n/**'),
      part("app.on('second-instance', (_e, argv, cwd)", '\n\n'),
      part('const syncQuitGate = createSyncQuitGate(', 'const quitGuards ='),
      part('function present(win:', 'function openUrlHandler('),
      part('function createMainFrame(', 'let appQuitStarted'),
      part('function showMainWindow(', '\n\n'),
      'const ready = ' + part('app.whenReady().then(async () => {', '\n'),
      part('  const showPrefetchSplash =', '    activeVaultHost.register('),
      part('    const off = (await loadConfig()).disabledBundles', '\n'),
      '}',
      part('  registerPtyIpc(isTrustedSender)', '  if (MACHINE_OWNER) restoreMiniWindows()'),
      part('  if (MACHINE_OWNER) createTray({', '    computerHistory: ch ?'),
      '  })',
      part('  registerSyncRecordsIpc()', '  // GPU'),
      part('  installHostTelemetry()', '\n\n'),
      part('let exitChain:', '  unitCompanion?.quitting()'),
      '})',
      ';({ done: ready, syncQuitGate })',
    ].join('\n'), { loader: 'ts', target: 'node20' })
    const { win, web } = windowStub()
    const ipcMain = Object.assign(new EventEmitter(), { handle: EventEmitter.prototype.on })
    const preload = vi.fn(() => {
      const event = { sender: win.webContents, returnValue: null }
      ipcMain.emit('unitSwitch:launchLook', event)
      return event.returnValue
    })
    win.loadFile.mockImplementation(preload)
    win.loadURL.mockImplementation(preload)
    const app = Object.assign(new EventEmitter(), {
      whenReady: async () => {}, getVersion: () => '1.1.0', getPath: () => mock.dir, isPackaged: skip !== 'development', quit: vi.fn(),
    })
    if (skip === 'marked') await writeFile(join(mock.dir, 'core-prefetch-version'), app.getVersion())
    let finish!: () => void, seeded!: () => void
    const network = new Promise<void>(resolve => { finish = resolve })
    const seeding = new Promise<void>(resolve => { seeded = resolve })
    const check = vi.fn(() => network), seed = vi.fn(() => seeding), reset = vi.fn(), ipc = vi.fn()
    const blocked = vi.fn(() => false)
    const id = '00000000-0000-4000-8000-000000000001'
    const pending = {
      nonce: 'move', from: org ? 'default' : id, to: org ? id : 'default', look: { forsion_theme: 'dark' },
      place: { bounds: { x: 0, y: 0, width: 1200, height: 820 }, state: 'normal' },
    }
    const post = (kind: 'look' | 'switch' | 'unreadable') => writeFile(join(mock.dir, 'unit-switch.json'),
      kind === 'unreadable' ? '{' : JSON.stringify({ schema: 1, at: Date.now(), ...pending, ...(kind === 'look' ? { nonce: 'open', place: null } : {}) }))
    if (request) await post(request)
    const target = createUnitSwitch({
      self: pending.to, registryFile: join(mock.dir, 'units.json'), log: vi.fn(), place: () => null,
      spawn: () => false, stopped: () => false, applyLook: vi.fn(), show: vi.fn(async () => {}), hide: vi.fn(), reappear: vi.fn(),
    })
    const unitSwitch = {
      ...target, pendingAtLaunch: vi.fn(target.pendingAtLaunch), takeAtLaunch: vi.fn(target.takeAtLaunch),
      arrive: vi.fn(target.arrive), listen: vi.fn(), receive: vi.fn(target.receive),
    }
    const companion = { closing: () => false, start: vi.fn(), windowChanged: vi.fn() }
    const create = vi.fn(function () { return win })
    const host = {
      app, ipcMain, join, __dirname, process: { platform: 'darwin', env: {}, uptime: () => 1 }, BrowserWindow: create,
      LOCAL_UNIT: org ? { marker: { org: true } } : null, LOCAL_UNIT_ARGS: {}, MACHINE_OWNER: !org,
      LOCAL_UNIT_QUIT_ARG: '--quit', LOCAL_UNIT_BACKGROUND_ARG: '--background', unitSecondInstance,
      forwardToDefaultUnit: vi.fn(), filesFromArgv: () => [], isForsionUrl: () => false,
      orgLockExit: { blocked, leaving: vi.fn(() => false) }, orgLock: { look: vi.fn() },
      unitSwitch, unitCompanion: companion, launchLook: null,
      QUIET_WINDOWS: false, SANDBOX: skip === 'sandbox' ? {} : null, PRODUCT: {}, MAIN_WINDOW_MIN_WIDTH: 640,
      isQuitting: false, mainWindow: null, mainRequested: false, hideMainOnLaunch: false,
      pendingSpaceWindows: [], pendingUnitWindows: [], bringBackHidden: vi.fn(),
      loadConfig: vi.fn(async () => ({ closeAction: 'tray' })), storedCloseAction: (a: string) => a,
      tabTitleBarOptions: () => ({}), watchTabTitleBar: vi.fn(), attachViewNavigation: vi.fn(),
      openUrlHandler: vi.fn(), hardenNav: vi.fn(), desktopWindows: () => ({ attachMain: vi.fn() }),
      telemetryStartup: { firstFrame: vi.fn() }, telemetry: { emit: vi.fn(), flushCounts: vi.fn() }, updateProps: vi.fn(),
      registerSyncRecordsIpc: vi.fn(), installHostTelemetry: vi.fn(), createTray: vi.fn<(opts: { quit(): void }) => void>(),
      createSyncQuitGate, createRendererQuitGateUi, quitGuards: { intercept: () => false, reset: vi.fn() },
      contentFlush: { quit: vi.fn(), reset: vi.fn() }, editorQuitSave: { quit: vi.fn(), reset: vi.fn() }, flushPendingSyncRecords: vi.fn(),
      prefetchOnFirstBoot: vi.fn(prefetchOnFirstBoot), openFirstBootSplash, corePluginUpdater: { check, snapshot: () => ({ items: [] }), reset },
      seedBuiltinBundles: seed, bundleSources: [], forsionHomeDir: () => mock.dir, registerPtyIpc: ipc, isTrustedSender: () => true,
    }
    const { done, syncQuitGate }: { done: Promise<void>; syncQuitGate: SyncQuitGate } = runInNewContext(code, host)
    await vi.waitFor(() => expect(skip ? seed : check).toHaveBeenCalledTimes(1))
    return { app, win, web, create, check, seed, reset, ipc, preload, blocked, host, pending, post, unitSwitch, companion, finish, seeded, done, syncQuitGate }
  }

  it('shows only the isolated view during prefetch and loads the application once after seeding and IPC', async () => {
    const b = await boot(false, 'look')
    expect(b.host.prefetchOnFirstBoot).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timeoutMs: 10_000 }))
    expect(b.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ show: false }))
    expect(b.create).toHaveBeenCalledBefore(b.check)
    expect(b.web.loadFile).toHaveBeenCalledTimes(1)
    expect(b.web.executeJavaScript.mock.calls[0][0]).toContain('"forsion_theme":"dark"')
    expect(b.win.show).toHaveBeenCalledTimes(1)
    expect(b.seed).not.toHaveBeenCalled()
    expect(b.preload).not.toHaveBeenCalled()
    b.finish()
    await vi.waitFor(() => expect(b.seed).toHaveBeenCalledTimes(1))
    expect(b.ipc).not.toHaveBeenCalled()
    expect(b.preload).not.toHaveBeenCalled()
    b.seeded()
    await b.done
    expect(b.seed).toHaveBeenCalledBefore(b.reset)
    expect(b.reset).toHaveBeenCalledBefore(b.ipc)
    expect(b.ipc).toHaveBeenCalledBefore(b.win.loadFile)
    expect(b.win.loadFile).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/index\.html$/), { query: { prefetchSplash: '1' } })
    expect(b.preload).toHaveBeenCalledTimes(1)
    expect(b.preload).toHaveReturnedWith(b.pending.look)
    expect(b.host.launchLook).toBeNull()
    b.win.emit('closed')
  })

  it.each(['development', 'sandbox', 'marked'] as const)('keeps the ordinary launch path for %s', async skip => {
    const b = await boot(false, undefined, skip)
    expect(b.create).not.toHaveBeenCalled()
    expect(b.check).not.toHaveBeenCalled()
    expect(b.app.listenerCount('activate')).toBe(0)
    b.seeded()
    await b.done
    b.win.emit('ready-to-show')
    expect(b.app.listenerCount('activate')).toBe(1)
    expect(b.blocked).not.toHaveBeenCalled()
    expect(b.web.loadFile).not.toHaveBeenCalled()
    expect(b.win.loadFile).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/index\.html$/))
  })

  it('receives a switch immediately while seeding a marked version without extra organization checks', async () => {
    const b = await boot(true, undefined, 'marked')
    await b.post('switch')
    b.app.emit('second-instance', {}, [], '')
    expect(b.unitSwitch.receive).toHaveBeenCalledTimes(1)
    expect(b.unitSwitch.pendingAtLaunch).not.toHaveBeenCalled()
    expect(b.blocked).toHaveBeenCalledTimes(1)
    b.seeded()
    await b.done
    b.win.emit('ready-to-show')
    expect(b.blocked).toHaveBeenCalledTimes(1)
    expect(b.unitSwitch.takeAtLaunch).toHaveBeenCalledTimes(1)
    expect(b.unitSwitch.arrive).not.toHaveBeenCalled()
    expect(b.ipc).toHaveBeenCalledBefore(b.create)
    expect(b.preload).toHaveBeenCalledBefore(b.unitSwitch.listen)
  })

  it.each(['pending', 'failed'] as const)('reveals a hidden window for a %s sync decision on tray quit', async state => {
    const b = await boot(false, undefined, 'marked')
    b.seeded()
    await b.done
    b.win.emit('ready-to-show')
    b.win.hide()
    vi.useFakeTimers()
    const sender = Object.assign(b.win.webContents, { id: 1, isDestroyed: b.win.isDestroyed, send: vi.fn() })
    b.host.ipcMain.emit('remotesync:quitGate:subscribe', { sender }, true)
    b.syncQuitGate.add(async () => ({ state, pending: 1, failed: [] }))
    b.app.quit.mockImplementation(() => b.app.emit('before-quit', { preventDefault: vi.fn() }))
    b.host.createTray.mock.calls[0][0].quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.host.isQuitting).toBe(true)
    expect(sender.send).toHaveBeenCalledWith('remotesync:quitGate', { open: true, result: { state, pending: 1, failed: [] } })
    expect(b.win.isVisible()).toBe(true)
    b.host.ipcMain.emit('remotesync:quitGate:answer', { sender }, state === 'pending' ? 'cancel' : 'quit')
    await vi.advanceTimersByTimeAsync(0)
    expect(b.host.isQuitting).toBe(state === 'failed')
    b.win.hide()
    b.app.emit('activate')
    expect(b.win.isVisible()).toBe(state === 'pending')
  })

  it.each(['loadConfig', 'installHostTelemetry'] as const)('releases the visible splash and propagates an error in %s', async stage => {
    const b = await boot()
    expect(b.win.isVisible()).toBe(true)
    const error = new Error('unavailable')
    if (stage === 'loadConfig') b.host.loadConfig.mockRejectedValueOnce(error)
    else b.host.installHostTelemetry.mockImplementation(() => { throw error })
    b.finish()
    await vi.waitFor(() => expect(b.seed).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()
    b.seeded()
    await expect(b.done).rejects.toBe(error)
    expect(b.web.close).toHaveBeenCalledTimes(1)
    expect(b.win.contentView.removeChildView).toHaveBeenCalledTimes(1)
    expect(b.win.listenerCount('resize')).toBe(0)
    expect(b.win.listenerCount('closed')).toBe(0)
    expect(b.win.webContents.listenerCount('will-navigate')).toBe(0)
    expect(b.win.webContents.listenerCount('dom-ready')).toBe(0)
    expect(b.web.listenerCount('will-navigate')).toBe(0)
    expect(b.web.listenerCount('render-process-gone')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    if (stage === 'loadConfig') {
      expect(b.win.isDestroyed()).toBe(true)
      expect(b.app.listenerCount('activate')).toBe(0)
      b.app.emit('second-instance', {}, [], '')
      expect(b.win.show).toHaveBeenCalledTimes(1)
      expect(b.preload).not.toHaveBeenCalled()
    }
  })

  it('keeps the splash hidden on an unreadable request and retries at main window startup', async () => {
    const b = await boot(true, 'unreadable')
    b.app.emit('second-instance', {}, [], '')
    expect(b.host.mainRequested).toBe(false)
    expect(b.win.show).not.toHaveBeenCalled()
    expect(await readFile(join(mock.dir, 'unit-switch.json'), 'utf8')).toBe('{')
    await b.post('switch')
    b.finish(); b.seeded()
    await b.done
    b.win.emit('ready-to-show')
    expect(b.win.show).not.toHaveBeenCalled()
    expect(b.unitSwitch.arrive).toHaveBeenCalledExactlyOnceWith(b.pending)
  })

  it('refuses a claimed switch if startup fails before the window can take over', async () => {
    const b = await boot(true, 'switch')
    await b.post('look')
    const error = new Error('unavailable')
    b.host.loadConfig.mockRejectedValueOnce(error)
    b.finish(); b.seeded()
    await expect(b.done).rejects.toBe(error)
    expect(b.preload).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(join(mock.dir, 'unit-switch-reply.json'), 'utf8'))).toMatchObject({ nonce: 'move', shown: false })
    expect(JSON.parse(await readFile(join(mock.dir, 'unit-switch.json'), 'utf8'))).toMatchObject({ nonce: 'open' })
  })

  it('leaves a pending position handoff hidden until the destination takes over', async () => {
    const b = await boot(true, 'switch')
    expect(b.create).not.toHaveBeenCalled()
    expect(b.web.loadFile).not.toHaveBeenCalled()
    b.finish(); b.seeded()
    await b.done
    b.win.emit('ready-to-show')
    expect(b.win.show).not.toHaveBeenCalled()
    expect(b.preload).toHaveReturnedWith(b.pending.look)
    expect(b.unitSwitch.arrive).toHaveBeenCalledExactlyOnceWith(b.pending)
  })

  it.each([true, false])('leaves a second-instance switch for the launch preload (organization %s)', async org => {
    const b = await boot(org)
    await b.post('switch')
    b.app.emit('second-instance', {}, [], '')
    expect(b.unitSwitch.receive).not.toHaveBeenCalled()
    expect(b.unitSwitch.takeAtLaunch).not.toHaveBeenCalled()
    expect(b.unitSwitch.arrive).not.toHaveBeenCalled()
    await b.post('look')
    b.app.emit('second-instance', {}, [], '')
    b.finish(); b.seeded()
    await b.done
    expect(b.unitSwitch.takeAtLaunch).toHaveBeenCalledTimes(1)
    expect(b.preload).toHaveReturnedWith(b.pending.look)
    expect(b.unitSwitch.arrive).toHaveBeenCalledExactlyOnceWith(b.pending)
    expect(b.win.isVisible()).toBe(false)
    await b.unitSwitch.arrive.mock.results[0].value
    expect(JSON.parse(await readFile(join(mock.dir, 'unit-switch-reply.json'), 'utf8'))).toMatchObject({ nonce: 'move', shown: true })
  })

  it('restores a dismissed splash on activation without loading the application early', async () => {
    const b = await boot()
    b.win.emit('close', { preventDefault: vi.fn() })
    await vi.waitFor(() => expect(b.win.isVisible()).toBe(false))
    b.app.emit('activate')
    expect(b.win.isVisible()).toBe(true)
    expect(b.win.loadFile).not.toHaveBeenCalled()
    b.finish(); b.seeded()
    await b.done
    expect(b.create).toHaveBeenCalledTimes(1)
    b.win.emit('closed')
  })

  it.each([
    { duringCheck: true, connected: true }, { duringCheck: true, connected: false },
    { duringCheck: false, connected: true },
  ])('defers closing the organization splash until the owner can connect %o', async ({ duringCheck, connected }) => {
    const b = await boot(true)
    const client = { start: vi.fn(), up: vi.fn(() => false), send: vi.fn(), dispose: vi.fn() }
    vi.mocked(createUnitLinkClient).mockReturnValueOnce(client)
    const companion = createUnitSideCompanion({
      unitId: '00000000-0000-4000-8000-000000000001', registryFile: mock.dir, background: false,
      mainVisible: b.win.isVisible, unitSwitch: b.unitSwitch as unknown as UnitSwitch, quit: b.app.quit,
      post: vi.fn(), showMain: vi.fn(), handOver: vi.fn(), hideMain: b.win.hide, dock: vi.fn(),
      log: vi.fn(), applyLook: vi.fn(), recheckOrg: vi.fn(), idle: async () => true,
    })
    b.companion.start.mockImplementation(companion.start)
    b.companion.closing = companion.closing
    const preventDefault = vi.fn()
    if (duringCheck) {
      b.win.emit('close', { preventDefault })
      expect(b.app.quit).not.toHaveBeenCalled()
      expect(b.win.isVisible()).toBe(false)
    }
    b.finish()
    await vi.waitFor(() => expect(b.seed).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()
    b.seeded()
    await b.done
    if (!duringCheck) b.win.emit('close', { preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    b.win.emit('ready-to-show')
    expect(b.win.isVisible()).toBe(false)
    expect(client.start).toHaveBeenCalledTimes(1)
    expect(b.app.quit).not.toHaveBeenCalled()
    client.up.mockReturnValue(connected)
    if (connected) vi.mocked(createUnitLinkClient).mock.calls[0][0].onUp()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(b.app.quit).toHaveBeenCalledTimes(connected ? 0 : 1)
    b.win.emit('closed')
  })

  it('checks for a lock after dismissal without requesting a visible lock window', async () => {
    const b = await boot(true)
    b.win.emit('close', { preventDefault: vi.fn() })
    b.blocked.mockClear()
    b.host.orgLockExit.leaving.mockReturnValue(true)
    b.finish(); b.seeded()
    await b.done
    expect(b.host.orgLock.look).toHaveBeenCalled()
    expect(b.blocked).not.toHaveBeenCalled()
    expect(b.preload).not.toHaveBeenCalled()
    b.win.emit('closed')
  })

  it.each(['prefetch', 'seeding', 'registration', 'quit'])('does not load a locked or quitting Unit during %s', async stage => {
    const b = await boot(true)
    if (stage === 'seeding') {
      b.finish()
      await vi.waitFor(() => expect(b.seed).toHaveBeenCalledTimes(1))
    }
    if (stage === 'registration') b.ipc.mockImplementation(() => b.blocked.mockReturnValue(true))
    else if (stage === 'quit') b.host.isQuitting = true
    else b.blocked.mockReturnValue(true)
    b.finish(); b.seeded()
    await b.done
    if (stage === 'prefetch' || stage === 'quit') expect(b.seed).not.toHaveBeenCalled()
    expect(b.preload).not.toHaveBeenCalled()
    expect(b.unitSwitch.takeAtLaunch).not.toHaveBeenCalled()
    expect(b.web.close).toHaveBeenCalledTimes(1)
    expect(b.win.isDestroyed()).toBe(true)
  })

  it('paints the saved appearance without a preload or application entry, then detaches once', async () => {
    await writeFile(join(mock.dir, 'startup-appearance.json'), JSON.stringify({ version: 1, animation: 'none' }))
    await registerStartupAppearance(() => true)
    const { win, present, web, splash } = frame()
    expect(present).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(present).toHaveBeenCalledTimes(1))
    const prefs = vi.mocked(WebContentsView).mock.calls[0][0]?.webPreferences
    expect(prefs).toMatchObject({ nodeIntegration: false, sandbox: true, contextIsolation: true })
    expect(prefs).not.toHaveProperty('preload')
    expect(web.loadFile).toHaveBeenCalledTimes(1)
    expect(web.loadFile).toHaveBeenCalledWith(expect.stringMatching(/firstBoot\.html$/))
    expect(web.executeJavaScript.mock.calls[0][0]).toContain('"animation":"none"')
    expect(win.webContents.executeJavaScript).not.toHaveBeenCalled()
    const navigation = { preventDefault: vi.fn() }
    win.webContents.emit('will-navigate', navigation)
    expect(navigation.preventDefault).toHaveBeenCalledTimes(1)
    expect(splash.shown()).toBe(true)
    expect(splash.handoff(false)).toBe(true)
    expect(win.webContents.listenerCount('will-navigate')).toBe(0)
    win.webContents.emit('dom-ready')
    await vi.waitFor(() => expect(web.close).toHaveBeenCalledTimes(1))
    expect(win.contentView.removeChildView).toHaveBeenCalledTimes(1)
    expect(win.listenerCount('resize')).toBe(0)
  })

  it('drops the splash when a hidden launch takes over and leaves no pending reveal', async () => {
    await registerStartupAppearance(() => true)
    const { win, splash, web } = frame()
    await vi.waitFor(() => expect(splash.shown()).toBe(true))
    expect(splash.handoff(true)).toBe(false)
    expect(splash.shown()).toBe(false)
    expect(win.webContents.listenerCount('dom-ready')).toBe(0)
    expect(web.close).toHaveBeenCalledTimes(1)
  })

  it('skips the duplicate animation only for the initial handoff and clears the flag before reload', () => {
    const html = startupAppearanceHtml().transformIndexHtml('<!-- forsion-startup-runtime -->')
    const run = new Function('window', 'document', 'location', 'history', html.slice(8, -9))
    const remove = vi.fn(), replaceState = vi.fn()
    const search = '?prefetchSplash=1'
    const href = 'file:///app/index.html'
    run({}, { getElementById: () => ({ remove }) }, { protocol: 'file:', search, href: href + search }, { state: null, replaceState })
    expect(remove).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledWith(null, '', href)
  })

  it('never presents a late frame after a fast check, failed load or close', async () => {
    for (const outcome of ['fast', 'failed', 'closed']) {
      let finish!: () => void
      const { win, present, web, splash } = frame(new Promise<void>((resolve, reject) => {
        finish = outcome === 'failed' ? () => reject(new Error('unavailable')) : resolve
      }))
      if (outcome === 'fast') expect(splash.handoff(false)).toBe(false)
      if (outcome === 'closed') win.emit('closed')
      finish()
      await new Promise(resolve => setImmediate(resolve))
      expect(splash.handoff(false)).toBe(false)
      expect(present).not.toHaveBeenCalled()
      expect(web.close).toHaveBeenCalledTimes(1)
    }
  })

  function splashPage() {
    const html = startupAppearanceHtml().splashDocument()
    expect(html).not.toMatch(/<script[^>]+(src=|type="module")|ipcRenderer|\.invoke\(/)
    expect(html).toContain('window.FORSION_CRANE=')
    expect(html).toContain('window.FORSION_APP_VERSION=')
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
    expect(scripts).toHaveLength(2)
    const page = new Window()
    const document = page.document
    document.body.innerHTML = html.split('<body>')[1].split('<script>')[0]
    const storage = { getItem: (key: string) => ({ forsion_theme: 'light', forsion_theme_lang: 'zhi' } as Record<string, string>)[key] ?? null, setItem: vi.fn() }
    const raf = (fn: () => void) => setTimeout(fn, 16)
    const context = {
      window: { localStorage: storage }, document, location: { protocol: 'file:', search: '' }, URLSearchParams,
      Date, setTimeout, clearTimeout, requestAnimationFrame: raf, cancelAnimationFrame: clearTimeout,
      innerWidth: 1200, innerHeight: 820, matchMedia: () => ({ matches: false }),
    }
    for (const script of scripts) runInNewContext(script, context)
    const run = (code: string) => runInNewContext(code, context)
    return { document, storage, run, raf, page }
  }

  it('keeps the complete artwork until handoff and fades only after the application paints', async () => {
    await registerStartupAppearance(() => true)
    vi.useFakeTimers()
    const { document, run, raf, page } = splashPage()
    const { win, present, web, splash } = frame()
    web.executeJavaScript.mockImplementation(run)
    const root = { firstChild: false }
    win.webContents.executeJavaScript.mockImplementation((code: string) => runInNewContext(code, {
      document: { getElementById: () => root }, performance, requestAnimationFrame: raf,
    }))
    await vi.advanceTimersByTimeAsync(12_100)
    expect(present).toHaveBeenCalledTimes(1)
    const art = document.getElementById('tangu-splash')
    expect(art?.getAttribute('data-scene')).toBe('crane')
    expect(art?.hasAttribute('data-waiting')).toBe(false)
    expect(art?.classList.contains('out')).toBe(false)
    expect(splash.handoff(false)).toBe(true)
    win.webContents.emit('dom-ready')
    await vi.advanceTimersByTimeAsync(100)
    expect(art?.classList.contains('out')).toBe(false)
    root.firstChild = true
    await vi.advanceTimersByTimeAsync(160)
    expect(art?.classList.contains('out')).toBe(true)
    expect(web.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(document.getElementById('tangu-splash')).toBeNull()
    expect(web.close).toHaveBeenCalledTimes(1)
    page.close()
  })

  it('previews a transferred look without migrating storage and respects disabled artwork', async () => {
    vi.useFakeTimers()
    const { document, storage, run, page } = splashPage()
    const paint = run('window.paintSplash({initial:{version:1, showSplash:false}}, {forsion_theme:"dark"})')
    await vi.advanceTimersByTimeAsync(64)
    expect(await paint).toBe(true)
    expect(document.documentElement.dataset).toMatchObject({ mode: 'dark', skin: 'zhi' })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(document.getElementById('tangu-splash')).toBeNull()
    expect(await run('window.finishSplash()')).toBe(true)
    page.close()
  })

  it('releases a stuck handoff once even when the main page never becomes ready', async () => {
    await registerStartupAppearance(() => true)
    vi.useFakeTimers()
    const { win, web, splash } = frame()
    await vi.advanceTimersByTimeAsync(0)
    expect(splash.handoff(false)).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(web.close).toHaveBeenCalledTimes(1)
    expect(win.webContents.listenerCount('dom-ready')).toBe(0)
    win.emit('closed')
    expect(web.close).toHaveBeenCalledTimes(1)
  })
})

describe('desktop appearance persistence and OS icon', () => {
  it.each([true, false])('checks visibility after paint without assuming a hidden launch is shown (%s)', async (visible) => {
    await registerStartupAppearance(() => true)
    const win = Object.assign(new EventEmitter(), { isVisible: vi.fn(() => false), isDestroyed: () => false })
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(win as unknown as BrowserWindow)
    const ack = mock.handlers.get('appearance:shown')!({ sender: {} })
    const resolved = vi.fn()
    void ack.then(resolved)
    win.emit('ready-to-show')
    win.isVisible.mockReturnValue(visible)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(resolved).toHaveBeenCalledTimes(visible ? 1 : 0)
    expect(win.listenerCount('show')).toBe(visible ? 0 : 1)
    if (!visible) win.emit('show')
    expect(await ack).toBeGreaterThan(0)
  })
  it('reconciles packaged Windows shortcuts before startup continues', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mock.packaged = true
    ;(process as any).resourcesPath = mock.dir
    let finish: () => void = () => {}
    mock.keepWindows.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    let ready = false
    const initializing = registerStartupAppearance(() => true).then(() => { ready = true })
    await vi.waitFor(() => expect(mock.keepWindows).toHaveBeenCalledWith(expect.objectContaining({
      appId: 'com.forsion.tangu-desktop2',
      folders: expect.arrayContaining(['redirected-programs', 'taskbar', 'implicit-taskbar']),
    }), null, expect.any(Function), 256, true))
    expect(ready).toBe(false)
    finish()
    await initializing
    expect(ready).toBe(true)
  })
  it('trusts the GPU compositing status only after the GPU process has reported', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await registerStartupAppearance(() => true)
    const ask = () => { const event = { returnValue: undefined as unknown }; mock.listeners.get('appearance:softwareRendering')!(event); return event.returnValue }
    // Chromium reports every feature as disabled until then: a hardware-accelerated machine must not look like software.
    expect(ask()).toBe(false)
    gpuReports()
    expect(ask()).toBe(true)
    mock.gpu.mockReturnValue({ gpu_compositing: 'enabled' })
    expect(ask()).toBe(false)
    mock.gpu.mockReturnValue({} as any)
    expect(ask()).toBe(false)
  })
  it('reads current native reduced motion independently of saved artwork preferences', async () => {
    await registerStartupAppearance(() => true)
    const event = { returnValue: undefined as unknown }
    mock.animation.mockReturnValueOnce({ prefersReducedMotion: true })
    mock.listeners.get('appearance:reducedMotion')!(event)
    expect(event.returnValue).toBe(true)
    mock.listeners.get('appearance:reducedMotion')!(event)
    expect(event.returnValue).toBe(false)
    expect(initial()).not.toHaveProperty('prefersReducedMotion')
  })
  it('serializes concurrent patches, persists across launches and resets the macOS Dock', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    await registerStartupAppearance((event: any) => event.trusted)
    await Promise.all([update({ icon: asset }), update({ animation: 'spin' })])
    expect(initial()).toMatchObject({ icon: asset, animation: 'spin' })
    expect(mock.dock).toHaveBeenLastCalledWith(expect.objectContaining({ tag: png }))
    expect(JSON.parse(await readFile(join(mock.dir, 'startup-appearance.json'), 'utf8'))).toMatchObject({ icon: asset, animation: 'spin' })
    await registerStartupAppearance(() => true)
    expect(initial().icon).toEqual(asset)
    await update({}, 'different-plugin')
    expect(initial().icon).toEqual(asset)
    await update({}, 'probe')
    expect(initial().icon).toBeNull()
    expect(mock.dock).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'default' }))
  })
  it('sets existing and future Windows window icons and rejects untrusted or malformed writes', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await registerStartupAppearance((event: any) => event.trusted)
    expect(() => mock.handlers.get('appearance:update')!({}, { showSplash: false })).toThrow('Untrusted')
    await expect(update({ icon: { ...asset, image: 'data:image/png;base64,aGVsbG8=' } })).rejects.toThrow('Invalid native icon')
    expect(initial().icon).toBeNull()
    await update({ icon: asset })
    expect(mock.windowIcon).toHaveBeenLastCalledWith(expect.objectContaining({ tag: png }))
    const setIcon = vi.fn()
    mock.listeners.get('browser-window-created')!({}, { setIcon })
    expect(setIcon).toHaveBeenCalledWith(expect.objectContaining({ tag: png }))
    await update({ nativeIcon: false })
    expect(mock.windowIcon).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'default' }))
    expect(mock.dock).not.toHaveBeenCalled()
  })
  it('retains the folder Unit main window icon when general appearance is reapplied', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const setWindowIcon = await registerStartupAppearance(() => true)
    const win = { isDestroyed: () => false, setIcon: vi.fn(), webContents: { send: mock.send } }
    const peer = { ...win, setIcon: vi.fn() }
    const unitIcon = { isEmpty: () => false } as Electron.NativeImage
    setWindowIcon(win as unknown as BrowserWindow, unitIcon)
    vi.mocked(BrowserWindow.getAllWindows)
      .mockReturnValue([win, peer] as unknown as BrowserWindow[])
    try {
      await update({ icon: asset })
      expect(win.setIcon).toHaveBeenLastCalledWith(unitIcon)
      expect(peer.setIcon).toHaveBeenLastCalledWith(expect.objectContaining({ tag: png }))
    } finally {
      vi.mocked(BrowserWindow.getAllWindows).mockReset()
    }
  })
  it('hands the icon to the system in packaged builds only: at launch, on every change, and back to default', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    Object.defineProperty(process, 'execPath', { value: '/Applications/Forsion.app/Contents/MacOS/Forsion' })
    await registerStartupAppearance(() => true)
    await update({ icon: asset })
    expect(mock.keepMac).not.toHaveBeenCalled() // development: the bundle is Electron's own
    mock.packaged = true
    ;(process as any).resourcesPath = mock.dir
    await registerStartupAppearance(() => true)
    const last = async () => { await vi.waitFor(() => expect(mock.keepMac).toHaveBeenCalled()); const call = mock.keepMac.mock.calls.at(-1) as any[]; mock.keepMac.mockClear(); return call }
    let [target, key, image] = await last()
    expect(target).toEqual({ bundle: resolve('/Applications/Forsion.app'), dir: mock.dir })
    expect(key).toBe(png)
    expect(image().toString()).toBe(png)
    await update({ nativeIcon: false })
    expect((await last())[1]).toBeNull()
    await update({ nativeIcon: true })
    expect((await last())[1]).toBe(png)
    await update({ icon: null })
    expect((await last())[1]).toBeNull()

    Object.defineProperty(process, 'platform', { value: 'win32' })
    Object.defineProperty(process, 'execPath', { value: 'C:/Forsion/Forsion.exe' })
    await update({ icon: asset })
    await vi.waitFor(() => expect(mock.keepWindows).toHaveBeenCalled())
    ;[target, key] = mock.keepWindows.mock.calls.at(-1) as any[]
    expect(target).toMatchObject({ shell: { tag: 'shell' }, exe: 'C:/Forsion/Forsion.exe', dir: mock.dir })
    expect(target.folders.length).toBeGreaterThanOrEqual(3)
    expect(key).toBe(png)
    expect(mock.keepMac).not.toHaveBeenCalled()
  })
  it('a folder Unit or plugin sandbox (not the machine owner) never writes the shared app icon', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    Object.defineProperty(process, 'execPath', { value: '/Applications/Forsion.app/Contents/MacOS/Forsion' })
    mock.packaged = true
    ;(process as any).resourcesPath = mock.dir
    for (const role of [{ pluginSandbox: false, folderUnitId: '00000000-0000-4000-8000-000000000001' }, { pluginSandbox: true, folderUnitId: null }]) {
      setHostRole({ orgUnit: false, ...role })
      try {
        await registerStartupAppearance(() => true)
        await update({ icon: asset })
        await new Promise((r) => setTimeout(r, 20))
        expect(mock.keepMac).not.toHaveBeenCalled()
        expect(mock.dock).toHaveBeenCalled() // 这一份自己的 Dock 图标照换
      } finally { setHostRole({ pluginSandbox: false, folderUnitId: null, orgUnit: false }) }
    }
  })
  it('recovers a damaged startup file without blocking application startup', async () => {
    await writeFile(join(mock.dir, 'startup-appearance.json'), '{bad')
    await registerStartupAppearance(() => true)
    expect(initial().icon).toBeNull()
  })
})
