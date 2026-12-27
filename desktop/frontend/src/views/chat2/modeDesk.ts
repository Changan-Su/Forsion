/**
 * 模式声明的「这条对话的作品放上 Agent Desk」(ChatModeRender.surround.desk):
 *  - canvas:对话里画好的图、拍好的片子收进这条对话的画布,第一件出来时把「作品」放上 Desk 并钉住;当场做出来的那一次把 Desk 展开,每条对话只有一次。
 *  - storyboard:有了分镜、或 Agent 改了分镜,把画分镜的视图换到「作品」那一格,不展开。
 * 用户换过那一格之后宿主不再替他换(deskPlan 的 'mode' 动作认 by 记号)。放过没有、展开过没有按会话记在本机。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getView, subscribeViews, useWorkspace } from '@lcl/engine'
import { useApp } from '../../stores/appStore'
import { creationTools, type WorksEntry } from '../../components/InlineFiles'
import { registerMessages } from '../../i18n'
import type { DisplayFile, UiMessage } from '../../types'
import type { ModeDesk } from './useModeRender'
import { STORYBOARD_TOOL, type SessionVideos } from './videoTickets'

registerMessages({
  'modeDesk.storyboard': { zh: '分镜 · {n} 个镜头', en: 'Storyboard · {n} shots' },
  'modeDesk.storyboardOne': { zh: '分镜 · 1 个镜头', en: 'Storyboard · 1 shot' },
})

export const WORKS_VIEW = 'chat-works'

/** 这条对话的 Desk 做过什么:works / board = 放过了,opened = 自动展开那一次已经用掉(自己展开过也算)。 */
export interface DeskMemory { works?: true; board?: true; opened?: true }
const memoryKey = (sessionId: string): string => `tangu.modeDesk.${sessionId}`
const memory = new Map<string, DeskMemory>()
export function deskMemory(sessionId: string): DeskMemory {
  const known = memory.get(sessionId)
  if (known) return known
  let read: DeskMemory = {}
  try {
    const raw = localStorage.getItem(memoryKey(sessionId))
    if (raw) {
      const v = JSON.parse(raw)
      read = { ...(v?.works ? { works: true } : {}), ...(v?.board ? { board: true } : {}), ...(v?.opened ? { opened: true } : {}) }
    }
  } catch { read = { works: true, board: true, opened: true } } // 读不懂 = 不知道:当都做过,不去动用户的 Desk
  memory.set(sessionId, read)
  return read
}
export function noteDesk(sessionId: string, patch: DeskMemory): void {
  const old = deskMemory(sessionId), next = { ...old, ...patch }
  if (old.works === next.works && old.board === next.board && old.opened === next.opened) return
  memory.set(sessionId, next)
  try { localStorage.setItem(memoryKey(sessionId), JSON.stringify(next)) } catch { /* 存储用不了时只在这次运行里记 */ }
}
/** 仅测试用。 */
export const resetModeDesk = (): void => memory.clear()

/** 打开对话那一刻已经有的东西。之后多出来、而且是在跑的时候多出来的,才算当场做出来的。 */
export interface DeskBase { keys: ReadonlySet<string>; last: string; edits: number }
export const deskBase = (messages: readonly UiMessage[]): DeskBase => ({
  keys: new Set(creationTools.chatWorks(messages).map((x) => x.key)), last: messages[messages.length - 1]?.id ?? '', edits: storyboardEdits(messages),
})
/** 往前翻出来的旧图不算:只看打开那一刻最后一条及之后的消息。 */
export function madeNow(base: DeskBase, messages: readonly UiMessage[]): boolean {
  const at = messages.findIndex((m) => m.id === base.last)
  return creationTools.chatWorks(messages.slice(Math.max(0, at))).some((x) => !base.keys.has(x.key))
}
export const storyboardEdits = (messages: readonly UiMessage[]): number =>
  messages.reduce((n, m) => n + (m.toolEvents || []).filter((e) => e.name === STORYBOARD_TOOL && e.done && !e.isError).length, 0)

export interface ModeDeskInput {
  sessionId: string | null
  desk: ModeDesk | null
  /** 这块聊天能不能管这件事(主区、桌面、不是只看)。 */
  on: boolean
  /** 主区此刻显示的就是它。 */
  front: boolean
  /** Desk 这会儿摆得出来(没被设置关掉、没被形象插件占着、画布和审阅没开着、对话列够宽)。 */
  reachable: boolean
  title: string
  messages: readonly UiMessage[]
  loading: boolean
  running: boolean
  videos: Pick<SessionVideos, 'tickets' | 'board' | 'listed'>
}
export interface ModeDeskState {
  works: WorksEntry | null
  /** 没有 = 这条对话没有读得出来的分镜,或模式没声明。 */
  storyboard: { shots: number; cards: ReadonlySet<string>; open(): void } | null
}

/** 刚停下的那一下还算在跑:最后一张图常和结束一起到。 */
const JUST_RAN_MS = 5000
const RETRY_MS = 61_000, RETRIES = 3

type Works = ReturnType<typeof creationTools.chatWorks>
const workOf = (outputs: Works, file: DisplayFile): Works[number] | undefined =>
  outputs.find((x) => x.file === file || (!!file.path && x.file.path === file.path && (x.file.sourceSessionId ?? '') === (file.sourceSessionId ?? '')))

export function useModeDesk({ sessionId, desk, on, front, reachable, title, messages, loading, running, videos: { tickets, board, listed } }: ModeDeskInput): ModeDeskState {
  const known = useSyncExternalStore(subscribeViews, () => `${!!getView(WORKS_VIEW)}|${desk?.storyboard ? !!getView(desk.storyboard) : false}`)
  const sid = on && desk ? sessionId : null
  const canvas = !!sid && !!desk?.canvas && known.startsWith('true')
  const storyView = sid && desk?.storyboard && known.endsWith('true') ? desk.storyboard : null
  const takes = useApp((s) => !!s.desktopConfig?.agentDeskEnabled)
  const mode = useApp((s) => (sid ? s.deskBySession[sid]?.mode : undefined))
  const outputs = useMemo(() => (canvas ? creationTools.chatWorks(messages) : []), [canvas, messages])
  const clips = useMemo(() => (canvas ? creationTools.chatClips(tickets) : []), [canvas, tickets])
  const signature = [...outputs, ...clips].map((x) => x.key).join('\n')
  const [retried, setRetried] = useState({ sid, n: 0 })
  const retry = retried.sid === sid ? retried.n : 0

  const base = useRef<{ sid: string; at: DeskBase } | null>(null)
  if (base.current && base.current.sid !== sid) base.current = null
  const owed = useRef<string | null>(null) // 哪条对话有一件当场做出来的作品还没进 Desk
  // 打开对话后第一次读到单子列表时已经拍好的片子,不为它们展开。片子拍好时回合早已结束,不能像图片那样按回合在不在跑来判断,只看比这份名单多出了谁
  const clipBase = useRef<{ sid: string; keys: ReadonlySet<string> } | null>(null)
  if (clipBase.current && clipBase.current.sid !== sid) clipBase.current = null
  const ranAt = useRef(0)
  const ranIn = useRef(sid)
  if (ranIn.current !== sid) { ranIn.current = sid; ranAt.current = 0 }
  if (running) ranAt.current = Date.now()
  const now = useRef({ front, reachable, title, outputs, clips })
  now.current = { front, reachable, title, outputs, clips }

  // 展开过就算用掉了那一次:之后收起,不再替他展开
  useEffect(() => { if (sid && mode === 'open') noteDesk(sid, { opened: true }) }, [sid, mode])
  useEffect(() => {
    if (sid && !base.current && !loading && messages.length) base.current = { sid, at: deskBase(messages) }
  }, [sid, loading, messages])

  useEffect(() => {
    if (sid && canvas && listed && !clipBase.current) clipBase.current = { sid, keys: new Set(now.current.clips.map((x) => x.key)) }
    const { outputs, clips } = now.current
    if (!sid || !canvas || loading || (!outputs.length && !clips.length)) return
    if (clipBase.current && clips.some((x) => !clipBase.current!.keys.has(x.key))) {
      owed.current = sid
      clipBase.current = { sid, keys: new Set(clips.map((x) => x.key)) }
    }
    if (base.current && Date.now() - ranAt.current < JUST_RAN_MS && madeNow(base.current.at, messages)) owed.current = sid
    let alive = true, timer: number | undefined
    void Promise.all([
      creationTools.collectWorks(sid, outputs, now.current.title, retry > 0),
      clips.length ? creationTools.collectClips(sid, clips, now.current.title, retry > 0) : null,
    ]).then(async (got) => {
      const errors = got.flatMap((x) => x?.errors ?? []), waiting = got.some((x) => x?.waiting)
      const there = got.some((x) => x?.boardId) && await creationTools.hasWorks(sid)
      if (!alive) return
      if ((errors.length || waiting) && retry < RETRIES) timer = window.setTimeout(() => setRetried({ sid, n: retry + 1 }), RETRY_MS)
      if (!there) return
      const store = useApp.getState()
      if (!deskMemory(sid).works) {
        if (!store.deskShowMode(sid, { type: WORKS_VIEW }, { place: true })) return
        noteDesk(sid, { works: true })
      }
      if (owed.current !== sid) return
      owed.current = null
      const onDesk = useApp.getState().deskBySession[sid]?.items.some((x) => x.view?.type === WORKS_VIEW)
      if (deskMemory(sid).opened || !onDesk || !now.current.front || !now.current.reachable || store.humanDeskBySession[sid]?.open) return
      noteDesk(sid, { opened: true })
      store.deskShowMode(sid, { type: WORKS_VIEW }, { open: true })
    })
    return () => { alive = false; clearTimeout(timer) }
  }, [sid, canvas, loading, signature, takes, retry, !!listed]) // eslint-disable-line react-hooks/exhaustive-deps

  const shots = storyView && board && 'shots' in board ? board.shots : null
  const count = shots?.length ?? 0
  const edits = useMemo(() => (storyView ? storyboardEdits(messages) : 0), [storyView, messages])
  useEffect(() => {
    if (!sid || !storyView || loading || !count) return
    const live = !!base.current && edits > base.current.at.edits
    const done = deskMemory(sid)
    if (done.board && !live) return
    // 第一次有分镜:打开旧对话时不把已经摆着的「作品」换下去
    if (!useApp.getState().deskShowMode(sid, { type: storyView }, { place: !done.works && !done.board, keep: !live && !!done.works && !running })) return
    noteDesk(sid, { board: true })
    if (base.current) base.current.at = { ...base.current.at, edits }
  }, [sid, storyView, loading, count, edits, takes]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 用户点的:Desk 摆得出来就进 Desk(收着就展开),否则在标签页里打开。 */
  const show = useCallback((type: string): void => {
    if (!sid) return
    if (now.current.reachable && useApp.getState().deskShowMode(sid, { type }, { place: true, show: true, open: true })) return
    const ws = useWorkspace.getState()
    const there = ((ws.api?.panels ?? []) as { id: string; params?: { __type?: string; __loc?: string; sessionId?: unknown } }[])
      .find((p) => p.params?.__type === type && p.params.sessionId === sid && (p.params.__loc ?? 'main') === 'main')
    if (there) ws.activateLeaf(there.id)
    else ws.openView(type, { sessionId: sid }, 'main', { newTab: true })
  }, [sid])
  const works = useMemo<WorksEntry | null>(() => (sid && canvas ? {
    sid,
    has: (file: DisplayFile) => !!workOf(now.current.outputs, file),
    open: async (file: DisplayFile) => {
      const mine = workOf(now.current.outputs, file)
      if (!mine) return false
      await creationTools.collectWorks(sid, [mine], now.current.title)
      if (!await creationTools.selectWork(sid, mine.key)) return false
      noteDesk(sid, { works: true, opened: true })
      show(WORKS_VIEW)
      return true
    },
  } : null), [sid, canvas, show])
  const cardKey = shots?.flatMap((x) => x.cards).join('\n') ?? ''
  const storyboard = useMemo(() => (storyView && count ? { shots: count, cards: new Set(cardKey ? cardKey.split('\n') : []), open: () => show(storyView) } : null), [storyView, count, cardKey, show])
  return { works, storyboard }
}
