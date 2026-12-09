/**
 * 出错算到谁头上(方案 4.4):拓展挂上去的每一步都由宿主去调,宿主调之前就知道「哪个拓展、哪一次装载、哪一条挂接」,
 * 出错直接记到它头上,不靠事后翻栈帧(pluginInternals.ts 那套只当旁证:同一条调用栈上两家会互相算错,异步里抛字符串没有栈)。
 *
 * 这里只做两件事:包住那一步(迟到的作废、同步抛错 / 异步拒绝都接住,不外抛给原插件或宿主),和记账。
 * 包的时候顺带压一帧「这一步是哪个拓展在做」(第 2 期第 5 步的防绕圈,cause.ts)。
 * 「60 秒内 3 次就停」的熔断在第 5 步,订阅 `onAddonFault` 自己判;开发中的副本照旧不熔断也由它判。
 * 拓展自己起的定时器里的错归属说不清,不走这里(只记日志、不计数)。
 */
import { withAddonCause } from './cause'

/** 宿主替拓展调一步时手里的凭据。 */
export interface AddonStepRef {
  /** 拓展的运行身份。 */
  addonId: string
  /** 哪一条挂接(没有具体挂接的,比如拓展登记时就出错,可以不给)。 */
  hookId?: string
  /** 那一次装载还活着吗(拓展停用 / 重载后迟到的回调作废)。 */
  alive(): boolean
  /** 叫醒它的那件事是谁引起的(signals.ts 投递时带;防绕圈,cause.ts)。 */
  cause?: readonly string[]
  /** 这一步是投给它的信号(`on()` 的回调):适配拓展在这一步之后另开一段异步窗口(cause.ts)。命令前后、界面、菜单不带。 */
  signal?: boolean
}

export type AddonStepResult<T> =
  | { ok: true; value: T }
  /** stale = 那次装载已经没了,这一步没调;error = 调了、出错了(已记账)。 */
  | { ok: false; reason: 'stale' | 'error'; error?: unknown }

export interface AddonFault {
  addonId: string
  hookId?: string
  at: number
  message: string
}

const MAX_KEPT = 20
const faults = new Map<string, AddonFault[]>()
const listeners = new Set<(fault: AddonFault) => void>()

const messageOf = (e: unknown): string => {
  try {
    return String((e as { message?: unknown } | null)?.message ?? e).slice(0, 300)
  } catch {
    return '(an error that cannot be shown as text)' // 抛出的是 Object.create(null) 之类:记账本身不能再抛
  }
}

/** 记一次明确算到这个拓展头上的错(只留最近 20 条),并通知订阅者(第 5 步的熔断)。 */
export function recordAddonFault(ref: Pick<AddonStepRef, 'addonId' | 'hookId'>, error: unknown): AddonFault {
  const fault: AddonFault = { addonId: ref.addonId, ...(ref.hookId ? { hookId: ref.hookId } : {}), at: Date.now(), message: messageOf(error) }
  const list = faults.get(ref.addonId) ?? []
  list.push(fault)
  if (list.length > MAX_KEPT) list.splice(0, list.length - MAX_KEPT)
  faults.set(ref.addonId, list)
  console.error(`[amadeus] add-on "${ref.addonId}"${ref.hookId ? ` (${ref.hookId})` : ''} failed`, error)
  for (const l of [...listeners]) {
    try { l(fault) } catch (e) { console.error('[amadeus] add-on fault listener failed', e) }
  }
  return fault
}

/** 这个拓展最近记下的错(旧的在前)。 */
export function addonFaults(addonId: string): readonly AddonFault[] {
  return faults.get(addonId) ?? []
}

/** 清掉一个拓展的错账(用户点「重新启用」、拓展换了版本)。 */
export function clearAddonFaults(addonId: string): void {
  faults.delete(addonId)
}

/** 订阅新记下的错;返回退订。 */
export function onAddonFault(listener: (fault: AddonFault) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 同步调一步(界面事件回调、菜单项)。返回值若是 promise,它的拒绝照样记账,但这里不等。 */
export function callAddonStep<T>(ref: AddonStepRef, fn: () => T): AddonStepResult<T> {
  if (!ref.alive()) return { ok: false, reason: 'stale' }
  try {
    const value = withAddonCause(ref, fn) // 防绕圈:这一步里原插件做成的事记在它头上(cause.ts)
    if (value && typeof (value as unknown as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(value).catch((e: unknown) => { if (ref.alive()) recordAddonFault(ref, e) })
    }
    return { ok: true, value }
  } catch (e) {
    recordAddonFault(ref, e)
    return { ok: false, reason: 'error', error: e }
  }
}

/** 异步调一步并等它落定(命令前后那一步)。调之前、落定之后各核一次那次装载还在不在:中途被停掉的,迟到的结果作废。 */
export async function runAddonStep<T>(ref: AddonStepRef, fn: () => T | PromiseLike<T>): Promise<AddonStepResult<Awaited<T>>> {
  if (!ref.alive()) return { ok: false, reason: 'stale' }
  try {
    const value = await withAddonCause(ref, fn)
    if (!ref.alive()) return { ok: false, reason: 'stale' }
    return { ok: true, value: value as Awaited<T> }
  } catch (e) {
    if (!ref.alive()) return { ok: false, reason: 'stale' }
    recordAddonFault(ref, e)
    return { ok: false, reason: 'error', error: e }
  }
}

/** 只给测试用:清空全部错账与订阅。 */
export function resetAddonFaultsForTest(): void {
  faults.clear()
  listeners.clear()
}
