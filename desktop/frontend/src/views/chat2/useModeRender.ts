/**
 * 会话点名的宿主通用排版(只读):插件模式的渲染声明 → { prose, process, head, empty, terms }。
 * 内置模式(任务 / 私聊 / 团队)一律返回空,画法不变。
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useApp } from '../../stores/appStore'
import { chatModeRender, chatModeRenders, heldModeCards, isPluginModeId, sessionModeId, subscribeChatModeRenders, type ChatModeRender } from '../chatModes'
import type { ModeTerm } from '../../components/modeProse'
import type { SummaryCardEntry } from '../../amadeus/plugins/summaryCards'

export type ModeDesk = NonNullable<NonNullable<ChatModeRender['surround']>['desk']>

export interface ModeRender {
  modeId: string
  prose: ReadonlySet<string>
  process: 'inline' | 'folded'
  head: { kind: 'subject'; card: string } | null
  empty: { card: string } | null
  rail: string[] | null
  /** 进入会话时在右侧打开的视图(完整类型名)。 */
  side: string | null
  /** 这条对话放上 Agent Desk 的东西:画布(「作品」)、画分镜的那个视图 */
  desk: ModeDesk | null
  terms: ChatModeRender['terms'] | null
  /** 输入框:提示语、快捷动作(只往输入框填字,不发送)。 */
  composer: NonNullable<ChatModeRender['composer']> | null
}

const NONE: ReadonlySet<string> = new Set()
const EMPTY: Omit<ModeRender, 'modeId'> = { prose: NONE, process: 'inline', head: null, empty: null, rail: null, side: null, desk: null, terms: null, composer: null }

let version = 0
subscribeChatModeRenders(() => { version++ })
const subscribe = (cb: () => void) => subscribeChatModeRenders(cb)
const snap = () => version

export function useSessionModeId(sessionId: string | null | undefined): string {
  return useApp((s) => {
    if (!sessionId) return 'task'
    const row = (s.sessions.find((x) => x.id === sessionId) ?? s.archivedSessions.find((x) => x.id === sessionId)) as ({ mode?: string; agent_config?: unknown } | undefined)
    return sessionModeId(row, (s.configBySession[sessionId] || row?.agent_config) as never)
  })
}

export function modeRenderOf(modeId: string): ModeRender {
  const r = isPluginModeId(modeId) ? chatModeRender(modeId) : undefined
  if (!r) return { modeId, ...EMPTY }
  return {
    modeId,
    prose: r.prose?.length ? new Set(r.prose) : NONE,
    process: r.process === 'folded' ? 'folded' : 'inline',
    head: r.surround?.head ?? null,
    empty: r.empty ?? null,
    rail: r.surround?.rail?.cards ?? null,
    side: r.surround?.side?.view ?? null,
    desk: r.surround?.desk ?? null,
    terms: r.terms ?? null,
    composer: r.composer ?? null,
  }
}

export function useModeRender(sessionId: string | null | undefined): ModeRender {
  const modeId = useSessionModeId(sessionId)
  const v = useSyncExternalStore(subscribe, snap, snap)
  return useMemo(() => modeRenderOf(modeId), [modeId, v])
}

/** 术语表:按「插件给的 terms 函数 + 会话」缓存在进程内(插件重载换了函数 = 旧缓存作废)。
 *  有缓存就直接用;没有缓存才问一次,这条消息结束(`refreshKey` 变)时再问一次,结果同步给这条会话所有已挂载的消息。
 *  失败 = 不标,而且这条会话在下一条消息结束前不再问。 */
type TermsFn = NonNullable<ChatModeRender['terms']>
const termCache = new WeakMap<TermsFn, Map<string, readonly ModeTerm[]>>()
const termFailed = new WeakMap<TermsFn, Set<string>>()
const termInflight = new WeakMap<TermsFn, Map<string, Promise<void>>>()
const termListeners = new Set<() => void>()
let termTick = 0
const termEmit = (): void => { termTick++; for (const l of [...termListeners]) l() }
const termSubscribe = (cb: () => void) => { termListeners.add(cb); return () => { termListeners.delete(cb) } }
const termSnap = () => termTick
const mapOf = <V,>(m: WeakMap<TermsFn, Map<string, V>>, fn: TermsFn): Map<string, V> => { let x = m.get(fn); if (!x) m.set(fn, x = new Map()); return x }

function cleanTerms(r: unknown): ModeTerm[] {
  if (!Array.isArray(r)) return []
  return r.slice(0, 300).flatMap((x) => (x && typeof x.term === 'string' && x.term.trim() && x.term.length <= 60
    ? [{ term: x.term, ...(typeof x.def === 'string' ? { def: x.def.slice(0, 300) } : {}) }] : []))
}

function fetchTerms(fn: TermsFn, sessionId: string): void {
  const inflight = mapOf(termInflight, fn)
  if (inflight.has(sessionId)) return
  const p = Promise.resolve().then(() => fn(sessionId)).then((r) => {
    const clean = cleanTerms(r)
    const cache = mapOf(termCache, fn)
    const prev = cache.get(sessionId)
    if (!prev || JSON.stringify(prev) !== JSON.stringify(clean)) cache.set(sessionId, clean)
  }).catch(() => {
    let f = termFailed.get(fn)
    if (!f) termFailed.set(fn, f = new Set())
    f.add(sessionId)
  }).finally(() => { inflight.delete(sessionId); termEmit() })
  inflight.set(sessionId, p)
}

export function useModeTerms(sessionId: string | null | undefined, render: ModeRender, refreshKey: unknown): readonly ModeTerm[] | null {
  const fn = sessionId && render.prose.has('terms') ? render.terms : null
  useSyncExternalStore(termSubscribe, termSnap, termSnap)
  const seen = useRef<{ fn: TermsFn; sid: string; refresh: unknown } | null>(null)
  useEffect(() => {
    if (!fn || !sessionId) { seen.current = null; return }
    const prev = seen.current
    const changed = !!prev && prev.fn === fn && prev.sid === sessionId && prev.refresh !== refreshKey
    seen.current = { fn, sid: sessionId, refresh: refreshKey }
    if (changed) termFailed.get(fn)?.delete(sessionId) // 这条消息结束了:失败的也再试一次
    else if (termCache.get(fn)?.has(sessionId) || termFailed.get(fn)?.has(sessionId)) return
    fetchTerms(fn, sessionId)
  }, [fn, sessionId, refreshKey])
  return fn && sessionId ? termCache.get(fn)?.get(sessionId) ?? null : null
}

/** 卡片 key 的主人(`plugin:<pluginId>:<card>` 的 pluginId);不是插件卡 = null。 */
export function cardOwner(key: string): string | null {
  const m = /^plugin:([^:]+):./.exec(key)
  return m ? m[1] : null
}
/** 登记的这张卡确实是 key 里写的那个插件注册的(别名撞上别的插件的 id 时不认)。 */
export const ownsCard = (e: SummaryCardEntry, key: string): boolean => e.key === key && cardOwner(key) === e.pluginId

/** 小结栏里的插件卡筛选。内置模式(任务 / 私聊 / 团队):只拿掉被模式点名为 head / empty 的卡(那是课题条、空会话卡,
 *  不是小结栏卡;点名只认卡的注册者自己),其余原样,`rail.cards` 点名的也照常出。
 *  插件模式的会话:出它 `rail.cards` 点名的卡,加上没被任何已知模式点名的插件卡;它自己点名为 head / empty 的不出。
 *  `held`:声明点名、但模式没登记上的卡(闸关着 / 还在等引擎,chatModes.holdModeCards),哪种会话都不出。 */
export function railPluginCards(list: readonly SummaryCardEntry[], modeId: string, renders: Iterable<ChatModeRender>, held: ReadonlySet<string> = new Set()): SummaryCardEntry[] {
  if (held.size) list = list.filter((e) => !(cardOwner(e.key) === e.pluginId && held.has(e.key)))
  const all = [...renders]
  if (!isPluginModeId(modeId)) {
    const placed = new Set<string>()
    for (const r of all) for (const k of [r.surround?.head?.card, r.empty?.card]) if (k) placed.add(k)
    return placed.size ? list.filter((e) => !(cardOwner(e.key) === e.pluginId && placed.has(e.key))) : list as SummaryCardEntry[]
  }
  const own = all.find((r) => r.id === modeId)
  const named = new Set<string>()
  for (const r of all) for (const k of [r.surround?.head?.card, r.empty?.card, ...(r.surround?.rail?.cards ?? [])]) if (k) named.add(k)
  const mine = new Set(own?.surround?.rail?.cards ?? [])
  const hide = new Set([own?.surround?.head?.card, own?.empty?.card].filter(Boolean) as string[])
  return list.filter((e) => {
    const owned = cardOwner(e.key) === e.pluginId
    if (owned && hide.has(e.key)) return false
    if (owned && mine.has(e.key)) return true
    return !(owned && named.has(e.key))
  })
}

/** 此刻被扣下的卡(见 railPluginCards 的 held)。 */
export function useHeldModeCards(): ReadonlySet<string> {
  const v = useSyncExternalStore(subscribe, snap, snap)
  return useMemo(() => heldModeCards(), [v])
}

/** 本机登记过的插件模式渲染声明(插件加载时同步登记,闸关着不登记);不等引擎的模式清单,冷开会话也齐。 */
export function useKnownModeRenders(_modeId?: string): ChatModeRender[] {
  const v = useSyncExternalStore(subscribe, snap, snap)
  return useMemo(() => chatModeRenders(), [v])
}
