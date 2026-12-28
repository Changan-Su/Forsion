import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, ChevronRight, Loader2, Maximize2, MessageSquare, X } from 'lucide-react'
import type { Leaf } from '@lcl/engine/types'
import { listActiveRuns } from '../../services/agentRunService'
import { useApp } from '../../stores/appStore'
import { AgentAvatar } from '../../components/AgentAvatar'
import { recordToUi } from '../../tangu/store/tanguSlice'
import { useChildChat } from '../../stores/childChatStore'
import { getBackgroundSessions, getSessionDetail, listMessages, openTeamMemberSession, type BackgroundSessionInfo } from '../../services/backendService'
import { inheritBinding, inheritChildRows, refForSession, targetForSession } from '../../services/engine/targets'
import { registerMessages, useI18n } from '../../i18n'
import { ChatView } from '../ChatView'
import { useDeskGrip, useExpandedDeskWidth } from './AgentDesk'
import { RanOnChip } from '../../components/DelegateModel'
import { subChatRows, type SubChatRow } from './subChatRows'
import { BtwPanel } from './BtwPanel'
import { agentName, agentNames } from '../../agentName'
import { openSession } from '../../sessionNav'
import { displaySessionTitle } from '../../sessionTitle'
import './childChat.css'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

registerMessages({
  'childchat.title': { zh: '子会话', en: 'Child conversation' },
  'childchat.hint': { zh: '消息仅发送给这个子会话，保留与主会话的关联。', en: 'Messages stay in this child conversation, linked to the main conversation.' },
  'childchat.notStarted': { zh: '正在打开成员子会话…', en: 'Opening the member’s conversation…' },
  'childchat.legacy': { zh: '这条旧子任务没有保存独立会话。新任务会保留完整记录。', en: 'This older task has no saved child conversation. New tasks retain their full history.' },
  'childchat.retry': { zh: '重新载入', en: 'Reload' },
  'childchat.doneMore': { zh: '已完成 {n} 个', en: '{n} finished' },
  'childchat.doneLess': { zh: '收起已完成', en: 'Hide finished' },
  // 12-19「随用随走」:聊天里点到的别的会话(不是子会话)也开在这块小窗里
  'childchat.peer': { zh: '会话', en: 'Conversation' },
  'childchat.peerHint': { zh: '在这里回复会发到这个会话，眼前的对话不变。', en: 'Replies here go to this conversation. The one you’re in stays as it is.' },
  'childchat.openFull': { zh: '进入完整会话', en: 'Open full conversation' },
})

/** 委派给具名 Agent 的子会话标题就是它的 name(引擎 label = def.name),按名反查头像 —— 同 ChatView 消息头像的口径;
 *  通用子代理 / 头脑风暴座位查不到,仍画 Bot(Bot 专属 Tangu 本体)。团队成员行直接带 slug。
 *  ponytail: 同名 Agent 取第一个;要精确就让引擎在 subchat 事件里带 agentSlug(旧引擎照样只能按名认)。 */
function SubAgentGlyph({ title, slug, working }: { title: string; slug?: string; working?: boolean }) {
  const def = useApp((s) => s.agentDefs.find((a) => (slug ? a.slug === slug : agentNames(a).includes(title))))
  const url = useApp((s) => (def ? s.agentAvatars[def.slug] : undefined))
  if (!def) return <Bot size={16} />
  return <AgentAvatar name={agentName(def)} url={url} size={18} className={`t2o-bar-avatar${working ? ' is-working' : ''}`} initialClassName="t2o-bar-avatar-text" data-subagent-avatar={def.slug} />
}

/** Both persisted background work and live delegate events appear in the same compact list.
 *  在跑的一律列出;跑完的收进一行「已完成 N 个」(默认收着,点开就地展开)—— 引擎给的是这个会话历来全部子会话(最多 100 条),
 *  全列出来会把进度卡塞满、把计划挤到下面(10-25 用户报)。换会话收回。 */
export function SubChatStatus({ sessionId }: { sessionId: string }) {
  const { t } = useI18n()
  const cfg = useApp((s) => s.cfg)
  const live = useApp((s) => s.subChatsBySession[sessionId])
  // Historian 开着时它的子会话由 HistorianStatus 那一行代表(U-04);合并 / 去重口径见 subChatRows。
  const historianOn = useApp((s) => !!s.specialEnabled.historian)
  const [saved, setSaved] = useState<BackgroundSessionInfo[]>([])
  const [showDone, setShowDone] = useState(false)
  useEffect(() => {
    let disposed = false
    setSaved([])
    setShowDone(false)
    const load = () => void getBackgroundSessions(targetForSession(sessionId), sessionId).then((rows) => {
      const kept = inheritChildRows(rows, sessionId) // S4:子会话跟父会话在同一台上;撞上本端会话 / 别处的行丢掉(R-16)
      if (!disposed) setSaved(kept)
    }).catch(() => {})
    load()
    // P1-K6:父会话在「我的电脑」上时这条轮询走 hub 隧道(吃全局限流),放慢到与 pollSession 同档的 12s(S4 起按会话所在的那台判)
    const timer = setInterval(load, refForSession(sessionId).kind === 'unit' ? 12_000 : 4000)
    return () => { disposed = true; clearInterval(timer) }
  }, [cfg, sessionId])
  const rows = subChatRows(saved, live, historianOn)
  if (!rows.length) return null
  const running = rows.filter((r) => r.streaming)
  const done = rows.filter((r) => !r.streaming)
  const row = (r: SubChatRow) => <button key={r.id} type="button" className="t2o-desk-row" onClick={() => useChildChat.getState().open(sessionId, r)}>
    <SubAgentGlyph title={r.title} working={r.streaming} /><span className="t2o-desk-name" title={r.title}>{r.title}</span>
    {r.model && <RanOnChip model={r.model} />}
    <span className="t2o-desk-activity">{t(r.streaming ? 'teamdesk.status.working' : 'teamdesk.status.done')}</span>
    <ChevronRight size={12} />
  </button>
  return <div className="t2o-team-status" data-subchat-status>
    {running.map(row)}
    {done.length > 0 && <button type="button" className="t2-tsum-more" data-subchat-done aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
      {showDone ? t('childchat.doneLess') : t('childchat.doneMore', { n: done.length })}
    </button>}
    {showDone && done.map(row)}
  </div>
}

export function ChildChatPanel({ parentId }: { parentId: string }) {
  const target = useChildChat((s) => s.selected[parentId])
  const { t } = useI18n()
  // peer 小窗的标题用会话自己的名字(链接别名可能只是「这里」;改名、切语言跟着走),没拿到详情前先用打开时给的
  const peerTitle = useChildChat((s) => (target?.peer && target.sessionId ? s.sessions[target.sessionId]?.title : undefined))
  const shownTitle = target?.peer && peerTitle !== undefined ? displaySessionTitle(peerTitle, t) : target?.title
  const member = useApp((s) => target?.slug ? s.teamWorkBySession[parentId]?.[target.slug] : undefined)
  const sessionId = member?.sessionId || target?.sessionId
  const runId = member?.runId || target?.runId
  const delegateRunning = useApp((s) => (s.subChatsBySession[parentId] || []).some((c) => c.sessionId === sessionId && c.streaming) && !!s.runningBySession[parentId])
  const cfg = useApp((s) => s.cfg)
  // 顺便问缺省窄一档(11-22 方案 A:37%,主对话的代码块别被截);拖过的宽度照旧记住、和子会话共用
  const saved = useApp((s) => s.deskBySession[parentId]?.fraction)
  const fraction = saved ?? (target?.aside ? 0.37 : 0.52)
  const root = useRef<HTMLDivElement>(null)
  const grip = useDeskGrip(parentId, root)
  useExpandedDeskWidth(parentId, root, target?.aside ? fraction : undefined, saved !== undefined)
  const [ready, setReady] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [persistedBusy, setPersistedBusy] = useState(false)
  // 父子会话(start_session)不带 runId:面板开着时子会话又起一轮(send_to_session)也要跟上 —— 列表报 busy 就订它在飞的那一轮(Codex 10-17 #10)
  const listBusy = useApp((s) => !runId && !!sessionId && !!s.sessions.find((x) => x.id === sessionId)?.busy)
  useEffect(() => {
    if (!target?.slug || sessionId) return
    let disposed = false
    setError('')
    void openTeamMemberSession(targetForSession(parentId), parentId, target.slug).then((session) => {
      // S4:成员会话在父会话那台上建;回来的 id 撞上本端会话 / 别处(R-16)→ 不认,当打不开处理
      if (inheritBinding(session.id, parentId) === 'conflict') throw new Error(t('app.cannotCreateSession'))
      if (!disposed) { useChildChat.getState().open(parentId, { ...target, sessionId: session.id }); void useApp.getState().hydrateTeamWork(parentId) }
    }).catch((e) => { if (!disposed) setError(String(e.message || e)) })
    return () => { disposed = true }
  }, [cfg, parentId, target?.slug, sessionId, retry])
  useEffect(() => {
    setReady(''); setError(''); setPersistedBusy(false)
    if (!sessionId) return
    let disposed = false
    void getSessionDetail(targetForSession(sessionId), sessionId).then(async (session) => {
      if (disposed) return
      setPersistedBusy(!!session.delegate_running)
      useChildChat.getState().remember(session)
      // Keep hidden sessions out of the main list; their configuration is still shared with ChatView.
      useApp.setState((s) => ({ configBySession: { ...s.configBySession, [sessionId]: { ...session.agent_config, ...s.configBySession[sessionId] } } }))
      await useApp.getState().loadSessionHistory(sessionId)
      if (!disposed) setReady(sessionId)
    }).catch((e) => { if (!disposed) setError(String(e.message || e)) })
    return () => { disposed = true }
  }, [cfg, sessionId, retry])
  useEffect(() => {
    if (!sessionId || !persistedBusy) return
    let disposed = false
    const timer = setInterval(() => void getSessionDetail(targetForSession(sessionId), sessionId).then((s) => {
      if (!disposed && !s.delegate_running) {
        void listMessages(targetForSession(sessionId), sessionId).then((records) => {
          if (disposed) return
          useApp.setState((state) => {
            const restored = records.map((r) => recordToUi(r, undefined, (slug) => agentName(state.agentDefs.find((a) => a.slug === slug))))
            const ids = new Set(restored.map((m) => m.id))
            return { messagesBySession: { ...state.messagesBySession, [sessionId]: [...restored, ...(state.messagesBySession[sessionId] || []).filter((m) => !ids.has(m.id))].sort((a, b) => a.timestamp - b.timestamp) } }
          })
          setPersistedBusy(false)
        }).catch(() => {})
      }
    }).catch(() => {}), 1500)
    return () => { disposed = true; clearInterval(timer) }
  }, [cfg, sessionId, persistedBusy])
  // Team members can activate again while their panel remains open. Subscribe to that new run too.
  useEffect(() => {
    if (!sessionId || !(runId || listBusy) || ready !== sessionId) return
    let disposed = false
    void listActiveRuns(targetForSession(sessionId), sessionId).then((runs) => {
      if (disposed) return
      const run = runs.find((r) => (!runId || r.id === runId) && (r.status === 'running' || r.status === 'queued'))
      if (!run?.assistant_message_id) return
      const mid = run.assistant_message_id
      useApp.setState((s) => {
        const messages = s.messagesBySession[sessionId] || []
        return messages.some((m) => m.id === mid) ? {} : { messagesBySession: { ...s.messagesBySession, [sessionId]: [...messages, { id: mid, role: 'assistant', content: '', status: 'streaming', timestamp: Date.now() }] } }
      })
      useApp.getState().subscribeRun(sessionId, run.id, mid)
    }).catch(() => {})
    return () => { disposed = true }
  }, [cfg, sessionId, runId, ready, listBusy])
  const leaf = useMemo<Leaf>(() => ({
    id: `child-chat:${parentId}:${sessionId}`, type: 'child-chat', loc: 'right', params: {},
    setTitle: () => {}, setParams: () => {}, close: () => useChildChat.getState().close(parentId),
  }), [parentId, sessionId])
  if (!target) return null
  // 顺便问开在同一块面板里(10-18 挂点统一):一次只开一个,开着子会话再点顺便问就换成顺便问
  if (target.aside) {
    return <div ref={root} className="agent-desk open child-chat-panel" data-team-desk="panel" data-aside-panel="" style={{ '--desk-w': `${fraction * 100}%` } as React.CSSProperties}>
      <div className="agent-desk-grip" onPointerDown={grip} />
      <div className="agent-desk-inner">
        {/* 头由面板自己画成一行(标题 + 段落胶囊 + ＋ + ✕,11-22 方案 A) */}
        <BtwPanel key={target.aside.nonce} seed={target.aside} chrome="own" onClose={leaf.close} />
      </div>
    </div>
  }
  return <div ref={root} className="agent-desk open child-chat-panel" data-team-desk="panel" data-peek-session={target.peer ? sessionId : undefined} style={{ '--desk-w': `${fraction * 100}%` } as React.CSSProperties}>
    <div className="agent-desk-grip" onPointerDown={grip} />
    <div className="agent-desk-inner">
      <div className="agent-desk-head">
        {target.peer ? <MessageSquare size={16} /> : <SubAgentGlyph title={target.title} slug={target.slug} />}
        <strong className="agent-desk-title" title={shownTitle}>{shownTitle}</strong><span className="agent-desk-note">{t(target.peer ? 'childchat.peer' : 'childchat.title')}</span>
        {/* 进入完整会话 = 原来点链接的整页打开;先收起小窗,否则回到这段对话时它还开着 */}
        {target.peer && sessionId && <button className="icon-btn" data-peek-open-full aria-label={t('childchat.openFull')} title={t('childchat.openFull')} onClick={() => { leaf.close(); openSession(sessionId) }}><Maximize2 size={15} /></button>}
        <button className="icon-btn" aria-label={t('teamdesk.collapse')} onClick={leaf.close}><X size={16} /></button>
      </div>
      <div className="child-chat-hint">{t(target.peer ? 'childchat.peerHint' : 'childchat.hint')}</div>
      {error ? <div className="child-chat-placeholder" role="alert">{error}<button onClick={() => setRetry((v) => v + 1)}>{t('childchat.retry')}</button></div>
        : !sessionId ? <div className="child-chat-placeholder">{t(target.slug ? 'childchat.notStarted' : 'childchat.legacy')}</div>
          : ready !== sessionId ? <div className="child-chat-placeholder"><Loader2 className="spin" size={18} /></div>
            // teamSessionId:Team Desk 成员行打开的就是本团队的成员工作会话(= 引擎核实成员身份用的父链接),ChatView 据此让审批药丸跟团队档
            : <ChatView key={sessionId} leaf={leaf} params={{ followActive: false, sessionId, childSurface: true, readOnly: delegateRunning || persistedBusy, teamSessionId: target.slug ? parentId : undefined }} />}
    </div>
  </div>
}
