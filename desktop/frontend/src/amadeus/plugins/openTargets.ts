/**
 * 「带目标打开 Space」(ctx.app.openSpace(id, { target }) + ctx.app.onOpenTarget,2026-12-19+;#1445 记下的缺口):
 * Space 锁在别的窗口时,卡片只能把那扇窗叫出来、定位不了 —— 目标要跟着过去。
 *
 * 不走主进程:同一应用的各窗口同源,用 BroadcastChannel 递过去;那扇窗可能还没开 / 插件还没激活,
 * 所以另在 localStorage 留一份待领的(15 秒内有效),插件在那扇窗里登记 onOpenTarget 时补领。
 * 谁来领:Space 就地打开的 → 本窗口直接交;开到别的窗口的 → 只有锁在这个 Space 上的那扇窗(WINDOW_SPACE_ID)领。
 * 只交给发起的同一个插件;同一个请求只交一次:待领的按 nonce 各占一格,先删后交,两扇窗抢同一份只有一扇领到。
 * 打开失败就收回;过期(15 秒)的不交。
 */
import { WINDOW_SPACE_ID, openObject, spaceOpensElsewhere, type Place } from '@lcl/engine'

export interface OpenTargetEvent { space: string; target: string }
type Handler = (e: OpenTargetEvent) => void
interface Pending { pluginId: string; space: string; target: string; at: number; nonce: string }

export const OPEN_TARGET_KEY = 'forsion.openTarget.v1'
export const OPEN_TARGET_TTL_MS = 15_000
export const OPEN_TARGET_MAX = 512
const CHANNEL = 'forsion-open-target'

const handlers = new Map<string, Set<Handler>>()
const seen = new Set<string>()
let channel: BroadcastChannel | null = null

const fresh = (p: Pending): boolean => Date.now() - p.at <= OPEN_TARGET_TTL_MS

function deliver(p: Pending): void {
  seen.add(p.nonce)
  for (const h of [...(handlers.get(p.pluginId) ?? [])]) {
    try { h({ space: p.space, target: p.target }) } catch (e) { console.warn(`[plugin:${p.pluginId}] onOpenTarget 回调抛错`, e) }
  }
}

const isPending = (v: unknown): v is Pending => !!v && typeof v === 'object'
  && typeof (v as Pending).pluginId === 'string' && typeof (v as Pending).space === 'string' && typeof (v as Pending).target === 'string'
  && typeof (v as Pending).at === 'number' && typeof (v as Pending).nonce === 'string'

/** 这扇窗该不该领:只有锁在这个 Space 上的窗口领别处发来的。 */
const mine = (p: Pending): boolean => !!WINDOW_SPACE_ID && WINDOW_SPACE_ID === p.space

// 待领的按 nonce 各占一格(两扇冷窗口各等各的,不互相覆盖);读写时顺手丢掉过期的。
function readAll(): Record<string, Pending> {
  const out: Record<string, Pending> = {}
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_TARGET_KEY) ?? 'null') as unknown
    if (v && typeof v === 'object') for (const [k, p] of Object.entries(v as Record<string, unknown>)) if (isPending(p) && p.nonce === k && fresh(p)) out[k] = p
  } catch { /* 读不了 = 没有待领的 */ }
  return out
}
function writeAll(all: Record<string, Pending>): boolean {
  try {
    if (Object.keys(all).length) localStorage.setItem(OPEN_TARGET_KEY, JSON.stringify(all))
    else localStorage.removeItem(OPEN_TARGET_KEY)
    return true
  } catch { return false }
}
/** 领走:还在才算领到(先删后交)—— 两扇都锁在这个 Space 上的窗口,只有先领的那扇交。 */
function take(nonce: string): Pending | null {
  const all = readAll()
  const p = all[nonce]
  if (!p) return null
  delete all[nonce]
  writeAll(all)
  return p
}

function tryClaim(nonce: string): void {
  if (seen.has(nonce)) return
  const peek = readAll()[nonce]
  if (!peek || !mine(peek) || !handlers.get(peek.pluginId)?.size) return
  const p = take(nonce)
  if (p) deliver(p)
}

function wire(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return
  channel = new BroadcastChannel(CHANNEL)
  channel.onmessage = (e: MessageEvent) => {
    const m = e.data as unknown
    // 正常只广播 nonce,从存储里领;存储写不进时才整份带过来(此时各窗口只能各自按 nonce 去重)
    if (m && typeof m === 'object' && typeof (m as { nonce?: unknown }).nonce === 'string' && !(m as { direct?: unknown }).direct) { tryClaim((m as { nonce: string }).nonce); return }
    const p = m && typeof m === 'object' ? (m as { pending?: unknown }).pending : undefined
    if (isPending(p) && fresh(p) && mine(p) && !seen.has(p.nonce) && handlers.get(p.pluginId)?.size) deliver(p)
  }
}

/** 插件登记(ctx.app.onOpenTarget);登记时补领发给它、还没过期的。返回退订。 */
export function onOpenTarget(pluginId: string, cb: Handler): () => void {
  wire()
  let set = handlers.get(pluginId)
  if (!set) { set = new Set(); handlers.set(pluginId, set) }
  set.add(cb)
  for (const p of Object.values(readAll())) if (p.pluginId === pluginId) tryClaim(p.nonce)
  return () => { set!.delete(cb) }
}

const normTarget = (t: unknown): string | null => (typeof t === 'string' && t.length > 0 && t.length <= OPEN_TARGET_MAX ? t : null)

export interface PreparedTarget { opened(): void; failed(): void }

/** 打开之前调。开到别的窗口的先把目标留好(那扇窗可能还没起来、起来就补领);打开成功后 opened() —— 就地打开的交给本窗口,
 *  别处的再广播一声;打开失败 failed() 收回待领的,免得之后那扇窗起来误跳。 */
export function prepareOpenTarget(pluginId: string, space: string, target: unknown, elsewhere: boolean): PreparedTarget | null {
  const t = normTarget(target)
  if (t == null) return null
  const p: Pending = { pluginId, space, target: t, at: Date.now(), nonce: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }
  if (!elsewhere) return { opened: () => { if (fresh(p)) deliver(p) }, failed: () => {} }
  const stored = writeAll({ ...readAll(), [p.nonce]: p })
  wire()
  return {
    opened: () => { try { channel?.postMessage(stored ? { nonce: p.nonce } : { direct: true, pending: p }) } catch { /* 没有广播:那扇窗登记时从存储里领 */ } },
    failed: () => { take(p.nonce) },
  }
}

/** 以插件 `pluginId` 的名义打开 Space,可带目标(ctx.app.openSpace 和宿主自己的入口共用这一条,如聊天日程卡替日历插件开):
 *  开到别的窗口的先把目标留好再开;就地打开的等新布局建好(一帧)再交给本窗口的 onOpenTarget。打开失败 / 中途插件停了 → 收回。
 *  `hasTarget` = 调用方显式给了 target 键(给了但不合法照样不带)。只认 Space 是否存在由调用方先查。 */
export async function openSpaceWithTarget(
  pluginId: string, id: string, target: { value: unknown } | null, place: Place, alive: () => boolean = () => true,
): Promise<boolean> {
  const after = target ? prepareOpenTarget(pluginId, id, target.value, spaceOpensElsewhere(id)) : null
  let opened = false
  try { opened = (await openObject({ type: 'space', id }, 'here', place)).ok } finally { if (!opened) after?.failed() }
  if (!opened) return false
  await new Promise((r) => requestAnimationFrame(() => r(null)))
  if (alive()) after?.opened(); else after?.failed()
  return true
}

/** 仅供单测复位。 */
export function __resetOpenTargets(): void {
  handlers.clear()
  seen.clear()
  try { channel?.close() } catch { /* */ }
  channel = null
}
