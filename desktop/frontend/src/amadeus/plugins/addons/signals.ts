/**
 * `ctx.base.on`:听原插件告诉宿主的事(方案 4.2 第一圈,第 1 期第 3 步)。
 *
 * 原插件每次调宿主接口,宿主都在场,所以不用作者另外发通知。只报**经过宿主**的调用,而且**做成了才报**;
 * 拓展要点名听哪一路(闪卡一轮复习按批记一次活动、每张卡记一次成就:不点名一轮会记几十笔),没有「全都听」。
 *
 * 两处调用点(都在 host.ts 经开关转到这里):
 *  · ctx 建好后(`tapBaseContext`):**每个**插件的 ctx 都过一遍 —— 原插件先起,拓展后到,所以要在原插件起来那一刻
 *    就把它的 `saveData` / `activity.log` / `achievements.track` 换成「做成了顺手报一声」的版本(就地换成员)。
 *  · `ctx.app.writeFile`(`tapAppWrite`):写文件那一路。这一层在 ctx 建好之前造,那一次装载的活性在 `tapBaseContext` 里补上。
 *
 * ⚠️ 原插件的写入语义一点不能变(检查:听的人抛错 / 很慢,原插件那次写入的结果不变、不变慢):
 *  · 这一刻没有拓展在听这一路(挂接表里没有状态 ok 的这一路):原样调、原样返回,和不包一样(同一个返回值)。
 *  · 有人听:同步抛错原样往外抛(不包 async);返回 promise 的,返回它 `.then(成功时排一次通知, 原样交回值)` 派生出来的那个
 *    —— **只挂成功那一支**:失败照原因原样往外传,调用方接没接住、全局 unhandledrejection 报不报,都和不包时一样
 *    (挂了失败那一支,原插件没 await 的写入失败就从遥测 / 出错归因里消失了)。代价:返回的不是同一个 promise 对象、晚一个微任务落定。
 *  · 通知排进宏任务(setTimeout)再发:原插件 await 之后的那段先跑完;听的人同步卡住也只卡在那之后。收信人按发信那一刻的挂接表查
 *    (中间被撤 / 熔断的就不发),每个回调都经 attribution.ts 调,抛错 / 拒绝记到拓展头上,不外抛。
 *  · 「做成了」按各路自己的口径判:写文件 = 那一次装载还活着且写入落定(停用后 ctx.app 变哑、写入当场「成功」却没写);
 *    存数据 = 落定(saveData 不看活性,旧实例的续体也真写盘);活动 = 活着 + 有桥 + 事件名合法 + detail 过得了 IPC(主进程丢掉的不报);
 *    成就 = 它自己那份计数确实涨了(停用、n ≤ 0、封顶、委托管理员都不涨)。
 *
 * 测试:signals.test.ts。
 */
import type { EffectScope } from '../effectScope'
import type { PluginContext } from '../types'
import { callAddonStep } from './attribution'
import { addonHooks } from './hookTable'
import { globToRegExp, normalizeVaultPath } from './glob'
import type { AddonFacadeEnv, AddonHookRecord, AddonPresence } from './types'

/** 听哪一路。 */
export type AddonSignalRoute =
  /** `ctx.activity.log(event, …)`;名字 = event(`activity:review`)。 */
  | 'activity'
  /** `ctx.achievements.track(id)`;名字 = 成就 id。 */
  | 'achievement'
  /** `ctx.saveData(…)` 落盘成功。 */
  | 'data'
  /** `ctx.app.writeFile(path, …)` 落盘成功;名字 = 库内路径(可以写 glob,如 `'file:**\/*.deck.md'`)。 */
  | 'file'

const ROUTES: readonly AddonSignalRoute[] = ['activity', 'achievement', 'data', 'file']

export interface AddonSignalEvent {
  route: AddonSignalRoute
  /** 活动名 / 成就 id / 文件路径;'data' 没有。 */
  name?: string
  /** 活动的 detail(宿主消毒后的那份:同活动日志的规则,键名合法、值转成字符串截 80 字、`text` 截 40 字)。 */
  detail?: Record<string, string>
  /** 'achievement':这一次计数实际涨了多少(12-05 第 3 步加)。 */
  count?: number
  at: number
}

export interface AddonSignalsMembers {
  /** 听一路信号。`signal` = `'<路>'` 或 `'<路>:<名字>'`,如 `'activity:review'`、`'achievement'`、`'data'`、`'file'`。返回撤销函数。 */
  on(signal: string, listener: (event: AddonSignalEvent) => void, opts?: { optional?: boolean }): () => void
}

interface ParsedSignal { route: AddonSignalRoute; name?: string }

/** `'<路>'` / `'<路>:<名字>'` → 规整后的写法;不认得的路、空名字、通配(`'*'` / `''`)一律 TypeError。 */
export function parseSignal(signal: unknown): ParsedSignal {
  if (typeof signal !== 'string') throw new TypeError('ctx.base.on needs a signal name such as "activity:review"')
  const i = signal.indexOf(':')
  const route = (i < 0 ? signal : signal.slice(0, i)).trim() as AddonSignalRoute
  if (!ROUTES.includes(route)) {
    throw new TypeError(`ctx.base.on: name the route to listen to (${ROUTES.map((r) => `'${r}'`).join(', ')}, optionally ':<name>'); got "${signal}"`)
  }
  if (i < 0) return { route }
  const raw = signal.slice(i + 1)
  const name = route === 'file' ? normalizeVaultPath(raw) : raw.trim()
  if (!name) throw new TypeError(`ctx.base.on: "${signal}" has an empty name`)
  if (route === 'data') throw new TypeError(`ctx.base.on: 'data' takes no name (the plugin has one saved blob); got "${signal}"`)
  return { route, name }
}

const canonical = (p: ParsedSignal): string => (p.name === undefined ? p.route : `${p.route}:${p.name}`)

/** 一条挂接要不要收这件事。挂接表里的 target.name 都是 parseSignal 规整过的写法。 */
function wants(hook: AddonHookRecord, route: AddonSignalRoute, name: string | undefined): boolean {
  let p: ParsedSignal
  try { p = parseSignal(hook.target.name) } catch { return false }
  if (p.route !== route) return false
  if (p.name === undefined) return true
  if (name === undefined) return false
  return route === 'file' ? globToRegExp(p.name).test(name) : p.name === name
}

const listeners = new WeakMap<AddonHookRecord, (event: AddonSignalEvent) => void>()
const scopes = new WeakMap<AddonHookRecord, EffectScope>()

/** 此刻有没有拓展在听这个原插件的这一路(只算状态 ok 的)。没有 → 调用点走原样那条路。 */
function listening(baseId: string, route: AddonSignalRoute): boolean {
  return addonHooks.byBase(baseId, 'signal').some((h) => h.status === 'ok' && h.target.name.split(':')[0] === route)
}

interface Pending { baseId: string; event: AddonSignalEvent }
const queue: Pending[] = []
let timer: ReturnType<typeof setTimeout> | null = null

function emit(baseId: string, event: AddonSignalEvent): void {
  queue.push({ baseId, event })
  if (!timer) timer = setTimeout(flush, 0)
}

/** 发信:按此刻的挂接表找收信人(撤了 / 熔断了 / 状态不是 ok 的不发),每人一份副本,经 attribution 调。 */
function flush(): void {
  timer = null
  for (const { baseId, event } of queue.splice(0)) {
    for (const hook of addonHooks.byBase(baseId, 'signal')) {
      if (hook.status !== 'ok' || !wants(hook, event.route, event.name)) continue
      const listener = listeners.get(hook)
      const scope = scopes.get(hook)
      if (!listener || !scope) continue
      const copy: AddonSignalEvent = { ...event, ...(event.detail ? { detail: { ...event.detail } } : {}) }
      callAddonStep({ addonId: hook.addonId, hookId: hook.id, alive: () => scope.alive() && addonHooks.get(hook.id) === hook }, () => listener(copy))
    }
  }
}

export function createSignalsMembers(env: AddonFacadeEnv): AddonSignalsMembers {
  return {
    on(signal, listener, opts) {
      const parsed = parseSignal(signal)
      if (typeof listener !== 'function') throw new TypeError('ctx.base.on needs a listener function')
      const { hook, revoke } = addonHooks.register({
        addonId: env.addonId,
        baseId: env.base.id,
        kind: 'signal',
        target: { name: canonical(parsed) },
        ...(opts?.optional ? { optional: true } : {}),
      }, env.scope)
      listeners.set(hook, listener)
      scopes.set(hook, env.scope)
      return revoke
    },
  }
}

// ── 原插件那一侧 ─────────────────────────────────────────────────────────────────

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  !!v && (typeof v === 'object' || typeof v === 'function') && typeof (v as { then?: unknown }).then === 'function'

/**
 * 包一个返回 promise 的写入:没人听原样调原样回;有人听且「做成了」(调用那一刻 gate 通过、promise 兑现)排一次通知。
 * 见文件头「写入语义」:只挂成功那一支、同步抛错原样外抛、不包 async。
 */
function tapAsync<A extends unknown[], R>(
  baseId: string,
  route: AddonSignalRoute,
  fn: (...args: A) => R,
  gate: () => boolean,
  describe: (args: A) => Partial<AddonSignalEvent>,
): (...args: A) => R {
  return function tapped(this: unknown, ...args: A): R {
    if (!listening(baseId, route)) return fn.apply(this, args)
    let info: Partial<AddonSignalEvent> | null = null
    try { if (gate()) info = describe(args) } catch { info = null } // 判断本身出错:不报,写入照常
    const out = fn.apply(this, args)
    if (!info || !isThenable(out)) return out
    const facts = info
    return out.then((v) => { emit(baseId, { ...facts, route, at: Date.now() }); return v }) as unknown as R
  }
}

/** `ctx.app.writeFile` 包装 → 它那一次装载的活性(tapBaseContext 里补上;补不上就当没写成,不报)。 */
const writeLiveness = new WeakMap<object, { alive?: () => boolean }>()

/** `ctx.app.writeFile` 那一处:落盘成功后报 'file'(名字 = 规整后的库内路径)。开关开着时恒包一层(拓展后到,造 ctx 时还不知道有没有人听)。 */
export function tapAppWrite<F extends (path: string, text: string) => Promise<void>>(pluginId: string, write: F): F {
  const slot: { alive?: () => boolean } = {}
  const tapped = tapAsync(pluginId, 'file', write as (path: string, text: string) => Promise<void>,
    () => slot.alive?.() === true,
    ([p]) => ({ name: normalizeVaultPath(String(p ?? '')) }))
  writeLiveness.set(tapped, slot)
  return tapped as F
}

/** 活动日志主进程那边的事件名规则(electron/activityLog.ts 的 EVENT_RE,和引擎同款):不合法的整条丢掉,丢掉的不报。 */
const ACTIVITY_EVENT_RE = /^[a-z][a-z0-9:._-]*$/
const ACTIVITY_KEY_RE = /^[a-z][a-z0-9_]*$/i
const ACTIVITY_VALUE_CAP = 80
const cleanActivityValue = (v: unknown): string =>
  String(v ?? '').replace(/\s+/g, ' ').replace(/"/g, "'").trim().slice(0, ACTIVITY_VALUE_CAP)

/** 活动 detail 按日志的消毒规则落成一份扁平的字符串表(formatActivityLine 的结构化版本);空 → undefined。 */
export function sanitizeActivityDetail(detail: unknown): Record<string, string> | undefined {
  if (!detail || typeof detail !== 'object') return undefined
  const d = detail as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const [k, raw] of Object.entries(d)) {
    if (k === 'text' || raw === undefined || raw === null || raw === '') continue
    if (!ACTIVITY_KEY_RE.test(k)) continue
    const v = cleanActivityValue(raw)
    if (v) out[k] = v
  }
  if (d.text !== undefined && d.text !== null && String(d.text).trim()) out.text = cleanActivityValue(d.text).slice(0, 40)
  return Object.keys(out).length ? out : undefined
}

/** 这一条活动宿主收不收得下(收不下的主进程丢掉 = 没做成):有桥、事件名合法、detail 过得了 IPC 的结构化克隆。
 *  返回消毒后的 detail(收得下)或 false。 */
function acceptActivity(pluginId: string, event: unknown, detail: unknown): { detail?: Record<string, string> } | false {
  const bridge = typeof window !== 'undefined' ? (window as { tangu?: { act?: unknown } }).tangu?.act : undefined
  if (typeof bridge !== 'function') return false
  if (!ACTIVITY_EVENT_RE.test(`plugin:${pluginId}:${String(event)}`.trim())) return false
  if (detail === undefined || detail === null) return {}
  const cloned = structuredClone(detail) // 过不了 IPC 的(函数等)ipcRenderer.send 会抛、act 吞掉 → 没记上
  const clean = cloned && typeof cloned === 'object' ? sanitizeActivityDetail(cloned) : undefined
  return clean ? { detail: clean } : {}
}

/**
 * ctx 建好后那一处(每个插件都过):把原插件经宿主「做成了」的事接出来。就地换 `saveData` / `activity.log` /
 * `achievements.track` 三个成员,补上 `ctx.app.writeFile` 那一层的活性。成员不在(宿主没给)就不换。
 */
export function tapBaseContext(pluginId: string, ctx: PluginContext, scope: EffectScope): void {
  const alive = (): boolean => scope.alive()
  const app = ctx.app as { writeFile?: unknown } | undefined
  const slot = app && typeof app.writeFile === 'function' ? writeLiveness.get(app.writeFile) : undefined
  if (slot) slot.alive = alive

  const c = ctx as unknown as Record<string, unknown>
  if (typeof c.saveData === 'function') {
    c.saveData = tapAsync(pluginId, 'data', c.saveData as (value: unknown) => Promise<void>, () => true, () => ({}))
  }

  const activity = ctx.activity as { log?: unknown } | undefined
  if (activity && typeof activity.log === 'function') {
    const log = activity.log as (event: string, detail?: Record<string, unknown>) => void
    activity.log = function tappedLog(this: unknown, ...args: [string, Record<string, unknown>?]): void {
      if (!listening(pluginId, 'activity')) return log.apply(this, args)
      const [event, detail] = args
      let accepted: { detail?: Record<string, string> } | false = false
      try { accepted = alive() && acceptActivity(pluginId, event, detail) } catch { accepted = false }
      const out = log.apply(this, args)
      if (accepted) emit(pluginId, { route: 'activity', name: String(event), ...accepted, at: Date.now() })
      return out
    }
  }

  const ach = ctx.achievements as { track?: unknown; count?: unknown } | undefined
  if (ach && typeof ach.track === 'function' && typeof ach.count === 'function') {
    const track = ach.track as (event: string, n?: number) => void
    const count = ach.count as (event: string, opts?: { own?: boolean }) => number
    const own = (event: string): number => {
      try { const n = count(event, { own: true }); return typeof n === 'number' && Number.isFinite(n) ? n : NaN } catch { return NaN }
    }
    ach.track = function tappedTrack(this: unknown, ...args: [string, number?]): void {
      if (!listening(pluginId, 'achievement')) return track.apply(this, args)
      const event = args[0]
      const before = own(event)
      const out = track.apply(this, args)
      const after = own(event)
      if (after > before) emit(pluginId, { route: 'achievement', name: String(event), count: after - before, at: Date.now() })
      return out
    }
  }
}

/** 「信号还在不在」:活动名要在原插件 manifest `events` 里声明过才查得了;别的路换版前查不了。 */
export function checkSignalTarget(hook: AddonHookRecord, declaredEvents?: readonly { name: string }[]): AddonPresence {
  const [route, name] = hook.target.name.split(/:(.*)/s)
  if (route !== 'activity' || !name || !declaredEvents) return 'unknown'
  return declaredEvents.some((e) => e.name === name) ? 'present' : 'absent'
}

/** 只给测试用:清掉还没发的信。 */
export function resetAddonSignalsForTest(): void {
  queue.length = 0
  if (timer) clearTimeout(timer)
  timer = null
}
