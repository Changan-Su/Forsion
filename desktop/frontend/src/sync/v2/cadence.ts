/**
 * 同步间隔的界面口径(2026-12-08:间隔可自定义、每个智库能单独设;后台定「蓬洲云同步最低间隔」,第三方网盘不受它管)。
 * 引擎在 Forsion Extend(core/vaultSyncCadence.ts);这里只管「画成什么、发什么」,纯函数。
 *
 * 版本错位:新界面配老 Extend(get() 没有 cadenceV2)= 只画原来的 5 / 10 / 30 分钟 / 只手动四档,不画自定义、不画按库设,
 * 也不发秒数形状(老 Extend 只认 minutes)。
 */
import type { BindingView, Cadence, CadenceSetting, VaultSyncGet } from './types'

/** 下拉里的预设档(秒);别的值一律算「自定义」。 */
export const CADENCE_PRESETS = [300, 600, 1800] as const
/** 界面上的自定义值按整分钟填:1–1440 分钟(引擎收 10–86400 秒,界面不放出秒级)。 */
export const CUSTOM_MIN_MINUTES = 1
export const CUSTOM_MAX_MINUTES = 1440

export const settingOfLegacy = (c: Cadence): CadenceSetting => (c.kind === 'manual' ? { kind: 'manual' } : { kind: 'interval', seconds: c.minutes * 60 })
/** 默认间隔:新版 Extend 看 cadenceV2.default,老的按旧形状换算。 */
export const defaultCadenceOf = (data: Pick<VaultSyncGet, 'cadence' | 'cadenceV2'>): CadenceSetting => data.cadenceV2?.default ?? settingOfLegacy(data.cadence)
/** 这个 Extend 支持自定义和按库设吗。 */
export const cadenceV2Capable = (data: Pick<VaultSyncGet, 'cadenceV2'>): boolean => !!data.cadenceV2
/** 一个库实际按什么跑:新版 Extend 给 binding.cadence.effective;老的 = 默认间隔。 */
export const effectiveCadenceOf = (b: Pick<BindingView, 'cadence'> | undefined, data: Pick<VaultSyncGet, 'cadence' | 'cadenceV2'>): CadenceSetting =>
  b?.cadence?.effective ?? defaultCadenceOf(data)

/** 下拉的值:预设档 = 秒数字符串;只手动 = 'manual';别的 = 'custom'。 */
export function presetValue(s: CadenceSetting): string {
  if (s.kind === 'manual') return 'manual'
  return (CADENCE_PRESETS as readonly number[]).includes(s.seconds) ? String(s.seconds) : 'custom'
}
/** 下拉值 → 设定(custom 不在这里处理:界面接着出分钟输入)。 */
export function settingOfPreset(v: string): CadenceSetting | null {
  if (v === 'manual') return { kind: 'manual' }
  const n = Number(v)
  return (CADENCE_PRESETS as readonly number[]).includes(n) ? { kind: 'interval', seconds: n } : null
}
/** 自定义分钟 → 设定:1–1440 分钟,可以带小数(1.5 = 90 秒),按秒取整;不合规 = null。
 *  keep = 现在存着的设定:输入框里还是它原样显示的那串(没改)就原样还它,不把 90 秒这种值按分钟改写(Codex 评审 P2-9)。 */
export function settingOfMinutes(raw: string | number, keep?: CadenceSetting | null): CadenceSetting | null {
  const text = String(raw).trim()
  if (keep && keep.kind === 'interval' && text === minutesText(keep)) return keep
  const n = typeof raw === 'number' ? raw : text === '' ? NaN : Number(text)
  return Number.isFinite(n) && n >= CUSTOM_MIN_MINUTES && n <= CUSTOM_MAX_MINUTES ? { kind: 'interval', seconds: Math.round(n * 60) } : null
}
/** 设定写成自定义输入框里的分钟(最多两位小数:90 秒 = 「1.5」;只手动给 5 当初值)。 */
export const minutesText = (s: CadenceSetting): string => (s.kind === 'interval' ? String(Math.round((s.seconds / 60) * 100) / 100) : '5')
/** 老 Extend 只收旧形状:秒数换回 5 / 10 / 30 分钟(只用于预设档,所以总能换回去)。 */
export function legacyOfPreset(s: CadenceSetting): Cadence | null {
  if (s.kind === 'manual') return { kind: 'manual' }
  const m = s.seconds / 60
  return m === 5 || m === 10 || m === 30 ? { kind: 'interval', minutes: m } : null
}

type T = (key: string, vars?: Record<string, string | number>) => string
/** 一段时长:整小时写小时、整分钟写分钟,其余写秒(「90 秒」)。 */
export function durationText(seconds: number, t: T): string {
  if (seconds >= 3600 && seconds % 3600 === 0) return t('ssync.dur.hour', { n: seconds / 3600 })
  if (seconds >= 60 && seconds % 60 === 0) return t('ssync.dur.min', { n: seconds / 60 })
  return t('ssync.dur.sec', { n: seconds })
}
/** 「每 5 分钟」/「只手动」。 */
export const everyText = (s: CadenceSetting, t: T): string => (s.kind === 'manual' ? t('ssync.cadence.manual') : t('ssync.every', { d: durationText(s.seconds, t) }))
/** 被下限抬高时的那句话(没抬 = null)。 */
export function raisedText(c: BindingView['cadence'], data: Pick<VaultSyncGet, 'cadenceV2'>, t: T): string | null {
  if (!c?.raisedBy || c.effective.kind !== 'interval') return null
  const floor = c.raisedBy === 'server_floor' ? data.cadenceV2?.penzorFloor.seconds ?? c.effective.seconds : data.cadenceV2?.remoteFloorSeconds ?? c.effective.seconds
  return t(c.raisedBy === 'server_floor' ? 'ssync.cadence.raisedServer' : 'ssync.cadence.raisedRemote', { actual: durationText(c.effective.seconds, t), floor: durationText(floor, t) })
}
/** 默认间隔比蓬洲云的下限短时,默认那一行补一句(跟着默认、去蓬洲云的库会按下限跑)。 */
export function defaultFloorText(data: Pick<VaultSyncGet, 'cadence' | 'cadenceV2'>, t: T): string | null {
  const d = defaultCadenceOf(data), f = data.cadenceV2?.penzorFloor
  if (!f || d.kind !== 'interval' || d.seconds >= f.seconds) return null
  return t('ssync.cadence.floorNote', { floor: durationText(f.seconds, t) })
}
