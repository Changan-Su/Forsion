import { showModeReview } from './modeReview'
import { installBlankWindowDrag } from './blankWindowDrag'
import { observeStartupUi } from './startupTimingPreload'
import { createDragOut } from './dragOut'
import { marketReadPath } from '../shared/marketReview'
import type { WindowDropPoint, WindowView } from '../shared/windowDrop'
/**
 * Preload:contextBridge 暴露最小安全 API(配置读写 + 托管后端状态)。
 * agent 调用 renderer 直连 HTTP,不经主进程。
 */
import type { OpenVoiceInput, VoiceInputStreamEvent } from '../shared/voiceInputStream'
import { DICTATION_CHANNELS, type DictationState } from '../shared/dictation'
import { invokePayCenter } from '../shared/telemetryKeys'
import type { ActiveWindowSample } from '../shared/activeWindow'
import type { AppearancePatch, StartupAppearance } from '../shared/startupAppearance'
import type { DocumentTaskClaimsApi } from '../shared/documentTasks'
import type { DesktopPermissionId, DesktopPermissionRequestOptions, DesktopPermissionsSnapshot } from '../shared/desktopPermissions'
import type { ComputerHistoryApi, ComputerHistoryView } from '../shared/computerHistory'
import type { DeepTrialRunner } from '../shared/addonDeepSource'
import type { GrantOperations, AddonDataExpect, AddonDataSetResult } from '../shared/addonDataAccess'
import type { AddonRebaseAckResult, AddonRebasePendingRecords, AddonRebaseReleaseResult } from '../shared/addonRebaseIpc'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BusinessPlace, LocalUnitRow, LocalUnitsApi, LocalUnitsResult, LocalUnitsSnapshot, UnitUnread } from '../shared/localUnits'
import { storeUnitLook, type UnitLook } from '../shared/unitSwitch'
import { revealContent } from './arrivalContent'
import type { SecretStorageStatus } from '../shared/secretStorage' // P1-K5
import type { RemoteSessionsApi, RemoteSessionsView } from '../shared/remoteSessions' // P1-K4
import type { RemoteSafetyApi, RemoteSafetyState } from '../shared/remoteSafety' // P1-K2
import { APPROVAL_OPEN_CHANNEL, type ApprovalOpenPayload } from '../shared/approvalOpen' // P1-K3
import { IN_FOREGROUND_CHANNEL, NOTICE_CLICK_CHANNEL, NOTICE_CLOSE_CHANNEL, SESSION_IN_FOCUS_CHANNEL, WAITING_PROMPT_CHANNEL, WAITING_PROMPT_LIST_CHANNEL, type WaitingPrompt, type WaitingPromptChange } from '../shared/waitingPrompt'
import { UI_APPEARANCE_CHANNEL, UI_LOCALE_CHANNEL } from '../shared/uiSync' // P1-KF
import { PRODUCT } from './product'
import { cloudPresent } from './cloudPresent'
import { hostPreload } from './amadeus/preload' // Amadeus Space:暴露 window.amadeusLocal(vault IPC 桥;window.amadeus 由渲染层转发壳装),副作用导入
import './remotesyncPreload' // 本地库远程同步:暴露 window.remoteSync,副作用导入
import './syncRecordsPreload' // 同步记录:暴露 window.syncRecords,副作用导入

/** market:installProgress 事件载荷(主进程 market:install 推送;字段见 marketInstall.ts 的 DownloadProgress)。 */
type MarketInstallProgress = { id: string; phase: 'resolve' | 'download' | 'install'; attempt?: number; attempts?: number; host?: string; received?: number; total?: number | null }

export interface BackendStatus {
  state: 'stopped' | 'starting' | 'ready' | 'crashed'
  url: string | null
  pid: number | null
  lastError: string | null
}

// Cache changes from the start of preload, including the interval before React subscribes.
let currentAppearance: StartupAppearance = ipcRenderer.sendSync('appearance:initial')
const appearanceListeners = new Set<(value: StartupAppearance) => void>()
ipcRenderer.on('appearance:changed', (_event, value: StartupAppearance) => {
  currentAppearance = value
  for (const listener of appearanceListeners) listener(value)
})

document.addEventListener('forsion:single-column-ready', () => {
  try { ipcRenderer.send('window:singleColumnReady') } catch { /* 页面可能已退出 */ }
}, { once: true })
let stopStartupUi: (() => void) | undefined
ipcRenderer.on('window:observeStartup', (_event, request: number | null) => {
  stopStartupUi?.()
  const report = (stage: string) => {
    if (stage === 'inputReady') stopStartupUi = undefined
    try { ipcRenderer.send('window:startupStage', stage, request) } catch { /* 重载期间允许丢失本次采样 */ }
  }
  stopStartupUi = request === null ? undefined : observeStartupUi(report, blocked => report(blocked ? 'inputBlocked' : 'inputPending'))
})

const openVoiceInput: OpenVoiceInput = (modelId, listener) => {
  const id = crypto.randomUUID()
  let closed = false
  const receive = (_event: unknown, sessionId: string, message: VoiceInputStreamEvent) => {
    if (id === sessionId && !closed) listener(message)
  }
  ipcRenderer.on('asr:streamEvent', receive)
  void ipcRenderer.invoke('asr:streamStart', id, modelId).then((ok: boolean) => {
    if (!ok && !closed) listener({ type: 'closed' })
  }, () => { if (!closed) listener({ type: 'closed' }) })
  return {
    write: pcm => ipcRenderer.send('asr:streamFrame', id, pcm),
    finish: () => ipcRenderer.send('asr:streamFrame', id, 'finish'),
    close: () => {
      if (closed) return
      closed = true
      ipcRenderer.removeListener('asr:streamEvent', receive)
      ipcRenderer.send('asr:streamFrame', id, 'close')
    },
  }
}

// Quit asks windows with workspace .md tabs or pending store changes to save. Always answer, even
// after a reload with no handlers registered, or the host waits until the timeout.
// The reply means all save attempts finished. Some writes may have failed.
const quitSaves = new Set<() => Promise<void>>()
ipcRenderer.on('wsfile:quit-save', (_e, info: { requestId?: string } | undefined) => {
  void Promise.all([...quitSaves].map((cb) => Promise.resolve().then(cb).catch(() => {})))
    .finally(() => ipcRenderer.send('wsfile:quit-saved', info?.requestId))
})

const dragOut = createDragOut({
  prepare: (what) => ipcRenderer.invoke('pluginFiles:dragPrepare', what),
  begin: (ready) => ipcRenderer.invoke('pluginFiles:dragBegin', ready),
})

const api = {
  /** 宿主平台('darwin' | 'win32' | 'linux');渲染层据此调标题栏/交通灯留白等。 */
  platform: process.platform as string,
  /** Tangu 界面半身(界面热更新 4b;electron/coreTangu.ts):这次用哪份界面(null = 用编进宿主的那份),以及报告界面坏了。 */
  coreTangu: {
    load: (): Promise<{ source: 'overlay' | 'bundled'; version: string; code: string } | null> => ipcRenderer.invoke('coreTangu:load'),
    /** 这个窗口拿到的那份求值 / 激活失败:热更新版整版记坏,自带的改走编进宿主的那份;主进程随后重载这个窗口
     *  (渲染层自己 reload 会被 hardenNav 拦下)。哪一份由主进程按自己的记录认,不传版本号。 */
    failed: (reason: string): Promise<void> => ipcRenderer.invoke('coreTangu:failed', reason),
    /** 开头一分钟里被 ErrorBoundary 接住一次(栈里有这份包):主进程跨重载累计,够数了同 failed。 */
    crashed: (reason: string): Promise<void> => ipcRenderer.invoke('coreTangu:crashed', reason),
  },
  /** 整窗重载,由主进程发(渲染层自己 location.reload() 在打包版的 file: 页面上会被 hardenNav 拦下)。渲染层用 reloadWindow.ts。 */
  reloadWindow: (): Promise<void> => ipcRenderer.invoke('app:reloadWindow'),
  desktopPermissionsStatus: (): Promise<DesktopPermissionsSnapshot> => ipcRenderer.invoke('permissions:status'),
  desktopPermissionRequest: (id: DesktopPermissionId, options?: DesktopPermissionRequestOptions): Promise<DesktopPermissionsSnapshot> => ipcRenderer.invoke('permissions:request', id, options),
  desktopPermissionsVerify: (): Promise<DesktopPermissionsSnapshot> => ipcRenderer.invoke('permissions:verify'),
  desktopPermissionRepair: (id: DesktopPermissionId, options?: DesktopPermissionRequestOptions): Promise<DesktopPermissionsSnapshot> => ipcRenderer.invoke('permissions:repair', id, options),
  desktopPermissionsCloseGuide: (): Promise<void> => ipcRenderer.invoke('permissions:closeGuide'),
  /** 电脑历史:开关 / 暂停 / 清除 / 排除表 / 折叠预览(落盘与策略全在主进程 computerHistory.ts)。 */
  computerHistory: {
    get: () => ipcRenderer.invoke('computerHistory:get'),
    setEnabled: (on) => ipcRenderer.invoke('computerHistory:setEnabled', on),
    pause: (until) => ipcRenderer.invoke('computerHistory:pause', until),
    resume: () => ipcRenderer.invoke('computerHistory:resume'),
    clear: (opts) => ipcRenderer.invoke('computerHistory:clear', opts),
    setExclude: (exclude) => ipcRenderer.invoke('computerHistory:setExclude', exclude),
    recent: (hours, end) => ipcRenderer.invoke('computerHistory:recent', hours, end),
    recentApps: () => ipcRenderer.invoke('computerHistory:recentApps'),
    days: () => ipcRenderer.invoke('computerHistory:days'),
    appIcons: (bundleIds) => ipcRenderer.invoke('computerHistory:appIcons', bundleIds),
    reveal: () => ipcRenderer.invoke('computerHistory:reveal'),
    onChanged: (cb) => {
      const listener = (_e: unknown, view: ComputerHistoryView): void => cb(view)
      ipcRenderer.on('computerHistory:changed', listener)
      return () => ipcRenderer.removeListener('computerHistory:changed', listener)
    },
  } satisfies ComputerHistoryApi,
  getConfig: (): Promise<any> => ipcRenderer.invoke('config:get'),
  configRecoveryNotice: (): Promise<{ at: number; version: number } | null> => ipcRenderer.invoke('config:recoveryNotice'),
  clearConfigRecoveryNotice: (): Promise<void> => ipcRenderer.invoke('config:clearRecoveryNotice'),
  documentTasks: {
    claim: (key, signature) => ipcRenderer.invoke('documentTasks:claim', key, signature),
    complete: (key, token, sessionId) => ipcRenderer.invoke('documentTasks:complete', key, token, sessionId),
    release: (key, token) => ipcRenderer.invoke('documentTasks:release', key, token),
  } satisfies DocumentTaskClaimsApi,
  setConfig: (patch: Record<string, any>): Promise<any> => ipcRenderer.invoke('config:set', patch),
  cloudRoutes: {
    get: (refresh = false) => ipcRenderer.invoke('cloudRoutes:get', refresh),
    set: (service: string, preference: string) => ipcRenderer.invoke('cloudRoutes:set', service, preference),
  },
  backendStatus: (): Promise<BackendStatus> => ipcRenderer.invoke('backend:getStatus'),
  backendLogs: (): Promise<string[]> => ipcRenderer.invoke('backend:getLogs'),
  backendRestart: (): Promise<BackendStatus> => ipcRenderer.invoke('backend:restart'),
  onBackendStatus: (cb: (st: BackendStatus) => void): (() => void) => {
    const listener = (_e: unknown, st: BackendStatus): void => cb(st)
    ipcRenderer.on('backend:status', listener)
    // 注册即回放当前状态:渲染层 boot 里注册前有 await,ready 广播若落在那道缝里就丢了(快照 starting 永远停在
    // 「后端启动中」)。回放走 invoke(异步),与真广播同样在注册之后到达;订阅方已退订则不回放。
    let off = false
    ipcRenderer.invoke('backend:getStatus').then((st: BackendStatus) => { if (!off) cb(st) }).catch(() => { /* 主进程未就绪:等真广播 */ })
    return () => { off = true; ipcRenderer.removeListener('backend:status', listener) }
  },
  /** 主进程替用户改了配置(如门铃上点了「允许并打开」打开互联):各窗口收到就重读一次,开着的设置页不显示旧值。 */
  onConfigChanged: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('config:changed', listener)
    return () => { ipcRenderer.removeListener('config:changed', listener) }
  },
  onProvidersReloaded: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('providers:reloaded', listener)
    return () => { ipcRenderer.removeListener('providers:reloaded', listener) }
  },
  /** 改设置要重启引擎、但正有任务在跑:设置已存,引擎等任务结束再重启(中断任务续跑方案 B 6.6)。渲染层据此提示一句。 */
  onBackendRestartDeferred: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('backend:restartDeferred', listener)
    return () => { ipcRenderer.removeListener('backend:restartDeferred', listener) }
  },
  // ── 收件箱:系统通知 + dock 角标(仅 mac)+ 通知点击回跳订阅 ──
  notifyInbox: (title: string, body: string): Promise<void> => ipcRenderer.invoke('inbox:notify', title, body),
  /** 通用系统通知(所有应用内通知同步发;点击聚焦窗口,不强制回跳 Inbox)。meta.id:点了由 onNoticeClick 送回,closeNotice 按它收走。 */
  notify: (title: string, body: string, meta?: { event?: string; key?: string; id?: string }): Promise<void> =>
    ipcRenderer.invoke('ui:notify', title, body, meta?.id ? { id: meta.id } : undefined),
  closeNotice: (id: string): void => ipcRenderer.send(NOTICE_CLOSE_CHANNEL, id),
  onNoticeClick: (cb: (id: string) => void): (() => void) => {
    const listener = (_e: unknown, id: unknown): void => { if (typeof id === 'string') cb(id) }
    ipcRenderer.on(NOTICE_CLICK_CHANNEL, listener)
    return () => { ipcRenderer.removeListener(NOTICE_CLICK_CHANNEL, listener) }
  },
  /** 本机任务停在审批 / 提问上的增减(只发给主窗),和此刻在等的那些。 */
  onWaitingPrompt: (cb: (c: WaitingPromptChange) => void): (() => void) => {
    const listener = (_e: unknown, c: WaitingPromptChange): void => cb(c)
    ipcRenderer.on(WAITING_PROMPT_CHANNEL, listener)
    return () => { ipcRenderer.removeListener(WAITING_PROMPT_CHANNEL, listener) }
  },
  /** 前台应用是不是 Forsion。只在 Windows 上有:那里页面的 hasFocus() 会在窗口没到前台时也说 true(electron/foregroundWin.ts)。 */
  ...(process.platform === 'win32' ? { inForeground: (): boolean => ipcRenderer.sendSync(IN_FOREGROUND_CHANNEL) !== false } : {}),
  /** 这条会话正露在用户正用着的另一个窗口里。 */
  sessionInFocus: (sessionId: string): Promise<boolean> => ipcRenderer.invoke(SESSION_IN_FOCUS_CHANNEL, sessionId),
  waitingPrompts: (): Promise<WaitingPrompt[]> => ipcRenderer.invoke(WAITING_PROMPT_LIST_CHANNEL),
  setInboxBadge: (count: number): Promise<void> => ipcRenderer.invoke('inbox:badge', count),
  /** 截当前窗口的一块视口矩形(Agent Desk 截屏);返回 data:image/png;base64,… ,失败 null。 */
  captureRect: (rect: { x: number; y: number; width: number; height: number }): Promise<string | null> =>
    ipcRenderer.invoke('ui:captureRect', rect),
  /** 插件出图 / 录屏(ctx.ui.capture / record):视口矩形 → 原生像素 PNG 或 BGRA 位图。归属在渲染层判。 */
  captureRegion: (req: import('../shared/pluginCapture').CaptureRegionRequest): Promise<import('../shared/pluginCapture').CaptureRegionReply> =>
    ipcRenderer.invoke('ui:captureRegion', req),
  onInboxOpen: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('inbox:open', listener)
    return () => ipcRenderer.removeListener('inbox:open', listener)
  },
  // P1-K3:远程会话待批的系统通知被点击 → 主窗打开那条会话(main 进程 approvalDelivery → webContents.send('approval:open'))
  onApprovalOpen: (cb: (p: ApprovalOpenPayload) => void): (() => void) => {
    const listener = (_e: unknown, p: { sessionId?: unknown } | null): void => {
      if (typeof p?.sessionId === 'string' && p.sessionId) cb({ sessionId: p.sessionId })
    }
    ipcRenderer.on(APPROVAL_OPEN_CHANNEL, listener)
    return () => ipcRenderer.removeListener(APPROVAL_OPEN_CHANNEL, listener)
  },
  // ── 设备互联(Forsion Unit):名册 + 本机 host 状态(token 留主进程)──
  /** opts.shared = 连同别人共享给当前账号的 Unit 一起要(只在严格为 true 时才往下带参数;旧版 Extend 忽略它)。 */
  unitsList: (opts?: { shared?: boolean }): Promise<{ status: number; json: any }> =>
    opts?.shared === true ? ipcRenderer.invoke('units:list', { shared: true }) : ipcRenderer.invoke('units:list'),
  /** The account's unit directory (GET /units/directory). Missing on an older Extend: the renderer falls back to unitsList. */
  unitsDirectory: (): Promise<{ status: number; json: any }> => ipcRenderer.invoke('units:directory'),
  /** 系统浏览器开中转引导页:main 代拼 `#token=` 登录态递交(token 不进渲染层)。 */
  unitsOpenInBrowser: (id: string): Promise<void> => ipcRenderer.invoke('units:openInBrowser', id),
  /** P2P 直连打开设备:成了回本机代理地址(webview 当 lanUrl 用);失败 reject 可读错误,UI 回落中转。 */
  unitsP2pOpen: (id: string): Promise<{ url: string }> => ipcRenderer.invoke('units:p2pOpen', id),
  /** 桌面作为调用方(新会话建到另一台电脑上):主进程本机中转口的地址 + 本次启动的口令;forsion_token 仍留在主进程。没登录 → null。 */
  unitRelay: (): Promise<{ base: string; token: string; accountId: string | null } | null> => ipcRenderer.invoke('units:relay'),
  unitsUpdate: (id: string, patch: { name?: string; icon?: string }): Promise<{ status: number; json: any }> =>
    ipcRenderer.invoke('units:update', id, patch),
  unitsRemove: (id: string): Promise<{ status: number; json: any }> => ipcRenderer.invoke('units:remove', id),
  unitHostStatus: (): Promise<{ running: boolean; connected: boolean; unitId: string | null; selfUnitId?: string | null; lastError: string | null; webPort: number | null; lanUrl: string | null }> =>
    ipcRenderer.invoke('units:hostStatus'),
  unitsPairedList: (): Promise<Array<{ id: string; name: string; createdAt: number }>> => ipcRenderer.invoke('units:pairedList'),
  unitsPairedRemove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('units:pairedRemove', id),
  unitsProbeLan: (lanUrl: string): Promise<{ instanceId: string; name: string; unitId?: string; self?: true } | null> => ipcRenderer.invoke('units:probeLan', lanUrl),
  /** 设备的 Unit 窗(只主窗):一台设备一扇,再开 = 叫到前面。 */
  unitsOpenWindow: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('units:openWindow', id),
  /** 设备页 webview 绑定到一台设备(主窗,或这台的 Unit 窗):主进程核名册后,只给这张 webview、只给这台设备自己的路径补登录头。
   *  url = 主进程按名册定下的加载地址(共享过来的 Unit 只能用它,渲染层不自己拼)。 */
  unitsBindFrame: (input: { webContentsId: number; unitId: string }): Promise<{ ok: true; url?: string } | { ok: false; code: string }> =>
    ipcRenderer.invoke('units:bindFrame', input),
  /** 自己的云端 Unit 的网页:没人在看、那边也没任务时标成后台,回来取消(components/cloudUnitIdle.ts)。 */
  unitsPageBackground: (input: { webContentsId: number; background: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('units:pageBackground', input),
  /** 本机多 Unit(shared/localUnits.ts):名册在默认那台的 userData,路径只在主进程里解析;渲染层只拿 id。 */
  localUnits: {
    list: (): Promise<LocalUnitsSnapshot> => ipcRenderer.invoke('localUnits:list'),
    create: (input: { name: string; icon: string; parentDir?: string }): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>> =>
      ipcRenderer.invoke('localUnits:create', input),
    chooseParent: (): Promise<{ path: string; display: string } | null> => ipcRenderer.invoke('localUnits:chooseParent'),
    addExisting: (): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>> => ipcRenderer.invoke('localUnits:addExisting'),
    open: (id: string, look?: UnitLook): Promise<LocalUnitsResult> => ipcRenderer.invoke('localUnits:open', id, look),
    switchTo: (id: string, look?: UnitLook): Promise<LocalUnitsResult> => ipcRenderer.invoke('localUnits:switchTo', id, look),
    cancelSwitch: (): Promise<void> => ipcRenderer.invoke('localUnits:cancelSwitch'),
    switchWaiting: (): Promise<boolean> => ipcRenderer.invoke('localUnits:switchWaiting'),
    rebuildOrg: (id: string): Promise<LocalUnitsResult> => ipcRenderer.invoke('localUnits:rebuildOrg', id),
    onLook: (cb: (look: UnitLook) => void): (() => void) => {
      const listener = (_e: unknown, look: UnitLook): void => cb(look)
      ipcRenderer.on('unitSwitch:look', listener)
      return () => { ipcRenderer.removeListener('unitSwitch:look', listener) }
    },
    reportLook: (look: UnitLook): void => ipcRenderer.send('localUnits:myLook', look),
    reportBusiness: (ready: boolean): void => ipcRenderer.send('localUnits:business', ready),
    reportUnread: (unread: UnitUnread | 0): void => ipcRenderer.send('localUnits:unread', unread),
    businessPlace: (): Promise<BusinessPlace> => ipcRenderer.invoke('localUnits:businessPlace'),
    onBusinessPlace: (cb: (place: BusinessPlace) => void): (() => void) => {
      const listener = (_e: unknown, place: BusinessPlace): void => cb(place)
      ipcRenderer.on('localUnits:businessPlace', listener)
      return () => { ipcRenderer.removeListener('localUnits:businessPlace', listener) }
    },
    onHandOver: (cb: (to: string) => void): (() => void) => {
      const listener = (_e: unknown, to: string): void => cb(to)
      ipcRenderer.on('unitSwitch:handOver', listener)
      return () => { ipcRenderer.removeListener('unitSwitch:handOver', listener) }
    },
    rename: (id: string, patch: { name?: string; icon?: string }): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>> =>
      ipcRenderer.invoke('localUnits:rename', id, patch),
    reveal: (id: string): Promise<LocalUnitsResult> => ipcRenderer.invoke('localUnits:reveal', id),
    remove: (id: string): Promise<LocalUnitsResult> => ipcRenderer.invoke('localUnits:remove', id),
    addToDesktop: (id: string, opts?: { iconPng?: string; fallbackName?: string }): Promise<LocalUnitsResult> =>
      ipcRenderer.invoke('localUnits:addToDesktop', id, opts),
    onChanged: (cb: () => void): (() => void) => {
      const listener = () => cb()
      ipcRenderer.on('localUnits:changed', listener)
      return () => { ipcRenderer.removeListener('localUnits:changed', listener) }
    },
  } satisfies LocalUnitsApi,
  /** 这扇窗口重新拿到焦点(主进程 browser-window-focus 转告;webview 占着焦点时宿主页自己的 focus 事件不可靠)。 */
  onWindowFocused: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('window:focused', listener)
    return () => ipcRenderer.removeListener('window:focused', listener)
  },
  /** 这扇窗口在不在前台:先异步给一次现状(问不到报 true,调用方只剩可见性可看),之后得焦 / 失焦各报一次。 */
  onWindowActive: (cb: (active: boolean) => void): (() => void) => {
    let told = false // 现状回来之前已经变过,就以那次为准
    const focused = (): void => { told = true; cb(true) }
    const blurred = (): void => { told = true; cb(false) }
    ipcRenderer.on('window:focused', focused)
    ipcRenderer.on('window:blurred', blurred)
    void ipcRenderer.invoke('window:isActive').then((active: boolean) => { if (!told) cb(active) }).catch(() => { if (!told) cb(true) })
    return () => { told = true; ipcRenderer.removeListener('window:focused', focused); ipcRenderer.removeListener('window:blurred', blurred) }
  },
  onViewNavigation: (cb: (direction: 'back' | 'forward') => void): (() => void) => {
    const listener = (_event: unknown, direction: 'back' | 'forward'): void => cb(direction)
    ipcRenderer.on('window:view-navigation', listener)
    return () => ipcRenderer.removeListener('window:view-navigation', listener)
  },
  /** Unit 窗里的「打开 Forsion」:把主窗叫出来。 */
  unitsShowMain: (): void => ipcRenderer.send('units:showMain'),
  /** 设备「添加到桌面」(只主窗):主进程按名册核对 id、取名册里的名字;快捷方式里只有 id(electron/unitShortcut.ts)。 */
  unitsAddToDesktop: (input: { id: string; fallbackName?: string; iconPng?: string }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }> =>
    ipcRenderer.invoke('units:addToDesktop', input),
  // P1-K5 ── 设备凭据存储状态(降级 / 锁定提示;重试与重新登记只在本机,主进程校验发送方)──
  secretStorageStatus: (): Promise<SecretStorageStatus> => ipcRenderer.invoke('secrets:status'),
  secretStorageRetry: (): Promise<SecretStorageStatus> => ipcRenderer.invoke('secrets:retry'),
  secretStorageResetUnitPairing: (): Promise<SecretStorageStatus> => ipcRenderer.invoke('secrets:resetUnitPairing'),
  secretStorageRelaunch: (): Promise<SecretStorageStatus> => ipcRenderer.invoke('secrets:relaunch'),
  // P1-K4 ── 「允许远程会话」开关 / 信任列表 / 远程会话最高审批档(只在本机改;主进程校验发送方)──
  remoteSessions: {
    get: () => ipcRenderer.invoke('remoteSessions:get'),
    setEnabled: (on) => ipcRenderer.invoke('remoteSessions:setEnabled', on),
    setMaxApprovalMode: (mode) => ipcRenderer.invoke('remoteSessions:setMaxApprovalMode', mode),
    revoke: (principal) => ipcRenderer.invoke('remoteSessions:revoke', principal),
    allowAccount: () => ipcRenderer.invoke('remoteSessions:allowAccount'),
    onChanged: (cb) => {
      const listener = (_e: unknown, view: RemoteSessionsView): void => cb(view)
      ipcRenderer.on('remoteSessions:changed', listener)
      return () => ipcRenderer.removeListener('remoteSessions:changed', listener)
    },
  } satisfies RemoteSessionsApi,
  /** 设置 → 快捷键录制 / 按键查找期间挂起主进程全局快捷键(Mini、急停);主进程 60s 兜底恢复、窗口关闭即恢复。 */
  shortcuts: {
    pauseGlobal: (on: boolean): Promise<void> => ipcRenderer.invoke('shortcuts:pauseGlobal', on === true),
  },
  // P1-K2 ── 急停 / 远程锁定(只在本机;解锁在主进程弹系统认证;主进程校验发送方)──
  remoteSafety: {
    get: () => ipcRenderer.invoke('remoteSafety:get'),
    estop: () => ipcRenderer.invoke('remoteSafety:estop'),
    unlock: () => ipcRenderer.invoke('remoteSafety:unlock'),
    setHotkey: (accelerator) => ipcRenderer.invoke('remoteSafety:setHotkey', accelerator),
    setHotkeyRecording: (on) => ipcRenderer.invoke('remoteSafety:setHotkeyRecording', on === true),
    onChanged: (cb) => {
      const listener = (_e: unknown, s: RemoteSafetyState): void => cb(s)
      ipcRenderer.on('remoteSafety:changed', listener)
      return () => ipcRenderer.removeListener('remoteSafety:changed', listener)
    },
  } satisfies RemoteSafetyApi,
  // ── Forsion 账号 / provider OAuth 登录(与 `tangu login` 同一份凭证)──
  authStatus: (): Promise<any> => ipcRenderer.invoke('auth:status'),
  forsionLogin: (cloudUrl?: string): Promise<any> => ipcRenderer.invoke('auth:forsionLogin', cloudUrl),
  forsionLogout: (): Promise<any> => ipcRenderer.invoke('auth:logout'),
  authAccounts: (): Promise<any> => ipcRenderer.invoke('auth:accounts'),
  forsionSwitchAccount: (accountId: string): Promise<any> => ipcRenderer.invoke('auth:switchAccount', accountId),
  authProviders: (): Promise<Array<{ id: string; loggedIn: boolean }>> => ipcRenderer.invoke('auth:providers'),
  providerLogin: (id: string): Promise<any> => ipcRenderer.invoke('auth:providerLogin', id),
  openAccountCenter: (section?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('auth:openAccountCenter', section),
  // entry(遥测 v3 契约 §16 / §17):额度操作 / 下单从哪个入口点的,一律追加在通道参数末尾 —— 老 Extend 忽略多出来的参数;
  // openPayCenter 的 entry 排在 Extend 老签名 (tab, plan, period) 之后,表外的值不带(shared/telemetryKeys payCenterArgs)。
  // 带了 entry 却回 invalid_*(接收方口径对不上):立刻不带 entry 再开一次,升级按钮不因遥测参数失效(invokePayCenter)。
  openPayCenter: (opts?: { entry?: string }): Promise<{ ok: boolean }> =>
    invokePayCenter((...args) => ipcRenderer.invoke('auth:openPayCenter', ...args) as Promise<{ ok: boolean }>, opts),
  accountQuota: (): Promise<{ status: number; json: any }> => ipcRenderer.invoke('account:quota'),
  // 这三个具名键参数原样转(entry 等追加参数一起转;老 Extend 只看第一个,新 Extend 对表外的 entry 当没给)。老 preload 只转第一个参数:
  // 热更新到老宿主上的 Tangu 界面 entry 会丢,无害。
  accountUseResetCard: (...args: [type?: string, entry?: string]): Promise<{ status: number; json: any }> => ipcRenderer.invoke('account:useResetCard', ...args),
  accountBgConvert: (...args: [percent: number, entry?: string]): Promise<{ status: number; json: any }> => ipcRenderer.invoke('account:bgConvert', ...args),
  accountBgAutoMain: (...args: [enabled: boolean, entry?: string]): Promise<{ status: number; json: any }> => ipcRenderer.invoke('account:bgAutoMain', ...args),
  /** 提交反馈到 Forsion 反馈中心(会话日志 JSON 随附为附件;token 留主进程)。
   *  expectedAccountId(auth:status 的 accountId):只用这个账号发,换了号回 account-changed、不发(Extend 2026-11-07 起;老 Extend 不认 = 照旧)。 */
  submitFeedback: (input: import('../shared/feedbackSubmission').FeedbackSubmission): Promise<{ ok: boolean; id?: string | null; error?: string; attachmentSkipped?: boolean }> =>
    ipcRenderer.invoke('feedback:submit', input),
  appVersion: (): Promise<string> => ipcRenderer.invoke('app:version'),
  // ── 应用内自动更新(检查 → 下载 → 重启安装;mac 仅检测,引导手动下载)──
  getCorePluginUpdates: () => ipcRenderer.invoke('updater:core-status'),
  onCorePluginUpdates: (cb: (status: any) => void): (() => void) => {
    const fn = (_e: unknown, status: any) => cb(status)
    ipcRenderer.on('updater:core-status', fn)
    return () => { ipcRenderer.removeListener('updater:core-status', fn) }
  },
  checkForUpdates: (): Promise<any> => ipcRenderer.invoke('updater:check'),
  getUpdaterStatus: (): Promise<any> => ipcRenderer.invoke('updater:status'),
  restartForUpdate: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('updater:restart'),
  downloadUpdate: (opts?: { auto?: boolean; version?: string }): Promise<void> => ipcRenderer.invoke('updater:download', opts),
  installUpdate: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('updater:install'),
  /** 已下好、等重启时卡片上提示的更新的一版(状态上的 newerManual):作废手上那份,改下它(能应用内装就直接开始下;mac 手动装 = 卡片变「下载安装包」)。 */
  getNewerUpdate: (version: string): Promise<{ ok: boolean; state?: string }> => ipcRenderer.invoke('updater:getNewer', version),
  /**
   * Unattended, version-bound install (feature-detect: `typeof window.tangu.installUpdateIfIdle === 'function'`). Installs the
   * downloaded package only if it is exactly `version`, the OS has been idle for `requireOsIdleSeconds`, and nothing is busy
   * (engine tasks / processes, quit guards, voice call). Never shows the restart dialog. On success the app quits to install
   * (the promise may never settle); otherwise `{ ok: false, reason }`, see restartGuard.IdleInstallReason.
   */
  installUpdateIfIdle: (args: { version: string; requireOsIdleSeconds: number }): Promise<{ ok: true } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('updater:installIfIdle', args),
  /** 测试版通道:开了才会收到 x.y.z-beta.N;关着连看都看不到(feed/端点两层都隔离)。 */
  getUpdateBeta: (): Promise<boolean> => ipcRenderer.invoke('updater:getBeta'),
  setUpdateBeta: (on: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('updater:setBeta', on),
  /** 更新来源:auto(官网和 GitHub 都看)/ website / github;改完主进程马上重查一次。 */
  getUpdateSource: (): Promise<'auto' | 'website' | 'github'> => ipcRenderer.invoke('updater:getSource'),
  setUpdateSource: (v: 'auto' | 'website' | 'github'): Promise<{ ok: boolean }> => ipcRenderer.invoke('updater:setSource', v),
  /** 下载中换到另一边;mac 在浏览器里开这一版 .dmg 的下载链接。 */
  switchUpdateSource: (): Promise<boolean> => ipcRenderer.invoke('updater:switchSource'),
  openUpdateInstaller: (): Promise<boolean> => ipcRenderer.invoke('updater:openInstaller'),
  /** What's new 弹窗正文:官网更新动态快照(拿不到 = null)。 */
  getWebsiteReleases: (): Promise<any> => ipcRenderer.invoke('updater:websiteReleases'),
  /** 从任意窗口(设置浮窗)请主窗弹出 What's new;主窗经 onOpenWhatsNew 收到。 */
  openWhatsNew: (): void => ipcRenderer.send('whatsNew:open'),
  onOpenWhatsNew: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('whatsNew:open', listener)
    return () => { ipcRenderer.removeListener('whatsNew:open', listener) }
  },
  /** 应用内清空数据(卸载/重置);清完主进程会 relaunch。 */
  clearAppData: (opts: { desktop?: boolean; tangu?: boolean }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app:clearData', opts),
  /** 走正常退出链后重新拉起(插件页「重启以生效」)。 */
  relaunchApp: (): Promise<void> => ipcRenderer.invoke('app:relaunch'),
  /** macOS 系统桌面小组件:写一份快照(几行文字)并刷新;结果见 electron/desktopWidget.ts。 */
  writeDesktopWidget: (snap: { widgetId?: string; title?: string; lines: string[]; updatedAt?: string }): Promise<{ ok: boolean; via?: 'group' | 'container' | 'both'; reason?: string }> =>
    ipcRenderer.invoke('desktopWidget:write', snap),
  /** v2:按用户在「编辑小组件」里选的发:items(组件键 → 数据脸,null = 这次取数失败留上一份)、catalog(选单清单)、legacy(今日待办,给旧扩展)。 */
  publishDesktopWidgets: (pub: { scope?: { account: string; vault: string }; items?: Record<string, unknown>; catalog?: unknown; legacy?: { widgetId?: string; title?: string; lines: string[] }; reset?: boolean; private?: string[] }): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('desktopWidget:publish', pub),
  /** 桌面上放着哪几张(组件键 + s/m/l);known=false = 助手读不到,placed 是上一次已知的。 */
  desktopWidgetsPlaced: (): Promise<{ known: boolean; placed: Array<{ key: string; family: 's' | 'm' | 'l' }> }> =>
    ipcRenderer.invoke('desktopWidget:placed'),
  /** 带主进程半身的内置包(Forsion Extend)启停:只改下次开机装不装,回是否待重启。 */
  setBundleEnabled: (id: string, on: boolean): Promise<{ restartPending: boolean }> => ipcRenderer.invoke('plugins:setBundleEnabled', id, on),
  onUpdaterStatus: (cb: (st: any) => void): (() => void) => {
    let off = false, received = false
    const listener = (_e: unknown, st: any): void => { received = true; if (!off) cb(st) }
    ipcRenderer.on('updater:status', listener)
    void ipcRenderer.invoke('updater:status').then((st) => { if (!off && !received) cb(st) }).catch(() => {})
    return () => { off = true; ipcRenderer.removeListener('updater:status', listener) }
  },
  onAuthDevice: (cb: (info: { url: string; userCode: string }) => void): (() => void) => {
    const listener = (_e: unknown, info: { url: string; userCode: string }): void => cb(info)
    ipcRenderer.on('auth:device', listener)
    return () => ipcRenderer.removeListener('auth:device', listener)
  },
  /** 登录态变化(桌面登录/登出、CLI `tangu login` 等外部来源都会触发)→ 刷新账号卡/重连。 */
  onAuthChanged: (cb: (info: { loggedIn: boolean; committed?: boolean }) => void): (() => void) => {
    const listener = (_e: unknown, info: { loggedIn: boolean }): void => cb(info)
    ipcRenderer.on('auth:changed', listener)
    return () => ipcRenderer.removeListener('auth:changed', listener)
  },
  onAuthWillChange: (cb: () => Promise<void>): (() => void) => {
    const listener = (_e: unknown, info: { requestId: string }): void => {
      void Promise.resolve().then(cb).then(
        () => ipcRenderer.send('auth:ready', info.requestId),
        (error) => ipcRenderer.send('auth:ready', info.requestId, error instanceof Error ? error.message : String(error)),
      )
    }
    ipcRenderer.on('auth:will-change', listener)
    return () => ipcRenderer.removeListener('auth:will-change', listener)
  },
  /** 本机模式工作目录选择;取消返回 null。 */
  // purpose:'project' = 用户在「添加项目 / 导入项目」里选的目录 → 主进程登记为本机确认过的项目根(设备页文件面板据此放行)
  pickDirectory: (opts?: { purpose?: 'project' }): Promise<string | null> => ipcRenderer.invoke('dialog:pickDirectory', opts),
  /** Chat Box 添加文件或文件夹；取消返回空数组。 */
  pickPaths: (): Promise<Array<{ path: string; isDirectory: boolean }>> => ipcRenderer.invoke('dialog:pickPaths'),
  // 插件 ctx.app.pickFolder:只弹框回路径,不登记项目根(与 pickDirectory 分开的一条)
  pickFolder: (opts?: { title?: string; defaultPath?: string }): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder', opts),
  pickNewFile: (name: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickNewFile', name),
  /** 另存为文本文件(导出日志等);取消返回 { ok:false }。 */
  saveTextFile: (defaultName: string, content: string): Promise<{ ok: boolean; path: string | null }> =>
    ipcRenderer.invoke('dialog:saveTextFile', defaultName, content),
  saveAutomationZip: (defaultName: string, bytes: Uint8Array): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('dialog:saveAutomationZip', defaultName, bytes),
  /** 用户活动日志埋点(fire-and-forget;结构化 {event,detail},拼行/消毒在 main 侧 activityLog.ts)。 */
  act: (event: string, detail?: Record<string, unknown>): void => ipcRenderer.send('activity:append', { event, detail }),
  /** 导出近 days 天活动日志拼接文本(开发者调试/报 bug 用)。 */
  exportActivity: (days?: number): Promise<string> => ipcRenderer.invoke('activity:export', days),
  /** 前台窗口采样(默认拒:主进程 config.activeWindowEnabled 关着时恒 null)。 */
  activeWindow: (): Promise<ActiveWindowSample | null> => ipcRenderer.invoke('system:activeWindow'),
  /** 「插件拓展」本次启动开着吗。同步读取，渲染层登记第一条插件命令前就要知道。 */
  pluginAddonsEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonsEnabled') === true } catch { return false } },
  pluginAddonEngineEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonEngineEnabled') === true } catch { return false } },
  pluginAddonPointsEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonPointsEnabled') === true } catch { return false } },
  pluginAddonPointSuggestionsEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonPointSuggestionsEnabled') === true } catch { return false } },
  pluginAddonReplaceEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonReplaceEnabled') === true } catch { return false } },
  addonDeep: {
    failed: pair => ipcRenderer.invoke('addons:deep:failed', pair),
    check: (id, base) => ipcRenderer.invoke('addons:deep:check', id, base),
    pages: base => ipcRenderer.invoke('addons:deep:pages', base),
    change: change => ipcRenderer.invoke('addons:deep:change', change),
    listen: handler => {
      const receive = async (event: Electron.IpcRendererEvent, request: import('../shared/addonDeep').DeepRequest) => {
        const port = event.ports[0]
        if (!port) return
        try { port.postMessage(await handler(request)) } catch { port.postMessage(null) }
        finally { port.close() }
      }
      ipcRenderer.on('addons:deep:request', receive)
      return () => { ipcRenderer.removeListener('addons:deep:request', receive) }
    },
  } satisfies import('../shared/addonDeep').DeepBridge,
  pluginAddonDeepEnabled: (): boolean => { try { return ipcRenderer.sendSync('plugins:addonDeepEnabled') === true } catch { return false } },
  /** 拓展自带的样例跑一轮(插件拓展第 2 期第 4 步;主进程 addonSamples.ts 在样例自己的沙箱槽位里排队跑)。只有主窗调。 */
  addonsRunSamples: (req: { folder: string; id: string; version: string; baseVersion: string; baseData: boolean; bases?: { id: string; version: string }[]; baseDataBy?: Record<string, boolean> }): Promise<unknown> => ipcRenderer.invoke('addons:runSamples', req),
  /** 「已并入原版」(插件拓展第 3 期 C5,electron/addonAbsorbs.ts):原插件这一版的 absorbs 有没有本机这份拓展(按文件夹摘要)。只有主窗调,只交两个安装目录名。 */
  addonsAbsorbs: (req: { base: string; addon: string }): Promise<unknown> => ipcRenderer.invoke('addons:absorbs', req),
  /** 拓展读原插件另存数据的用户选择(插件拓展 C3,electron/addonDataAccess.ts):get / onChanged 谁都能用;写入与摘要只收主窗、商店窗和设置窗。
   *  get / onChanged 回 { ok: true, choices: { 拓展: { 原插件包名: 布尔 } } } 或 { ok: false }(读不出 = 不知道)。set 的 patch:原插件包名 → 布尔 / null(删),null = 这个拓展全删。
   *  set 的 expect(可选,比较后写):原插件包名 → 此刻应是的值(null = 没设过);主进程同一次写盘里比对,回 AddonDataSetResult(shared/addonDataAccess.ts)。
   *  不带 expect 与以前逐字相同(IPC 也不多带一个参数)。 */
  addonDataAccess: {
    confirm: (...args: Parameters<GrantOperations['confirm']>) => hostPreload.grant('confirm', ...args),
    queueSetting: (...args: Parameters<GrantOperations['queueSetting']>) => hostPreload.grant('queueSetting', ...args),
    annotate: (...args: Parameters<GrantOperations['annotate']>) => hostPreload.grant('annotate', ...args),
    settle: (...args: Parameters<GrantOperations['settle']>) => hostPreload.grant('settle', ...args),
    retire: (...args: Parameters<GrantOperations['retire']>) => hostPreload.grant('retire', ...args),
    fill: (...args: Parameters<GrantOperations['fill']>) => hostPreload.grant('fill', ...args),
    unsubscribed: (...args: Parameters<GrantOperations['unsubscribed']>) => hostPreload.grant('unsubscribed', ...args),
    importLegacy: (...args: Parameters<GrantOperations['importLegacy']>) => hostPreload.grant('importLegacy', ...args),
    digest: (...args: Parameters<GrantOperations['digest']>) => ipcRenderer.invoke('addons:dataAccess:digest', ...args),
    get: (): Promise<unknown> => ipcRenderer.invoke('addons:dataAccess:get'),
    set: hostPreload.set as {
      (addonId: string, patch: Record<string, boolean | null> | null): Promise<unknown>
      (addonId: string, patch: Record<string, boolean | null> | null, expect: AddonDataExpect): Promise<AddonDataSetResult>
    },
    onChanged: (cb: (r: unknown) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, r: unknown): void => cb(r)
      ipcRenderer.on('addons:dataAccess:changed', h)
      return () => { ipcRenderer.removeListener('addons:dataAccess:changed', h) }
    },
  },
  /** 让 Tangu 适配(插件拓展第 2 期第 6 步,electron/addonRebase.ts):动作只有主窗收;list / swapped / onChanged 谁都能用。 */
  addonsRebase: {
    list: (): Promise<unknown> => ipcRenderer.invoke('addons:rebase:list'),
    swapped: (): Promise<unknown> => ipcRenderer.invoke('addons:rebase:swapped'),
    start: (req: unknown): Promise<unknown> => ipcRenderer.invoke('addons:rebase:start', req),
    verify: (id: string, hooks: unknown): Promise<unknown> => ipcRenderer.invoke('addons:rebase:verify', id, hooks),
    swap: (id: string, records?: Record<string, string | null> | null): Promise<unknown> => ipcRenderer.invoke('addons:rebase:swap', id, records ?? null),
    restore: (id: string, why: 'post-check' | 'user', detail?: string): Promise<unknown> => ipcRenderer.invoke('addons:rebase:restore', id, why, detail),
    report: (id: string, patch: unknown): Promise<unknown> => ipcRenderer.invoke('addons:rebase:report', id, patch),
    dismiss: (id: string): Promise<unknown> => ipcRenderer.invoke('addons:rebase:dismiss', id),
    diff: (id: string): Promise<unknown> => ipcRenderer.invoke('addons:rebase:diff', id),
    /** 记号因摘要算不出而留着(list 条目 stuck: 'digest-unreadable')的「就用现在这份」(只收主窗;shared/addonRebaseIpc.ts)。 */
    releaseStuck: (id: string): Promise<AddonRebaseReleaseResult> => ipcRenderer.invoke('addons:rebase:releaseStuck', id),
    /** 商店同版本重装时要写回的本机记录(写回后 ack;ack 收主窗和商店窗)。 */
    pendingRecords: (): Promise<AddonRebasePendingRecords[]> => ipcRenderer.invoke('addons:rebase:pendingRecords'),
    ackPendingRecords: (id: string): Promise<AddonRebaseAckResult> => ipcRenderer.invoke('addons:rebase:ackPendingRecords', id),
    onChanged: (cb: (jobs: unknown) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, jobs: unknown): void => cb(jobs)
      ipcRenderer.on('addons:rebase:changed', h)
      return () => { ipcRenderer.removeListener('addons:rebase:changed', h) }
    },
  },
  /** 本窗口订阅着的在飞 run 数(「有会话运行时不休眠」,开关与判定在主进程 keepAwake.ts)。 */
  reportRunningSessions: (count: number): void => ipcRenderer.send('power:running', count),
  /** 在跑 / 等你的会话(托盘 / 菜单栏列出,借鉴 Comma 2.6);各窗口各报一份、主进程按窗口并起来,清洗在 tray.ts sanitizeTraySessions。 */
  setTraySessions: (rows: Array<{ id: string; title: string; state: 'run' | 'wait' }>): void => ipcRenderer.send('tray:sessions', rows),
  /** 拖入文件 → 绝对路径(Electron≥32 File.path 已移除,必须 webUtils 在渲染层取)。 */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** 本机工作区文件浏览:列目录 / 读文件(主进程 fs)。 */
  listDir: (dirPath: string): Promise<Array<{ name: string; isDir: boolean; size: number; path: string }>> =>
    ipcRenderer.invoke('fs:listDir', dirPath),
  /** 单条目 stat(侧栏悬停提示):文件→修改/创建时间;目录→另带直接子项计数。不存在/无权限 → null。
   *  birthtimeMs 为 null = 该文件系统拿不到创建时间(Linux 常见),调用方省略「创建」那行。 */
  inspectHostEntry: (path: string, destination = false) => ipcRenderer.invoke('fs:inspectClipboard', path, destination),
  pasteHostEntry: (request: import('./hostClipboard').HostTransfer) => ipcRenderer.invoke('fs:pasteClipboard', request),
  statPath: (p: string): Promise<{ isDir: boolean; mtimeMs: number; birthtimeMs: number | null; files?: number; folders?: number } | null> =>
    ipcRenderer.invoke('fs:stat', p),
  readHostFile: (filePath: string): Promise<{ mimeType: string; content: string; size: number; mtimeMs?: number; tooLarge?: boolean }> =>
    ipcRenderer.invoke('fs:readFile', filePath),
  /** 用系统默认应用打开(预览不支持的类型)。 */
  openHostPath: (p: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('fs:openPath', p),
  openChatDirectory: (p: string): Promise<'opened' | 'file' | 'unavailable'> => ipcRenderer.invoke('fs:openChatDirectory', p),
  /** Coding Space:把工作区目录挂本地静态服务器,返回 origin(iframe 加载多文件 web app 预览)。 */
  codePreviewServe: (rootDir: string): Promise<{ origin: string }> => ipcRenderer.invoke('codePreview:serve', rootDir),
  codePreviewStop: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('codePreview:stop'),
  /** 单文件 HTML 预览:挂其所在目录到令牌根,返回可直接加载的 http URL。 */
  codePreviewServePath: (filePath: string): Promise<{ url: string }> => ipcRenderer.invoke('codePreview:servePath', filePath),
  /** 无本机路径的 HTML(云沙箱/对话内联):把文本挂到令牌根,同样拿到真实源。 */
  codePreviewServeHtml: (html: string): Promise<{ url: string }> => ipcRenderer.invoke('codePreview:serveHtml', html),
  /** 网页卡片的缩略图:主进程离屏截一张 http(s) 页面(见 electron/pageThumb.ts);拍不到 → null。 */
  pageThumb: (url: string, version?: string): Promise<{ dataUrl: string; title: string } | null> => ipcRenderer.invoke('pageThumb:capture', url, version),
  /** Coding Space 项目根 ~/Forsion/Project(确保存在)。 */
  codeProjectsRoot: (): Promise<string> => ipcRenderer.invoke('codeProjects:root'),
  codeStudioWatch: (root: string | null) => ipcRenderer.invoke('codeStudio:watch', root),
  onCodeStudioChanged: (cb: (change: { root: string; path: string | null; error?: string }) => void) => {
    const listener = (_e: unknown, change: { root: string; path: string | null; error?: string }) => cb(change)
    ipcRenderer.on('codeStudio:changed', listener)
    return () => ipcRenderer.removeListener('codeStudio:changed', listener)
  },
  codeStudioVersions: (root: string) => ipcRenderer.invoke('codeStudio:versions', root),
  codeStudioSnapshot: (root: string, name: string) => ipcRenderer.invoke('codeStudio:snapshot', root, name),
  codeStudioRestore: (root: string, id: string) => ipcRenderer.invoke('codeStudio:restore', root, id),
  // git 版本(只给有 git 的用户;没有 → History 面板显示安装建议)
  codeStudioGitStatus: (root: string) => ipcRenderer.invoke('codeStudio:gitStatus', root),
  codeStudioGitVersions: (root: string) => ipcRenderer.invoke('codeStudio:gitVersions', root),
  // 提交标题写下就不可变、且直接显示在 History 面板 → 兜底名 / 备份名 / 「恢复到」前缀由渲染层按当前语言传入。
  codeStudioGitCommit: (root: string, input: { name: string; auto: boolean; untitled?: string }) => ipcRenderer.invoke('codeStudio:gitCommit', root, input),
  codeStudioGitRestore: (root: string, id: string, labels?: { backup?: string; restorePrefix?: string }) => ipcRenderer.invoke('codeStudio:gitRestore', root, id, labels),
  // ── 造物(Creations)Space:本机做出来的产物(id 在项目目录的 sidecar 里,渲染层永远只传 id)──
  productsList: () => ipcRenderer.invoke('products:list'),
  productsGet: (id: string) => ipcRenderer.invoke('products:get', id),
  productsEnsure: (dir: string) => ipcRenderer.invoke('products:ensure', dir),
  productsUpdate: (id: string, patch: Record<string, unknown>) => ipcRenderer.invoke('products:update', id, patch),
  productsServe: (id: string) => ipcRenderer.invoke('products:serve', id),
  productsShortcut: (id: string, fallbackName?: string) => ipcRenderer.invoke('products:shortcut', id, fallbackName),
  productsTrash: (id: string, expect: { action: 'trash' | 'unregister'; dirId?: string }) => ipcRenderer.invoke('products:trash', id, expect),
  productsCreate: (name: string) => ipcRenderer.invoke('products:create', name),
  productsRegister: (source: string, within: string, strict: boolean) => ipcRenderer.invoke('products:register', source, within, strict),
  productsIsCreation: (dir: string): Promise<boolean> => ipcRenderer.invoke('products:isCreation', dir),
  productsExternalLaunchAllowed: (id: string): Promise<boolean> => ipcRenderer.invoke('products:externalLaunchAllowed', id),
  productsExternalLaunchNeedsReauth: (id: string): Promise<boolean> => ipcRenderer.invoke('products:externalLaunchNeedsReauth', id),
  /** 开发态插件的加载 / 卸载由主进程向**每个窗口**广播:收到就重载这些插件 id(卸载 = 来源没了 → 拆掉)。 */
  onDevPluginsChanged: (cb: (change: { pluginIds: string[] }) => void) => {
    const listener = (_e: unknown, change: { pluginIds: string[] }) => cb(change)
    ipcRenderer.on('plugins:devChanged', listener)
    return () => ipcRenderer.removeListener('plugins:devChanged', listener)
  },
  // ── Forsion Connect:Coding Space 项目发布到云端托管(token 留主进程) ──
  connectMeta: (dir: string): Promise<{ slug?: string }> => ipcRenderer.invoke('connect:meta', dir),
  connectList: (): Promise<any> => ipcRenderer.invoke('connect:list'),
  connectPublish: (p: { dir: string; name: string; slug: string; entry: string }): Promise<any> =>
    ipcRenderer.invoke('connect:publish', p),
  connectUnpublish: (slug: string): Promise<any> => ipcRenderer.invoke('connect:unpublish', slug),
  connectListingApply: (p: { slug: string; summary: string }): Promise<any> => ipcRenderer.invoke('connect:listingApply', p),
  connectListingWithdraw: (slug: string): Promise<any> => ipcRenderer.invoke('connect:listingWithdraw', slug),
  connectStore: (): Promise<any> => ipcRenderer.invoke('connect:store'),
  /** 写回文本文件(工作区 .md 编辑):原子写;expectedMtimeMs 不符返回 conflict 不覆盖。 */
  writeHostFile: (filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean): Promise<{ ok?: boolean; conflict?: boolean; mtimeMs: number }> =>
    ipcRenderer.invoke('fs:writeFile', filePath, content, expectedMtimeMs, createNew),
  /** writeHostFile for a page that is going away (pagehide): blocks until the host wrote it, refused it (conflict) or failed
   *  ({ error }). Only there: it stalls the whole renderer for the write. */
  writeHostFileSync: (filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean): { ok?: boolean; conflict?: boolean; mtimeMs?: number; error?: string } =>
    ipcRenderer.sendSync('fs:writeFileSync', filePath, content, expectedMtimeMs, createNew),
  /** Count of open workspace .md tabs plus drawing and database stores with work to save or collect. */
  reportOpenEditors: (count: number): void => ipcRenderer.send('wsfile:open-editors', count),
  onNoteDraftMoved: (cb: (event: { root: string; from: string; to: string }) => void): (() => void) => {
    const moved = (_: Electron.IpcRendererEvent, event: { root: string; from: string; to: string }): void => cb(event)
    ipcRenderer.on('window:noteDraftMoved', moved)
    return () => { ipcRenderer.removeListener('window:noteDraftMoved', moved) }
  },
  /** Save workspace tabs and pending store changes on quit. The host waits up to a timeout for
   *  attempts to finish, including failed writes. */
  onQuitSave: (cb: () => Promise<void>): (() => void) => {
    quitSaves.add(cb)
    return () => { quitSaves.delete(cb) }
  },
  // ── 本机工作区文件操作:重命名 / 新建文件夹 / 删除到回收站 / 在文件管理器显示 / 原生拖出 ──
  renameHostPath: (oldPath: string, newName: string): Promise<{ path: string }> =>
    ipcRenderer.invoke('fs:rename', oldPath, newName),
  mkdirHost: (parentDir: string, name: string): Promise<{ path: string }> =>
    ipcRenderer.invoke('fs:mkdir', parentDir, name),
  trashHostPath: (p: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:trash', p),
  revealHostPath: (p: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:reveal', p),
  /** Forsion Clip 手动安装:把随包的扩展复制到用户找得到的位置(版本变了才覆盖)/ 替用户打开 Chrome / Edge 扩展页
   *  (mac 直达;Windows 开新窗口 + 复制地址;别处复制地址)。拖拽走 startHostDrag。 */
  clipExtension: {
    /** update=false:只补缺,不动已有副本(浏览器正从那里加载);用户要(重新)装的那一下才传 true 换成随包版本。 */
    prepare: (update?: boolean): Promise<{ dir: string; version: string; bundled: string } | { error: string }> => ipcRenderer.invoke('clipExt:prepare', update === true),
    browsers: (): Promise<Array<'chrome' | 'edge'>> => ipcRenderer.invoke('clipExt:browsers'),
    openExtensionsPage: (browser: 'chrome' | 'edge'): Promise<{ ok: true } | { ok: false; copied: true; reason: 'launched' | 'not-found' | 'unsupported' }> => ipcRenderer.invoke('clipExt:openExtensions', browser),
  },
  /** 平台账号(platformAccounts.ts):内置浏览器里某个平台的登录信息,插件经 ctx.app.platformAccounts 用。 */
  platformAccounts: {
    status: (platform: string): Promise<unknown> => ipcRenderer.invoke('platformAccounts:status', platform),
    connect: (platform: string, pluginId: string, pluginName: string): Promise<unknown> => ipcRenderer.invoke('platformAccounts:connect', platform, pluginId, pluginName),
    paste: (platform: string, pluginId: string, text: string): Promise<unknown> => ipcRenderer.invoke('platformAccounts:paste', platform, pluginId, text),
    disconnect: (platform: string): Promise<unknown> => ipcRenderer.invoke('platformAccounts:disconnect', platform),
    cookie: (platform: string, pluginId: string, pluginName: string): Promise<string | null> => ipcRenderer.invoke('platformAccounts:cookie', platform, pluginId, pluginName),
  },
  /** 原生拖出:在元素 onDragStart 里 e.preventDefault() 后调用,主进程接管系统级拖拽;系统拖拽开始前松手就取消。
   *  路径要等一会儿才有(先复制再拖)时在 onDragStart 里直接传 Promise:等待期间松手同样取消。null = 不拖。 */
  startHostDrag: (filePath: string | Promise<string | null>): void => {
    void dragOut(Promise.resolve(filePath).then((p) => (p ? { paths: [p], icon: 'type' } : null)))
  },
  /** 拖 OS 文件/文件夹进 host 工作区目录 → 原生复制(重名加序号)。 */
  copyHostFiles: (srcPaths: string[], destDir: string): Promise<{ copied: number }> =>
    ipcRenderer.invoke('fs:copy', srcPaths, destDir),
  /** 复合笔记(X.md + X.fd)成对复制:整套共用一个可用 stem,免得两半被分别改名拆散。 */
  copyNoteBundles: (items: Array<{ md: string; fd?: string }>, destDir: string): Promise<{ copied: number }> =>
    ipcRenderer.invoke('fs:copyBundle', items, destDir),
  /** 拖一行到文件夹 → 移动(同卷 rename)。 */
  moveHostPath: (srcPath: string, destDir: string): Promise<{ path: string }> =>
    ipcRenderer.invoke('fs:move', srcPath, destDir),
  // ── 直连 provider 管理(~/.tangu/providers.json;managed 模式保存后自动重启后端加载)──
  listProviders: (): Promise<any[]> => ipcRenderer.invoke('providers:list'),
  saveProvider: (provider: Record<string, any>, expected?: Record<string, any> | null): Promise<any[]> => ipcRenderer.invoke('providers:save', provider, expected),
  /** 本机 CC Switch / Claude Code / Codex 里能导入的连接(只有 key 末 4 位)。 */
  scanLocalProviders: (force?: boolean): Promise<any[]> => ipcRenderer.invoke('providers:scanLocal', force),
  importLocalProviders: (ids: string[]): Promise<any[]> => ipcRenderer.invoke('providers:importLocal', ids),
  deleteProvider: (providerId: string): Promise<any[]> => ipcRenderer.invoke('providers:delete', providerId),
  // ── MCP server 管理(~/.tangu/mcp.json;保存后托管后端重启重连)──
  importMcpConfig: (cfg: { config: unknown; name?: string; replaceNames?: string[]; expected?: Record<string, any> }) => ipcRenderer.invoke('mcp:import', cfg),
  // 连接器目录(connectorCatalog.ts):只在桌面(有本机引擎)出现 —— 商店的「连接器」分类与设置页那一块按这组键门控
  connectorsList: (refresh?: boolean): Promise<any> => ipcRenderer.invoke('connectors:list', refresh),
  connectorsConnect: (id: string, taken?: string[]): Promise<{ name: string; added: boolean }> => ipcRenderer.invoke('connectors:connect', id, taken),
  connectorsRemove: (name: string): Promise<void> => ipcRenderer.invoke('connectors:remove', name),
  readMcpConfig: (): Promise<{ mcpServers: Record<string, any> }> => ipcRenderer.invoke('mcp:read'),
  writeMcpConfig: (cfg: { mcpServers: Record<string, any>; base?: Record<string, any> }): Promise<{ mcpServers: Record<string, any> }> =>
    ipcRenderer.invoke('mcp:write', cfg),
  // ── 跨生态 agent 资产发现/导入(~/.claude、~/.codex、~/.hermes → ~/.tangu)──
  discoveryScan: (): Promise<any> => ipcRenderer.invoke('discovery:scan'),
  discoveryImportMcp: (names: string[]): Promise<{ imported: string[]; reserved?: string[] }> =>
    ipcRenderer.invoke('discovery:importMcp', names),
  // ── 拖入式主题(~/.tangu/themes/;主进程读盘成字符串,渲染端 <style> 注入)──
  startupAppearance: {
    initial: currentAppearance,
    // Windows can report reduced motion in the main process while renderer media queries miss it.
    prefersReducedMotion: ipcRenderer.sendSync('appearance:reducedMotion') === true,
    softwareRendering: ipcRenderer.sendSync('appearance:softwareRendering') === true,
    whenShown: (): Promise<number> => ipcRenderer.invoke('appearance:shown'),
    update: (patch: AppearancePatch, clearPlugin?: string): Promise<StartupAppearance> => ipcRenderer.invoke('appearance:update', patch, clearPlugin),
    subscribe: (cb: (value: StartupAppearance) => void) => {
      appearanceListeners.add(cb)
      cb(currentAppearance)
      return () => { appearanceListeners.delete(cb) }
    },
  },
  listThemes: (): Promise<Array<{ id: string; manifest: Record<string, any>; css: string; migratedFrom?: string }>> =>
    ipcRenderer.invoke('themes:list'),
  openThemesDir: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('themes:openDir'),
  /** 当前主题请求窗口级系统材质，并同步经白名单校验的实色降级底。 */
  setWindowMaterial: (input: { material: 'opaque' | 'system-glass'; mode: 'light' | 'dark'; backgroundColor?: string }): Promise<{ ok: boolean; native?: boolean; supported?: boolean }> =>
    ipcRenderer.invoke('window:setMaterial', input),
  setTabTitleBar: (input: { height: number; symbolColor: string; wholeUnit?: boolean }): Promise<{ ok: boolean; fullscreen?: boolean }> =>
    ipcRenderer.invoke('window:setTabTitleBar', input),
  /** macOS:把红绿灯中心摆到本窗顶条的中线(视口 px);end = 第三颗灯右缘(视口 px),给标签行让位用。 */
  setTrafficLights: (input: { centerY: number }): Promise<{ ok: boolean; end?: number }> =>
    ipcRenderer.invoke('window:setTrafficLights', input),
  onTabTitleBarFullscreen: (cb: (fullscreen: boolean) => void): (() => void) => {
    const listener = (_e: unknown, fullscreen: boolean): void => cb(fullscreen)
    ipcRenderer.on('window:tabTitleBarFullscreen', listener)
    return () => ipcRenderer.removeListener('window:tabTitleBarFullscreen', listener)
  },
  sampleAmbientPalette: (rect: import('../shared/ambientPalette').AmbientRect, force?: boolean): Promise<import('../shared/ambientPalette').AmbientPalette | null> => ipcRenderer.invoke('ui:ambientPalette', rect, force),
  // 设置界面「打开文件夹」:agent(slug 缺省=agents 根)/ skills 目录。
  openAgentDir: (slug?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('agents:openDir', slug),
  openSkillsDir: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('skills:openDir'),
  openPluginsDir: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('plugins:openDir'),
  // ── Forsion Market(浏览/详情/安装全走主进程:公开浏览 + 本地解压安装)──
  marketList: (type?: string): Promise<{ items: any[] }> => ipcRenderer.invoke('market:list', type),
  marketRead: (id: string, resource: string, offset?: number): Promise<any> => ipcRenderer.invoke('market:read', id, resource, offset),
  marketDetail: (id: string): Promise<any> => ipcRenderer.invoke('market:detail', id),
  marketCountAutomation: (id: string): Promise<{ ok: boolean; code?: string; network?: boolean }> => ipcRenderer.invoke('market:countAutomation', id),
  marketUpdateStatus: () => ipcRenderer.invoke('market:updateStatus'),
  marketSetAutoUpdate: (id: string, on: boolean) => ipcRenderer.invoke('market:setAutoUpdate', id, on),
  marketCheckUpdates: (): Promise<void> => ipcRenderer.invoke('market:checkUpdates'),
  // 插件拓展第 2 期第 3 步:暂存包(只读)、「有拓展对不上时先别更新」、主窗记下的「先别换」、「仍然更新」
  marketStagedPlugin: (id: string): Promise<import('../shared/marketPluginUpdates').StagedPluginInfo | null> => ipcRenderer.invoke('market:stagedPlugin', id),
  marketSetHoldOnAddonMismatch: (id: string, on: boolean): Promise<import('../shared/marketPluginUpdates').MarketPluginUpdates> => ipcRenderer.invoke('market:setHoldOnAddonMismatch', id, on),
  marketSetAddonHold: (id: string, hold: import('../shared/marketPluginUpdates').MarketAddonHold | null): Promise<import('../shared/marketPluginUpdates').MarketPluginUpdates> => ipcRenderer.invoke('market:setAddonHold', id, hold),
  marketUpdateAnyway: (id: string, version: string): Promise<import('../shared/marketPluginUpdates').MarketPluginUpdates> => ipcRenderer.invoke('market:updateAnyway', id, version),
  marketSetAutoUpdateAll: (on: boolean): Promise<import('../shared/marketPluginUpdates').MarketPluginUpdates> => ipcRenderer.invoke('market:setAutoUpdateAll', on),
  marketRollback: (type: string, slug: string, version: string, market?: { id: string; name?: string }): Promise<import('../shared/marketPluginUpdates').PluginRollbackResult & { path: string; id?: string }> => ipcRenderer.invoke('market:rollback', type, slug, version, market),
  onMarketUpdateStatus: (cb: (state: import('../shared/marketPluginUpdates').MarketPluginUpdates) => void): (() => void) => {
    let off = false, received = false
    const listener = (_e: unknown, state: import('../shared/marketPluginUpdates').MarketPluginUpdates): void => { received = true; cb(state) }
    ipcRenderer.on('market:updateStatus', listener)
    void ipcRenderer.invoke('market:updateStatus').then((state) => { if (!off && !received) cb(state) }).catch(() => {})
    return () => { off = true; ipcRenderer.removeListener('market:updateStatus', listener) }
  },
  /** `expect.type`: for store-source items, the type the user confirmed; main refuses the install if it changed.
   *  `expect.ack`: the scripts / audit warning the user confirmed for a source skill (main counts again and refuses more). */
  marketInlineReview: true,
  marketInstall: (id: string, version?: string, expect?: { type: string; commit?: string; ack?: { scripts: number; audit: boolean } }, extra?: { reviewSlot?: string; codeNotice?: boolean; createOnlySlug?: string; addonRecords?: Record<string, string | null> }): Promise<{ ok: boolean; path: string; files: number; type: string; slug: string; addonKept?: { jobId: string; records: Record<string, string | null> | null; adapted: boolean } }> =>
    extra ? ipcRenderer.invoke('market:install', id, version, expect, extra) : ipcRenderer.invoke('market:install', id, version, expect),
  // 内容拓展(C7):放进当前打开的本机智库 / 按本机记录退掉(只动没改过的,进智库回收站)
  marketContentState: (items: Array<{ itemId: string; folder: string }>): Promise<import('../shared/marketContent').ContentStateAnswer> => ipcRenderer.invoke('market:contentState', items),
  marketContentInstall: (itemId: string, opts: { folder: string; vault: string; version?: string; copy?: boolean }): Promise<import('../shared/marketContent').ContentInstallResult> => ipcRenderer.invoke('market:contentInstall', itemId, opts),
  marketContentRemovePlan: (itemId: string, vault: string): Promise<import('../shared/marketContent').ContentRemovePlan> => ipcRenderer.invoke('market:contentRemovePlan', itemId, vault),
  marketContentRemove: (itemId: string, vault: string): Promise<import('../shared/marketContent').ContentRemoveResult> => ipcRenderer.invoke('market:contentRemove', itemId, vault),
  marketContentDismiss: (itemId: string, version: string): Promise<boolean> => ipcRenderer.invoke('market:contentDismiss', itemId, version),
  // 安装进度(阶段 + 当前在试第几个下载地址 + 字节):主进程只推给发起窗口,渲染层按 id 过滤。
  onMarketInstallProgress: (cb: (ev: MarketInstallProgress) => void): (() => void) => {
    const listener = (_e: unknown, ev: MarketInstallProgress): void => cb(ev)
    ipcRenderer.on('market:installProgress', listener)
    return () => ipcRenderer.removeListener('market:installProgress', listener)
  },
  marketInstalled: (): Promise<Record<string, string[]>> => ipcRenderer.invoke('market:installed'),
  marketUninstall: (type: string, slug: string): Promise<{ ok: boolean; path: string; type: string; id?: string }> =>
    ipcRenderer.invoke('market:uninstall', type, slug),
  // ── 后端插件卸载(仅 ~/.tangu/plugins 用户目录;设置清理走后端 DELETE,重启由前端触发)──
  pluginsUserInstalled: (): Promise<Array<{ id: string; slug: string }>> => ipcRenderer.invoke('plugins:userInstalled'),
  pluginsUninstall: (id: string, movedSlug?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('plugins:uninstall', id, movedSlug),
  marketForget: (type: string, slug: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('market:forget', type, slug),
  // ── 商店来源(第三方目录;主进程 electron/storeSources.ts)──
  marketSourcesList: (locale?: string): Promise<import('../shared/storeSources').StoreSourceInfo[]> => ipcRenderer.invoke('marketSources:list', locale),
  marketSourcesProbe: (input: string, locale?: string): Promise<{ uri: string; kind: string; title: string; count: number; duplicate?: string }> => ipcRenderer.invoke('marketSources:probe', input, locale),
  marketSourcesAdd: (input: string, locale?: string): Promise<import('../shared/storeSources').StoreSourceInfo> => ipcRenderer.invoke('marketSources:add', input, locale),
  marketSourcesRemove: (id: string): Promise<void> => ipcRenderer.invoke('marketSources:remove', id),
  marketSourcesSetDisabled: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('marketSources:setDisabled', id, on),
  marketSourcesTrust: (id: string): Promise<void> => ipcRenderer.invoke('marketSources:trust', id),
  marketSourcesSetDeclared: (list: import('../shared/storeSources').DeclaredStoreSource[]): Promise<void> => ipcRenderer.invoke('marketSources:setDeclared', list),
  marketSourcesSearchSkillsSh: (query: string) => ipcRenderer.invoke('marketSources:searchSkillsSh', query),
  marketSourcesSkillsShSummaries: (hits: unknown) => ipcRenderer.invoke('marketSources:skillsShSummaries', hits),
  marketSourcesPreviewSkillsSh: (repo: string, skill: string) => ipcRenderer.invoke('marketSources:previewSkillsSh', repo, skill),
  marketSourcesResolveSkillsSh: (repo: string, skill: string) => ipcRenderer.invoke('marketSources:resolveSkillsSh', repo, skill),
  marketSourcesCatalog: (id: string, opts?: { refresh?: boolean; locale?: string }): Promise<import('../shared/storeSources').StoreSourceCatalog> => ipcRenderer.invoke('marketSources:catalog', id, opts),
  onMarketSourcesChanged: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('marketSources:changed', listener)
    return () => ipcRenderer.removeListener('marketSources:changed', listener)
  },
  marketSourcesInstalls: (locale?: string): Promise<import('../shared/storeSources').StoreSourceInstall[]> => ipcRenderer.invoke('marketSources:installs', locale),
  marketSourcesItem: (cardId: string, locale?: string): Promise<import('../shared/storeSources').StoreSourceCard> => ipcRenderer.invoke('marketSources:item', cardId, locale),
  // ── 用户自定义 Space(~/.tangu/spaces;数据化布局配方,market type='space' 同目录)──
  spacesList: (disabledPluginIds?: string[]): Promise<Array<{ slug: string; json: string; plugin?: string; iconUrl?: string }>> => ipcRenderer.invoke('spaces:list', disabledPluginIds),
  spacesSave: (slug: string, json: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('spaces:save', slug, json),
  spacesUserExists: (slug: string): Promise<boolean> => ipcRenderer.invoke('spaces:user-exists', slug),
  spacesDelete: (slug: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('spaces:delete', slug),
  // ── 环境检测 + 引导安装(首启向导;run 仅认 check 登记的 opaque id)──
  envCheck: (): Promise<any[]> => ipcRenderer.invoke('env:check'),
  envRun: (installId: string): Promise<{ exitCode: number }> => ipcRenderer.invoke('env:run', installId),
  envTestMirror: (
    mirror?: 'default' | 'china',
  ): Promise<{ mirror: 'default' | 'china'; targets: Array<{ name: string; url: string; ok: boolean; status: number; latencyMs: number; error?: string }> }> =>
    ipcRenderer.invoke('env:test-mirror', mirror),
  onEnvOutput: (cb: (ev: { installId: string; line: string }) => void): (() => void) => {
    const listener = (_e: unknown, ev: { installId: string; line: string }): void => cb(ev)
    ipcRenderer.on('env:output', listener)
    return () => ipcRenderer.removeListener('env:output', listener)
  },
  // Forsion 插件依赖应用:白名单查表登记 → 拿 installId 走 envRun 执行(null=无一键命令,降级官网)
  requestKnownAppInstall: (appId: string): Promise<{ installId: string; command: string } | null> =>
    ipcRenderer.invoke('plugin:request-install', appId),
  // ── 桌面级共享语音转写(任意功能复用:聊天框、Amadeus…;主进程本地/自带-key,不经引擎)──
  // timestamps 不传 = 回纯文本(语音输入);传 true = 回 { text, segments }(视频转录要的分段时间戳)。
  openVoiceInput,
  /** 全局语音输入(官方「语音输入」插件用的窄接口;主进程 electron/dictation/)。只能开关服务、换快捷键、读状态、请辅助功能授权 ——
   *  没有一条能往别的应用写字:写字只发生在用户按快捷键开出来的那次听写里,文字只认胶囊交回来的。macOS / Windows 才有。 */
  ...(process.platform === 'darwin' || process.platform === 'win32' ? {
    dictation: {
      state: (): Promise<DictationState> => ipcRenderer.invoke(DICTATION_CHANNELS.state),
      /** 挂租约:本窗口在,服务就开着;本窗口关 / 重载 / 再调一次 attach(false) 就撤。 */
      attach: (on: boolean): Promise<DictationState> => ipcRenderer.invoke(DICTATION_CHANNELS.attach, on === true),
      setHotkey: (hotkey: string): Promise<DictationState> => ipcRenderer.invoke(DICTATION_CHANNELS.setHotkey, String(hotkey).slice(0, 64)),
      /** macOS:弹系统的辅助功能授权提示(往别的应用粘贴要它)。 */
      allowAccessibility: (): Promise<DictationState> => ipcRenderer.invoke(DICTATION_CHANNELS.allow),
      onChange: (cb: (s: DictationState) => void): (() => void) => {
        const h = (_e: unknown, s: DictationState) => cb(s)
        ipcRenderer.on(DICTATION_CHANNELS.changed, h)
        return () => { ipcRenderer.removeListener(DICTATION_CHANNELS.changed, h) }
      },
    },
  } : {}),
  transcribeAudio: (req: { audioBase64: string; dictation?: boolean; mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }): Promise<string | { text: string; segments?: Array<{ start: number; end: number; text: string }> }> =>
    ipcRenderer.invoke('asr:transcribe', req),
  // 按路径转写:几十 MB 的视频音轨不该走 base64 过 IPC,主进程直接读盘。
  transcribeAudioFile: (filePath: string, req?: { mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }): Promise<string | { text: string; segments?: Array<{ start: number; end: number; text: string }> }> =>
    ipcRenderer.invoke('asr:transcribeFile', filePath, req),
  // 侧边拼接(App Dock,macOS):对话面板贴在别的 App 窗口旁边。open 任何窗口可调;其余只有面板窗口自己调得通。
  appDockSupported: process.platform === 'darwin' || process.platform === 'win32',
  appDockOpen: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('appDock:open'),
  appDockReady: (): Promise<import('../shared/appDock').DockState> => ipcRenderer.invoke('appDock:ready'),
  appDockCandidates: (): Promise<{ windows: import('../shared/appDock').DockCandidate[]; error?: string }> => ipcRenderer.invoke('appDock:candidates'),
  appDockAttach: (target: import('../shared/appDock').DockWindow): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('appDock:attach', target),
  appDockDetach: (): Promise<void> => ipcRenderer.invoke('appDock:detach'),
  /** 内置浏览器点选元素(契约见 shared/browserPick.ts):guestId = <webview>.getWebContentsId()。start 在点下 / 取消时兑现。 */
  browserControl: {
    onChange: (cb: (event: import('../shared/browserControl').BrowserControlEvent) => void): (() => void) => {
      const listener = (_: unknown, event: import('../shared/browserControl').BrowserControlEvent): void => cb(event)
      ipcRenderer.on('browserControl:change', listener)
      return () => { ipcRenderer.removeListener('browserControl:change', listener) }
    },
    attach: (id: string, guestId: number): Promise<boolean> => ipcRenderer.invoke('browserControl:attach', id, guestId),
    take: (id: string): Promise<boolean> => ipcRenderer.invoke('browserControl:take', id),
    resume: (id: string): Promise<boolean> => ipcRenderer.invoke('browserControl:resume', id),
  },
  browserPick: {
    start: (guestId: number): Promise<import('../shared/browserPick').PickResponse> => ipcRenderer.invoke('browserPick:start', guestId),
    control: (guestId: number, action: 'cancel' | 'parent'): Promise<boolean> => ipcRenderer.invoke('browserPick:control', guestId, action),
  },
  /** 应用 / 窗口引用(macOS 与 Windows;别的平台列表为空;契约见 shared/appRefs.ts)。 */
  appRefs: {
    list: (): Promise<import('../shared/appRefs').AppRefList> => ipcRenderer.invoke('appRefs:list'),
    status: (refs: import('../shared/appRefs').AppRef[]): Promise<import('../shared/appRefs').AppRefStatus[]> => ipcRenderer.invoke('appRefs:status', refs),
    open: (ref: import('../shared/appRefs').AppRef): Promise<{ ok: boolean; landed?: 'window' | 'app'; error?: string }> => ipcRenderer.invoke('appRefs:open', ref),
    frontmost: (): Promise<import('../shared/appRefs').AppRef | null> => ipcRenderer.invoke('appRefs:frontmost'),
    icons: (ids: string[]): Promise<Record<string, string | null>> => ipcRenderer.invoke('appRefs:icons', ids),
    /** 这条命令此刻生效的热键('mod+mod' / 'shift+shift' / 'mod+shift+k'…;'' = 解绑):主进程据此订阅助手的手势或注册全局快捷键。 */
    setGlobalHotkey: (hotkey: string): void => ipcRenderer.send('appRefs:globalHotkey', typeof hotkey === 'string' ? hotkey : ''),
    /** 按快捷键时那扇窗口的截图(JPEG base64);截不到 → null。只认这次运行里经手过的窗口。 */
    snapshot: (ref: import('../shared/appRefs').AppRef): Promise<{ mimeType: string; data: string } | null> => ipcRenderer.invoke('appRefs:snapshot', ref),
    /** 主窗关着时按下的那一条(主进程替它存着,30 秒内有效);取一次就清。 */
    takePendingHotkey: (): Promise<import('../shared/appRefs').AppRef | null> => ipcRenderer.invoke('appRefs:takePendingHotkey'),
    /** 在别的应用里按了全局快捷键:主进程把那一刻最前面的窗口送过来。返回取消函数。 */
    onHotkey: (cb: (ref: import('../shared/appRefs').AppRef) => void): (() => void) => {
      const listener = (_: unknown, ref: import('../shared/appRefs').AppRef): void => cb(ref)
      ipcRenderer.on('appRefs:hotkey', listener)
      return () => { ipcRenderer.removeListener('appRefs:hotkey', listener) }
    },
  },
  appDockSelection: (): Promise<import('../shared/appDock').DockSelection & { error?: string }> => ipcRenderer.invoke('appDock:selection'),
  onAppDockState: (cb: (state: import('../shared/appDock').DockState) => void): (() => void) => {
    const listener = (_: unknown, state: import('../shared/appDock').DockState): void => cb(state)
    ipcRenderer.on('appDock:state', listener)
    return () => ipcRenderer.removeListener('appDock:state', listener)
  },
  // Computer Use 实时画面:最近被操控窗口的一帧(只读,helper 没跑就 active:false;见 electron/computerUse.ts)。
  computerUseLiveView: (opts?: { maxDimension?: number; quality?: number; activeWithinMs?: number; image?: boolean; sinceFrame?: string }): Promise<{
    active: boolean
    windowId?: number
    pid?: number
    app?: string
    bundleId?: string
    title?: string
    width?: number
    height?: number
    jpegBase64?: string
    frameSeq?: string
    unchanged?: boolean
    ageMs?: number
    error?: string
    // helper 协议 20 起的可选字段,见 electron/computerUse.ts 的 CuLiveFrame
    cursor?: { x: number; y: number }
    lastAction?: { kind: string; seq: number; ageMs: number; x?: number; y?: number; label?: string }
    actionCount?: number
    runId?: string
    turnActive?: boolean
  }> => ipcRenderer.invoke('computerUse:liveView', opts),
  // Computer Use 悬浮小画面:宿主私有桥(只有 Electron 桌面有;网页 / 手机没有 → 插件不画「移到悬浮窗」)。
  // 不是公开插件 API,不写进插件作者手册;契约见 electron/computerUsePip.ts。open() 只在用户点了「移到悬浮窗」时调:
  // 已开着就叫到原处回 true;插件没装 / 没启用回 false、不开窗。
  computerUsePip: {
    open: (run?: string): Promise<boolean> => ipcRenderer.invoke('computerUsePip:open', run),
    close: (): Promise<void> => ipcRenderer.invoke('computerUsePip:close'),
    isOpen: (): Promise<boolean> => ipcRenderer.invoke('computerUsePip:isOpen'),
  },
  /** pip 窗自己用:视图挂上了(ok + 内容高)/ 插件不在;之后内容高变了再报。 */
  pipReady: (ok: boolean, height?: number): void => ipcRenderer.send('computerUsePip:ready', ok, height),
  pipResize: (height: number): void => ipcRenderer.send('computerUsePip:resize', height),
  /** pip 窗里的 ctx.tangu.stop / agentStatus 经主进程转给跑着这一轮的窗口(见 frontend/src/computerUsePipAgent.ts)。 */
  pipAgent: {
    stop: (target: unknown): Promise<boolean> => ipcRenderer.invoke('pipAgent:stop', target),
    watch: (key: string, target: unknown): void => ipcRenderer.send('pipAgent:watch', key, target),
    unwatch: (key: string): void => ipcRenderer.send('pipAgent:unwatch', key),
    onStatus: (cb: (key: string, status: unknown) => void): (() => void) => {
      const listener = (_e: unknown, msg: { key?: unknown; status?: unknown }): void => { if (msg && typeof msg.key === 'string') cb(msg.key, msg.status) }
      ipcRenderer.on('pipAgent:status', listener)
      return () => ipcRenderer.removeListener('pipAgent:status', listener)
    },
  },
  /** 其余窗口的应答方:主进程转来 pip 的请求,这边用本窗的 store 回答。 */
  pipAgentHost: {
    ready: (): void => ipcRenderer.send('pipAgent:hostReady'),
    onRequest: (cb: (req: { id?: number; op: string; key?: string; target?: unknown }) => void): (() => void) => {
      const listener = (_e: unknown, req: { id?: number; op: string; key?: string; target?: unknown }): void => cb(req)
      ipcRenderer.on('pipAgent:request', listener)
      return () => ipcRenderer.removeListener('pipAgent:request', listener)
    },
    reply: (id: number, value: unknown): void => ipcRenderer.send('pipAgent:reply', id, value),
    status: (key: string, status: unknown): void => ipcRenderer.send('pipAgent:hostStatus', key, status),
  },
  // 本地语音模型(SenseVoice)下载 / 状态 / 删除 + 下载进度订阅。
  asrLocalStatus: (): Promise<{ ready: boolean; sizeBytes: number }> => ipcRenderer.invoke('asr:localStatus'),
  asrLocalDownload: (): Promise<{ ok: boolean; ready: boolean }> => ipcRenderer.invoke('asr:localDownload'),
  asrLocalRemove: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('asr:localRemove'),
  onAsrLocalProgress: (cb: (ev: { received: number; total: number }) => void): (() => void) => {
    const listener = (_e: unknown, ev: { received: number; total: number }): void => cb(ev)
    ipcRenderer.on('asr:localProgress', listener)
    return () => ipcRenderer.removeListener('asr:localProgress', listener)
  },
  // ── 多窗口:独立窗(拖出的 dockview,无 ribbon)+ mini 悬浮卡片 + floating 面板 ──
  canClaimDraftWindow: (owner: { kind: 'detached' | 'mini' | 'floating'; id: string } | { kind: 'legacy'; at: number }): boolean =>
    ipcRenderer.sendSync('window:canClaimDraft', owner) === true,
  detachedReady: (id: string): Promise<Array<{ type: string; params?: Record<string, unknown> }>> =>
    ipcRenderer.invoke('window:detachedReady', id),
  openDetached: (views: Array<{ type: string; params?: Record<string, unknown> }>, at?: { screenX: number; screenY: number }, opts?: { space?: string }): Promise<{ id: string }> =>
    ipcRenderer.invoke('window:openDetached', views, at, opts),
  /** Space「添加到桌面」:双击快捷方式 = 这个 Space 开在自己的独立窗口里(spaceShortcut.ts)。iconPng = 渲染层画好的 PNG data URL。 */
  addSpaceToDesktop: (input: { id: string; name: string; fallbackName?: string; iconPng?: string; plugin?: string }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }> =>
    ipcRenderer.invoke('spaces:addToDesktop', input),
  /** 开 / 叫出一扇 Mini(同一实体复用、满了不开):结果里 ok:false + reason:'limit' 时调用方负责提示用户。 */
  openMini: (opts?: import('../shared/miniPanel').MiniOpenOptions): Promise<import('../shared/miniPanel').MiniOpenResult | undefined> =>
    ipcRenderer.invoke('window:openMini', opts),
  /** Mini 窗报自己现在显示的实体(换了 Space / 会话之后),主进程据此认「同一个再开」。 */
  miniEntity: (target: import('../shared/miniPanel').MiniOpenOptions): void => ipcRenderer.send('window:miniEntity', target),
  /** 同一实体被再开一次:这扇被叫到前面,轻跳一下。 */
  onMiniNudge: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('window:miniNudge', listener)
    return () => ipcRenderer.removeListener('window:miniNudge', listener)
  },
  /** ctx.clipboard(shared/pluginClipboard.ts)与 ctx.files(shared/pluginFiles.ts)的桥。 */
  pluginClipboard: {
    status: (pluginId: string): Promise<import('../shared/pluginClipboard').ClipboardStatus> => ipcRenderer.invoke('pluginClipboard:status', pluginId),
    watch: (pluginId: string, opts: { ask: boolean; exclude?: readonly string[] }): Promise<import('../shared/pluginClipboard').ClipboardWatchReply> => ipcRenderer.invoke('pluginClipboard:watch', pluginId, opts),
    unwatch: (pluginId: string): void => ipcRenderer.send('pluginClipboard:unwatch', pluginId),
    exclude: (pluginId: string, apps: readonly string[]): Promise<boolean> => ipcRenderer.invoke('pluginClipboard:exclude', pluginId, apps),
    write: (pluginId: string, item: import('../shared/pluginClipboard').ClipboardItem): Promise<boolean> => ipcRenderer.invoke('pluginClipboard:write', pluginId, item),
    paste: (pluginId: string, item: import('../shared/pluginClipboard').ClipboardItem): Promise<import('../shared/pluginClipboard').ClipboardPasteReply> => ipcRenderer.invoke('pluginClipboard:paste', pluginId, item),
    allowPaste: (): void => ipcRenderer.send('pluginClipboard:allowPaste'),
    revoke: (pluginId: string): Promise<boolean> => ipcRenderer.invoke('pluginClipboard:revoke', pluginId),
    onEvent: (cb: (pluginId: string, event: import('../shared/pluginClipboard').ClipboardEvent) => void): (() => void) => {
      const listener = (_e: unknown, pluginId: string, event: import('../shared/pluginClipboard').ClipboardEvent): void => cb(pluginId, event)
      ipcRenderer.on('pluginClipboard:event', listener)
      return () => ipcRenderer.removeListener('pluginClipboard:event', listener)
    },
  },
  pluginFiles: {
    stat: (paths: string[]): Promise<import('../shared/pluginFiles').HostFileInfo[]> => ipcRenderer.invoke('pluginFiles:stat', paths),
    thumbnail: (path: string, size?: number): Promise<string | null> => ipcRenderer.invoke('pluginFiles:thumbnail', path, size),
    startDrag: (what: import('../shared/pluginFiles').DragRequest): Promise<import('../shared/pluginFiles').DragReply> => dragOut(what),
  },
  /** 插件桌面小窗(2026-11-26,shared/desktopWindow.ts):只有主窗用得上,主进程逐条核 sender。 */
  desktopWindow: {
    prepare: (req: import('../shared/desktopWindow').DesktopWindowPrepareRequest): Promise<import('../shared/desktopWindow').DesktopWindowPrepareReply> =>
      ipcRenderer.invoke('desktopWindow:prepare', req),
    setBounds: (id: string, rect: Partial<import('../shared/desktopWindow').DesktopRect>): void => ipcRenderer.send('desktopWindow:setBounds', id, rect),
    passThrough: (id: string, ignore: boolean): void => ipcRenderer.send('desktopWindow:passThrough', id, ignore),
    captureCursor: (id: string, point: import('../shared/desktopWindow').DesktopPoint): Promise<boolean> =>
      ipcRenderer.invoke('desktopWindow:captureCursor', id, point),
    released: (id: string): void => ipcRenderer.send('desktopWindow:released', id),
    close: (id: string): void => ipcRenderer.send('desktopWindow:close', id),
    closePlugin: (pluginId: string): void => ipcRenderer.send('desktopWindow:closePlugin', pluginId),
    screens: (): Promise<import('../shared/desktopWindow').DesktopScreen[]> => ipcRenderer.invoke('desktopWindow:screens'),
    grant: (pluginId: string): Promise<import('../shared/desktopWindow').DesktopWindowGrant> => ipcRenderer.invoke('desktopWindow:grant', pluginId),
    revoke: (pluginId: string): Promise<boolean> => ipcRenderer.invoke('desktopWindow:revoke', pluginId),
    onClosed: (cb: (id: string) => void): (() => void) => {
      const listener = (_e: unknown, id: string): void => cb(id)
      ipcRenderer.on('desktopWindow:closed', listener)
      return () => ipcRenderer.removeListener('desktopWindow:closed', listener)
    },
    onCursor: (cb: (id: string, point: import('../shared/desktopWindow').DesktopPoint | null, observedAt: number) => void): (() => void) => {
      const listener = (_e: unknown, id: string, point: import('../shared/desktopWindow').DesktopPoint | null, observedAt: number): void => cb(id, point, observedAt)
      ipcRenderer.on('desktopWindow:cursor', listener)
      return () => ipcRenderer.removeListener('desktopWindow:cursor', listener)
    },
    onScreensChanged: (cb: (screens: import('../shared/desktopWindow').DesktopScreen[], placed: Record<string, import('../shared/desktopWindow').DesktopRect>) => void): (() => void) => {
      const listener = (_e: unknown, screens: import('../shared/desktopWindow').DesktopScreen[], placed?: Record<string, import('../shared/desktopWindow').DesktopRect>): void => cb(screens, placed ?? {})
      ipcRenderer.on('desktopWindow:screensChanged', listener)
      return () => ipcRenderer.removeListener('desktopWindow:screensChanged', listener)
    },
  },
  openFloatingPanel: (opts: import('../shared/floatingPanel').FloatingPanelOpenOptions): Promise<{ id: string } | undefined> =>
    ipcRenderer.invoke('window:openFloating', opts),
  floatingReady: (id: string): Promise<import('../shared/floatingPanel').FloatingPanelOpenOptions | undefined> =>
    ipcRenderer.invoke('window:floatingReady', id),
  onFloatingTarget: (cb: (opts: import('../shared/floatingPanel').FloatingPanelOpenOptions) => void): (() => void) => {
    const listener = (_e: unknown, opts: import('../shared/floatingPanel').FloatingPanelOpenOptions): void => cb(opts)
    ipcRenderer.on('window:floatingTarget', listener)
    return () => ipcRenderer.removeListener('window:floatingTarget', listener)
  },
  onMiniTarget: (cb: (opts: import('../shared/miniPanel').MiniOpenOptions) => void): (() => void) => {
    const listener = (_e: unknown, opts: import('../shared/miniPanel').MiniOpenOptions): void => cb(opts)
    ipcRenderer.on('window:miniTarget', listener)
    return () => ipcRenderer.removeListener('window:miniTarget', listener)
  },
  miniReady: (): void => ipcRenderer.send('window:miniReady'),
  onMiniDockMotion: (cb: (request: import('../shared/miniDock').MiniDockMotion) => void): (() => void) => {
    const listener = (_e: unknown, request: import('../shared/miniDock').MiniDockMotion): void => cb(request)
    ipcRenderer.on('window:miniDockMotion', listener)
    return () => ipcRenderer.removeListener('window:miniDockMotion', listener)
  },
  miniDockMotionDone: (id: number): void => ipcRenderer.send('window:miniDockMotionDone', id),
  onMiniFreeResizeLayout: (cb: (layout: import('../shared/miniFreeResize').MiniFreeResizeLayout) => void): (() => void) => {
    const listener = (_e: unknown, layout: import('../shared/miniFreeResize').MiniFreeResizeLayout): void => cb(layout)
    ipcRenderer.on('window:miniFreeResizeLayout', listener)
    return () => ipcRenderer.removeListener('window:miniFreeResizeLayout', listener)
  },
  miniFreeResizePainted: (id: number): void => ipcRenderer.send('window:miniFreeResizePainted', id),
  onComputerUseReturn: (cb: (sessionId: string) => void): (() => void) => {
    const listener = (_event: unknown, id: string) => cb(id)
    ipcRenderer.on('window:computerUseReturn', listener)
    return () => ipcRenderer.removeListener('window:computerUseReturn', listener)
  },
  reportComputerUseChat: (phase: 'start' | 'end', sessionId: string, runId: string): void => ipcRenderer.send('window:computerUseChat', phase, { sessionId, runId }),
  reportMiniSession: (context: import('../shared/miniPanel').MiniSessionContext): void => ipcRenderer.send('window:miniSession', context),
  miniSessionReady: (sessionId: string): void => ipcRenderer.send('window:miniSessionReady', sessionId),
  showMainPanel: (target: import('../shared/miniPanel').MainPanelTarget): void => ipcRenderer.send('window:showMainPanel', target),
  onMainPanelTarget: (cb: (target: import('../shared/miniPanel').MainPanelTarget) => void): (() => void) => {
    const listener = (_e: unknown, target: import('../shared/miniPanel').MainPanelTarget): void => cb(target)
    ipcRenderer.on('window:mainPanelTarget', listener)
    return () => ipcRenderer.removeListener('window:mainPanelTarget', listener)
  },
  mainPanelReady: (): void => ipcRenderer.send('window:mainPanelReady'),
  /** 小窗里发起的对话草稿(可带图片)交给主窗打开。 */
  chatHandoff: (draft: import('../shared/chatHandoff').ChatHandoff): void => ipcRenderer.send('window:chatHandoff', draft),
  onChatHandoff: (cb: (draft: import('../shared/chatHandoff').ChatHandoff) => void): (() => void) => {
    const listener = (_e: unknown, draft: import('../shared/chatHandoff').ChatHandoff): void => cb(draft)
    ipcRenderer.on('window:chatHandoff', listener)
    return () => ipcRenderer.removeListener('window:chatHandoff', listener)
  },
  requestMainAction: (action: import('../shared/floatingPanel').MainAction, payload?: string): void => ipcRenderer.send('window:mainAction', action, payload),
  onMainAction: (cb: (action: import('../shared/floatingPanel').MainAction, payload?: string) => void): (() => void) => {
    const listener = (_e: unknown, action: import('../shared/floatingPanel').MainAction, payload?: string): void => cb(action, payload)
    ipcRenderer.on('window:mainAction', listener)
    return () => ipcRenderer.removeListener('window:mainAction', listener)
  },
  /** 界面变更广播:设置浮窗改完主题 / 字体 / 缩放 / 光标 / 语言,其余窗口(主窗/独立窗/mini)按这份载荷重放。 */
  broadcastUi: (state: import('../shared/uiSync').UiSyncPayload): void => ipcRenderer.send('ui:sync', state),
  onUiChanged: (cb: (state: import('../shared/uiSync').UiSyncPayload) => void): (() => void) => {
    const listener = (_e: unknown, state: import('../shared/uiSync').UiSyncPayload): void => cb(state)
    ipcRenderer.on('ui:sync', listener)
    return () => ipcRenderer.removeListener('ui:sync', listener)
  },
  // P1-KF:本窗**生效**界面语言(i18n.tsx 四级链的结论)→ 主进程文案(托盘 / 系统通知 / 对话框)。单向,主进程只认 zh/en。
  reportUiLocale: (locale: 'zh' | 'en'): void => ipcRenderer.send(UI_LOCALE_CHANNEL, locale),
  /** 本机外观(主题色 / 背景色 / 明暗)→ 主进程,给已配对的 Forsion Clip 跟随。单向。 */
  reportUiAppearance: (a: { skin: string; bg: string; mode: 'light' | 'dark' }): void => ipcRenderer.send(UI_APPEARANCE_CHANNEL, a),
  closeSelf: (): void => ipcRenderer.send('window:closeSelf'),
  /** Mini 卡片自绘缩放边:edge = n / s / e / w 的组合;start = 起手;null = 松手。位移由主进程读光标算。 */
  miniResize: (edge: string | null, start?: boolean, cursor?: { x: number; y: number; radius?: number }): void => ipcRenderer.send('window:miniResize', edge, start === true, cursor),
  cursorScreenPoint: (): { screenX: number; screenY: number } => ipcRenderer.sendSync('window:cursorScreenPoint'),
  trackViewDrag: (viewType: string | null): void => ipcRenderer.send('window:trackViewDrag', viewType),
  dropView: (view: WindowView): Promise<{ routed: boolean }> => ipcRenderer.invoke('window:dropView', view),
  onAcceptView: (cb: (view: WindowView, at: WindowDropPoint) => boolean): (() => void) => {
    const listener = (_e: unknown, requestId: number, view: WindowView, at: WindowDropPoint): void => {
      let accepted = false
      try { accepted = cb(view, at) } finally { ipcRenderer.send('window:viewAccepted', requestId, accepted) }
    }
    ipcRenderer.on('window:acceptView', listener)
    return () => ipcRenderer.removeListener('window:acceptView', listener)
  },
  onDragPreview: (cb: (at: WindowDropPoint | null) => void): (() => void) => {
    const listener = (_e: unknown, at: WindowDropPoint | null): void => cb(at)
    ipcRenderer.on('window:dragPreview', listener)
    return () => ipcRenderer.removeListener('window:dragPreview', listener)
  },

  // ── 内置浏览器 / 内置终端 ────────────────────────────────────────────────────
  /** 用系统浏览器打开(主进程只放 http(s))。 */
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),

  /**
   * 以当前用户身份调 Forsion 云端 API。**只收相对路径**(如 '/meeting/rooms'),主进程拼 cloudUrl
   * 并盖上 forsion_token —— token 不下发渲染层,所以渲染层自己拼 URL 打云端一定 401。
   * 返回 { status, json } 或 { status: 0, error }(status 0 = 没发出去:未登录/地址非法/网络断)。
   * expectAccountId(可选,口径同 authStatus().accountId):Forsion Extend 用这次请求的同一份凭据核账号,对不上回
   * { status: 0, error: 'account_changed' }、不出网;核过的回包带 accountChecked: true(旧 Extend 不认这个字段:没有 accountChecked = 没核)。
   */
  cloudFetch: (req: { path: string; method?: string; body?: unknown; timeoutMs?: number; expectAccountId?: string }): Promise<{ status: number; json?: any; error?: string; accountChecked?: true }> =>
    // Store reads carry the review mark (`review=v1`): this client shows which items are unreviewed.
    ipcRenderer.invoke('cloud:fetch', req && typeof req.path === 'string' ? { ...req, path: marketReadPath(req.path, req.method) } : req),
  /** Forsion Extend 的渲染半身调它自己主进程半身注册的通道(2026-09-28):只放行 cloud:present 列出的通道,宿主自己的通道一律拒。
   *  Extend 以后新加的通道随它的 npm 版本走,不用等 Genesis 加专门的桥键。没装载 Extend 时整个键被删(见下)。 */
  cloudInvoke: (channel: string, ...args: unknown[]): Promise<unknown> =>
    typeof channel === 'string' && cloudPresent().has(channel)
      ? ipcRenderer.invoke(channel, ...args)
      : Promise.reject(new Error(`not a Forsion Extend channel: ${String(channel)}`)),
  /** 在线库代发通道的推送(Extend 主进程半身 e.sender.send 'cloudvault:event',订阅经 cloudInvoke('cloudvault:events:open') 开)。
   *  原样转发、不解析不过滤;Extend 没注册完整的代发通道就没有这个键。 */
  onCloudVaultEvent: (cb: (push: import('../shared/cloudVaultEvents').CloudVaultPush) => void): (() => void) => {
    const listener = (_e: unknown, push: import('../shared/cloudVaultEvents').CloudVaultPush): void => cb(push)
    ipcRenderer.on('cloudvault:event', listener)
    return () => { ipcRenderer.removeListener('cloudvault:event', listener) }
  },
  /** 帮助改进 Forsion(2.13.8 起):渲染层的崩溃 / 功能使用 / 长任务计数报给主进程,主进程整形后经 CloudHost.telemetry 转给 Extend。
   *  v2(契约 §9)加了插件安装 / 前置 / 生命周期 / 激活、首启引导、上手提示、计数(count)、命令(command)、设置改动(setting)。
   *  只进不出、没有读接口。键在不在 = Extend 有没有注册 telemetry:get(见下方 CLOUD_KEYS):没有 Extend 遥测就没人收,
   *  渲染层也拿它做同步判断(引导里「帮助改进」那一行在本机有没有)。 */
  telemetryReport: (kind: import('../shared/telemetryKeys').RendererReportKind, props: Record<string, unknown>): void =>
    ipcRenderer.send('host-telemetry:report', kind, props),

  // ── 屏幕共享 ────────────────────────────────────────────────────────────────
  /** 可共享的屏幕/窗口(带 dataURL 缩略图)。选源 UI 由调用方自己画 —— 宿主不提供选择器。 */
  screenShareSources: (): Promise<Array<{ id: string; name: string; thumbnail: string; isScreen: boolean }>> =>
    ipcRenderer.invoke('screenShare:sources'),
  /**
   * 记下本次要共享的源,**然后**再调 getDisplayMedia()。顺序反了会拿到 AbortError。
   * 预选是一次性的(主进程用掉即弃),每次共享都要重新选。传空串=撤销预选。
   * macOS 15+ 走系统原生选择器,此时本调用可省略。
   */
  screenShareSelect: (sourceId: string): void => ipcRenderer.send('screenShare:select', sourceId),
  /** 拉一份外部日历订阅(.ics)。走主进程绕开 CORS —— 订阅地址一律不发 CORS 头。 */
  fetchIcs: (url: string): Promise<{ ok: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('calendar:fetchIcs', url),
  /** 主页的 Bing 壁纸目录。固定访问 Bing 官方 API,renderer 不能借此指定任意 URL。 */
  wallpaperListBing: (market?: string, count?: number): Promise<{ ok: boolean; items: any[]; error?: string }> =>
    ipcRenderer.invoke('wallpaper:listBing', market, count),
  /** 主进程回投的外链(页面里的 target=_blank / webview guest 的弹窗):渲染层决定进内置浏览器还是系统浏览器。
   *  fromGuest = 内置浏览器里的页面自己开的新窗口(留在内置浏览器里,见 main.ts openUrlHandler)。 */
  onOpenUrl: (cb: (url: string, fromGuest?: boolean) => void): (() => void) => {
    const listener = (_e: unknown, url: string, fromGuest?: boolean): void => cb(url, fromGuest === true)
    ipcRenderer.on('app:open-url', listener)
    return () => ipcRenderer.removeListener('app:open-url', listener)
  },
  // ── forsion:// deep link(入站导航意图;白名单与解析在渲染层 deepLink.ts)────────────────
  /** 热路径:主进程实时推来的 deep link。 */
  onDeepLink: (cb: (url: string) => void): (() => void) => {
    const listener = (_e: unknown, url: string): void => cb(url)
    ipcRenderer.on('app:deep-link', listener)
    return () => ipcRenderer.removeListener('app:deep-link', listener)
  },
  /** 冷启动:拉走渲染层就绪前积压的 deep link(拿走即清;也把主进程翻到「可直推」态)。 */
  drainDeepLinks: (): Promise<string[]> => ipcRenderer.invoke('deeplink:drain'),
  // ── 外部文件打开(Finder 打开方式 / 拖到 Dock / 命令行参数;落点在渲染层 deepLinkInstall.installOpenFiles)──
  /** 主进程只推一声「有文件待打开」,收到后调 drainOpenFiles 拉(文件本身不随推送走,见 main.ts deliverOpenFile)。 */
  onOpenFile: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('app:open-file', listener)
    return () => ipcRenderer.removeListener('app:open-file', listener)
  },
  drainOpenFiles: (): Promise<string[]> => ipcRenderer.invoke('openfile:drain'),
  /** 内置终端的 PTY:spawn 失败(原生模块未就绪)返回 {error},不抛。 */
  pty: {
    spawn: (opts: { cols?: number; rows?: number; cwd?: string; cmd?: string }): Promise<{ id?: string; shell?: string; error?: string }> =>
      ipcRenderer.invoke('pty:spawn', opts),
    write: (id: string, data: string): void => ipcRenderer.send('pty:write', id, data),
    resize: (id: string, cols: number, rows: number): void => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: string): void => ipcRenderer.send('pty:kill', id),
    onData: (id: string, cb: (data: string) => void): (() => void) => {
      const listener = (_e: unknown, sid: string, data: string): void => { if (sid === id) cb(data) }
      ipcRenderer.on('pty:data', listener)
      return () => ipcRenderer.removeListener('pty:data', listener)
    },
    onExit: (id: string, cb: (code: number) => void): (() => void) => {
      const listener = (_e: unknown, sid: string, code: number): void => { if (sid === id) cb(code) }
      ipcRenderer.on('pty:exit', listener)
      return () => ipcRenderer.removeListener('pty:exit', listener)
    },
  },
}

// ── 产品档案收缩暴露面 ─────────────────────────────────────────────────────────
// 渲染端遍布 window.tangu?.X 能力门控:删掉键 = 对应功能(Inbox/市场/设置 agent tab/账号…)自动隐藏,UI 零改动。
const AGENT_KEYS = [
  'documentTasks',
  'clipExtension', // Chrome 扩展连的是本机引擎
  'cloudRoutes', 'backendStatus', 'backendLogs', 'backendRestart', 'onBackendStatus',
  'notifyInbox', 'notify', 'setInboxBadge', 'onInboxOpen',
  'authStatus', 'forsionLogin', 'forsionLogout', 'authProviders', 'providerLogin', 'openAccountCenter', 'onAuthDevice', 'onAuthChanged',
  'authAccounts', 'forsionSwitchAccount', 'onAuthWillChange', // 多账号面也只在有 agent 后端的产品里有 UI
  'connectMeta', 'connectList', 'connectPublish', 'connectUnpublish',
  'connectListingApply', 'connectListingWithdraw', 'connectStore',
  'submitFeedback',
  'listProviders', 'saveProvider', 'deleteProvider', 'scanLocalProviders', 'importLocalProviders', 'onProvidersReloaded',
  'readMcpConfig', 'writeMcpConfig', 'importMcpConfig',
  'connectorsList', 'connectorsConnect', 'connectorsRemove',
  'discoveryScan', 'discoveryImportMcp',
  'openAgentDir', 'openSkillsDir',
  'envCheck', 'envRun', 'onEnvOutput',
  'pluginsUserInstalled', 'pluginsUninstall',
  'unitsList', 'unitsDirectory', 'unitsOpenInBrowser', 'unitsUpdate', 'unitsRemove', 'unitHostStatus', 'unitsPairedList', 'unitsPairedRemove', 'unitsProbeLan', 'unitsP2pOpen', 'unitRelay', 'unitsAddToDesktop', 'unitsOpenWindow', 'unitsShowMain', 'unitsBindFrame', 'unitsPageBackground', // 设备互联依赖 agent 后端
  'localUnits', // 本机多 Unit:每份都带自己的引擎
  // P1-K5
  'secretStorageStatus', 'secretStorageRetry', 'secretStorageResetUnitPairing', 'secretStorageRelaunch', // 设备凭据提示挂在设备互联脚部,同属 agent 后端
  // P1-K4
  'remoteSessions', // 远程会话开关 / 信任 / 审批档上限:只对 agent 后端的 /engine 有意义
  'act', 'exportActivity', // 活动日志喂后台 Muse;无 agent 后端的产品形态记了也没读者
  'computerHistory', // 电脑历史同理:读者是 agent 工具与 Muse(主进程也只在 agentBackend 下建控制器)
  'reportRunningSessions', // 无 agent 后端就没有 run
  // P1-K3
  'onApprovalOpen', // 审批送达的通知只在有 agent 后端(本机引擎)的产品里发
  // P1-K2
  'remoteSafety', // 急停 / 远程锁定管的是本机引擎上的远程 / 通道 / 无人值守 run
] as const
if (!PRODUCT.agentBackend) for (const k of AGENT_KEYS) delete (api as Record<string, unknown>)[k]
if (!PRODUCT.market) for (const k of ['marketList', 'marketRead', 'marketDetail', 'marketCountAutomation', 'marketInstall', 'marketContentState', 'marketContentInstall', 'marketContentRemovePlan', 'marketContentRemove', 'marketContentDismiss', 'onMarketInstallProgress', 'marketInstalled', 'marketUninstall', 'marketForget', 'marketUpdateStatus', 'marketSetAutoUpdate', 'marketSetAutoUpdateAll', 'marketRollback', 'marketCheckUpdates', 'onMarketUpdateStatus', 'marketSourcesList', 'marketSourcesProbe', 'marketSourcesAdd', 'marketSourcesRemove', 'marketSourcesSetDisabled', 'marketSourcesTrust', 'marketSourcesSetDeclared', 'marketSourcesCatalog', 'marketSourcesSearchSkillsSh', 'marketSourcesSkillsShSummaries', 'marketSourcesPreviewSkillsSh', 'marketSourcesResolveSkillsSh', 'marketSourcesInstalls', 'marketSourcesItem', 'onMarketSourcesChanged'] as const) delete (api as Record<string, unknown>)[k]
// 云端账号面(个人中心 / 会员页 / 额度与重置卡 / 反馈 / cloud:fetch)由内置包 Forsion Extend 的主进程半身提供
// (electron/cloudHost.ts);没装载(验签失败 / 单品变体 / 没捆)就删键 —— 调了会 reject "No handler registered",
// 删掉键渲染层按同一套 window.tangu?.X 门控自动隐藏。主进程在开窗前就答好 cloud:present(Extend 实际注册的通道名),
// 这里同步问一次,逐键按「它的通道有人接」保留 —— Extend 版本与宿主接缝不同步(比如老 Extend 没有 Connect)时不留悬空键。
const CLOUD_KEYS: Record<string, string> = {
  // 账号核心(0.3 起):登录 / 登出 / 切号 / 状态。onAuthChanged / onAuthWillChange 留宿主:auth.json watcher 那条链没 Extend 也在广播。
  authStatus: 'auth:status', forsionLogin: 'auth:forsionLogin', forsionLogout: 'auth:logout',
  authAccounts: 'auth:accounts', forsionSwitchAccount: 'auth:switchAccount', onAuthDevice: 'auth:forsionLogin',
  openAccountCenter: 'auth:openAccountCenter', openPayCenter: 'auth:openPayCenter',
  accountQuota: 'account:quota', accountUseResetCard: 'account:useResetCard', accountBgConvert: 'account:bgConvert', accountBgAutoMain: 'account:bgAutoMain',
  submitFeedback: 'feedback:submit', cloudFetch: 'cloud:fetch',
  connectMeta: 'connect:meta', connectList: 'connect:list', connectPublish: 'connect:publish', connectUnpublish: 'connect:unpublish',
  connectListingApply: 'connect:listingApply', connectListingWithdraw: 'connect:listingWithdraw', connectStore: 'connect:store',
  // 设备名册(0.6 起):没有 Extend 就不列账号名下的其他设备;unitHostStatus / 局域网探针 / 已配对设备 / P2P 留宿主,局域网直连照常。
  unitsList: 'units:list', unitsDirectory: 'units:directory', unitsUpdate: 'units:update', unitsRemove: 'units:remove', unitsOpenInBrowser: 'units:openInBrowser',
  // 设备页 webview 的绑定要现读名册(通道在宿主,但名册在 Extend):没名册就没有中转设备页,键一起删
  unitsBindFrame: 'units:list', unitsPageBackground: 'units:list',
  // 帮助改进(2.13.8 起):通道是宿主自己的 host-telemetry:report,但只在 Extend 接得住(注册了 telemetry:get)时才留
  telemetryReport: 'telemetry:get',
}
for (const [k, channel] of Object.entries(CLOUD_KEYS)) if (!cloudPresent().has(channel)) delete (api as Record<string, unknown>)[k]
// This listener is also the renderer's capability probe. A partial registration cannot open a vault.
if (!['fetch', 'upload', 'asset-url', 'events:open', 'events:close'].every((suffix) => cloudPresent().has(`cloudvault:${suffix}`))) {
  delete (api as Record<string, unknown>).onCloudVaultEvent
}
if (!cloudPresent().size) delete (api as Record<string, unknown>).cloudInvoke

// 角色(electron/hostRole.ts):不是这台电脑的主人(插件沙箱 / 文件夹 Unit)→ 没有 Clip 安装(Clip 连默认那台);
// 文件夹 Unit 不录电脑历史(整机一份,归默认那台)。主进程对应的处理器也不注册,留着键只会 reject "No handler registered"。
const hostRole = ipcRenderer.sendSync('host:role') as { machineOwner?: boolean; folderUnit?: boolean; orgUnit?: boolean; accountSync?: boolean } | null
// 从「个人」或组织那边切过来的冷启动:外观和语言赶在页面脚本之前写好,首屏不闪旧主题
if (hostRole?.orgUnit === true || hostRole?.folderUnit !== true) {
  const look = ipcRenderer.sendSync('unitSwitch:launchLook') as UnitLook | null
  if (look) try { storeUnitLook(look, window.localStorage) } catch (e) { console.warn('[unit-switch] look not stored', e) }
  // 从那边切过来、窗口还没露过面:开屏图让位,内容好了主进程才显示窗口。只有主窗会等到这句
  revealContent(ipcRenderer.invoke('unitSwitch:handedOver'), () => ipcRenderer.send('unitSwitch:contentReady'))
}
if (hostRole?.machineOwner === false) delete (api as Record<string, unknown>).clipExtension
if (hostRole?.folderUnit === true) delete (api as Record<string, unknown>).computerHistory
;(api as Record<string, unknown>).orgUnit = hostRole?.orgUnit === true
;(api as Record<string, unknown>).accountSync = hostRole?.accountSync === true // 问不到 = 不同步
if (process.platform === 'win32' && hostRole?.folderUnit === true && api.localUnits) {
  const localUnits: LocalUnitsApi = api.localUnits
  localUnits.setTaskbarIcon = (glyph, png) => ipcRenderer.invoke('localUnits:setTaskbarIcon', glyph, png)
}

// 插件沙箱(electron/pluginSandbox.ts / sandboxChild.ts):用户那份 Forsion 拿控制面 pluginSandbox;沙箱那份拿 sandbox(自身信息 +
// 沙箱条按钮)。两者互斥:沙箱里不能再起沙箱。主进程两种身份都答 pluginSandbox:self(普通实例答 null),同步问一次就分得清。
const sandboxSelf: unknown = ipcRenderer.sendSync('pluginSandbox:self')
const on = <T,>(channel: string) => (cb: (v: T) => void): (() => void) => {
  const listener = (_e: unknown, v: T) => cb(v)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}
if (sandboxSelf) {
  // The sample host registers once at bootstrap, before any plug-in setup. Keep the port in preload.
  let trialRegistered = false
  const onDeepTrial = (run: DeepTrialRunner) => {
    if (trialRegistered) return
    trialRegistered = true
    ipcRenderer.once('pluginSandbox:deepTrial', async (event, request) => {
      const port = event.ports[0]
      if (!port) return
      try { port.postMessage(await run(request)) }
      catch { port.postMessage(null) }
      finally { port.close() }
    })
    ipcRenderer.send('pluginSandbox:deepReady')
  }
  delete (api as Record<string, unknown>).localUnits // 沙箱里不管本机 Unit
  ;(api as Record<string, unknown>).sandbox = {
    self: sandboxSelf,
    ...((sandboxSelf as { deepTrial?: unknown }).deepTrial === true ? { onDeepTrial } : {}),
    action: (a: string, note?: string) => ipcRenderer.invoke('pluginSandbox:childAction', a, note),
    changed: () => ipcRenderer.send('pluginSandbox:changed'),
    // 用户那份 Forsion 里装没装这一份(父进程算、推过来);装的结果(顶条的回执卡 / 报错)
    installed: () => ipcRenderer.invoke('pluginSandbox:installedNow'),
    onInstalled: on('pluginSandbox:installed'),
    onInstallResult: on('pluginSandbox:installResult'),
    // 闲置自停前的提示(父进程推;null = 收回)
    idleWarn: () => ipcRenderer.invoke('pluginSandbox:idleWarnNow'),
    onIdleWarn: on('pluginSandbox:idleWarn'),
    // 演示舞台:渲染层录完的视频交给主进程落盘(只有舞台那份接这条;普通沙箱调了回 null)
    saveRecording: (bytes: ArrayBuffer, ext: string) => ipcRenderer.invoke('pluginSandbox:saveRecording', bytes, ext),
  }
} else {
  (api as Record<string, unknown>).pluginSandbox = {
    ...(hostRole?.machineOwner === true ? {
      matchesZip: (id: string, digest: string) => ipcRenderer.invoke('pluginSandbox:matchesZip', id, digest),
      installZip: (file: string, runId: string, deadline: number) => ipcRenderer.invoke('pluginSandbox:installZip', file, runId, deadline),
      cancelZip: (runId: string) => ipcRenderer.send('pluginSandbox:cancelZip', runId),
    } : {}),
    exec: (op: string, args: Record<string, unknown>, origin: unknown) => ipcRenderer.invoke('pluginSandbox:exec', op, args, origin),
    state: () => ipcRenderer.invoke('pluginSandbox:state'),
    lastShot: (sessionId: string) => ipcRenderer.invoke('pluginSandbox:lastShot', sessionId),
    show: () => ipcRenderer.invoke('pluginSandbox:show'),
    stop: () => ipcRenderer.invoke('pluginSandbox:stop'),
    reset: () => ipcRenderer.invoke('pluginSandbox:reset'),
    install: () => ipcRenderer.invoke('pluginSandbox:install'),
    installedOf: (dir: string) => ipcRenderer.invoke('pluginSandbox:installedOf', dir),
    openInstalled: (pluginId: string, settings?: boolean) => ipcRenderer.invoke('pluginSandbox:openInstalled', pluginId, settings === true),
    onChanged: on('pluginSandbox:changed'),
    onReport: on('pluginSandbox:report'),
  }
  // 演示舞台(插件的 ctx.stage):宿主的插件入口按插件 id 调;⚠️ 插件代码直接调这里不算正路(手册写明是内部接口)
  ;(api as Record<string, unknown>).pluginStage = {
    exec: (pluginId: string, op: string, args: Record<string, unknown>) => ipcRenderer.invoke('pluginStage:exec', pluginId, op, args),
  }
}

contextBridge.exposeInMainWorld('takePluginHost', hostPreload.take)
contextBridge.exposeInMainWorld('tangu', api)

if (process.isMainFrame) installBlankWindowDrag((phase, dx, dy) => {
  // Only the threshold crossing needs an immediate decision (click follows
  // pointerup in the same task). Never block on individual move events.
  if (phase === 'start') return ipcRenderer.sendSync('window:beginBlankDrag') === true
  ipcRenderer.send('window:blankDrag', phase, dx, dy)
  return true
})

// Only the preload holds the reply port for the package waiting in the install lock.
ipcRenderer.on('market:reviewModes', (event, data) => {
  const port = event.ports[0]
  const reply = (approved: boolean) => {
    port.postMessage(approved)
    port.close()
  }
  try { showModeReview(data, reply) } catch { reply(false) }
})
