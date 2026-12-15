/**
 * 全端 UI 缩放:body CSS zoom + localStorage 持久化 + 命令面板三命令(放大/缩小/重置)。
 * 端默认由各入口传入 initUiZoom:desktop 1 / web 桌面浏览器 1.10 / 触屏窄屏(web+APK) 1.15
 * (与 singleColumn.css 的移动 zoom 段同判据同值;inline style 覆盖同属性的 CSS 值,不叠乘)。
 * 用户显式调过(localStorage 有值)则一律以用户值为准;重置=清值回端默认。
 */
import { addCommand, effectiveHotkey, eventToHotkey, useShortcuts, UI_ZOOM_EVENT } from '@lcl/engine'
import { useApp } from './stores/appStore'
import { broadcastPrefs } from './uiPrefsBus'
import { UI_ZOOM_KEY as KEY } from './types'
import { refreshWindowsType, supportsWindowsType } from './windowsType'
import { settingTelemetry } from './telemetrySend'

// 2.10.0 默认缩放回归:升级/重装可能保留旧 WebStorage,按发布批次只清一次历史值。
const DEFAULT_MIGRATION_KEY = 'forsion_ui_zoom_default_2_10_0'
const STEP = 0.1
const MIN = 0.5
const MAX = 2

let endpointDefault = 1
let shortcutsInstalled = false

/** Shell only installs command hotkeys in workspace windows. Floating and Mini windows have no Shell,
 * so zoom shortcuts live beside the zoom preference itself and use the same cross-window setter.
 * Handle the shifted '+' spelling too (on many keyboards Cmd/Ctrl+Plus is Shift+Equal). */
function installZoomShortcuts(): void {
  if (shortcutsInstalled) return
  shortcutsInstalled = true
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || useShortcuts.getState().recording) return
    const typed = eventToHotkey(event)
    const zoomInHotkey = effectiveHotkey({ id: 'ui-zoom-in', hotkey: 'mod+=' })
    const zoomOutHotkey = effectiveHotkey({ id: 'ui-zoom-out', hotkey: 'mod+-' })
    const zoomResetHotkey = effectiveHotkey({ id: 'ui-zoom-reset', hotkey: 'mod+0' })
    const shiftedPlus = zoomInHotkey === 'mod+=' && (event.metaKey || event.ctrlKey)
      && !event.altKey && event.key === '+'
    const action = zoomInHotkey && (typed === zoomInHotkey || shiftedPlus) ? 'in'
      : zoomOutHotkey && typed === zoomOutHotkey ? 'out'
        : zoomResetHotkey && typed === zoomResetHotkey ? 'reset' : null
    if (!action) return
    event.preventDefault() // Do not let Chromium change only this BrowserWindow's native zoom.
    event.stopImmediatePropagation() // Shell's command listener would otherwise run the same command twice.
    if (action === 'in') bumpUiZoom(STEP)
    else if (action === 'out') bumpUiZoom(-STEP)
    else resetUiZoom()
  })
}

function stored(): number | null {
  try {
    const v = parseFloat(localStorage.getItem(KEY) || '')
    return Number.isFinite(v) && v >= MIN && v <= MAX ? v : null
  } catch {
    return null
  }
}

function apply(v: number): void {
  try {
    // v===1 清空 inline,让端级 CSS(如 mini-shell 局部 zoom)自然接管
    ;(document.body.style as CSSStyleDeclaration & { zoom: string }).zoom = v === 1 ? '' : String(v)
    // 与 zoom 同步设 --uiz:引擎 .shell 用 calc(100vh/var(--uiz)) 反补偿,消除 zoom≠1 时的全屏壳溢出/留白
    // (CSS zoom 不缩 vh 的陷阱,已实证)。v===1 移除 → 回退 var 默认 1 = 原生 100vh。
    if (v === 1) document.documentElement.style.removeProperty('--uiz')
    else document.documentElement.style.setProperty('--uiz', String(v))
    // 改 zoom 不会触发 window.resize:视口锚定的 fixed 浮层(菜单/补全/工具栏)按旧 zoom 算的
    // left/top 会当场偏掉 → 发一个约定事件让它们重算。见 lcl/engine/menuAnchor.tsx。
    window.dispatchEvent(new Event(UI_ZOOM_EVENT))
  } catch {
    /* ignore */
  }
}

export function getUiZoom(): number {
  return stored() ?? endpointDefault
}

/** 右下角缩放提示(仿 Claude 桌面):本窗用户改缩放时亮出「🔍 110% 重置」,1.5s 后淡出,悬停期间不收。
 * 挂在 <html> 而不是 body 上,免得自己也被 body zoom 放大;跨窗重放(applyStoredUiZoom)不弹。 */
let hud: HTMLElement | null = null
let hudTimer: ReturnType<typeof setTimeout> | undefined

function showZoomHud(): void {
  try {
    if (!hud) {
      hud = document.createElement('div')
      hud.className = 'ui-zoom-hud'
      hud.setAttribute('role', 'status')
      hud.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"'
        + ' stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'
        + '<span class="ui-zoom-hud-pct"></span><button type="button" class="ui-zoom-hud-reset"></button>'
      hud.querySelector('button')!.addEventListener('click', () => resetUiZoom())
      hud.addEventListener('mouseenter', () => clearTimeout(hudTimer))
      hud.addEventListener('mouseleave', () => { hudTimer = setTimeout(hideZoomHud, 800) })
      document.documentElement.appendChild(hud)
    }
    const z = getUiZoom()
    hud.querySelector('.ui-zoom-hud-pct')!.textContent = `${Math.round(z * 100)}%`
    const reset = hud.querySelector<HTMLButtonElement>('.ui-zoom-hud-reset')!
    reset.textContent = useApp.getState().tr('zoomHud.reset')
    reset.hidden = z === endpointDefault
    hud.dataset.open = ''
    hud.inert = false
    clearTimeout(hudTimer)
    if (!hud.matches(':hover')) hudTimer = setTimeout(hideZoomHud, 1500)
  } catch {
    /* ignore */
  }
}

function hideZoomHud(): void {
  if (!hud) return
  delete hud.dataset.open
  hud.inert = true // 透明后别让 Tab 摸到隐形的「重置」
}

/** 匿名遥测 setting_change(ui.scale,按 0.1 分档):连按 ⌘± 是一次调整,停手 2 秒后报最终值;调回原值就不报。 */
let zoomBurst: { from: number; timer: ReturnType<typeof setTimeout> } | null = null
function reportZoom(from: number, to: number): void {
  try {
    if (zoomBurst) clearTimeout(zoomBurst.timer)
    const start = zoomBurst?.from ?? from
    zoomBurst = { from: start, timer: setTimeout(() => { zoomBurst = null; if (Math.abs(to - start) > 0.001) settingTelemetry('ui.scale', to) }, 2000) }
  } catch { /* 遥测不影响缩放 */ }
}

export function setUiZoom(v: number): void {
  const clamped = Math.round(Math.min(MAX, Math.max(MIN, v)) * 100) / 100
  reportZoom(getUiZoom(), clamped)
  try {
    localStorage.setItem(KEY, String(clamped))
  } catch {
    /* ignore */
  }
  apply(clamped)
  showZoomHud()
  broadcastPrefs() // 缩放是全端偏好:设置浮窗 / ⌘K / ⌘+- / agent 命令改的都要传给其余窗口
}

export function bumpUiZoom(delta: number): void {
  setUiZoom(getUiZoom() + delta)
}

export function resetUiZoom(): void {
  reportZoom(getUiZoom(), endpointDefault)
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
  apply(endpointDefault)
  showZoomHud()
  broadcastPrefs()
}

/** 跨窗重放用:按**本窗**当前存值(无值=本端默认)重新应用,不写盘、不广播。 */
export function applyStoredUiZoom(): void {
  apply(getUiZoom())
  hideZoomHud() // 别的窗改了比例,本窗还开着的提示数字已过期
}

/** 首次进入本发布批次时回到端默认；迁移后用户再调的比例继续正常持久化。 */
export function migrateUiZoomDefault(): boolean {
  try {
    if (localStorage.getItem(DEFAULT_MIGRATION_KEY) === '1') return false
    localStorage.removeItem(KEY)
    localStorage.setItem(DEFAULT_MIGRATION_KEY, '1')
    return true
  } catch {
    return false
  }
}

/** 入口调用:应用持久化值(无则端默认),并注册命令面板命令。 */
export function initUiZoom(defaultZoom = 1): void {
  if (supportsWindowsType()) window.addEventListener(UI_ZOOM_EVENT, refreshWindowsType)
  endpointDefault = defaultZoom
  migrateUiZoomDefault()
  apply(getUiZoom())
  const tr = (k: string): string => useApp.getState().tr(k)
  // 等效 Ctrl/⌘+±。hotkey 只在 Electron 绑(web 浏览器让原生 Ctrl+± 管浏览器缩放,不抢)。
  const isElectron = typeof window !== 'undefined' && !!(window as { tangu?: unknown }).tangu
  if (isElectron) installZoomShortcuts()
  addCommand({
    id: 'ui-zoom-in',
    title: () => tr('command.zoomIn'),
    keywords: 'zoom in bigger 放大 缩放',
    ...(isElectron ? { hotkey: 'mod+=' } : {}),
    run: () => bumpUiZoom(STEP),
  })
  addCommand({
    id: 'ui-zoom-out',
    title: () => tr('command.zoomOut'),
    keywords: 'zoom out smaller 缩小 缩放',
    ...(isElectron ? { hotkey: 'mod+-' } : {}),
    run: () => bumpUiZoom(-STEP),
  })
  addCommand({
    id: 'ui-zoom-reset',
    title: () => tr('command.zoomReset'),
    keywords: 'zoom reset 重置 缩放 默认',
    ...(isElectron ? { hotkey: 'mod+0' } : {}),
    run: () => resetUiZoom(),
  })
}
