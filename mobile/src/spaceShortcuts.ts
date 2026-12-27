/**
 * Space 快捷方式。三件事,原生那半在 SpaceShortcutsPlugin.java / SpaceShortcutsPlugin.swift:
 *
 *  ① **长按 app 图标 = Space 列表**:把已注册的 Space 发布成动态快捷方式,点一条直接进那个 Space。
 *     顺序 = 最近用过的排前面(用户拍板)——系统对条数有硬上限(通常 4~5),排序决定谁留在名单里。
 *  ② **固定到桌面**:长按左抽屉底部的 Space 标签 → 走引擎的 pin 接缝 → 系统弹自己的确认框。
 *     (安卓也允许把 ① 那张列表里的一条直接拖到桌面,两条路都通。)
 *  ③ 每个快捷方式打开自己的 Android document task，窗口身份在 windowEntry.ts 安装。
 *
 * iOS 只有 ①:系统不让应用把一条快捷方式放上桌面,也没有一个 Space 一个窗口。点一条 = 原生发 `open`,在当前窗口切过去。
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useSpaceStore, WINDOW_SPACE_ID, setSpacePinHandler, setActiveSpace, closePhonePage, label } from '@lcl/engine'
import { useApp } from '@/stores/appStore'
import { dropStartupLanding } from '@/userSpaces'
import { whenShellReady } from './liveIsland'

interface SpaceShortcutsPlugin {
  setSpaces(o: { spaces: Array<{ id: string; label: string }> }): Promise<{ published: number; max: number }>
  /** 只有安卓 */
  pin(o: { id: string; label: string }): Promise<{ requested: boolean }>
  /** 只有 iOS */
  addListener(event: 'open', fn: (e: { id: string }) => void): Promise<PluginListenerHandle>
}
const Native = registerPlugin<SpaceShortcutsPlugin>('SpaceShortcuts')

/** 「最近用过」名册。只影响长按菜单的排序,丢了也不影响功能,故不进 Preferences。 */
const MRU_KEY = 'forsion_space_mru'
function readMru(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(MRU_KEY) || '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}
function bumpMru(id: string): void {
  if (!id) return
  try { localStorage.setItem(MRU_KEY, JSON.stringify([id, ...readMru().filter((x) => x !== id)].slice(0, 12))) } catch { /* ignore */ }
}

let timer: number | null = null
/** 发布(防抖):Space 是一个个 registerSpace 进来的,启动瞬间会连打好几发。 */
function publishSoon(): void {
  if (timer !== null) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    const spaces = useSpaceStore.getState().spaces
    const mru = readMru()
    // 不在名册里的排最后,彼此保持注册序(Array.sort 稳定)。
    const rank = (id: string): number => { const i = mru.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i }
    const ordered = [...spaces].sort((a, b) => rank(a.id) - rank(b.id))
    void Native.setSpaces({
      spaces: ordered.map((s) => ({ id: s.id, label: label(s.name) })),
    }).catch(() => { /* 老系统 / 权限受限:静默 */ })
  }, 300)
}

/** 插件带的 Space 要等插件装完才注册,冷启动时快捷方式先到。过了这么久还没有 = 已经删了,停在原处。 */
const WAIT_MS = 10_000
let stopWaiting: (() => void) | null = null

/** iOS:从图标菜单点了一个 Space。 */
function openFromShortcut(id: string): void {
  stopWaiting?.()
  dropStartupLanding()
  const has = (): boolean => useSpaceStore.getState().spaces.some((s) => s.id === id)
  const go = (): void => whenShellReady(() => {
    // 盖在上面的整页先收起,不然 Space 在它们底下换了却看不见。
    const app = useApp.getState()
    if (app.settingsOpen) app.closeSettings()
    if (app.marketOpen) app.closeMarket()
    closePhonePage()
    setActiveSpace(id)
  })
  if (has()) { go(); return }
  const from = useSpaceStore.getState().activeSpaceId
  const stop = (): void => { off(); window.clearTimeout(giveUp); stopWaiting = null }
  const off = useSpaceStore.subscribe((s) => {
    if (s.activeSpaceId !== from) { stop(); return } // 等的时候用户自己换了 Space:不再把人拽走
    if (has()) { stop(); go() }
  })
  const giveUp = window.setTimeout(stop, WAIT_MS)
  stopWaiting = stop
}

let installed = false
export function installSpaceShortcuts(): void {
  if (installed || WINDOW_SPACE_ID || !Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('SpaceShortcuts')) return
  installed = true

  publishSoon()
  useSpaceStore.subscribe((s, prev) => {
    if (s.activeSpaceId !== prev.activeSpaceId) bumpMru(s.activeSpaceId)
    // 名单变了(含用户 L0 Space 异步注册进来)或用过的顺序变了 → 重发。
    if (s.spaces !== prev.spaces || s.activeSpaceId !== prev.activeSpaceId) publishSoon()
  })
  bumpMru(useSpaceStore.getState().activeSpaceId)

  if (Capacitor.getPlatform() === 'ios') {
    void Native.addListener('open', ({ id }) => openFromShortcut(id))
    return // 不登记「固定到桌面」:登记了菜单里就会出现这一项
  }

  // 长按左抽屉底部的 Space 标签 → 系统的「添加到桌面」确认框。UI 一个都不用自己画。
  setSpacePinHandler((id, name) => { void Native.pin({ id, label: name }).catch(() => { /* ignore */ }) })
}
