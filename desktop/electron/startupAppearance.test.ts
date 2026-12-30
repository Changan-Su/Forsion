import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { BrowserWindow } from 'electron'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  it.each([
    ['broken JSON', '{bad'],
    ['unknown version', JSON.stringify({ version: 2 })],
    ['invalid settings', JSON.stringify({ version: 1, nativeIcon: 'no' })],
    ['undecodable icon', JSON.stringify({ version: 1, icon: { ...asset, image: 'data:image/png;base64,aGVsbG8=' } })],
  ])('starts with %s without resetting shortcuts or overwriting preferences', async (_reason, contents) => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mock.packaged = true
    ;(process as any).resourcesPath = mock.dir
    const file = join(mock.dir, 'startup-appearance.json')
    await writeFile(file, contents)
    await registerStartupAppearance(() => true)
    expect(initial().icon).toBeNull()
    expect(mock.keepWindows).not.toHaveBeenCalled()
    await expect(update({ showSplash: false })).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe(contents)
    expect(mock.keepWindows).not.toHaveBeenCalled()
  })
  it('retries an unreadable profile before merging a later change', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mock.packaged = true
    ;(process as any).resourcesPath = mock.dir
    const file = join(mock.dir, 'startup-appearance.json')
    await mkdir(file)
    await registerStartupAppearance(() => true)
    expect(mock.keepWindows).not.toHaveBeenCalled()
    await rm(file, { recursive: true })
    await writeFile(file, JSON.stringify({ version: 1, icon: asset, animation: 'spin', nativeIcon: true }))
    await update({ showSplash: false })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ icon: asset, animation: 'spin', showSplash: false })
    expect(mock.keepWindows).toHaveBeenCalledWith(expect.anything(), png, expect.any(Function), 1, false)
  })
})
