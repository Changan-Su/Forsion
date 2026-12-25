/**
 * `ctx.base.on`:听原插件告诉宿主的事(方案 4.2 第一圈,第 1 期第 3 步)。
 *
 * 原插件每次调宿主接口,宿主都在场,所以不用作者另外发通知。只报**经过宿主**的调用,而且**做成了才报**;
 * 拓展要点名听哪一路(闪卡一轮复习按批记一次活动、每张卡记一次成就:不点名一轮会记几十笔),没有「全都听」。
 *
 * 两处调用点(都在 host.ts 经开关转到这里):
 *  · ctx 建好后(`tapBaseContext`):**每个**插件的 ctx 都过一遍 —— 原插件先起,拓展后到,所以要在原插件起来那一刻
 *    就把它的 `saveData` / `activity.log` / `achievements.track` 换成「做成了顺手报一声」的版本(就地换成员)。
 *  · `ctx.app.writeFile` 和 `ctx.app.writeFileScoped`(`tapAppWrite`):写文件那一路。这一层在 ctx 建好之前造,那一次装载的活性在 `tapBaseContext` 里补上。
 *
 * ⚠️ 原插件的写入语义一点不能变(检查:听的人抛错 / 很慢,原插件那次写入的结果不变、不变慢):
 *  · 这一刻没有拓展在听这一路(挂接表里没有状态 ok 的这一路):原样调、原样返回,和不包一样(同一个返回值)。
 *    活动那一路另有一种例外:control.ts 的探针说这个活动名「待证实」(体检要这一版真记过它的证据,见 AddonActivityProbe)。
 *  · 有人听:同步抛错原样往外抛(不包 async);返回 promise 的,返回它 `.then(成功时排一次通知, 原样交回值)` 派生出来的那个
 *    —— **只挂成功那一支**:失败照原因原样往外传,调用方接没接住、全局 unhandledrejection 报不报,都和不包时一样
 *    (挂了失败那一支,原插件没 await 的写入失败就从遥测 / 出错归因里消失了)。代价:返回的不是同一个 promise 对象、晚一个微任务落定。
 *  · 通知排进宏任务(setTimeout)再发:原插件 await 之后的那段先跑完;听的人同步卡住也只卡在那之后。收信人按发信那一刻的挂接表查
 *    (中间被撤 / 熔断的就不发),每个回调都经 attribution.ts 调,抛错 / 拒绝记到拓展头上,不外抛。
 *  · 「做成了」按各路自己的口径判:写文件 = 那一次装载还活着且写入落定、没有回 false(writeFileScoped 被拒写时回 false;停用后 ctx.app 变哑、写入当场「成功」却没写);
 *    存数据 = 有写盘的桥且落定(saveData 不看活性,旧实例的续体也真写盘);活动 = 活着 + 有桥 + 事件名合法 + detail 过得了 IPC
 *    (主进程丢掉的不报);成就 = 它自己那份计数确实涨了(停用、n ≤ 0、封顶、委托管理员都不涨;同步重入时各报各涨的那一截)。
 *  · 不替原插件多调任何东西(12-05 Codex 复核):判活动时只看纯数据(属性全是数据属性、没有 getter / 函数 / 类实例),看不清的宁可不报;
 *    返回值的 `.then` 只取一次;事件名 / 路径不是原始值的不报(不替它多调 toString);换上去的成员 length / name 照旧、不能 new。
 *  · 已知不覆盖(写进回报):主进程里活动日志被关掉、追加失败,IPC 发送本身出错(act 吞掉),这边都看不到,照报;旧一代原插件在重载前发起、重载后才落定的写,
 *    报给新起来的那份拓展(写是真落了盘);听的人同步卡住,卡的是之后的渲染进程。
 *
 * 测试:signals.test.ts。
 */
import { amadeus } from '../../api'
import type { EffectScope } from '../effectScope'
import type { PluginContext } from '../types'
import { callAddonStep } from './attribution'
import { addonCauseNow, addonDeliveryAllowed, addonDeliveryEnded, isRunningAdapter } from './cause'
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
  /** `ctx.app.writeFile(path, …)` 或 `writeFileScoped(path, …)` 落盘成功;名字 = 库内路径(可以写 glob,如 `'file:**\/*.deck.md'`)。 */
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
  /** 这件事是谁引起的(第 2 期第 5 步,防绕圈,cause.ts):原插件做这件事时正在替哪些拓展的回调办事 —— 拓展的运行身份,
   *  最早的在前。用户 / 原插件自己做的没有这一项。叠在两个插件上的拓展收不到自己引起的事。 */
  cause?: string[]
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
  if (!raw.trim()) throw new TypeError(`ctx.base.on: "${signal}" has an empty name`)
  const name = route === 'file' ? normalizeVaultPath(raw) : raw.trim()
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
// 挂接撤了就放掉回调(拓展手里还留着撤销函数时,不靠它把回调一直拽在内存里)
addonHooks.subscribe((c) => {
  if (c.type === 'remove' && c.hook.kind === 'signal') { listeners.delete(c.hook); scopes.delete(c.hook) }
})

/** 此刻有没有拓展在听这个原插件的这一路(只算状态 ok 的)。没有 → 调用点走原样那条路。 */
function listening(baseId: string, route: AddonSignalRoute): boolean {
  return addonHooks.byBase(baseId, 'signal').some((h) => h.status === 'ok' && h.target.name.split(':')[0] === route)
}

/** 原插件此刻做成的事是谁引起的(cause.ts);取不到当没有,不往原插件那边抛。 */
function causeOf(baseId: string): string[] | undefined {
  try { return addonCauseNow(baseId) } catch { return undefined }
}

/** 体检要的证据(control.ts 注入):哪些 (原插件, 活动名) 还「待证实」—— 以前见它声明过、这一版没声明、这一版也还没见它记过。 */
export interface AddonActivityProbe {
  /** 这个名字待证实吗。只拿到名字(不碰 detail);答否 + 没有 ok 的听众 → 原样那条路。 */
  pending(baseId: string, name: string): boolean
  /** 原插件记这个待证实的名字成功了(原函数没同步抛错、那一次装载还活着):记证据、排体检。 */
  logged(baseId: string, name: string): void
}
let activityProbe: AddonActivityProbe | null = null

/** 开关开着、体检起来时由 control.ts 挂上;撤掉传 null。 */
export function setActivityProbe(probe: AddonActivityProbe | null): void {
  activityProbe = probe
}

interface Pending { baseId: string; event: AddonSignalEvent }
const queue: Pending[] = []
let timer: ReturnType<typeof setTimeout> | null = null

function emit(baseId: string, event: AddonSignalEvent): void {
  queue.push({ baseId, event })
  if (!timer) timer = setTimeout(flush, 0)
}

/** 发信:按此刻的挂接表找收信人(撤了 / 熔断了 / 状态不是 ok 的不发),每人一份副本,经 attribution 调。
 *  适配拓展(叠在两个插件上)另过一道防绕圈(cause.ts addonDeliveryAllowed):自己引起的、链太长的、被两边轮流紧挨着叫醒太多次的不发。 */
function flush(): void {
  timer = null
  for (const { baseId, event } of queue.splice(0)) {
    for (const hook of addonHooks.byBase(baseId, 'signal')) {
      if (hook.status !== 'ok' || !wants(hook, event.route, event.name)) continue
      const listener = listeners.get(hook)
      const scope = scopes.get(hook)
      if (!listener || !scope) continue
      if (!addonDeliveryAllowed(hook.addonId, baseId, event.cause)) continue
      const copy: AddonSignalEvent = { ...event, ...(event.detail ? { detail: { ...event.detail } } : {}), ...(event.cause ? { cause: [...event.cause] } : {}) }
      try {
        const r = callAddonStep({ addonId: hook.addonId, hookId: hook.id, alive: () => scope.alive() && addonHooks.get(hook.id) === hook, signal: true, ...(event.cause ? { cause: event.cause } : {}) }, () => listener(copy))
        if (isRunningAdapter(hook.addonId)) {
          const end = (): void => addonDeliveryEnded(hook.addonId)
          const v = r.ok ? r.value as unknown : undefined
          if (v instanceof Promise) v.then(end, end) // 同 cause.ts:只等原生 promise,自定义 thenable 按同步返回算
          else end()
        }
      } catch (e) {
        console.error('[amadeus] add-on signal delivery failed', e) // 记账本身出错也不拦后面的收信人
      }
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

/** 在返回值上只挂成功那一支(`.then` 只取一次);挂不上就原样交回。成功那一支里排通知,排不上也照样交回原值。 */
function observeFulfilled<R>(out: R, onFulfilled: (value: unknown) => void): R {
  if (!out || (typeof out !== 'object' && typeof out !== 'function')) return out
  let then: unknown
  try { then = (out as { then?: unknown }).then } catch { return out }
  if (typeof then !== 'function') return out
  try {
    return (then as (f: (v: unknown) => unknown) => unknown).call(out, (v: unknown) => {
      try { onFulfilled(v) } catch { /* 通知排不上不改原插件的结果 */ }
      return v
    }) as R
  } catch {
    return out
  }
}

/** 换上去的成员保持原来的样子:同样的 length / name,不能 new(方法简写);调用时的 this 原样转。 */
function shaped<F extends (...args: never[]) => unknown>(original: Function, impl: F): F {
  try {
    Object.defineProperty(impl, 'length', { value: original.length })
    Object.defineProperty(impl, 'name', { value: original.name })
  } catch { /* 改不了就算了 */ }
  return impl
}

/** 事件名、路径只认原始值(对象的 toString 不替原插件多调一次)。 */
const primitive = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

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
  done: (value: unknown) => boolean = () => true,
): (...args: A) => R {
  return shaped(fn, {
    tapped(this: unknown, ...args: A): R {
      if (!listening(baseId, route)) return fn.apply(this, args)
      let info: Partial<AddonSignalEvent> | null = null
      try { if (gate()) info = describe(args) } catch { info = null } // 判断本身出错:不报,写入照常
      const cause = causeOf(baseId) // 防绕圈:在原插件发起这次调用的那一刻取(cause.ts)
      const out = fn.apply(this, args)
      if (!info) return out
      const facts = info
      return observeFulfilled(out, (v) => { if (done(v)) emit(baseId, { ...facts, route, at: Date.now(), ...(cause ? { cause } : {}) }) })
    },
  }.tapped)
}

/** `ctx.app.writeFile` / `writeFileScoped` 包装 → 它那一次装载的活性(tapBaseContext 里补上;补不上就当没写成,不报)。 */
const writeLiveness = new WeakMap<object, { alive?: () => boolean }>()

/** `ctx.app.writeFile` / `writeFileScoped` 那一处:落盘成功后报 'file'(名字 = 规整后的库内路径);回 false = 没写,不报。开关开着时恒包一层(拓展后到,造 ctx 时还不知道有没有人听)。 */
export function tapAppWrite<F extends (path: string, text: string, ...rest: never[]) => Promise<unknown>>(pluginId: string, write: F): F {
  const slot: { alive?: () => boolean } = {}
  const tapped = tapAsync(pluginId, 'file', write as unknown as (path: string, text: string) => Promise<unknown>,
    () => slot.alive?.() === true,
    ([p]) => {
      if (typeof p !== 'string') throw new TypeError('not a path') // 不报
      return { name: normalizeVaultPath(p) }
    }, (v) => v !== false)
  writeLiveness.set(tapped, slot)
  return tapped as unknown as F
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

/** 纯数据:原始值、Date、原型是 Object / Array(或空)且属性全是数据属性的对象 / 数组(递归)。看它不调用任何 getter;
 *  有 getter / 函数 / 类实例的当「说不准过不过得了 IPC」,不报(12-05 Codex 复核 P1:不替原插件多调一次 getter)。 */
function plainData(v: unknown, seen: Set<object>, depth: number): boolean {
  if (v === null || v === undefined) return true
  const t = typeof v
  if (t === 'string' || t === 'number' || t === 'boolean' || t === 'bigint') return true
  if (t !== 'object') return false
  const o = v as object
  if (seen.has(o)) return true
  if (depth > 32) return false
  seen.add(o)
  // Date 也不收:转字符串会调到它自己的转换钩子(12-05 Codex 终审)
  const proto = Object.getPrototypeOf(o)
  if (Array.isArray(o) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false
  for (const d of Object.values(Object.getOwnPropertyDescriptors(o))) {
    if (!('value' in d) || !plainData(d.value, seen, depth + 1)) return false
  }
  return true
}

/** 这一条活动宿主收不收得下(收不下的主进程丢掉 = 没做成):有桥、事件名合法(和主进程一样整条 trim 后比)、detail 是纯数据。
 *  返回规整后的名字和消毒后的 detail(收得下)或 false。 */
function acceptActivity(pluginId: string, event: unknown, detail: unknown): { name: string; detail?: Record<string, string> } | false {
  const bridge = typeof window !== 'undefined' ? (window as { tangu?: { act?: unknown } }).tangu?.act : undefined
  if (typeof bridge !== 'function' || !primitive(event)) return false
  const prefix = `plugin:${pluginId}:`
  const full = `${prefix}${event}`.trim()
  if (!full.startsWith(prefix) || !ACTIVITY_EVENT_RE.test(full)) return false
  const name = full.slice(prefix.length)
  if (detail === undefined || detail === null) return { name }
  if (!plainData(detail, new Set(), 0)) return false
  const clean = typeof detail === 'object' ? sanitizeActivityDetail(detail) : undefined
  return clean ? { name, detail: clean } : { name }
}

/**
 * ctx 建好后那一处(每个插件都过):把原插件经宿主「做成了」的事接出来。就地换 `saveData` / `activity.log` /
 * `achievements.track` 三个成员,补上 `ctx.app.writeFile` / `writeFileScoped` 那一层的活性。成员不在(宿主没给)就不换。
 */
export function tapBaseContext(pluginId: string, ctx: PluginContext, scope: EffectScope): void {
  const alive = (): boolean => scope.alive()
  const app = ctx.app as { writeFile?: unknown; writeFileScoped?: unknown } | undefined
  for (const write of [app?.writeFile, app?.writeFileScoped]) {
    const slot = typeof write === 'function' ? writeLiveness.get(write) : undefined
    if (slot) slot.alive = alive
  }

  const c = ctx as unknown as Record<string, unknown>
  const save = c.saveData
  if (typeof save === 'function') {
    // 没有写盘的桥时 saveData 当场「成功」却什么都没写:不报
    c.saveData = tapAsync(pluginId, 'data', save as (value: unknown) => Promise<void>, () => typeof amadeus?.writePluginData === 'function', () => ({}))
  }

  const activity = ctx.activity as { log?: unknown } | undefined
  if (activity && typeof activity.log === 'function') {
    const log = activity.log as (event: string, detail?: Record<string, unknown>) => void
    activity.log = shaped(log, {
      tappedLog(this: unknown, ...args: [string, Record<string, unknown>?]): void {
        const [event, detail] = args
        // 体检的证据:只看事件名(字符串;尾部空白同主进程那样不算),问 control 这个名字待不待证实,不碰 detail
        const name = typeof event === 'string' ? event.trimEnd() : ''
        let pending = false
        if (name && activityProbe) { try { pending = activityProbe.pending(pluginId, name) === true } catch { pending = false } }
        if (!pending && !listening(pluginId, 'activity')) return log.apply(this, args)
        let live = false
        try { live = alive() } catch { live = false } // 和原来一样:活性判不出来当不算,不往原插件那边抛
        let accepted: { name: string; detail?: Record<string, string> } | false = false
        try { accepted = live && acceptActivity(pluginId, event, detail) } catch { accepted = false }
        const cause = accepted ? causeOf(pluginId) : undefined
        const out = log.apply(this, args)
        if (accepted) emit(pluginId, { route: 'activity', ...accepted, at: Date.now(), ...(cause ? { cause } : {}) })
        // 证据按名字认(detail 过不过得了 IPC 不管):同步记下、排体检(微任务),被判没对上的挂接在 flush(宏任务)前复原,
        // 这一次的事件(收得下的话)也送得到
        if (pending && live) {
          try { activityProbe?.logged(pluginId, name) } catch (e) { console.error('[amadeus] add-on activity probe failed', e) }
        }
        return out
      },
    }.tappedLog)
  }

  const ach = ctx.achievements as { track?: unknown; count?: unknown } | undefined
  if (ach && typeof ach.track === 'function' && typeof ach.count === 'function') {
    const track = ach.track as (event: string, n?: number) => void
    const count = ach.count as (event: string, opts?: { own?: boolean }) => number
    const own = (event: string): number => {
      try { const n = count(event, { own: true }); return typeof n === 'number' && Number.isFinite(n) ? n : NaN } catch { return NaN }
    }
    // 同步重入(原插件订阅成就变化、在回调里又 track 同一个):里层报它涨的那一截,外层扣掉里层的,合起来等于真涨的
    const frames: Array<{ event: string; inner: number }> = []
    ach.track = shaped(track, {
      tappedTrack(this: unknown, ...args: [string, number?]): void {
        const event = args[0]
        if (!listening(pluginId, 'achievement') || !primitive(event)) return track.apply(this, args)
        const frame = { event: String(event), inner: 0 }
        const cause = causeOf(pluginId)
        const before = own(event)
        frames.push(frame)
        let out: void
        try { out = track.apply(this, args) } finally { frames.pop() }
        const span = own(event) - before
        for (let i = frames.length - 1; i >= 0; i--) if (frames[i].event === frame.event) { frames[i].inner += span; break }
        const mine = span - frame.inner
        if (mine > 0) emit(pluginId, { route: 'achievement', name: frame.event, count: mine, at: Date.now(), ...(cause ? { cause } : {}) })
        return out
      },
    }.tappedTrack)
  }
}

/**
 * 「信号还在不在」:只判点了名的活动(`activity:<名字>`);成就、存数据、写文件和不点名的活动换版前查不了('unknown')。
 * `ctx.activity.log` 不查声明,没声明的名字照样记、照样送达,所以「没声明」本身不算没了:
 *  ① 这一版 manifest `events` 声明了 → 'present';
 *  ② 没声明,但本机见过这一版真的记成功过(`loggedThisVersion`)→ 'present'(实际在用胜过清单);
 *  ③ 没声明、这一版也没记过,但以前见它声明过(`declaredBefore`)→ 'absent'(换版删掉了一个声明过的事件);
 *  ④ 其余(从没见它声明过;本机记录没有 / 读不出来,即不给)→ 'unknown'。
 */
export function checkSignalTarget(
  hook: AddonHookRecord,
  declaredEvents?: readonly { name: string }[],
  declaredBefore?: readonly string[],
  loggedThisVersion?: readonly string[],
): AddonPresence {
  const [route, name] = hook.target.name.split(/:(.*)/s)
  if (route !== 'activity' || !name) return 'unknown'
  if (declaredEvents?.some((e) => e.name === name)) return 'present'
  if (loggedThisVersion?.includes(name)) return 'present'
  return declaredBefore?.includes(name) ? 'absent' : 'unknown'
}

/** 只给测试用:排着还没发的信有几封。 */
export function queuedSignalsForTest(): number {
  return queue.length
}

/** 只给测试用:清掉还没发的信。 */
export function resetAddonSignalsForTest(): void {
  queue.length = 0
  if (timer) clearTimeout(timer)
  timer = null
}
