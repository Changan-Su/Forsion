/** Wires `ctx.clipboard` to Electron: IPC, the first-time dialog, clipboard writes, window lookups. Rules live in service.ts. */
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, systemPreferences, webContents, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { CLIPBOARD_CHANNELS } from '../../shared/pluginClipboard'
import { FIELD_PROBE } from '../dictation/fieldProbe'
import { createMacDriver } from '../dictation/macDriver'
import { defineMainMessages, mt } from '../mainI18n'
import { createClipboardService, type ClipboardService } from './service'
import { createClipboardWatcher } from './watcher'
import { createWinPaste } from './winPaste'

defineMainMessages({
  'main.clipboard.confirm.message': { zh: '允许「{name}」记录你复制的内容吗？', en: 'Allow "{name}" to record what you copy?' },
  'main.clipboard.confirm.detail': {
    zh: '在任何应用里复制的文字、图片和文件位置，它都会收到。应用标成「别记」的内容（比如密码管理器里的密码）不会交给它。随时可以在设置 → 插件里收回。',
    en: 'It will receive the text, images and file locations you copy in any app. Content an app marks as private, such as passwords from a password manager, is not passed on. You can take this back anytime in Settings → Plugins.',
  },
  'main.clipboard.confirm.allow': { zh: '允许', en: 'Allow' },
  'main.clipboard.confirm.deny': { zh: '不允许', en: "Don't allow" },
})

const ACCESSIBILITY_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'

export function registerPluginClipboard(h: {
  isTrustedSender(e: IpcMainEvent | IpcMainInvokeEvent): boolean
  isMainWindow(senderId: number): boolean
  installed(pluginId: string): Promise<{ name: string; capabilities: string[] } | null>
  userData: string
  enabled: boolean
}): ClipboardService {
  const mac = process.platform === 'darwin' ? createMacDriver() : null
  const win = process.platform === 'win32' ? createWinPaste() : null
  /** Tests: a private pasteboard, so nothing touches the user's clipboard and no keys are pressed. */
  const testBoard = mac ? (process.env.FORSION_CLIPBOARD_PASTEBOARD || '').trim() : ''
  /** The number the system knows a window by: CGWindowID on macOS, HWND on Windows. */
  const nativeId = (w: BrowserWindow): number => {
    if (mac) return Number(w.getMediaSourceId().split(':')[1]) || 0
    const b = w.getNativeWindowHandle()
    return b.length >= 8 ? Number(b.readBigUInt64LE()) : b.readUInt32LE()
  }
  const windowOf = (senderId: number): BrowserWindow | null => {
    const wc = webContents.fromId(senderId)
    const w = wc && !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc) : null
    return w && !w.isDestroyed() ? w : null
  }
  const service = createClipboardService({
    platform: process.platform,
    userDataDir: h.userData,
    enabled: h.enabled,
    installed: h.installed,
    isMainWindow: h.isMainWindow,
    async confirm(senderId, plugin) {
      const opts: Electron.MessageBoxOptions = {
        type: 'question',
        message: mt('main.clipboard.confirm.message', { name: plugin.name }),
        detail: mt('main.clipboard.confirm.detail'),
        buttons: [mt('main.clipboard.confirm.allow'), mt('main.clipboard.confirm.deny')],
        defaultId: 0, cancelId: 1, noLink: true,
      }
      const parent = windowOf(senderId)
      if (!parent) return (await dialog.showMessageBox(opts)).response === 0
      // The dialog goes with its window, and may report that as "Don't allow".
      let onClosed!: () => void
      const closed = new Promise<{ response: number }>((r) => { onClosed = () => r({ response: -1 }) })
      parent.once('closed', onClosed)
      const { response } = await Promise.race([dialog.showMessageBox(parent, opts), closed]).finally(() => { parent.removeListener('closed', onClosed) })
      if (response === 1) await new Promise((r) => { setTimeout(r, 50) })
      return response === 0 ? true : response < 0 || parent.isDestroyed() ? null : false
    },
    deliver(senderId, pluginId, event) {
      const wc = webContents.fromId(senderId)
      if (wc && !wc.isDestroyed()) wc.send(CLIPBOARD_CHANNELS.event, pluginId, event)
    },
    createWatcher: (onChange) => createClipboardWatcher({ platform: process.platform, onChange, ...(testBoard ? { pasteboard: testBoard } : {}), log: (m) => console.warn(m) }),
    writeText(text) { if (testBoard) void mac!.copy(text, testBoard); else clipboard.writeText(text) },
    writeImage(png) {
      const image = nativeImage.createFromBuffer(Buffer.from(png))
      if (image.isEmpty()) return null
      if (!testBoard) clipboard.writeImage(image)
      return image.getSize()
    },
    writeFiles: (paths) => (mac ? mac.copyFiles(paths, testBoard || undefined) : win ? win.copyFiles(paths) : Promise.resolve(false)),
    canPaste() {
      if (!mac) return true
      try { return systemPreferences.isTrustedAccessibilityClient(false) } catch { return false }
    },
    requestPaste() {
      if (!mac) return
      try { if (systemPreferences.isTrustedAccessibilityClient(true)) return } catch { /* open the pane below */ }
      void shell.openExternal(ACCESSIBILITY_PANE)
    },
    async pasteLast(senderId, last) {
      if (testBoard) return { outcome: 'no-target' }
      const w = windowOf(senderId), skip = w ? nativeId(w) : 0
      return mac ? mac.pasteLast(process.pid, skip, last?.pid) : win ? win.pasteLast(process.pid, skip, last) : { outcome: 'no-target' }
    },
    async pasteIntoOwn(id) {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && nativeId(x) === id)
      if (!w) return false
      w.focus()
      const wc = w.webContents
      if (await (wc.focusedFrame ?? wc.mainFrame).executeJavaScript(FIELD_PROBE, true) !== 'text') return false
      wc.paste()
      return true
    },
    log: (m) => console.warn(m),
  })

  /** Windows that asked to listen. When the page in one goes away, so do its watches and the requests still waiting. */
  const pages = new Set<number>()
  const gone = (id: number): void => { if (pages.has(id)) service.release(id) }
  app.on('render-process-gone', (_e, wc) => gone(wc.id))
  const track = (wc: Electron.WebContents): void => {
    if (pages.has(wc.id)) return
    const id = wc.id
    pages.add(id)
    wc.once('destroyed', () => { gone(id); pages.delete(id) })
    wc.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) gone(id) })
  }
  const C = CLIPBOARD_CHANNELS
  ipcMain.handle(C.status, (e, pluginId: unknown) => (h.isTrustedSender(e) ? service.status(pluginId) : null))
  ipcMain.handle(C.watch, (e, pluginId: unknown, opts: unknown) => {
    if (!h.isTrustedSender(e)) return { ok: false, reason: 'unsupported' }
    track(e.sender)
    return service.watch(e.sender.id, pluginId, opts && typeof opts === 'object' ? opts : {})
  })
  ipcMain.on(C.unwatch, (e, pluginId: unknown) => { if (h.isTrustedSender(e)) service.unwatch(e.sender.id, pluginId) })
  ipcMain.handle(C.exclude, (e, pluginId: unknown, apps: unknown) => h.isTrustedSender(e) && service.setExclude(e.sender.id, pluginId, apps))
  ipcMain.handle(C.write, (e, pluginId: unknown, item: unknown) => h.isTrustedSender(e) && service.write(pluginId, item))
  ipcMain.handle(C.paste, (e, pluginId: unknown, item: unknown) =>
    (h.isTrustedSender(e) ? service.paste(e.sender.id, pluginId, item) : { ok: false, reason: 'unsupported', copied: false }))
  ipcMain.on(C.allowPaste, (e) => { if (h.isTrustedSender(e)) service.requestPaste() })
  ipcMain.handle(C.revoke, (e, pluginId: unknown) => h.isTrustedSender(e) && typeof pluginId === 'string' && service.revoke(pluginId))
  return service
}
