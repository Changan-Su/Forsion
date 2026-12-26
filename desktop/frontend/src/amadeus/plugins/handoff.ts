/**
 * ctx.handoff 的逻辑半边:登记能收文件的插件、判断要给的那个插件接不接得住、跑一次交接。按钮在 handoffButton.tsx,拷贝在主进程(electron/pluginHandoff.ts)。
 *
 * 必须一直成立:
 * - 只有用户在宿主画的按钮上真按了一下才开始(useUserPress)。这里没有给插件调的「开始」,也不进命令表,Agent 够不着;
 *   run 在按钮的 props 里,脚本顺着 React 挂在节点上的东西取得到,所以它自己也只认正按着的那一下。
 * - 交出去的文件由主进程自己去读:片子只认那条对话里的、而且那条对话是交出方自己的模式;收的插件拿不到来源路径。
 * - 收的插件没写到 finish 就算没做成,主进程把这次写的收回去;有一个文件没过去,finish 也过不了。
 */
import type { PluginDependency } from '@amadeus-shared/ipc'
import { duringUserPress } from '@lcl/components'
import { HANDOFF_MAX_FILES, plainName, type HandoffCall, type HandoffCode, type HandoffReply, type HandoffSource } from '../../../../shared/pluginHandoff'
import type { ButtonHost } from './handoffButton'
import { isPluginText } from './pluginText'
import type { PluginHandoffApi, PluginHandoffDelivery, PluginHandoffOffer, PluginHandoffReceiver } from './types'

/** ready 接得住 · missing 没装 · old 版本太旧(或者没登记这一种) · off 停用 · stuck 装了、开着,可是没在跑 */
export type TargetState = 'ready' | 'missing' | 'old' | 'off' | 'stuck'
/** cloud = 打开的是云端智库;receiver = 收的插件自己没做完。 */
export type FailCode = HandoffCode | 'cloud' | 'receiver'
export interface Failure { code: FailCode; message: string; files: number[]; left: string | null }

interface Registered { receiver: PluginHandoffReceiver; alive(): boolean }
const receivers = new Map<string, Registered>()
const listeners = new Set<() => void>()
const tell = (): void => { for (const f of [...listeners]) f() }
export const watchReceivers = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const keyOf = (pluginId: string, id: string): string => `${pluginId}\n${id}`

export function addReceiver(pluginId: string, receiver: PluginHandoffReceiver, alive: () => boolean): () => void {
  if (!receiver || typeof receiver.open !== 'function' || typeof receiver.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(receiver.id)) throw new TypeError('receive needs { id: "lower-case-id", open(delivery) }')
  const key = keyOf(pluginId, receiver.id), mine: Registered = { receiver, alive }
  receivers.set(key, mine); tell()
  return () => { if (receivers.get(key) === mine) { receivers.delete(key); tell() } }
}
export const receiverOf = (pluginId: string, id: string): Registered | undefined => receivers.get(keyOf(pluginId, id))

const REASONS: Record<string, TargetState> = { missing: 'missing', version: 'old', off: 'off' }
/** unmet = 前置插件那套判定给的原因(pluginDeps.ts),没有 = 装了、够新、在跑。 */
export function targetState(unmet: string | undefined, pluginId: string, receiver: string): TargetState {
  if (unmet) return REASONS[unmet] ?? 'stuck'
  return receiverOf(pluginId, receiver)?.alive() ? 'ready' : 'old'
}

/** 收的插件这么久一步都不做,就当它不会做完了。 */
const QUIET_MS = 60_000
export interface RunDeps {
  call: HandoffCall
  /** 这个窗口打开的智库根;没打开 → null。 */
  root(): string | null
  /** 一条对话的标题:交出方没起名时用它。 */
  titleOf(sessionId: string): string
  quietMs?: number
  libraryMs?: number
}
export interface RunAsk {
  from: { id: string; name: string; engines: string[]; alive(): boolean }
  target: string
  offer: PluginHandoffOffer
  scope: string
  onStep(done: number): void
}
/** 给收的插件的文件名:三个系统都能用。 */
const nameOf = (title: string, f: PluginHandoffOffer['files'][number]): string => {
  const own = 'path' in f ? f.path.split('/').pop()! : `${title}.mp4`, dot = own.lastIndexOf('.'), end = dot > 0 ? plainName(own.slice(dot + 1)) : ''
  return `${plainName(dot > 0 ? own.slice(0, dot) : own) || 'file'}${end && `.${end}`}`
}
export const titleAt = (offer: PluginHandoffOffer, i: number): string => String(offer.files[i]?.title ?? '').trim() || String(i + 1)

export async function runHandoff({ call, root, titleOf, quietMs = QUIET_MS, libraryMs = 5000 }: RunDeps, { from, target, offer, scope, onStep }: RunAsk): Promise<Failure | null> {
  const fail = (code: FailCode, message = '', files: number[] = [], left: string | null = null): Failure => ({ code, message, files, left })
  // 智库是惰性恢复的(视图刚挂上那一下还是 null),等它一会儿
  for (const till = Date.now() + libraryMs; !root() && Date.now() < till;) await new Promise((r) => setTimeout(r, 100))
  const at = root()
  if (!at) return fail('no_library')
  if (at.startsWith('cloud://')) return fail('cloud')
  const to = receiverOf(target, offer.receiver)
  if (!to?.alive()) return fail('receiver', 'the receiving plugin is gone')

  const id = crypto.randomUUID()
  const files = offer.files.map((f, i): { source: HandoffSource; title: string } => ({
    source: 'path' in f ? { path: f.path } : { sessionId: String(offer.sessionId ?? ''), video: f.video, clip: f.clip }, title: titleAt(offer, i),
  }))
  let broke: Failure | null = null, copying = false, done = false, busy = 0, last = Date.now()
  const saved = new Set<number>()
  /** 走一步。第一个没成的原因记下来:之后不管收的插件怎么抛,用户看到的是它。 */
  let written = (): void => {}
  const finished = new Promise<void>((r) => { written = r })
  const step = async <T extends object>(what: Promise<HandoffReply<T>>): Promise<T> => {
    busy++
    try {
      const r = await what.catch((e): HandoffReply<T> => ({ ok: false, code: String((e as Error)?.message).includes('vault-scope-changed') ? 'library_changed' : 'failed', message: String((e as Error)?.message || e) }))
      if (r.ok) return r
      broke ??= fail(r.code, r.message, r.files)
      throw Object.assign(new Error(r.message), { code: r.code })
    } finally { busy--; last = Date.now() }
  }
  const live = (): void => {
    if (broke) throw Object.assign(new Error(broke.message), { code: broke.code }) // 已经有一步没成,后面的不必再拷
    if (!from.alive() || !to.alive()) { broke ??= fail('stopped', 'a plugin was stopped'); throw Object.assign(new Error('a plugin was stopped'), { code: 'stopped' }) }
  }
  try {
    await step(call('start', id, { from: from.id, to: target, scope, engines: from.engines, files }))
    const delivery: PluginHandoffDelivery = Object.freeze({
      from: Object.freeze({ id: from.id, name: from.name }),
      title: String(offer.title ?? '').trim() || (offer.sessionId ? titleOf(offer.sessionId).trim() : ''),
      data: offer.data === undefined ? undefined : JSON.parse(JSON.stringify(offer.data)),
      files: Object.freeze(offer.files.map((f, i) => Object.freeze({ title: titleAt(offer, i), name: nameOf(titleAt(offer, i), f) }))),
      newFolder: async (parent: string, name: string) => { live(); const r = await step(call('folder', id, parent, name)); return { path: r.path, name: r.name } },
      save: async (file: number, path: string) => {
        live()
        const before = broke
        const r = await step(call('save', id, file, path)).catch((e) => { copying ||= !before; throw e })
        saved.add(file); onStep(saved.size)
        return { path: r.path, bytes: r.bytes }
      },
      finish: async (name: string, text: string) => { live(); const r = await step(call('finish', id, name, text)); done = true; written(); return r.path },
    })
    let timer: ReturnType<typeof setInterval> | undefined
    const quiet = new Promise<never>((_, reject) => {
      timer = setInterval(() => { if (!done && !busy && Date.now() - last > quietMs) reject(new Error('the receiving plugin stopped answering')) }, Math.min(1000, quietMs))
    })
    const opening = (async () => to.receiver.open(delivery))()
    opening.catch((e) => { if (done) console.error(`[amadeus] ${target}: handoff receiver "${offer.receiver}" threw after finish`, e) })
    // 文档写好就算完:它后面还要打开视图、弹框,不等
    try { await Promise.race([opening, finished, quiet]) } finally { clearInterval(timer) }
  } catch (e) { broke ??= fail('receiver', String((e as Error)?.message || e)) }
  // 做完了也说一声 stop:主进程那边是空操作,换库时的登记(hostRuntime)靠它销掉
  const { left } = await call('stop', id).catch(() => ({ left: null }))
  if (done) return null
  const why: Failure = broke ?? fail('receiver', 'the receiving plugin did not finish')
  // 拷的时候断的:有一个没过去这次就不算数,还没轮到的也一起说
  return { ...why, left, ...(copying ? { files: offer.files.flatMap((_, i) => (saved.has(i) ? [] : [i])) } : {}) }
}

const DATA_MAX = 64 * 1024
/** 形状错当场抛,插件作者在控制台看得见。拷贝一份:之后插件再改自己手上的对象,不影响已经画出来的。 */
function checkOffer(v: unknown): PluginHandoffOffer {
  const o = (v ?? {}) as PluginHandoffOffer
  if (typeof o.to?.id !== 'string' || !o.to.id || typeof o.to.name !== 'string' || !o.to.name || typeof o.receiver !== 'string') throw new TypeError('mountButton needs { to: { id, name }, receiver, files, label }')
  if (!isPluginText(o.label)) throw new TypeError('mountButton needs a label')
  if (!Array.isArray(o.files) || o.files.length > HANDOFF_MAX_FILES) throw new TypeError(`mountButton files must list up to ${HANDOFF_MAX_FILES} files`)
  const files = o.files.map((f) => {
    const title = typeof f?.title === 'string' ? { title: f.title } : {}
    if (f && 'path' in f && typeof f.path === 'string') return { path: f.path, ...title }
    if (f && 'video' in f && typeof f.video === 'string' && Number.isInteger(f.clip)) return { video: f.video, clip: f.clip, ...title }
    throw new TypeError('a file is { video, clip } or { path }')
  })
  if (files.some((f) => 'video' in f) && (typeof o.sessionId !== 'string' || !o.sessionId)) throw new TypeError('clips need the sessionId of their chat')
  const data = o.data === undefined ? undefined : JSON.stringify(o.data) ?? 'null'
  if (data && data.length > DATA_MAX) throw new TypeError('data must be JSON, up to 64 KB')
  const copy = <T,>(x: T): T => (x && typeof x === 'object' ? { ...x } : x)
  return { ...o, to: { ...o.to }, label: copy(o.label), note: copy(o.note), data: data && JSON.parse(data), files }
}

export function createHandoffApi(o: {
  pluginId: string
  name(): string
  alive(): boolean
  /** 本包里的引擎插件 id(宿主从安装清单取,不听插件自己说)。 */
  engines(): string[]
  own(kind: 'mount' | 'registration', off: () => void): () => void
  claim(el: HTMLElement): () => boolean
  call: HandoffCall
  root(): string | null
  titleOf(sessionId: string): string
  /** 前置插件那套判定:还差什么(pluginDeps.ts 的 UnmetReason),不差 → undefined。 */
  unmet(to: PluginDependency): string | undefined
  /** 清单里写的 id → 装上之后真正的 id。 */
  idOf(id: string): string
  watchPlugins(cb: () => void): () => void
  solve(to: PluginDependency, id: string, state: Exclude<TargetState, 'ready'>): void
}): PluginHandoffApi {
  const scopeOf = (offer: PluginHandoffOffer): string => [offer.sessionId ?? '', o.idOf(offer.to.id), offer.receiver].join('|')
  const host: ButtonHost = {
    key: (offer) => `${o.pluginId}|${scopeOf(offer)}`,
    state: (offer) => targetState(o.unmet(offer.to), o.idOf(offer.to.id), offer.receiver),
    watch: (cb) => { const offs = [o.watchPlugins(cb), watchReceivers(cb)]; return () => offs.forEach((f) => f()) },
    solve: (offer, state) => o.solve(offer.to, o.idOf(offer.to.id), state),
    interrupted: (offer) => o.call('interrupted', o.pluginId, scopeOf(offer)),
    run: async (offer, onStep) => {
      if (!duringUserPress()) throw new Error('only a real press on the button starts a handoff')
      return runHandoff({ call: o.call, root: o.root, titleOf: o.titleOf }, {
        from: { id: o.pluginId, name: o.name(), engines: o.engines(), alive: o.alive },
        target: o.idOf(offer.to.id), offer, scope: scopeOf(offer), onStep,
      })
    },
  }
  return {
    receive(receiver) {
      if (!o.alive()) return () => {}
      return o.own('registration', addReceiver(o.pluginId, receiver, o.alive))
    },
    mountButton(el, given) {
      if (!(el instanceof HTMLElement)) throw new TypeError('mountButton needs an HTMLElement')
      let now = checkOffer(given)
      if (!o.alive()) return { update() {}, dispose() {} }
      let mounted: { show(offer: PluginHandoffOffer): void; dispose(): void } | null = null, cancelled = false
      const dispose = o.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null })
      const mine = o.claim(el)
      void import('./handoffButton').then((m) => {
        if (cancelled) return
        if (!mine()) { dispose(); return }
        mounted = m.mountHandoffButton(el, host, now, dispose)
      }).catch((e) => console.error('[amadeus] ctx.handoff.mountButton', e))
      return { update(next) { if (cancelled) return; now = checkOffer(next); mounted?.show(now) }, dispose }
    },
  }
}
