/**
 * 会话点名的宿主通用排版(只读):插件模式的渲染声明 → { prose, process, head, empty, terms }。
 * 内置模式(任务 / 私聊 / 团队)一律返回空,画法不变。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useApp } from '../../stores/appStore'
import { chatModeRender, isPluginModeId, sessionModeId, subscribeChatModeRenders, type ChatModeRender } from '../chatModes'
import type { ModeTerm } from '../../components/modeProse'
import type { SummaryCardEntry } from '../../amadeus/plugins/summaryCards'

export interface ModeRender {
  modeId: string
  prose: ReadonlySet<string>
  process: 'inline' | 'folded'
  head: { kind: 'subject'; card: string } | null
  empty: { card: string } | null
  rail: string[] | null
  terms: ChatModeRender['terms'] | null
  /** 输入框:提示语、快捷动作(只往输入框填字,不发送)。 */
  composer: NonNullable<ChatModeRender['composer']> | null
}

const NONE: ReadonlySet<string> = new Set()
const EMPTY: Omit<ModeRender, 'modeId'> = { prose: NONE, process: 'inline', head: null, empty: null, rail: null, terms: null, composer: null }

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
    terms: r.terms ?? null,
    composer: r.composer ?? null,
  }
}

export function useModeRender(sessionId: string | null | undefined): ModeRender {
  const modeId = useSessionModeId(sessionId)
  const v = useSyncExternalStore(subscribe, snap, snap)
  return useMemo(() => modeRenderOf(modeId), [modeId, v])
}

/** 术语表:按会话缓存(同一会话的多条消息共用一次请求),会话切换或 `refreshKey` 变(这条消息 done)时再取;失败 = 不标。 */
const termCache = new Map<string, readonly ModeTerm[]>()
const inflight = new Map<string, Promise<readonly ModeTerm[] | null>>()
function fetchTerms(key: string, fn: NonNullable<ChatModeRender['terms']>, sessionId: string): Promise<readonly ModeTerm[] | null> {
  const hit = inflight.get(key)
  if (hit) return hit
  const p = Promise.resolve().then(() => fn(sessionId)).then((r) => {
    if (!Array.isArray(r)) return termCache.get(key) ?? null
    const clean = r.filter((x) => x && typeof x.term === 'string' && x.term.trim())
      .map((x) => ({ term: x.term, ...(typeof x.def === 'string' ? { def: x.def } : {}) }))
    const prev = termCache.get(key)
    if (prev && JSON.stringify(prev) === JSON.stringify(clean)) return prev
    termCache.set(key, clean)
    return clean
  }, () => termCache.get(key) ?? null).finally(() => { inflight.delete(key) })
  inflight.set(key, p)
  return p
}

export function useModeTerms(sessionId: string | null | undefined, render: ModeRender, refreshKey: unknown): readonly ModeTerm[] | null {
  const on = !!sessionId && render.prose.has('terms') && !!render.terms
  const key = `${render.modeId}\n${sessionId}`
  const [list, setList] = useState<readonly ModeTerm[] | null>(() => (on ? termCache.get(key) ?? null : null))
  const fn = render.terms
  const seen = useRef<{ key: string; refresh: unknown } | null>(null)
  useEffect(() => {
    if (!on || !fn) { setList(null); seen.current = null; return }
    const cached = termCache.get(key) ?? null
    setList(cached)
    // 已有缓存、且只是挂载(不是这条刚 done / 换了会话)就不再问
    const first = !seen.current || seen.current.key !== key
    const changed = !first && seen.current!.refresh !== refreshKey
    seen.current = { key, refresh: refreshKey }
    if (cached && !changed) return
    let live = true
    void fetchTerms(key, fn, sessionId!).then((r) => { if (live) setList(r) })
    return () => { live = false }
  }, [on, fn, key, refreshKey, sessionId])
  return on ? list : null
}

/** 所有插件模式点名为 head / empty 的卡 key(这些卡不进小结栏)。 */
export function modeClaimedCards(renders: Iterable<ChatModeRender>): { surround: Set<string>; rail: Map<string, Set<string>> } {
  const surround = new Set<string>()
  const rail = new Map<string, Set<string>>()
  for (const r of renders) {
    if (r.surround?.head?.card) surround.add(r.surround.head.card)
    if (r.empty?.card) surround.add(r.empty.card)
    for (const c of r.surround?.rail?.cards ?? []) {
      if (!c.startsWith('plugin:')) continue
      if (!rail.has(c)) rail.set(c, new Set())
      rail.get(c)!.add(r.id)
    }
  }
  return { surround, rail }
}

/** 小结栏里的插件卡筛选:被模式点名为 head / empty 的不进;rail 点名的只在点名它的模式会话里出;其余照旧。 */
export function railPluginCards(list: readonly SummaryCardEntry[], modeId: string, renders: Iterable<ChatModeRender>): SummaryCardEntry[] {
  const { surround, rail } = modeClaimedCards(renders)
  return list.filter((e) => {
    if (surround.has(e.key)) return false
    const owners = rail.get(e.key)
    return !owners || owners.has(modeId)
  })
}

/** 已知的插件模式(引擎报来的 + 这条会话自己的)各自的渲染声明。chatModes 不给整表,按 id 逐个取。 */
export function useKnownModeRenders(modeId: string): ChatModeRender[] {
  const engine = useApp((s) => s.pluginModes)
  const v = useSyncExternalStore(subscribe, snap, snap)
  return useMemo(() => {
    const ids = new Set(engine.map((m) => m.id))
    if (isPluginModeId(modeId)) ids.add(modeId)
    return [...ids].flatMap((id) => { const r = chatModeRender(id); return r ? [r] : [] })
  }, [engine, modeId, v])
}
