import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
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
  function frame(load = Promise.resolve()) {
    const web = Object.assign(new EventEmitter(), {
      loadFile: vi.fn(() => load), executeJavaScript: vi.fn(async (_code: string) => true),
      setWindowOpenHandler: vi.fn(), close: vi.fn(), isDestroyed: () => false,
    })
    const view = { webContents: web, setBounds: vi.fn(), setBackgroundColor: vi.fn() }
    vi.mocked(WebContentsView).mockImplementationOnce(function () { return view as unknown as WebContentsView })
    const win = Object.assign(new EventEmitter(), {
      getContentSize: () => [1200, 820], isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), { executeJavaScript: vi.fn(async () => true) }),
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    })
    const present = vi.fn(() => true)
    const splash = openFirstBootSplash(win as unknown as BrowserWindow, present)
    return { win, present, web, splash }
  }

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

  it('ships just the theme and inline artwork with a read-only theme lookup', () => {
    const html = startupAppearanceHtml().splashDocument()
    expect(html).not.toMatch(/<script[^>]+(src=|type="module")|ipcRenderer|\.invoke\(/)
    expect(html).toContain('window.FORSION_CRANE=')
    expect(html).toContain('window.FORSION_APP_VERSION=')
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
    expect(scripts).toHaveLength(2)
    const storage = { getItem: (key: string) => ({ forsion_theme: 'dark', forsion_theme_lang: 'zhi' } as Record<string, string>)[key] ?? null, setItem: vi.fn() }
    const root = { dataset: {}, classList: { add: vi.fn() }, style: {} }
    const host = { localStorage: storage }
    for (const script of scripts) new Function('window', 'document', 'location', script)(host, { documentElement: root }, { search: '' })
    expect(root.dataset).toMatchObject({ mode: 'dark', skin: 'zhi' })
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(host).toHaveProperty('paintSplash')
    expect(host).toHaveProperty('finishSplash')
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
