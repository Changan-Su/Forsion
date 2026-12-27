import { useEffect, useRef } from 'react'
import { currentAuthGeneration, useApp } from '../stores/appStore'
import { historyReadState, sessionReachable } from '../tangu/store/tanguSlice'
import { tanguDelegatedAdmin } from '../tangu/delegatedRole'
import { targetKeyOf, useComposerRef } from '../services/engine/targets'
import { useTargetHealth } from '../services/engine/health'

/**
 * 对话页打开一条会话时读它的历史。会话所在的引擎还没连上时 loadSessionHistory 直接返回，等连上后在这里补读。
 * 窗口连上时自己只读当前会话，钉在标签页、分屏或新窗口里的那条只能靠这里。
 *
 * 读到一次就算完：之后断线重连不重读，也不再清一次未读。没读到的（没连上、途中换号或会话改指另一台电脑、读失败）
 * 等下一次连接变化再读，读失败只提示第一次。
 */
export function useSessionHistory(sessionId: string | null | undefined, preserveUnread: boolean, watchRuns = false): void {
  const target = targetKeyOf(useComposerRef(sessionId))
  const connState = useApp((s) => s.connState)
  const health = useTargetHealth((s) => s.byKey[target]?.state)
  const pending = useRef<{ account: number; home: boolean; failed?: boolean } | null>(null)

  const read = (id: string, retry: boolean): void => {
    const claim = pending.current
    const before = historyReadState(id).connection
    const tried = sessionReachable(useApp.getState(), id)
    void useApp.getState().loadSessionHistory(id, retry ? { preserveUnread, quiet: claim?.failed ? 'all' : 'missing' } : { preserveUnread }).then(() => {
      if (!claim || pending.current !== claim) return
      const { loaded, connection } = historyReadState(id)
      if (loaded) pending.current = null
      // 读的途中连接变了，那次结果作废；新连接可能已经就绪，不会再有变化来触发，当场再读
      else if (connection !== before) catchUp(id)
      else if (tried) claim.failed = true
    })
  }
  const catchUp = (id: string): void => {
    const missed = pending.current
    if (!missed || !sessionReachable(useApp.getState(), id)) return
    if (tanguDelegatedAdmin()) return // 委托管理员的窗口连上后不读会话
    // 期间换了账号：只有本机托管引擎上的会话不属于账号，仍然补读；其余是上个账号的，不向新账号要
    const local = missed.home && historyReadState(id).home && useApp.getState().desktopMode === 'managed'
    if (missed.account !== currentAuthGeneration() && !local) { pending.current = null; return }
    read(id, true)
  }

  useEffect(() => {
    if (!sessionId) return
    pending.current = { account: currentAuthGeneration(), home: target === 'home' }
    read(sessionId, false)
    return () => { pending.current = null }
    // target 只取打开那一刻的；它后来变了走下面的补读，不算重新打开
  }, [sessionId, preserveUnread])

  // The main window polls only its active chat. Pinned and Mini chats can outlive that selection.
  useEffect(() => {
    if (!watchRuns || !sessionId || tanguDelegatedAdmin()) return
    const scope = historyReadState(sessionId).connection
    let checking = false
    const check = () => {
      const s = useApp.getState()
      if (checking || s.runningBySession[sessionId]) return
      const starting = s.runControlBySession[sessionId]?.starting
      if ((s.stoppingBySession[sessionId] || starting) && !starting?.discovered) return
      const history = historyReadState(sessionId)
      if (!history.loaded || history.connection !== scope || !sessionReachable(s, sessionId)) return
      checking = true
      void s.attachSessionRuns(sessionId).finally(() => { checking = false })
    }
    check()
    const timer = setInterval(check, target === 'home' ? 4000 : 12000)
    return () => clearInterval(timer)
  }, [watchRuns, sessionId, target, connState, health])

  const opened = useRef<string | null>(null)
  useEffect(() => {
    // 挂载或换会话的那一轮，上面已经读过
    const key = `${sessionId}:${preserveUnread}`
    if (opened.current !== key) { opened.current = key; return }
    if (sessionId) catchUp(sessionId)
  }, [sessionId, preserveUnread, target, connState, health])
}
