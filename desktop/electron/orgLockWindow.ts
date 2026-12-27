/**
 * 组织的 Unit 锁着时唯一的窗口。整个进程里没有引擎、终端、远程访问、MCP、定时任务、同步和正常的渲染页。
 * 页面是单独的轻量入口 orgLock.html,preload 只有状态和四个按钮。
 */
import { join } from 'node:path'
import { BrowserWindow, app, ipcMain, powerMonitor } from 'electron'
import { ORG_LOCK_CHANNELS, type OrgLockAction, type OrgLockNote, type OrgLockView } from '../shared/orgLock'
import type { OrgLockReason } from '../shared/localUnits'
import type { OrgLockCheck, OrgLockGuard } from './orgLock'
import type { OrgLockLoginResult } from './orgLockLogin'

export interface OrgLockWindowDeps {
  dirname: string
  rendererUrl?: string
  title: string
  view: Pick<OrgLockView, 'locale' | 'name' | 'path'>
  first: OrgLockCheck & { reason: OrgLockReason }
  guard: OrgLockGuard
  present(win: BrowserWindow): void
  /** 登录;成功 = 已经写好。 */
  login(onCode: (code: string) => void, signal: AbortSignal): Promise<OrgLockLoginResult['state']>
  /** 核对通过了:照常重新打开这一份。 */
  reopen(): void
  personal(): void
}

/** 核对完还锁着,说说为什么。 */
export function orgLockNote(r: OrgLockCheck): OrgLockNote | undefined {
  if (r.asked) return r.reason === 'removed' ? 'still_removed' : undefined
  return r.account === 'none' ? 'signed_out' : r.account === 'other' ? 'other_account' : 'offline'
}

export function openOrgLockWindow(d: OrgLockWindowDeps): { focus(): void } {
  // 登录过期和断网分不开时按「没连上」说;没登录、登错账号在第一次打开时就说
  const firstNote = orgLockNote(d.first)
  let view: OrgLockView = { ...d.view, reason: d.first.reason, busy: null, ...(firstNote === 'signed_out' || firstNote === 'other_account' ? { note: firstNote } : {}) }
  let signIn: AbortController | null = null
  const win = new BrowserWindow({
    width: 460, height: 400, resizable: false, maximizable: false, fullscreenable: false, show: false, title: d.title, autoHideMenuBar: true,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' as const } : {}),
    webPreferences: { preload: join(d.dirname, '../preload/orgLockPreload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false, webviewTag: false },
  })
  const push = (patch: Partial<OrgLockView>): void => {
    view = { ...view, ...patch }
    if (!win.isDestroyed()) win.webContents.send(ORG_LOCK_CHANNELS.state, view)
  }
  const recheck = async (say: boolean): Promise<void> => {
    if (view.busy) return
    push({ busy: 'checking', note: say ? undefined : view.note })
    const r = await d.guard.check()
    if (!r.reason) { d.reopen(); return }
    push({ busy: null, reason: r.reason, ...(say ? { note: orgLockNote(r) } : {}) })
  }
  const login = async (): Promise<void> => {
    if (view.busy) return
    const ctl = signIn = new AbortController()
    push({ busy: 'signing_in', note: undefined, code: undefined })
    const state = await d.login((code) => push({ code }), ctl.signal).catch(() => 'failed' as const)
    signIn = null
    push({ busy: null, code: undefined, ...(state === 'other' ? { note: 'login_other' as const } : state === 'expired' ? { note: 'login_expired' as const } : state === 'failed' ? { note: 'login_failed' as const } : {}) })
    if (state !== 'ok') return
    d.present(win) // 从浏览器回来
    await recheck(true)
  }
  const run: Record<OrgLockAction, () => void> = {
    recheck: () => { void recheck(true) },
    login: () => { void login() },
    cancel_login: () => signIn?.abort(),
    personal: d.personal,
  }
  ipcMain.handle(ORG_LOCK_CHANNELS.get, (e) => (e.sender === win.webContents ? view : null))
  ipcMain.on(ORG_LOCK_CHANNELS.action, (e, a: unknown) => { if (!win.isDestroyed() && e.sender === win.webContents && typeof a === 'string' && Object.hasOwn(run, a)) run[a as OrgLockAction]() })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.once('ready-to-show', () => d.present(win))
  win.on('closed', () => app.quit())
  // 被重新加进来了就自己恢复,不用一直点
  win.on('focus', () => { void quiet() })
  const quiet = async (): Promise<void> => { if (!view.busy && !(await d.guard.check(60_000)).reason) d.reopen() }
  setInterval(() => { void quiet() }, 10 * 60_000)
  powerMonitor.on('resume', () => setTimeout(() => { void quiet() }, 8_000))
  if (d.rendererUrl) void win.loadURL(new URL('orgLock.html', d.rendererUrl.endsWith('/') ? d.rendererUrl : `${d.rendererUrl}/`).href)
  else void win.loadFile(join(d.dirname, '../renderer/orgLock.html'))
  return { focus: () => { if (win.isDestroyed()) return; if (win.isMinimized()) win.restore(); d.present(win); void quiet() } }
}
