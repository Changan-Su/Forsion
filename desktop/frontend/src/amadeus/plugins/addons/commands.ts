/**
 * `ctx.base.commands`:接在原插件的命令上(方案 4.3「接在命令上的动作,语义写死」)。第 2 步(2026-12-05)。
 *
 * 合成发生在派发的那一刻:命令登记进 store 之前包一层(`wrapCommandEntry`,宿主 registerCommand 处唯一调用点),
 * 六个入口(命令面板 / 快捷键 / Ribbon / 手机「⋯」/ 首方 runCommand、设置详情页、Agent 调用、编码工作室发布、
 * 沙箱 / 台架)读的都是登记时存下的那个函数,所以不逐个改入口。拓展开、关、出错只是挂接表多一条少一条,
 * 下一次派发按新的合成;原插件的 setup 不重跑。
 *
 * 派发一次(`composeCommandRun`):
 *  · 这条命令上没有生效的挂接 → 原样调原函数(同步返回、同步抛错都和没装拓展一样)。
 *  · 前面问一句(各拓展依次):只有明确返回 `false` 才取消这一次(后面接的那些也不跑)。出错、超过 5 秒没回
 *    (拓展开着宿主确认框时停表,框关了再给 5 秒)、拓展中途被停 → 跳过这一步，继续派发。出错和超时记到这个拓展头上
 *    (同一步只记一次:超时之后它再抛错不再记)。取消时:人点的回 `undefined`;Agent 调的抛 `AddonCommandCancelledError`
 *    (回执写明被谁取消,不能让 Agent 以为做成了)。
 *  · 选中的拓展接管后，只有 original() 或 yieldBack() 能启动原动作，两者共用一次机会。
 *    原动作最多跑一次，出错不重放，错原样交给调用方，后面那一步不跑。
 *  · 原插件在等「前面问一句」期间停了 / 重载了(这条命令跟着没了):不再调它(人点的回 undefined,Agent 的报「命令没了」)。
 *  · 后面接一步(各拓展依次):只在原动作成功之后跑,拿到原动作的回执;**调用方不等它**(回执在原动作做完那一刻就交回),
 *    它出错只记账。一步超过 5 秒不再等它(不看确认框)、接着跑下一个拓展的那一步(慢不算错;它之后真出错照样记)。
 *  · 拓展拿到的参数和回执是冻结的副本(普通对象和数组逐层复制,认得出环;getter 不调)。
 *    复制失败算宿主的事:这一次跳过拓展那几步,不记到拓展头上。
 *  · Agent 发起的派发,原动作在「Agent」标记下调:它里面再经 runCommand 跑的命令也按 Agent 算(哪怕前面问了一句、隔了一拍)。
 *  · Agent 调用(`invoke.run`,或没给 `invoke.run` 时经 `addonAgentFallback` 回落到 `run`):只跑声明了 `{ agent: true }`
 *    的那几步 —— 原作者同意 Agent 调原命令,不等于同意拓展那一步也跟着跑。沙箱 / 台架按人点算。
 *
 * 改标题、换默认键、隐藏不走派发,走命令桥写命令表那条路(`commandRows` + `onCommandRowsChanged`,
 * pluginCommandBridge.ts 里的调用点)。两扇门落成同一种挂接('command-overlay'):拓展 main.js 里的
 * `ctx.base.commands.overlay(id, patch)`,和不写代码的 manifest `overlay.commands`(`registerManifestOverlay`,
 * 拓展起来那一刻登记,记在拓展那本账上)。用户自己给这条命令设的键永远优先,这里改的只是默认键。隐藏 = 不进命令表
 * (命令面板、快捷键、Ribbon、手机「⋯」、Agent 的命令目录都看不到);原插件自己的按钮直接调 run,不受影响。
 */
import type { AddonManifestOverlay } from '@amadeus-shared/ipc'
import type { EffectScope } from '../effectScope'
import type { CommandContribution, PluginContext, PluginText } from '../types'
import { isPluginText, pluginText } from '../pluginText'
import { pluginDefaultHotkey } from '../../../shortcutUsage'
import { recordAddonFault, runAddonStep, type AddonStepRef, type AddonStepResult } from './attribution'
import { beginCommandOutcome, selectedCommandHook } from './commandOwners'
import { addonReplaceEnabled } from './flag'
import { addonHooks } from './hookTable'
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookKind, type AddonHookRecord, type AddonHookStatus, type AddonPresence, type AddonReplaceMembers } from './types'

/** 前面问一句。返回 `false`(或 resolve 成 false)会取消这一次，包括接管和后续步骤。
 *  出错或超过 5 秒没回(没在等宿主确认框)记一次错，继续派发。参数是冻结的副本。 */
export type AddonBeforeStep = (args: Record<string, unknown> | undefined) => boolean | void | Promise<boolean | void>
/** 后面接一步:只在原动作成功做完之后跑,拿到原动作的回执(冻结的副本);调用方不等它,出错不影响原动作的结果和回执。 */
export type AddonAfterStep = (args: Record<string, unknown> | undefined, receipt: unknown) => void | Promise<void>

/** 两个入口共用一次机会。重复调用、接管结束或停用后再调用均同步抛错。 */
export interface AddonCommandControl {
  /** 用本次参数执行原动作，接管者可以处理结果再返回。 */
  original(): Promise<unknown>
  /** 交还本次命令，调用方收到原动作的结果。 */
  yieldBack(): Promise<unknown>
}
export type AddonReplaceStep = (args: Readonly<Record<string, unknown>> | undefined, control: AddonCommandControl) => unknown

export interface AddonCommandStepOptions {
  /** Agent 调用这条命令时也跑这一步(缺省只在人点的时候跑:原作者同意 Agent 调原命令,不等于同意拓展那一步)。 */
  agent?: boolean
  /** 可有可无:这条命令在新版里没了,只跳过这一条,不停整个拓展。 */
  optional?: boolean
}

/** 改命令的样子(不写代码的那一扇门也落成这个)。快捷键:用户自己设过的键永远优先,这里改的只是默认键;`null` = 去掉默认键。 */
export interface AddonCommandOverlay {
  title?: PluginText
  hotkey?: string | null
  hidden?: boolean
}

export interface AddonCommandsApi extends AddonReplaceMembers {
  /** 在原插件命令 `commandId`(原插件自己的短名)前面问一句。返回撤销函数。 */
  before(commandId: string, step: AddonBeforeStep, opts?: AddonCommandStepOptions): () => void
  /** 在原插件命令 `commandId` 后面接一步。返回撤销函数。 */
  after(commandId: string, step: AddonAfterStep, opts?: AddonCommandStepOptions): () => void
  /** 改标题 / 默认键 / 隐藏。返回撤销函数(撤了之后那条命令和装拓展之前逐项相同)。
   *  `{ optional: true }`(第 2 期第 2 步补上这一扇):原插件新版没了这条命令,只跳过这一条,不停整个拓展。 */
  overlay(commandId: string, patch: AddonCommandOverlay, opts?: { optional?: boolean }): () => void
}

export interface AddonCommandsMembers {
  commands: AddonCommandsApi
}

/** 前面问一句等多久、后面接一步等多久再接着往下走(拓展开着宿主确认框时不计)。 */
export const ADDON_STEP_TIMEOUT_MS = 5000
/** 与沙箱命令允许的最长等待时间一致。原动作有自己的执行时间，不计入拓展的等待。 */
export const ADDON_REPLACE_TIMEOUT_MS = 20_000

/** Agent 调的命令被拓展「前面问一句」取消了(人点的取消不抛,回 undefined)。 */
export class AddonCommandCancelledError extends Error {
  readonly code = 'addon-cancelled'
  constructor(readonly commandId: string, readonly addonId: string) {
    super(`command "${commandId}" was cancelled by add-on "${addonId}"`)
    this.name = 'AddonCommandCancelledError'
  }
}

// ───────────────────────────── 挂接:登记 ─────────────────────────────

type StepPayload =
  | { kind: 'before'; step: AddonBeforeStep }
  | { kind: 'after'; step: AddonAfterStep }
  | { kind: 'replace'; step: AddonReplaceStep }
  | { kind: 'overlay'; patch: AddonCommandOverlay }
/** 每条挂接带的东西(函数、改法)。挂接表只记「谁对哪条命令做了哪一类」,函数不进表;记录撤了这份跟着被回收。 */
const payloads = new WeakMap<AddonHookRecord, StepPayload>()

/** 这些状态下这一条不生效:被熔断、整体停着、原插件换版后没对上。 */
const INACTIVE: ReadonlySet<AddonHookStatus> = new Set<AddonHookStatus>(['faulted', 'paused', 'mismatch'])
const active = (h: AddonHookRecord): boolean => !INACTIVE.has(h.status)
/** 这一条此刻还在表里、还生效(拓展停用 / 撤销 / 熔断之后迟到的回调按它作废)。 */
const live = (h: AddonHookRecord): boolean => addonHooks.get(h.id) === h && active(h)

function register(env: AddonFacadeEnv, kind: AddonHookKind, commandId: unknown, opts: AddonCommandStepOptions | undefined, payload: StepPayload): () => void {
  if (typeof commandId !== 'string' || !commandId.trim()) throw new TypeError(`ctx.base.commands: the command id must be the base plugin's own command id (got ${typeof commandId})`)
  const { hook, revoke } = addonHooks.register({
    addonId: env.addonId, baseId: env.base.id, kind, target: { name: commandId },
    ...(opts?.agent === true ? { agent: true } : {}),
    ...(opts?.optional === true ? { optional: true } : {}),
  }, env.scope)
  payloads.set(hook, payload)
  return revoke
}

function cleanOverlay(patch: unknown): AddonCommandOverlay {
  if (!patch || typeof patch !== 'object') throw new TypeError('ctx.base.commands.overlay needs { title?, hotkey?, hidden? }')
  const p = patch as Record<string, unknown>
  if (p.title !== undefined && !isPluginText(p.title)) throw new TypeError('overlay title must be a string, () => string or { zh, en }')
  if (p.hotkey !== undefined && p.hotkey !== null && (typeof p.hotkey !== 'string' || !pluginDefaultHotkey(p.hotkey))) {
    // 不收不能生效的键:收了会把原插件能用的默认键换成一个按不出来的(要去掉默认键写 null)
    throw new TypeError(`overlay hotkey must be null or a key with Mod, like "Mod+Shift+E" (got ${JSON.stringify(p.hotkey)})`)
  }
  if (p.hidden !== undefined && typeof p.hidden !== 'boolean') throw new TypeError('overlay hidden must be a boolean')
  return {
    ...(p.title !== undefined ? { title: p.title as PluginText } : {}),
    ...(p.hotkey !== undefined ? { hotkey: p.hotkey as string | null } : {}),
    ...(p.hidden !== undefined ? { hidden: p.hidden as boolean } : {}),
  }
}

export function createCommandsMembers(env: AddonFacadeEnv): AddonCommandsMembers {
  const fn = (name: string, step: unknown): void => {
    if (typeof step !== 'function') throw new TypeError(`ctx.base.commands.${name} needs a function`)
  }
  const commands: AddonCommandsApi = {
    replace(commandId, step, opts) {
      if (!addonReplaceEnabled()) throw new AddonNotImplementedError('commands.replace')
      fn('replace', step)
      if (!Array.isArray(env.base.replaceCommands) || !env.base.replaceCommands.includes(commandId)) {
        throw new TypeError(`ctx.base.commands.replace: declare "${commandId}" in uses.replace for "${env.base.packageId}"`)
      }
      if (addonHooks.byAddon(env.addonId, 'replace').some(h => h.baseId === env.base.id && h.target.name === commandId)) {
        throw new TypeError(`ctx.base.commands.replace: "${commandId}" already registered for "${env.base.packageId}"`)
      }
      return register(env, 'replace', commandId, opts, { kind: 'replace', step })
    },
    before(commandId, step, opts) {
      fn('before', step)
      return register(env, 'command-before', commandId, opts, { kind: 'before', step })
    },
    after(commandId, step, opts) {
      fn('after', step)
      return register(env, 'command-after', commandId, opts, { kind: 'after', step })
    },
    overlay(commandId, patch, opts) {
      return register(env, 'command-overlay', commandId, opts?.optional === true ? { optional: true } : undefined, { kind: 'overlay', patch: cleanOverlay(patch) })
    },
  }
  return { commands: Object.freeze(commands) }
}

/** 拓展起来那一刻(host.ts addonContextBuilt):manifest `overlay.commands` 不写代码的改动登记进挂接表,记在拓展那本账上
 *  (停用 / 重载自动撤)。没有 main.js 的拓展也走到这里(代码为空,setup 什么都不做)。 */
export function registerManifestOverlay(addonId: string, baseId: string, overlay: AddonManifestOverlay | undefined, scope: EffectScope): void {
  const env: AddonFacadeEnv = { addonId, base: { id: baseId, packageId: '', version: '' }, scope }
  for (const [commandId, raw] of Object.entries(overlay?.commands ?? {})) {
    const { optional, ...spec }: Record<string, unknown> = { ...raw } // optional 不是改法,是这一条的登记选项(清单那扇门的「可有可无」)
    if (typeof spec.hotkey === 'string' && !pluginDefaultHotkey(spec.hotkey)) {
      // 主进程只核了形状;按不出来的键只丢这一项(原插件的默认键照旧),标题 / 隐藏照登。只警告、不记错:
      // 清单写错不是运行时出错,记进错账会让熔断(60 秒 3 次)在每次启动时把拓展停掉(原插件写错默认键也只是警告)
      console.warn(`[amadeus] add-on "${addonId}": manifest overlay "${commandId}" hotkey ${JSON.stringify(spec.hotkey)} needs Mod (e.g. "Mod+Shift+E"); ignored`)
      delete spec.hotkey
    }
    try {
      register(env, 'command-overlay', commandId, optional === true ? { optional: true } : undefined, { kind: 'overlay', patch: cleanOverlay(spec) })
    } catch (e) {
      console.warn(`[amadeus] add-on "${addonId}": manifest overlay "${commandId}" ignored`, e)
    }
  }
}

// ───────────────────────────── 等确认框时停表 ─────────────────────────────

const openConfirms = new Map<string, number>()
/** 每个拓展的确认框「开了 / 全关了」的订阅者(前面问一句的计时器)。 */
const confirmWatchers = new Map<string, Set<(open: boolean) => void>>()

function confirmChanged(addonId: string, open: boolean): void {
  for (const w of [...(confirmWatchers.get(addonId) ?? [])]) w(open)
}
function confirmOpened(addonId: string): void {
  const n = (openConfirms.get(addonId) ?? 0) + 1
  openConfirms.set(addonId, n)
  if (n === 1) confirmChanged(addonId, true)
}
function confirmClosed(addonId: string): void {
  const n = (openConfirms.get(addonId) ?? 1) - 1
  if (n > 0) { openConfirms.set(addonId, n); return }
  openConfirms.delete(addonId)
  confirmChanged(addonId, false)
}

/** 拓展的 ctx(context.ts decorateAddonContext):把 `ctx.ui.confirm` 换成「开着的时候记一笔」的版本,
 *  前面问一句的 5 秒钟据此停表(方案 4.3:要等用户回答就用宿主的确认框,等多久都行)。换的是新对象,原插件的 ctx 不动。 */
export function trackAddonConfirm(ctx: PluginContext, addonId: string): void {
  const ui = ctx.ui
  const confirm = ui?.confirm
  if (!ui || typeof confirm !== 'function') return
  ctx.ui = {
    ...ui,
    confirm(opts) {
      confirmOpened(addonId)
      let answer: Promise<boolean>
      try {
        answer = confirm.call(ui, opts)
      } catch (e) {
        confirmClosed(addonId)
        throw e
      }
      return Promise.resolve(answer).finally(() => confirmClosed(addonId))
    },
  }
}

/** 前面问一句的计时:`ms` 之后调 `onExpire`。这个拓展开着宿主确认框时停表,框全关了重新给满 `ms`。返回取消函数。 */
function askDeadline(addonId: string, ms: number, onExpire: () => void): () => void {
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopTimer = (): void => { if (timer !== undefined) clearTimeout(timer); timer = undefined }
  const arm = (): void => {
    stopTimer()
    timer = setTimeout(() => { timer = undefined; if (!done) { done = true; off(); onExpire() } }, ms)
  }
  const watcher = (open: boolean): void => { if (done) return; if (open) stopTimer(); else arm() }
  let set = confirmWatchers.get(addonId)
  if (!set) confirmWatchers.set(addonId, (set = new Set()))
  set.add(watcher)
  const mine = set
  const off = (): void => {
    mine.delete(watcher)
    if (!mine.size && confirmWatchers.get(addonId) === mine) confirmWatchers.delete(addonId)
  }
  if (!openConfirms.get(addonId)) arm()
  return () => { done = true; stopTimer(); off() }
}

// ───────────────────────────── 派发 ─────────────────────────────

/** 这一次派发是谁发起的:人(面板 / 快捷键 / Ribbon / 按钮)还是 Agent(`invoke.run`,或没给 `invoke.run` 时的回落)。 */
export type CommandDispatchSource = 'human' | 'agent'

/** Agent 回落派发的深度:`agentCommands.ts` 里「声明了 invoke 却没给 invoke.run → 调 `run(args)`」那一行经
 *  host.ts `addonAgentFallback` 包住,包装过的 `run` 被同步调到的那一刻读它,认出这次是 Agent。 */
let agentFallbackDepth = 0

/** 在「Agent 回落」标记下同步调 `fn`(返回值原样,promise 也原样交回,不等)。 */
export function asAgentDispatch<R>(fn: () => R): R {
  agentFallbackDepth++
  try { return fn() } finally { agentFallbackDepth-- }
}

const isThenable = (v: unknown): v is PromiseLike<unknown> => !!v && typeof (v as { then?: unknown }).then === 'function'

/** 给拓展看的副本:普通对象和数组逐层复制并冻结(认得出环,不限层数;只抄自有的可枚举数据属性,getter 不调),
 *  别的(函数、类实例、Map 等)原样。拓展改不到原动作要用的那一份普通数据。可能抛错(Proxy 之类),调用处兜住。 */
function readonlyCopy<V>(v: V, seen = new Map<object, unknown>()): V {
  if (!v || typeof v !== 'object') return v
  if (seen.has(v)) return seen.get(v) as V
  const isArray = Array.isArray(v)
  const proto = Object.getPrototypeOf(v)
  if (!isArray && proto !== Object.prototype && proto !== null) return v
  const out = (isArray ? [] : {}) as Record<string | number, unknown>
  seen.set(v, out)
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
    if (!d.enumerable || !('value' in d)) continue
    out[k] = readonlyCopy(d.value, seen)
  }
  return Object.freeze(out) as V
}

/** 复制一份给拓展;复制失败是宿主这边的事(参数 / 回执本身读不了):记宿主日志,回 `skip`,这一次跳过拓展那几步、不记到拓展头上。 */
function snapshot<V>(v: V, what: string): { ok: true; value: V } | { ok: false } {
  try {
    return { ok: true, value: readonlyCopy(v) }
  } catch (e) {
    console.error(`[amadeus] add-on command steps skipped: could not copy the ${what}`, e)
    return { ok: false }
  }
}

const stepRef = (h: AddonHookRecord, extra: () => boolean = () => true): AddonStepRef =>
  ({ addonId: h.addonId, hookId: h.id, alive: () => extra() && live(h) })

/** 此刻对这条命令生效的那几条(按登记先后)。 */
function hooksFor(pluginId: string, commandId: string, kind: 'command-before' | 'command-after', source: CommandDispatchSource): AddonHookRecord[] {
  return addonHooks.byBase(pluginId, kind).filter((h) =>
    h.target.name === commandId && active(h) && (source === 'human' || h.agent === true) && payloads.get(h)?.kind === (kind === 'command-before' ? 'before' : 'after'))
}

/** 问一句:'cancel' 只在它明确答 false 时;出错 / 超时(记一笔)/ 这一条中途没了(不记)都是 'go'。 */
function askBefore(h: AddonHookRecord, args: Readonly<Record<string, unknown>> | undefined): Promise<'go' | 'cancel'> {
  const payload = payloads.get(h)
  if (payload?.kind !== 'before') return Promise.resolve('go')
  return new Promise((resolve) => {
    let decided = false
    let stop = (): void => {}
    let off = (): void => {}
    const finish = (verdict: 'go' | 'cancel'): void => {
      if (decided) return
      decided = true
      stop()
      off()
      resolve(verdict)
    }
    // 拓展停用 / 撤了这一条 / 被停:不再等,当它没装(迟到的回答作废,不记错)
    off = addonHooks.subscribe((c) => { if (c.hook === h && (c.type === 'remove' || !active(c.hook))) finish('go') })
    stop = askDeadline(h.addonId, ADDON_STEP_TIMEOUT_MS, () => {
      if (decided) return
      recordAddonFault({ addonId: h.addonId, hookId: h.id }, new Error(`before-step on "${h.target.name}" did not answer within ${ADDON_STEP_TIMEOUT_MS / 1000}s`))
      finish('go')
    })
    // 定了之后(超时 / 中途没了)它再答、再抛都作废:alive 跟着 decided 一起翻,同一步只记一次错
    void runAddonStep(stepRef(h, () => !decided), () => payload.step(args as Record<string, unknown> | undefined))
      .then((r) => finish(r.ok && r.value === false ? 'cancel' : 'go'), () => finish('go'))
  })
}

/** 后面接的那几步,依次跑;每一步最多等 5 秒(不算错)就接着跑下一个。 */
async function runAfterSteps(hooks: readonly AddonHookRecord[], args: Record<string, unknown> | undefined, receipt: unknown): Promise<void> {
  const a = snapshot(args, 'command arguments')
  const r = snapshot(receipt, 'command result')
  if (!a.ok || !r.ok) return
  for (const h of hooks) {
    const payload = payloads.get(h)
    if (payload?.kind !== 'after' || !live(h)) continue
    const done = runAddonStep(stepRef(h), () => payload.step(a.value, r.value))
    await new Promise<void>((resolve) => {
      // 调用方本来就不等这一步,确认框不停表:5 秒后接着跑下一个拓展的那一步
      const timer = setTimeout(resolve, ADDON_STEP_TIMEOUT_MS)
      void done.then(() => { clearTimeout(timer); resolve() }, () => { clearTimeout(timer); resolve() })
    })
  }
}
const startAfterSteps = (hooks: readonly AddonHookRecord[], args: Record<string, unknown> | undefined, receipt: unknown): void => {
  runAfterSteps(hooks, args, receipt).catch((e) => console.error('[amadeus] add-on after-steps failed', e))
}

/** 原动作跑一次;成功了(同步值或 promise 兑现)再放后面那几步出去。返回值交回调用方,不等后面那几步。 */
function runThenAfter<A extends Record<string, unknown> | undefined, R>(original: (args: A) => R, args: A, after: readonly AddonHookRecord[]): R {
  const value = original(args) // 同步抛错原样往外抛,后面那几步不跑
  if (!after.length) return value
  if (!isThenable(value)) {
    queueMicrotask(() => startAfterSteps(after, args, value))
    return value
  }
  // 交回的是接在原 promise 上的那一个:原动作出错 → 它带着同一个错 reject(后面那几步不跑),调用方没接住照样报
  // 「未处理」—— 不在原 promise 上挂一个吞错的处理,免得没接错的入口(快捷键分发、台架)把原动作的错悄悄吃掉。
  return Promise.resolve(value).then((v) => {
    startAfterSteps(after, args, v)
    return v
  }) as unknown as R
}

/** 交给接管者之后，任何失败都不能再启动原动作。已经启动的原动作独立完成，错误仍交回命令调用方。 */
async function runReplacement(
  h: AddonHookRecord, step: AddonReplaceStep, args: Record<string, unknown> | undefined,
  source: CommandDispatchSource, runOriginal: () => unknown, baseAlive?: () => boolean,
): Promise<unknown> {
  const report = beginCommandOutcome(h)
  let state: 'unused' | 'calling' | 'yielded' | 'finished' | 'expired' = 'unused'
  let original: Promise<unknown> | undefined
  let originalFailure: { error: unknown } | undefined
  let yielded = false
  const result = await new Promise<AddonStepResult<unknown>>((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (outcome: AddonStepResult<unknown>): void => {
      if (done) return
      done = true
      if (state === 'unused') state = 'expired'
      clearTimeout(timer)
      off()
      resolve(outcome)
    }
    const off = addonHooks.subscribe(c => {
      if (c.hook === h && (c.type === 'remove' || !active(h))) finish({ ok: false, reason: 'stale' })
    })
    const ref = stepRef(h, () => !done)
    const fail = (error: unknown): void => {
      if (!ref.alive()) return
      // 错误发生时就记账。等到下一轮微任务再查，刚撤销的挂接会把先前的同步错误当成迟到结果。
      finish({ ok: false, reason: 'error', error })
      recordAddonFault(ref, error)
    }
    const arm = (): void => {
      timer = setTimeout(() => {
        fail(new Error(`replacement for "${h.target.name}" did not finish within ${ADDON_REPLACE_TIMEOUT_MS / 1000}s`))
      }, ADDON_REPLACE_TIMEOUT_MS)
    }
    const settled = (): void => {
      state = 'finished'
      if (!done) arm()
    }
    const start = (mode: 'calling' | 'yielded'): Promise<unknown> => {
      if (state === 'expired' || !live(h) || (baseAlive && !baseAlive())) {
        throw new Error(`original action for "${h.target.name}" has expired`)
      }
      if (state !== 'unused') throw new Error(`original action for "${h.target.name}" has already been used`)
      // 原动作可能同步回调拓展，必须先占用再调用。
      state = mode
      yielded = mode === 'yielded'
      clearTimeout(timer)
      original = (async () => runOriginal())()
      const receipt = original.then(value => {
        const copy = snapshot(value, 'command result')
        return copy.ok ? copy.value : undefined
      })
      // 即使接管者不等原动作，也要接住它的拒绝。先于接管者的 await 标出错误来源。
      void receipt.then(settled, error => { originalFailure = { error }; settled() })
      return receipt
    }
    const control: AddonCommandControl = Object.freeze({
      original: () => start('calling'),
      yieldBack: () => start('yielded'),
    })
    arm()
    void runAddonStep(ref, async () => {
      try {
        const value = source === 'agent' ? asAgentDispatch(() => step(args, control)) : step(args, control)
        return isThenable(value) ? await value : value
      } catch (error) {
        // 接管者透传的原动作错误由下面的 await original 交给调用方，只给拓展记它自己的错。
        if (!originalFailure || !Object.is(originalFailure.error, error)) fail(error)
      } finally {
        // 同步返回时就收回句柄，不能等到下一轮微任务。
        if (state === 'unused') state = 'expired'
      }
    }).then(finish)
  })
  report(!result.ok && !yielded)
  const receipt = await original
  // 交还后由原动作决定派发结果。original() 只执行原动作，回执仍由接管者交出。
  if (yielded) return receipt
  if (result.ok) return result.value
  if (source === 'agent') throw new Error(`command "${h.target.name}" was not completed by add-on "${h.addonId}"`)
  return undefined
}

/** 派发那一刻的合成:前面问一句 → 接管或原动作 → 原动作成功后接一步。没有生效的挂接 → 就是 `original(args)`
 *  (Agent 发起的照旧在「Agent」标记下调)。`baseAlive` = 登记这条命令的那次装载还在不在(等问一句期间原插件停了就不再调)。 */
export function composeCommandRun<A extends Record<string, unknown> | undefined, R>(
  pluginId: string, commandId: string, source: CommandDispatchSource,
  original: (args: A) => R, args: A, baseAlive?: () => boolean,
): R {
  const call = (a: A): R => (source === 'agent' ? asAgentDispatch(() => original(a)) : original(a))
  const before = hooksFor(pluginId, commandId, 'command-before', source)
  const after = hooksFor(pluginId, commandId, 'command-after', source)
  const owner = selectedCommandHook(pluginId, commandId)
  const replace = owner && (source === 'human' || owner.agent === true) ? owner : undefined
  if (!before.length && !replace) return after.length ? runThenAfter(call, args, after) : call(args)
  const copy = snapshot(args, 'command arguments')
  if (!copy.ok) return call(args) // 参数复制不了:这一次当拓展没装
  return (async () => {
    for (const h of before) {
      if ((await askBefore(h, copy.value)) === 'cancel') {
        if (source === 'agent') throw new AddonCommandCancelledError(commandId, h.addonId)
        return undefined
      }
    }
    if (baseAlive && !baseAlive()) {
      // 原插件在等的这段时间里停了 / 重载了:它登记的这条命令已经撤了,不再调它的旧处理函数
      if (source === 'agent') throw new Error(`command "${commandId}" is no longer available: its plugin stopped`)
      return undefined
    }
    // 等待 before 期间用户可能已经撤销选择。派发中途不改投新接管者。
    if (replace && live(replace) && (!before.length || selectedCommandHook(pluginId, commandId) === replace)) {
      const payload = payloads.get(replace)
      if (payload?.kind === 'replace') {
        return runReplacement(replace, payload.step, copy.value, source, () => runThenAfter(call, args, after), baseAlive)
      }
    }
    return runThenAfter(call, args, after)
  })() as unknown as R
}

/** 每个插件这一次装载的那本账(host.ts addonContextBuilt 对每个插件都记一笔,开关开着才有):
 *  命令登记时按它认「登记这条命令的那次装载还在不在」。 */
const commandScopes = new Map<string, EffectScope>()
export function noteCommandScope(pluginId: string, scope: EffectScope): void {
  commandScopes.set(pluginId, scope)
}

/**
 * 命令登记进 store 之前那一处调用点(开关开着时才走到这里,host.ts 管开关):只换 `run` 和 `invoke.run` 两个字段的值,
 * 不加新字段、不补字段(12-05 Codex 评审:补一个 `invoke.run` 会让 Agent 回落改走显式那条 —— 没给参数时收到 `{}` 而不是
 * `undefined`,本来被丢掉的返回值变成 Agent 回执)。调用时的 `this` 原样转给原函数。
 * 人和 Agent 的区分:`invoke.run` 只有 Agent 调;`run` 平时是人,在 `asAgentDispatch` 里被调到时是 Agent。
 */
export function wrapCommandEntry<T extends CommandContribution>(pluginId: string, command: T): T {
  const run = command.run
  const scope = commandScopes.get(pluginId)
  const baseAlive = scope ? () => scope.alive() : undefined
  const wrapped: T = {
    ...command,
    run(this: unknown, args?: Record<string, unknown>) {
      return composeCommandRun(pluginId, command.id, agentFallbackDepth > 0 ? 'agent' : 'human', (a) => run.call(this, a), args, baseAlive)
    },
  }
  const invoke = command.invoke
  const agentRun = invoke?.run
  if (invoke && agentRun) {
    wrapped.invoke = {
      ...invoke,
      run(this: unknown, args: Record<string, unknown>) {
        return composeCommandRun(pluginId, command.id, 'agent', (a) => agentRun.call(this, a), args, baseAlive)
      },
    }
  }
  return wrapped
}

// ───────────────────────────── 改样子(命令表) ─────────────────────────────

/** 原命令对象 → 套过改法的那一份(改法那几条没变就复用同一个对象:命令桥按 `item` 引用判「没变就不碰命令表」)。 */
const derived = new WeakMap<CommandContribution, { sig: string; item: CommandContribution }>()

function patchItem(orig: CommandContribution, patch: AddonCommandOverlay): CommandContribution {
  const item: CommandContribution = { ...orig } // run / invoke 还是包过的那一份,派发照样合成
  const title = patch.title
  if (typeof title === 'string') item.title = title
  else if (title !== undefined) item.title = () => pluginText(title, pluginText(orig.title)) // { zh, en } / 函数:渲染期按当前语言求值,出错回原标题
  if (patch.hotkey === null) delete item.hotkey
  else if (typeof patch.hotkey === 'string' && pluginDefaultHotkey(patch.hotkey)) item.hotkey = patch.hotkey // 用户设过的键照旧优先(命令桥按用户覆盖判)
  return item
}

/** 命令桥写命令表之前那一处调用点:按挂接表套上改标题 / 换键 / 隐藏。同一条命令上几条改法按登记先后,后来的覆盖同一字段。
 *  约定:表没变时原样返回同一批对象(没有一条改法 → 就是 `rows`;没被改的行原样;被改的行 `item` 是缓存的同一个)。 */
export function commandRows<T extends { pluginId: string; item: CommandContribution }>(rows: readonly T[]): readonly T[] {
  const overlays = new Map<string, AddonHookRecord[]>()
  for (const pluginId of new Set(rows.map((o) => o.pluginId))) {
    const list = addonHooks.byBase(pluginId, 'command-overlay').filter((h) => active(h) && payloads.get(h)?.kind === 'overlay')
    if (list.length) overlays.set(pluginId, list)
  }
  if (!overlays.size) return rows
  const out: T[] = []
  for (const row of rows) {
    const mine = overlays.get(row.pluginId)?.filter((h) => h.target.name === row.item.id)
    if (!mine?.length) { out.push(row); continue }
    const patch: AddonCommandOverlay = {}
    for (const h of mine) Object.assign(patch, (payloads.get(h) as { patch: AddonCommandOverlay }).patch)
    if (patch.hidden) continue
    const sig = mine.map((h) => h.id).join(',')
    let d = derived.get(row.item)
    if (!d || d.sig !== sig) derived.set(row.item, (d = { sig, item: patchItem(row.item, patch) }))
    out.push({ ...row, item: d.item })
  }
  return out
}

/** 挂接表里改命令样子的那几条变了 → 叫命令桥重新同步(同一轮里的几条变化并成一次;登记那一刻改法还没挂上,推一拍才齐)。返回退订。 */
export function onCommandRowsChanged(resync: () => void): () => void {
  let queued = false
  let on = true
  const off = addonHooks.subscribe((change) => {
    if (change.hook.kind !== 'command-overlay' || queued) return
    queued = true
    queueMicrotask(() => { queued = false; if (on) resync() })
  })
  return () => { on = false; off() }
}

/** 「命令还在不在」:原插件此刻登记着这条命令吗。没登记:原插件这次起来已经落定(`settled`,第 5 步体检给)→ 没了;
 *  否则 = 还没出现(运行中才登记的命令先不算错,方案 4.5「等它登记」)。没了的那条带 `optional` 时只跳过这一条,
 *  不带才停整个拓展(第 5 步按 `hook.optional` 判)。派发时没登记的命令本来就不会被调到,不用另外跳。 */
export function checkCommandTarget(hook: AddonHookRecord, commands: readonly { pluginId: string; item: { id: string } }[], settled = false): AddonPresence {
  if (commands.some((o) => o.pluginId === hook.baseId && o.item.id === hook.target.name)) return 'present'
  return settled ? 'absent' : 'not-yet'
}

/** 只给测试用:清空确认框计数。 */
export function resetAddonCommandsForTest(): void {
  openConfirms.clear()
  confirmWatchers.clear()
}
