import { app, BrowserWindow, ipcMain, nativeImage, shell, systemPreferences } from 'electron'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createSerialQueue, writePrivateJson } from './configWrite'
import { DEFAULT_APPEARANCE, parseAppearance, patchAppearance, type StartupAppearance } from '../shared/startupAppearance'
import { roundIconBitmap } from '../shared/iconShape'
import { keepMacIcon, keepWindowsIcon, windowsProgramsFolders, windowsTaskbarFolders } from './systemIcon'
import { PRODUCT } from './product'
import { isMachineOwner } from './hostRole'

// Until the GPU process has reported, Chromium answers "disabled" for every feature, so asking early made
// hardware-accelerated machines look like software rendering. Registered at import: the report can beat `ready`.
let gpuReported = false
app.on('gpu-info-update', () => { gpuReported = true })

/** Initialized before any windows/preloads. One serialized writer for every app window. */
export async function registerStartupAppearance(isTrusted: (e: Electron.IpcMainInvokeEvent) => boolean): Promise<(win: BrowserWindow, icon: Electron.NativeImage) => void> {
  const file = join(app.getPath('userData'), 'startup-appearance.json')
  const defaultIcon = nativeImage.createFromPath(app.isPackaged ? join(process.resourcesPath, 'tray.png') : join(__dirname, '../../build/icon.png'))
  const load = async () => parseAppearance(JSON.parse(await readFile(file, 'utf8')))
  // First launch has no file. On other read failures, use defaults for display
  // and leave the saved preferences and system icon alone.
  let known = true
  let state: StartupAppearance = { ...DEFAULT_APPEARANCE }
  try { state = await load() } catch (error) { known = (error as NodeJS.ErrnoException)?.code === 'ENOENT' }
  const decode = (value: StartupAppearance): Electron.NativeImage => {
    if (!value.icon) return defaultIcon
    // Bound PNG dimensions before native decoding (a tiny compressed file can be enormous).
    const bytes = Buffer.from(value.icon.image.slice('data:image/png;base64,'.length), 'base64')
    if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes.readUInt32BE(16) < 1 || bytes.readUInt32BE(20) < 1
      || bytes.readUInt32BE(16) > 512 || bytes.readUInt32BE(20) > 512) throw new Error('Invalid native icon')
    const icon = nativeImage.createFromDataURL(value.icon.image)
    const size = icon.getSize()
    if (icon.isEmpty() || size.width > 512 || size.height > 512) throw new Error('Invalid native icon')
    if (!value.nativeIcon) return defaultIcon
    // Also cover previously saved square icons without rewriting the user's preference.
    const bitmap = icon.toBitmap({ scaleFactor: 1 })
    roundIconBitmap(bitmap, size.width, size.height)
    return nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height, scaleFactor: 1 })
  }
  let activeIcon = defaultIcon
  try { activeIcon = decode(state) } catch { known = false; state = { ...state, icon: null } }
  const windowIcons = new WeakMap<BrowserWindow, Electron.NativeImage>()
  const applyWindowIcon = (win: BrowserWindow): void => {
    const icon = windowIcons.get(win) ?? activeIcon
    if (!icon.isEmpty()) win.setIcon(icon)
  }
  const apply = (): void => {
    if (process.platform === 'darwin') {
      if (!activeIcon.isEmpty()) app.dock?.setIcon(activeIcon)
    } else for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) applyWindowIcon(win)
  }
  // The icon set above dies with the process: the same picture also goes to the system (see systemIcon.ts), again on
  // every launch because an update undoes it. Packaged builds only — in development the bundle is Electron's own.
  let keeping: Promise<void> = Promise.resolve()
  let programs: Promise<string[]> | undefined
  const keep = (initial = false): void => {
    // 插件沙箱 / 文件夹 Unit 是同一个安装包另起的一份:它们的设置页改图标不能写到整机那份 .app / 快捷方式上
    if (!app.isPackaged || !isMachineOwner()) return
    const icon = state.icon && state.nativeIcon ? activeIcon : null
    const key = icon ? state.icon!.image : null
    const dir = app.getPath('userData')
    keeping = keeping.then(async () => {
      if (process.platform === 'darwin') {
        const bundle = resolve(process.execPath, '../../..')
        if (bundle.endsWith('.app')) await keepMacIcon({ bundle, dir }, key, () => icon!.toPNG())
      } else if (process.platform === 'win32') {
        const roaming = app.getPath('appData')
        programs ??= windowsProgramsFolders(roaming)
        const size = Math.min(256, icon?.getSize().width ?? 256)
        await keepWindowsIcon({
          shell, exe: process.execPath, dir, appId: PRODUCT.appId,
          folders: [
            app.getPath('desktop'), ...await programs, ...await windowsTaskbarFolders(roaming),
            // Installed for all users: usually not writable from here, and then left as they are.
            ...(process.env.PUBLIC ? [join(process.env.PUBLIC, 'Desktop')] : []),
          ],
        }, key, () => (icon!.getSize().width > size ? icon!.resize({ width: size, height: size }) : icon!).toPNG(), size, initial)
      }
    }).catch((error) => console.error('[appearance] System icon not saved', error))
  }
  apply()
  if (known) keep(true)
  // Electron may recreate a legacy Start menu link when initializing notifications.
  if (process.platform === 'win32') await keeping
  app.on('browser-window-created', (_event, win) => {
    if (process.platform !== 'darwin') applyWindowIcon(win)
  })
  // Read-only public visual data, also available in preload before its page has a URL.
  ipcMain.on('appearance:initial', (event) => { event.returnValue = state })
  ipcMain.on('appearance:reducedMotion', (event) => {
    event.returnValue = systemPreferences.getAnimationSettings().prefersReducedMotion
  })
  ipcMain.on('appearance:softwareRendering', (event) => {
    event.returnValue = process.platform === 'win32' && gpuReported && /^(disabled|unavailable)/.test(String(app.getGPUFeatureStatus().gpu_compositing))
  })
  // The window is created hidden and shown after its first paint; the splash counts its minimum stay from then.
  ipcMain.handle('appearance:shown', (event) => new Promise<number>((resolve) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isVisible()) return resolve(0)
    const shown = () => {
      win.removeListener('show', shown)
      win.removeListener('ready-to-show', afterPaint)
      resolve(Date.now())
    }
    // An occluded macOS window can become visible via showInactive without a show event.
    // Check after the main window's ready listeners run. A hidden launch still waits for show.
    const afterPaint = () => setImmediate(() => {
      if (!win.isDestroyed() && win.isVisible()) shown()
    })
    win.once('show', shown)
    win.once('ready-to-show', afterPaint)
  }))
  const serialize = createSerialQueue()
  ipcMain.handle('appearance:update', (event, patch, clearPlugin?: string) => {
    if (!isTrusted(event)) throw new Error('Untrusted appearance request')
    return serialize(async () => {
      // Retry inside the queue so a partial edit preserves the recovered preferences.
      const current = known ? state : await load()
      if (clearPlugin && current.icon?.pluginId !== clearPlugin && current.splash?.pluginId !== clearPlugin) return current
      const next = clearPlugin ? {
        ...current,
        icon: current.icon?.pluginId === clearPlugin ? null : current.icon,
        splash: current.splash?.pluginId === clearPlugin ? null : current.splash,
      } : patchAppearance(current, patch)
      const icon = decode(next)
      await writePrivateJson(file, next)
      state = next
      known = true
      activeIcon = icon
      apply()
      keep()
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('appearance:changed', state)
      return state
    })
  })
  return (win, icon) => {
    if (win.isDestroyed()) return
    windowIcons.set(win, icon)
    applyWindowIcon(win)
  }
}
