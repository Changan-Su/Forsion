import { create } from 'zustand'
import type { SessionRecord } from '../types'
import type { BtwSeed } from '@tangu/ui/views/chat2/btwStore'
import { inheritChildRows } from '../services/engine/targets'

export interface ChildChatTarget {
  id: string
  title: string
  sessionId?: string
  runId?: string
  slug?: string
  task?: string
  /** 顺便问(10-18 挂点统一:和子会话开在同一块面板里,一次只开一个)。 */
  aside?: BtwSeed
  /** 不是这个会话的子会话(聊天里点到的别的会话,12-19「随用随走」):只是借小窗看一眼 / 回一句。
   *  不继承父会话的引擎路由(按它自己的绑定走),也不建任何关系;小窗头上多一个「进入完整会话」。 */
  peer?: boolean
}

/** Child selection belongs to its parent. Opening it never changes the main session. */
export const useChildChat = create<{
  selected: Record<string, ChildChatTarget | undefined>
  sessions: Record<string, SessionRecord>
  remember(session: SessionRecord): void
  open(parentId: string, child: ChildChatTarget): void
  close(parentId: string): void
}>((set) => ({
  selected: {},
  sessions: {},
  remember: (session) => set((s) => ({ sessions: { ...s.sessions, [session.id]: session } })),
  open: (parentId, child) => {
    // P1-K6 S4:子会话(@讨论 / 团队成员 / Historian 辅助)在父会话那台引擎上 → 路由跟父会话走(先绑再露给视图,视图立刻按它发请求)。
    // 绑不上(那台报来的 id 撞上本端会话 / 已在别处,R-16)→ 不打开:否则视图会拿这个 id 去读写别处的会话。
    // peer(别的会话,不是子会话)不走这一步:它有自己的位置,硬绑到父会话那台会把路由改错。
    if (child.sessionId && !child.peer && !inheritChildRows([child], parentId).length) return
    set((s) => ({ selected: { ...s.selected, [parentId]: child } }))
  },
  close: (parentId) => set((s) => ({ selected: { ...s.selected, [parentId]: undefined } })),
}))

/** 能挂迷你会话小窗的聊天视图(12-19「随用随走」第 6 项):聊天以外的入口(动态浮层里的会话条目)没有 SessionPeekHost,
 *  按这张登记表找一块**正显示着**的聊天来挂。登记的是 ChatView 的根节点和它的会话;藏起来的 Space、Mini、手机、子会话小窗、
 *  动态里内嵌的那块回复对话都不登记 / 量不到尺寸 —— 找不到就返回 null,调用方照旧整页打开。几块都看得见(分屏)取最后登记的那块。 */
const peekHosts = new Map<HTMLElement, string>()
export function registerPeekHost(el: HTMLElement, sessionId: string): () => void {
  peekHosts.set(el, sessionId)
  return () => { if (peekHosts.get(el) === sessionId) peekHosts.delete(el) }
}
export function visiblePeekHost(): string | null {
  let found: string | null = null
  for (const [el, id] of peekHosts) if (el.isConnected && el.getClientRects().length > 0) found = id
  return found
}
