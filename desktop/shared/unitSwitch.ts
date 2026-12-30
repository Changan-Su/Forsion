/**
 * 在「个人」和组织的 Unit 之间原地切换:两个进程交接用的数据(主进程两边、preload、渲染层共用)。
 * 流程和落盘在 electron/unitSwitch.ts。
 */
/** 外观和语言:localStorage 键 → 值(null = 没设过,对方也删掉这个键)。登录、语言、外观是两边共用的。 */
export type UnitLook = Record<string, string | null>

/** 带过去的键。新加的外观设置要两边共用,就加进来。 */
export const UNIT_LOOK_KEYS = [
  'forsion_theme', 'forsion_theme_pref', 'forsion_theme_lang', 'forsion_theme_skin', 'forsion_theme_bg', 'forsion_theme_seed', 'forsion_theme_bg_seed',
  'forsion_theme_signal', 'forsion_theme_flat', 'forsion_theme_ambient', 'forsion_theme_forced_scheme', 'forsion_glass', 'forsion_glass_window',
  // 一次性迁移做过没有:跟着值一起带,不然对方会把带过去的值再迁一遍
  'forsion_theme_ambient_reset_2152', 'forsion_theme_retired_v1', 'forsion_theme_zhi_skin_v1',
  // 渲染层 uiPrefsBus 的 UI_PREF_KEYS(测试钉住两边一致)
  'forsion_tangu_font_ui', 'forsion_tangu_font_body', 'forsion_tangu_font_mono', 'forsion_tangu_smooth_caret', 'forsion_selection_bar_order', 'forsion_ui_zoom', 'tangu_locale',
] as const
const KEYS = new Set<string>(UNIT_LOOK_KEYS)
const MAX_VALUE = 512
/** 主题自己的可调参数:`theme.<主题 id>.--<变量>`。只带当前主题的。 */
const KNOB = /^theme\.[A-Za-z0-9._-]{1,64}\.--[a-z0-9-]{1,64}$/i
const MAX_KEYS = 200

/** 只留白名单里的键;不是对象 = null。 */
export function parseUnitLook(raw: unknown): UnitLook | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: UnitLook = {}
  for (const [k, v] of Object.entries(raw).slice(0, MAX_KEYS)) if ((KEYS.has(k) || KNOB.test(k)) && (v === null || (typeof v === 'string' && v.length <= MAX_VALUE))) out[k] = v
  return out
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export function collectUnitLook(store: Store & Pick<Storage, 'key' | 'length'>): UnitLook {
  const look: UnitLook = Object.fromEntries(UNIT_LOOK_KEYS.map((k) => [k, store.getItem(k)]))
  const mine = `theme.${store.getItem('forsion_theme_lang') ?? ''}.`
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i)
    if (k && KNOB.test(k) && k.startsWith(mine)) look[k] = store.getItem(k)
  }
  return look
}
/** 写进这一份的 localStorage;回有没有真的变。 */
export function storeUnitLook(look: UnitLook, store: Store): boolean {
  let changed = false
  for (const [k, v] of Object.entries(look)) {
    if (store.getItem(k) === v) continue
    changed = true
    if (v === null) store.removeItem(k)
    else store.setItem(k, v)
  }
  return changed
}

export interface UnitWindowPlace {
  /** 没最大化、没全屏时的位置和大小。 */
  bounds: { x: number; y: number; width: number; height: number }
  state: 'normal' | 'maximized' | 'fullscreen'
}
export function parseUnitWindowPlace(raw: unknown): UnitWindowPlace | null {
  const { bounds, state } = (raw && typeof raw === 'object' ? raw : {}) as { bounds?: Record<string, unknown>; state?: unknown }
  if (state !== 'normal' && state !== 'maximized' && state !== 'fullscreen') return null
  const n = ['x', 'y', 'width', 'height'].map((k) => bounds?.[k])
  if (!n.every((v): v is number => Number.isInteger(v) && Math.abs(v as number) <= 100_000) || n[2] < 200 || n[3] < 200) return null
  return { bounds: { x: n[0], y: n[1], width: n[2], height: n[3] }, state }
}
