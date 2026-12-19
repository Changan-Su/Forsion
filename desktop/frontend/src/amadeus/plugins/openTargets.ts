/**
 * 「带目标打开 Space」(ctx.app.openSpace(id, { target }) + ctx.app.onOpenTarget,2026-12-19+;#1445 记下的缺口):
 * Space 锁在别的窗口时,卡片只能把那扇窗叫出来、定位不了 —— 目标要跟着过去。
 *
 * 不走主进程:同一应用的各窗口同源,用 BroadcastChannel 递过去;那扇窗可能还没开 / 插件还没激活,
 * 所以另在 localStorage 留一份待领的(15 秒内有效),插件在那扇窗里登记 onOpenTarget 时补领。
 * 谁来领:Space 就地打开的 → 本窗口直接交;开到别的窗口的 → 只有锁在这个 Space 上的那扇窗(WINDOW_SPACE_ID)领。
 * 只交给发起的同一个插件;同一个请求按 nonce 只交一次(每扇窗各记各的,待领的那份领走即删)。
 */
import { WINDOW_SPACE_ID } from '@lcl/engine'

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

function deliver(p: Pending): boolean {
  if (seen.has(p.nonce) || Date.now() - p.at > OPEN_TARGET_TTL_MS) return false
  const set = handlers.get(p.pluginId)
  if (!set?.size) return false
  seen.add(p.nonce)
  for (const h of [...set]) {
    try { h({ space: p.space, target: p.target }) } catch (e) { console.warn(`[plugin:${p.pluginId}] onOpenTarget 回调抛错`, e) }
  }
  return true
}

const isPending = (v: unknown): v is Pending => !!v && typeof v === 'object'
  && typeof (v as Pending).pluginId === 'string' && typeof (v as Pending).space === 'string' && typeof (v as Pending).target === 'string'
  && typeof (v as Pending).at === 'number' && typeof (v as Pending).nonce === 'string'

/** 这扇窗该不该领:只有锁在这个 Space 上的窗口领别处发来的。 */
const mine = (p: Pending): boolean => !!WINDOW_SPACE_ID && WINDOW_SPACE_ID === p.space

function readPending(): Pending | null {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_TARGET_KEY) ?? 'null') as unknown
    return isPending(v) ? v : null
  } catch { return null }
}
function clearPending(nonce: string): void {
  try { if (readPending()?.nonce === nonce) localStorage.removeItem(OPEN_TARGET_KEY) } catch { /* 存储不可用:等它过期 */ }
}

function claimPending(pluginId?: string): void {
  const p = readPending()
  if (!p || !mine(p) || (pluginId && p.pluginId !== pluginId)) return
  if (deliver(p)) clearPending(p.nonce)
}

function wire(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return
  channel = new BroadcastChannel(CHANNEL)
  channel.onmessage = (e: MessageEvent) => {
    const p = e.data as unknown
    if (isPending(p) && mine(p) && deliver(p)) clearPending(p.nonce)
  }
}

/** 插件登记(ctx.app.onOpenTarget);登记时补领一份发给它、还没过期的。返回退订。 */
export function onOpenTarget(pluginId: string, cb: Handler): () => void {
  wire()
  let set = handlers.get(pluginId)
  if (!set) { set = new Set(); handlers.set(pluginId, set) }
  set.add(cb)
  claimPending(pluginId)
  return () => { set!.delete(cb) }
}

const normTarget = (t: unknown): string | null => (typeof t === 'string' && t.length > 0 && t.length <= OPEN_TARGET_MAX ? t : null)

/** 打开之前调:会开到别的窗口的,先把目标留好、广播出去(那扇窗可能还没起来)。返回打开之后要做的(就地打开的本窗口直接交)。 */
export function prepareOpenTarget(pluginId: string, space: string, target: unknown, elsewhere: boolean): (() => void) | null {
  const t = normTarget(target)
  if (t == null) return null
  const p: Pending = { pluginId, space, target: t, at: Date.now(), nonce: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }
  if (!elsewhere) return () => { deliver(p) }
  try { localStorage.setItem(OPEN_TARGET_KEY, JSON.stringify(p)) } catch { /* 存不下:只靠广播 */ }
  wire()
  try { channel?.postMessage(p) } catch { /* 没有广播:那扇窗起来后从存储里领 */ }
  return null
}

/** 仅供单测复位。 */
export function __resetOpenTargets(): void {
  handlers.clear()
  seen.clear()
  try { channel?.close() } catch { /* */ }
  channel = null
}
