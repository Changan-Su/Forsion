import { updateTaskTab } from './taskTabs'
export { taskTabFor, useTaskTabs } from './taskTabs'
import { refreshCanvasEntry } from '../useCanvasEntry'
import { requestTerminalFocus } from './terminalFocus'
import { hasNativeFeature } from '../features/runtime'
import { PRODUCT } from '../product'
/**
 * 「内置插件」:内置浏览器 / 内置终端 / 日历。默认开启,可在 设置 → Forsion 插件 顶部的「内置」区关掉。
 *
 * 为什么不是真外置插件:外置插件 API 是 `new Function(setup(ctx))` + 纯 DOM mount + CSP,
 * 拿不到 <webview>(要主进程开 webviewTag)、拿不到 PTY(要原生模块 + IPC),日历那三个视图更是
 * 直接吃全库多维表聚合。所以做成宿主原生视图,只在插件页以插件形态露出并可开关 ——
 * 用户看到的形态一致,不为几个内置能力去扩插件 API 的攻击面。
 *
 * 关闭 = 先关掉工作台里该类型的全部实例,再反注册视图与命令(Dockview 的 components map
 * 收缩时不能留活面板,与 pluginViews.tsx 同款纪律)。
 */
import React, { Suspense } from 'react'
import { create } from 'zustand'
import { Blocks, CalendarDays, Globe, House, Images, Sparkles, TerminalSquare, type LucideIcon } from 'lucide-react'
import { registerView, unregisterView, addCommand, removeCommand, useWorkspace, getView, Skeleton } from '@lcl/engine'
import { lazyRetry } from '../lazyRetry'
import { registerMessages, useI18n } from '../i18n'
import { SettingsSwitch } from '../components/SettingsPrimitives'
import { useApp } from '../stores/appStore'
import { useUnitRemote } from '../components/UnitSwitcher'
import { unitWindowId, windowKind } from '../windowKind'
import { PluginLogo } from '../components/PluginLogo'
import { cardTypes } from './homeCardTypes'
import { calendarAvailable, installCalendarSpace, installCalendarViews, removeCalendarSpace } from './calendar'
export { openMuseHome } from '../views/openMuseHome'
import { MUSE_SPACE_KEY, standaloneMuse } from './musePreference'
import { museAvailable, installMuseSpace, installMuseViews, removeMuseSpace } from './muse'

import { homepageAvailable, installHomepageSpace, installHomepageViews, removeHomepageSpace, useHomepageClaimed } from './homepage'
import { imageStudioAvailable, installImageStudioSpace, installImageStudioViews, removeImageStudioSpace } from './imageStudio'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { claimedHostView } from '../../../shared/corePlugins'
import { artificialAvailable, installArtificialSpace, installArtificialViews, removeArtificialSpace } from './artificial'

// 懒载:xterm(约 300KB)只在真开终端时才解析;顺带让这个模块能被 node 环境的单测导入
// (xterm 的 UMD 包在模块顶层就摸 `self`)。
const HomeMaintenance = lazyRetry(() => import('../views/HomeMaintenance'))
const BrowserView = lazyRetry(() => import('./browserView').then((m) => ({ default: m.BrowserView })))
const TerminalView = lazyRetry(() => import('./terminalView').then((m) => ({ default: m.TerminalView })))

registerMessages({
  'home.manageDashboards':{zh:'Agent 主页与授权',en:'Agent dashboards & access'},
  // 小节标题与说明已上移到插件页统一的「内置插件」区(settings.amadeusPlugins.builtinTitle/builtinHint),
  // 那一区同时管宿主原生能力和编辑器内置插件,不能只说宿主这一半。
  'browser.title': { zh: '浏览器', en: 'Browser' },
  'browser.desc': { zh: '在应用内打开网页与本地 HTML，不用切出去。', en: 'Open web pages and local HTML inside the app.' },
  'browser.open': { zh: '打开浏览器', en: 'Open browser' },
  'browser.back': { zh: '后退', en: 'Back' },
  'browser.forward': { zh: '前进', en: 'Forward' },
  'browser.reload': { zh: '刷新', en: 'Reload' },
  'browser.stop': { zh: '停止', en: 'Stop' },
  'browser.placeholder': { zh: '输入网址或搜索词', en: 'Enter a URL or search' },
  'browser.openExternal': { zh: '用系统浏览器打开', en: 'Open in system browser' },
  'muse.standalone': { zh: '显示独立的卜算子 Space', en: 'Show a separate Muse Space' },
  'browser.inAppLinks': { zh: '应用内链接用内置浏览器打开', en: 'Open in-app links in the built-in browser' },
  'terminal.title': { zh: '终端', en: 'Terminal' },
  'terminal.desc': { zh: '应用内的真终端（登录 shell，支持 vim/top/ssh）。', en: 'A real terminal inside the app (login shell; vim/top/ssh work).' },
  'terminal.open': { zh: '打开终端', en: 'Open terminal' },
  'terminal.exited': { zh: '进程已退出（code {code}）', en: 'Process exited (code {code})' },
  'terminal.restart': { zh: '重新启动', en: 'Restart' },
  'terminal.unavailable': { zh: '终端不可用：node-pty 原生模块未就绪。', en: 'Terminal unavailable: the node-pty native module is not ready.' },
  'calendar.yielded': { zh: '「日历」插件开着，内置日历先让给它；关掉插件就回来。', en: 'The Calendar plugin is on, so the built-in calendar steps aside. Turn the plugin off to bring it back.' },
})

const tr = (k: string, vars?: Record<string, unknown>): string => useApp.getState().tr(k, vars)

// ── 开关持久化(localStorage;内置能力默认开,「应用内链接」默认关)──────────────
const key = (id: string): string => `builtin.${id}.enabled`
const LINKS_KEY = 'builtin.browser.inAppLinks'
function readFlag(k: string): boolean {
  try { return localStorage.getItem(k) !== '0' } catch { return true } // 隐私模式 → 按默认开
}
function writeFlag(k: string, on: boolean): void {
  try { localStorage.setItem(k, on ? '1' : '0') } catch { /* 隐私模式:本次会话生效即可 */ }
}
/** 「应用内链接用内置浏览器打开」:缺省关 —— 网页链接默认交给系统浏览器(2026-10-05 用户定,别改回缺省开)。
 *  只有存过 '1'(用户自己勾上)才开;没存过 / 读不了都按关。 */
export const linksOn = (): boolean => { try { return localStorage.getItem(LINKS_KEY) === '1' } catch { return false } }

/** 关掉工作台里该类型的**全部**实例,为反注册清场:Dockview 的 components map 收缩时不能留活面板。
 *  ⚠️改用引擎的 closeViewsOfType(以 api.panels 为准、循环到关光)。原来按 `mainTabs + left + right`
 *  手写枚举,加了底部面板之后会漏掉停在 bottom 的实例 —— 而**终端正是最可能被放进底部的视图**:
 *  关掉内置终端后那个 panel、PTY 都还活着,且已反注册的类型留在持久化布局里 → 下次启动
 *  layoutViewsAllRegistered 判定失败,**整份布局丢回默认**。 */
function closeLeafsOfType(type: string): void {
  useWorkspace.getState().closeViewsOfType(type, true) // 反注册清场:固定 View 也得关(类型都没了)
}

interface BuiltinDef {
  id: string
  /** 视图注册名(= 命令/Space 引用名);开关时按这份清单清场 + 反注册。 */
  types: string[]
  /** 设置 › 插件「内置功能」卡上的图标 = 它在 Ribbon / Space 里那个(走查续五 5.8)。 */
  icon: LucideIcon
  name(): string
  description(): string
  /** 宿主具备所需能力才注册:web/移动端跑同一套渲染层,但既没有 <webview> 也没有 PTY。 */
  available(): boolean
  install(): void
  /** 贡献 Space 的内置插件:**只在运行时开关时**调(启动那次由 registerSpaces 按槽位注册,
   *  见 builtins/calendar 的注释)。实现须幂等。 */
  installSpace?(): void
  removeSpace?(): void
}

export const BUILTINS: BuiltinDef[] = [
  {
    id: 'image-studio', icon: Images, types: ['image-studio', 'image-studio-nav', 'image-studio-chat', 'image-studio-assets', 'image-studio-inspector'],
    name: () => tr('imageStudio.title'), description: () => tr('imageStudio.desc'), available: imageStudioAvailable,
    install: installImageStudioViews, installSpace: installImageStudioSpace, removeSpace: removeImageStudioSpace,
  },
  {
    id: 'browser', icon: Globe,
    types: ['browser'],
    name: () => tr('browser.title'),
    description: () => tr('browser.desc'),
    available: () => PRODUCT.nativeFeatures === undefined && !!window.tangu, // Electron preload 在场 = <webview> 可用
    install() {
      registerView({ type: 'browser', kind: 'page', displayName: () => tr('browser.title'), icon: Globe, factory: (props) => <Suspense fallback={<Skeleton variant="document" />}><BrowserView {...props} /></Suspense>, closable: true, singleton: false })
      addCommand({ id: 'builtin-browser-open', title: () => tr('browser.open'), icon: Globe, keywords: 'browser web url 浏览器 网页', run: () => openBrowser() })
    },
  },
  {
    id: 'terminal', icon: TerminalSquare,
    types: ['terminal'],
    name: () => tr('terminal.title'),
    description: () => tr('terminal.desc'),
    available: () => PRODUCT.nativeFeatures === undefined && !!window.tangu?.pty,
    install() {
      registerView({ type: 'terminal', kind: 'page', displayName: () => tr('terminal.title'), icon: TerminalSquare, factory: (props) => <Suspense fallback={<Skeleton variant="document" />}><TerminalView {...props} /></Suspense>, closable: true, singleton: false })
      addCommand({ id: 'builtin-terminal-open', title: () => tr('terminal.open'), icon: TerminalSquare, keywords: 'terminal shell console 终端 命令行', run: () => openTerminal() })
    },
  },
  {
    id: 'home', icon: House,
    types: ['homepage', 'home-workspace', ...cardTypes('home')],
    name: () => tr('space.home'),
    description: () => tr('home.builtinDesc'),
    available: homepageAvailable,
    install: installHomepageViews,
    installSpace: installHomepageSpace,
    removeSpace: removeHomepageSpace,
  },
  {
    id: 'calendar', icon: CalendarDays,
    types: ['calendar', 'todo-list', 'calendar-config', 'calendar-side', ...cardTypes('calendar')],
    name: () => tr('space.calendar'),
    description: () => tr('calendar.builtinDesc'),
    available: calendarAvailable,
    install: installCalendarViews,
    installSpace: installCalendarSpace,
    removeSpace: removeCalendarSpace,
  },
  {
    id: 'artificial', icon: Blocks,
    types: ['artificial', 'product'],
    name: () => tr('space.artificial'),
    description: () => tr('artificial.builtinDesc'),
    available: artificialAvailable,
    install: installArtificialViews,
    installSpace: installArtificialSpace,
    removeSpace: removeArtificialSpace,
  },
  {
    id: 'muse', icon: Sparkles,
    types: ['muse-library', 'muse-files', 'muse-panel', 'muse-brief', ...cardTypes('muse')],
    name: () => tr('space.muse'),
    description: () => tr('muse.builtinDesc'),
    available: museAvailable,
    install: installMuseViews,
    installSpace: () => {
      const separate = standaloneMuse()
      useBuiltins.setState({ standaloneMuse: separate })
      if (separate) installMuseSpace()
    },
    removeSpace: removeMuseSpace,
  },
]


/** 某内置插件当前开着吗(直读持久化开关):启动期 spaces.tsx 要在 store 建起来之前就问这一句。 */
export const builtinEnabled = (id: string): boolean =>
  id === 'calendar' && PRODUCT.nativeFeatures !== undefined ? hasNativeFeature('calendar') : readFlag(key(id))

function applyBuiltin(def: BuiltinDef, on: boolean): void {
  if (on) {
    if (!getView(def.types[0])) def.install()
    def.installSpace?.()
    return
  }
  // 先撤 Space(停在里面就切走 → 顺带把日历布局存进命名槽),再清场反注册视图:
  // Dockview 的 components map 收缩时不能留活面板。
  def.removeSpace?.()
  for (const t of def.types) { closeLeafsOfType(t); unregisterView(t) }
  removeCommand(`builtin-${def.id}-open`) // 无此命令时 no-op(日历不注册命令)
}

interface BuiltinState {
  enabled: Record<string, boolean>
  /** 应用内 http(s) 链接是否走内置浏览器(缺省关 = 交给系统浏览器,见 linksOn)。 */
  standaloneMuse: boolean
  inAppLinks: boolean
  toggle(id: string, on: boolean): void
  setInAppLinks(on: boolean): void
}

export const useBuiltins = create<BuiltinState>((set, get) => ({
  enabled: Object.fromEntries(BUILTINS.map((b) => [b.id, builtinEnabled(b.id)])),
  standaloneMuse: standaloneMuse(),
  inAppLinks: linksOn(),
  toggle: (id, on) => {
    if (id === 'calendar' && PRODUCT.nativeFeatures !== undefined) return
    const def = BUILTINS.find((b) => b.id === id)
    if (!def || !def.available()) return
    writeFlag(key(id), on)
    applyToggle(def, on)
    set({ enabled: { ...get().enabled, [id]: on } })
  },
  setInAppLinks: (on) => { writeFlag(LINKS_KEY, on); set({ inAppLinks: on }) },
}))

function setStandaloneMuse(on: boolean) {
  const { enabled } = useBuiltins.getState()
  useBuiltins.setState({ standaloneMuse: on })
  if (!enabled.muse || !museAvailable()) return
  if (on) installMuseSpace()
  else removeMuseSpace()
}

function applyToggle(def: BuiltinDef, on: boolean): void {
  applyBuiltin(def, on)
  if (def.id === 'image-studio' || def.id === 'artificial') refreshCanvasEntry()
}

/** 外链去哪:遵「应用内链接」开关 —— 开着走内置浏览器标签,否则交给系统浏览器。
 *  主进程回投的外链(onOpenUrl)与渲染层自己拦下的链接(聊天网页引用条 Desk 走不通时)
 *  必须**同一个出口**,否则两条路的开关语义会悄悄分叉。
 *  fromGuest = 内置浏览器里的页面自己开的新窗口:不看开关,留在内置浏览器里(同一分区才有它的
 *  登录态与注入的凭据;远程设备页的附件交给系统浏览器就是 401)。 */
export function routeExternalUrl(url: string, fromGuest = false): void {
  const s = useBuiltins.getState()
  // Unit 窗(一扇窗只看一台设备)没有工作台:不许动本窗的远程面(藏起来就再没有按钮能回来),
  // 链接开在一扇独立视图窗的内置浏览器里(同一个浏览器分区,远端附件靠它的凭据),不把主窗叫出来。
  if (unitWindowId()) {
    if ((s.inAppLinks || fromGuest) && s.enabled.browser && window.tangu?.openDetached) void window.tangu.openDetached([{ type: 'browser', params: { url } }]).catch(() => { void window.tangu?.openExternal?.(url) })
    else void window.tangu?.openExternal?.(url)
    return
  }
  if ((s.inAppLinks || fromGuest) && s.enabled.browser && windowKind() !== 'mini') {
    // 设备远程面(UnitRemoteSurface)开着时必须先退场:回投来的新标签(含远程页里 window.open
    // 的附件,见 main.ts did-attach-webview)会开在远程面**底下**,观感=点了没反应。
    const remote = useUnitRemote.getState()
    if (remote.active) remote.hide()
    openBrowser(url)
  } else void window.tangu?.openExternal?.(url)
}

/** 在 mini 窗之外开一个内置浏览器标签;内置浏览器关着 / 无工作台 → 退回系统浏览器。 */
export function openBrowser(url?: string): void {
  if (!getView('browser') || windowKind() === 'mini') {
    if (url) void window.tangu?.openExternal?.(url)
    return
  }
  useWorkspace.getState().openView('browser', url ? { url } : {}, 'main', { newTab: true })
}

/** 开一个内置终端标签(cwd 可选:调用方有工作目录就传,否则家目录)。 */
export function openTerminal(cwd?: string): void {
  if (!getView('terminal')) return
  requestTerminalFocus()
  useWorkspace.getState().openView('terminal', cwd ? { cwd } : {}, 'main', { newTab: true })
}

/** 本机绝对路径 → file:// URL。逐段编码(空格/#/? 都要转义),Windows 盘符段 `C:` 原样留。
 *  UNC(`\\server\share\x`)的规范形态是 `file://server/share/x` —— 主机名进 authority,
 *  不能当成普通路径段多加两道斜杠。 */
export function fileUrlOf(path: string): string {
  const p = path.replace(/\\/g, '/')
  const enc = (seg: string): string => (/^[a-z]:$/i.test(seg) ? seg : encodeURIComponent(seg))
  if (p.startsWith('//')) { // UNC:第一段是主机名
    const [host, ...rest] = p.slice(2).split('/')
    return 'file://' + encodeURIComponent(host) + (rest.length ? '/' + rest.map(enc).join('/') : '/')
  }
  const body = p.split('/').map(enc).join('/')
  return 'file://' + (body.startsWith('/') ? '' : '/') + body
}

/** 本地 .html/.htm → 内置浏览器。走**本地 http 令牌根**而不是 file://:file: 页面是不透明源,
 *  `fetch('./model.glb')` 一律被拦(three.js 之类的加载器就死在这),真实 http 源才跑得起来。
 *  拿不到挂根能力(旧宿主)才退回 file://。内置浏览器关着 → 返回 false,调用方走自己原来的路径。 */
export function openLocalHtml(path: string): boolean {
  if (!getView('browser') || windowKind() === 'mini') return false // mini 窗没有工作台可开标签
  const open = (url: string): void => { useWorkspace.getState().openView('browser', { url }, 'main', { newTab: true }) }
  const serve = window.tangu?.codePreviewServePath
  if (!serve) { open(fileUrlOf(path)); return true }
  void serve(path).then((r) => open(r.url)).catch(() => open(fileUrlOf(path)))
  return true
}

let installed = false

/** 装一次:接主进程回投的外链 + 按持久化开关注册内置视图/命令。installEngine 里调(且放最前)。 */
export function installBuiltins(): void {
  if (installed) return

  // ⚠️外链路由**第一件事**就接上:主进程已经不再自己 openExternal 了,这个 listener 没装成
  // 就等于全应用外链失效。放在视图注册之前,任一 registerView 抛错也炸不到它。
  window.tangu?.onOpenUrl?.(routeExternalUrl)
  window.tangu?.browserControl?.onChange((event) => {
    const { id, phase } = event
    const run = useApp.getState().runningBySession[event.owner]
    if (phase !== 'open') { updateTaskTab(event, run); return }
    if (!getView('browser') || windowKind() !== 'main') return
    const workspace = useWorkspace.getState()
    const browserAgent = /^research-[a-f0-9-]{36}-(.+)$/.exec(event.owner)?.[1]
      ?? useApp.getState().sessions.find(s => s.id === event.owner)?.agent_config?.soloAgentSlug
    const leaf = workspace.openView('browser', { browserControlId: id, browserOrigin: event.origin, browserAgent, url: 'about:blank', __transient: true }, 'main', { newTab: true, background: true })
    if (leaf) updateTaskTab(event, run, leaf.id)
  })
  installed = true // listener 已就位才算装上(装失败允许下次重试)

  // 另一个窗口改了开关 → 本窗口跟着生效(每个渲染进程各有一份 store,只读 localStorage 快照
  // 会让 detached 窗继续用早已被关掉的内置能力)。
  window.addEventListener('storage', (e) => {
    if (e.key === MUSE_SPACE_KEY) { setStandaloneMuse(standaloneMuse()); return }
    if (e.key === LINKS_KEY) { useBuiltins.setState({ inAppLinks: linksOn() }); return }
    const def = BUILTINS.find((b) => key(b.id) === e.key)
    if (!def || !def.available() || (def.id === 'calendar' && PRODUCT.nativeFeatures !== undefined)) return
    const on = readFlag(key(def.id))
    if (useBuiltins.getState().enabled[def.id] === on) return
    applyToggle(def, on)
    useBuiltins.setState({ enabled: { ...useBuiltins.getState().enabled, [def.id]: on } })
  })

  const { enabled } = useBuiltins.getState()
  for (const def of BUILTINS) if (enabled[def.id] && def.available()) def.install()
}

// ── 设置 → Forsion 插件「内置」区里的宿主原生那几张卡 ──────────────────────
// 只吐卡片、不带外层容器与小节标题:调用方(AmadeusPluginsTab)把这几张和编辑器内置插件
// (Callout/字数统计)排进**同一列**,用户看到的是一个「内置」区而不是两处零件。
// 卡片样式一律走 .plugin-card,与外置插件同款 —— 别再在这里写 inline style。
export const BuiltinPluginsSection: React.FC = () => {
  const { t } = useI18n()
  const enabled = useBuiltins((s) => s.enabled)
  const separate = useBuiltins(s => s.standaloneMuse)
  const inAppLinks = useBuiltins((s) => s.inAppLinks)
  const calendarClaimed = usePluginStore((s) => !!claimedHostView(s, 'calendar'))
  const homeClaimed = useHomepageClaimed()
  const [manage,settings]=React.useState(false)
  const toggle = useBuiltins((s) => s.toggle)
  const setInAppLinks = useBuiltins((s) => s.setInAppLinks)
  const list = BUILTINS.filter((b) => b.available() && (b.id !== 'calendar' || PRODUCT.nativeFeatures === undefined && !calendarClaimed))
  if (!list.length) return null // web/移动端没有 webview/PTY,这几张卡整个不出现

  return (
    <>
      {list.map((b) => (
        <div key={b.id} className="plugin-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <PluginLogo icon={b.icon} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <b style={{ fontSize: 'var(--ui-font-body, 13px)' }}>{b.name()}</b>
              <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', marginTop: 2 }}>{b.description()}</div>
            </div>
            <SettingsSwitch checked={!!enabled[b.id]} label={b.name()} onChange={(on) => toggle(b.id, on)} />
          </div>
          {b.id === 'muse' && enabled.muse && (
            <div className="plugin-card-subrow">
              <span>{t('muse.standalone')}</span>
              <SettingsSwitch checked={separate} label={t('muse.standalone')} onChange={on => {
                writeFlag(MUSE_SPACE_KEY, on)
                setStandaloneMuse(on)
              }}/>
            </div>
          )}
          {b.id === 'home' && enabled.home && !homeClaimed && <>
            <button className="btn ghost sm" onClick={()=>settings(true)}>{t('home.manageDashboards')}</button>
            {manage && <Suspense fallback={null}><HomeMaintenance close={()=>settings(false)}/></Suspense>}
          </>}
          {b.id === 'home' && enabled.home && homeClaimed && (
            <div style={{ marginTop: 8, fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-muted)' }}>{t('home.claimed')}</div>
          )}
          {b.id === 'browser' && enabled.browser && (
            <div className="plugin-card-subrow">
              <span>{t('browser.inAppLinks')}</span>
              <SettingsSwitch checked={inAppLinks} label={t('browser.inAppLinks')} onChange={setInAppLinks} />
            </div>
          )}
        </div>
      ))}
    </>
  )
}
