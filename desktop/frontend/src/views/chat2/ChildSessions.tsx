/**
 * 对话里的子会话(方案「子会话与任务卡」2026-10-17,第一轮 B):
 *  - ChildSessionsBlock:开出子会话的那条回答下面一块,每个子会话一行(标题 · 状态 · 最后一句),点开走右侧子会话面板,⌘ 开新标签;
 *    在等你的那行给「去回复」「让 Tangu 回答」。数据全从会话列表来(引擎列表接口带 busy / awaiting_user),不另起轮询。
 *  - ChildUpdateLine:引擎落库的 <child_sessions_update> 用户行(子会话结果送回主会话)对人画成一行系统行,不摆成用户气泡。
 *  - ForkBlock(方案「Chat 画布分支」10-18 第二轮「挂点统一」):一条回答下面一块「从这里分出 N」,分支 / 顺便问 / 子会话一行一个
 *    (行就是上面子会话那一行的样子)。点分支 = 主区就地换成那一支(⌘ 开新标签);点顺便问 / 子会话 = 右边那块子会话面板。
 *  - ChildFromLine:子会话顶上「来自 主会话」;分支顶上「从 X 分出」。
 *  - SessionMessageLine:引擎落库的 <session_message> 用户行(子会话发给主会话 / 兄弟之间,10-28)画成一行系统行 + 正文,不摆成用户气泡;
 *    树外的会话发来的(relation=peer,11-08)头行换说法,下面多一行「不是你说的」。
 *  - HandoffBlock:hand_off_task 把手头的活挪出去的会话(11-08「另起话题」),过程行下面单独一小块,不进 ForkBlock。
 */
import React, { createContext, useContext, useEffect, useState, type RefObject } from 'react'
import { ChevronRight, CornerDownRight, CornerUpLeft, Cpu, GitBranch, MessageCircleQuestion, MessageSquare, RotateCcw, ShieldCheck, Sparkles, Split } from 'lucide-react'
import type { SessionRecord, ToolEvent } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { useApp } from '../../stores/appStore'
import { useSessionAttention } from '../../stores/attentionStore'
import { useChildChat } from '../../stores/childChatStore'
import { listMessages, retryChildSession, type SavedAside } from '../../services/backendService'
import { failureWhyKey } from '../../services/engine/messages'
import { isRunErrorKind, type RunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'
import { inheritChildRows, targetForSession } from '../../services/engine/targets'
import { openSession, peekSession } from '../../sessionNav'
import { SessionPeekHost } from '../../components/ChatWikiLink'
import { registerMessages, useI18n } from '../../i18n'
import { displaySessionTitle } from '../../sessionTitle'
import { catalogStatusOf, modelNameById } from '../../components/ModelPill'
import { StatusMark } from './AttentionDot'
import { rowStatus, sessionRow, type RowStatus } from './sessionTree'
import { useIsAgentDm } from './dm'
import { openBtw, useBtw } from './btwStore'
import { splitRelay } from './btwRelay'

registerMessages({
  'childs.head': { zh: '子会话', en: 'Child sessions' },
  'childs.allBack': { zh: '都回来了', en: 'All back' },
  'childs.waitingN': { zh: '{n} 个在等你', en: '{n} waiting for you' },
  'childs.pending': { zh: '都回来后我接着做', en: 'I’ll continue when they’re back' },
  'childs.st.run': { zh: '在跑', en: 'Running' },
  'childs.st.wait': { zh: '等你回复', en: 'Waiting for you' },
  'childs.st.done': { zh: '做完了', en: 'Finished' },
  'childs.st.queued': { zh: '排队中', en: 'Queued' },
  'childs.st.failed': { zh: '失败', en: 'Failed' },
  'childs.retry': { zh: '重试', en: 'Retry' },
  'childs.retryFailed': { zh: '没能重试：{e}', en: 'Couldn’t retry: {e}' },
  'childs.upd.failedWhy': { zh: '{title} 失败了：{why}', en: '{title} failed: {why}' },
  'childs.reply': { zh: '去回复', en: 'Reply' },
  'childs.letAnswerMsg.dm': { zh: '后台任务「{title}」在等回答，你替我回答它吧。', en: 'The background task "{title}" is waiting for an answer. Please answer it for me.' },
  'childs.letAnswer': { zh: '让 Tangu 回答', en: 'Let Tangu answer' },
  'childs.letAnswerMsg': { zh: '子会话「{title}」在等回答，你替我回答它吧。', en: 'The child session "{title}" is waiting for an answer. Please answer it for me.' },
  'childs.update': { zh: '子会话回来了', en: 'Child sessions are back' },
  'childs.update.dm': { zh: '后台任务有消息了', en: 'Background task update' },
  'childs.upd.finished': { zh: '{title} 做完了', en: '{title} finished' },
  'childs.upd.waiting_for_user': { zh: '{title} 在等回答', en: '{title} is waiting for an answer' },
  'childs.upd.failed': { zh: '{title} 出错了', en: '{title} failed' },
  'childs.upd.stopped': { zh: '{title} 被停下了', en: '{title} was stopped' },
  'childs.from': { zh: '来自', en: 'From' },
  'childs.fromBrief': { zh: '第一条是它写的简报，做完会把结果送回去', en: 'The first message is its brief; results go back there when done' },
  'fork.head': { zh: '从这里分出', en: 'From here' },
  'fork.branch': { zh: '分支', en: 'Branch' },
  'fork.aside': { zh: '顺便问', en: 'Aside' },
  'fork.branchFrom': { zh: '从', en: 'Branched from' },
  'fork.branchFromTail': { zh: '分出 · 分叉之前的对话和它一样', en: '· the conversation up to the fork is the same' },
  'childs.pill.run': { zh: '{n} 个在跑', en: '{n} running' },
  'childs.pill.wait': { zh: '{n} 个等你', en: '{n} need you' },
  'childs.pill.waitOne': { zh: '{n} 个等你', en: '{n} needs you' },
  'childs.pill.title': { zh: '回到子会话', en: 'Back to child sessions' },
  'childs.head.dm': { zh: '后台任务', en: 'Background tasks' },
  'childs.pill.title.dm': { zh: '回到后台任务', en: 'Back to background tasks' },
  'sessmsg.from': { zh: '{title} 发来消息', en: 'Message from {title}' },
  'sessmsg.fromPeer': { zh: '另一个会话「{title}」发来消息', en: 'Message from another session, “{title}”' },
  'sessmsg.peerNote': { zh: '不是你说的 · 这一轮的审批档不会比发消息那边松', en: 'Not from you · this turn’s approval level is never looser than the sender’s' },
  'handoff.head': { zh: '手头的活挪到了这里', en: 'The unfinished task moved here' },
  'handoff.note': { zh: '做完在这里留一行，不打断这边', en: 'It leaves a line here when done; it won’t interrupt this chat' },
})

export { CHILD_UPDATE_OPEN, SESSION_MESSAGE_OPEN } from './machineRows'
const ID_RE = /\(id ([0-9a-f-]{36})\)/i

/** 这条回答里某个工具成功开出的会话 id(工具结果里的 `(id …)`)。 */
function sessionIdsOf(events: ToolEvent[] | undefined, tool: string): string[] {
  const out: string[] = []
  for (const e of events || []) {
    if (e.name !== tool || !e.done || e.isError) continue
    const m = ID_RE.exec(e.result || '')
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** 这条回答里 start_session 成功开出的子会话 id。只认 start_session:hand_off_task 挪出去的不进「从这里分出」,另画一块(HandoffBlock)。 */
export function childIdsOf(events: ToolEvent[] | undefined): string[] {
  return sessionIdsOf(events, 'start_session')
}

/** 这条回答里 hand_off_task 把手头的活挪进去的会话 id(方案「会话互通升级」11-08:另起话题)。 */
export function handoffIdsOf(events: ToolEvent[] | undefined): string[] {
  return sessionIdsOf(events, 'hand_off_task')
}

const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
/** <child_sessions_update> 里每个 <child id title status>(引擎 services/childSessions.ts 写的)。
 *  失败的那条元素里第一行是 `Failed (<类别>): <原文一行>`(11-23 起;不加属性,旧桌面照样认得出这一行) → failure。 */
export function parseChildUpdate(content: string): Array<{ id: string; title: string; status: string; failure?: { kind: RunErrorKind; error: string } }> {
  return [...content.matchAll(/<child id="([^"]*)" title="([^"]*)" status="([a-z_]+)">(?:\nFailed \(([a-z_]+)\): ([^\n]*))?/g)].map((m) => ({
    id: unescape(m[1]), title: unescape(m[2]), status: m[3],
    ...(m[3] === 'failed' && m[4] ? { failure: { kind: isRunErrorKind(m[4]) ? m[4] : 'other' as RunErrorKind, error: m[5] || '' } } : {}),
  }))
}

const refreshList = (): void => { const st = useApp.getState(); if (st.cfg) void st.refreshSessions(st.cfg).catch(() => {}) }

/** 有子会话在通道闸前排队时,每 5 秒拉一次会话列表(排队通常几秒就过去,不刷会一直停在「排队中」);没人排队不轮询。 */
function useQueuedRefresh(anyQueued: boolean): void {
  useEffect(() => {
    if (!anyQueued) return
    const id = setInterval(refreshList, 5000)
    return () => clearInterval(id)
  }, [anyQueued])
}

/** 父会话里「重试」一个失败的子会话:引擎以主会话的名义再发一轮,做完照常回报。 */
function useRetryChild(parentId: string | undefined, childId: string): { retry: (e?: React.MouseEvent) => void; busy: boolean } {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const retry = (e?: React.MouseEvent): void => {
    e?.stopPropagation()
    if (!parentId || busy) return
    setBusy(true)
    void retryChildSession(targetForSession(parentId), parentId, childId)
      .then(() => refreshList())
      .catch((err: any) => useApp.getState().toast(t('childs.retryFailed', { e: err?.message || String(err) }), true))
      .finally(() => setBusy(false))
  }
  return { retry, busy }
}

/** 最后一句话的摘要(去掉 markdown 记号,一行)。 */
function plain(md: string): string {
  return md.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>|]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 160)
}

function useLastReply(id: string, status: RowStatus, known: boolean): string {
  const [text, setText] = useState('')
  useEffect(() => {
    if (!known || status === 'run') return
    let off = false
    void listMessages(targetForSession(id), id, 6).then((rows) => {
      const last = [...rows].reverse().find((r: any) => r.role === 'model' && r.content)
      if (!off) setText(last ? plain(String(last.content)) : '')
    }).catch(() => {})
    return () => { off = true }
  }, [id, status, known])
  return text
}

/** 模型 id → 显示名:走公共名字规则(modelDisplayName,同输入框药丸)。目录里查不到时 `pr-` 哈希写「已下架的模型」
 *  (目录没读到 / 云端没拉到时写「未知模型」,读失败 ≠ 空),其他原样。 */
export function useModelName(id: string | null | undefined): string {
  const { t } = useI18n()
  const models = useApp((st) => st.modelsResp?.models)
  const status = useApp((st) => catalogStatusOf(st.modelsResp, st.modelsFailed))
  return id ? modelNameById(id, models, t, undefined, status) : ''
}

/** 子会话 / 任务卡上的小芯片:这个会话用的模型(和开它的会话不一样时才画,见 ChildRow)。title 写名字,不放 ID。 */
export function ModelChip({ model }: { model: string }) {
  const name = useModelName(model)
  return <span className="t2-model-chip" data-model={model} title={name}><Cpu size={11} /><span>{name}</span></span>
}

/** fromId:开出它的那个会话(比模型用)。画布里 parentId 是主区开着的那一支(host),不一定是开它的那个。 */
function ChildRow({ parentId, fromId, s, status, onSuggest }: { parentId: string; fromId?: string; s: SessionRecord; status: RowStatus; onSuggest?: (text: string) => void }) {
  const { t } = useI18n()
  const sub = useLastReply(s.id, status, true)
  const title = displaySessionTitle(s.title, t)
  const openerId = fromId || s.parent_session_id || parentId
  const dm = useIsAgentDm(openerId)
  const openerModel = useApp((st) => (st.sessions.find((x) => x.id === openerId) || st.archivedSessions.find((x) => x.id === openerId))?.model_id)
  // 只在两边都知道、且不一样时画:子会话跟着开它的会话用同一个模型是缺省,不必说
  const ownModel = s.model_id && openerModel && s.model_id !== openerModel ? s.model_id : ''
  const peekHost = useContext(SessionPeekHost)
  const open = (e: React.MouseEvent | React.KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey) { openSession(s.id, { newTab: true }); return }
    // 在迷你小窗里看别的会话时(挂点 ≠ 这一行的主会话):小窗就地换成这个子会话;挂到 parentId 下会落在一个没开面板的会话上,
    // 点了没反应,等整页进那个会话时小窗又自己弹出来
    // 路由仍按真实关系核:子会话跟发起它的会话在同一台,绑不上(撞上别处的会话)就不开 —— 同 useChildChat.open 对子会话的那道检查
    if (peekHost && peekHost !== parentId) { if (inheritChildRows([{ sessionId: s.id }], openerId).length) peekSession(peekHost, s.id, title, e); return }
    useChildChat.getState().open(parentId, { id: s.id, sessionId: s.id, title })
  }
  // 排队中 = 在跑、但模型请求在通道闸前等(同一通道撞了限流 / 到了并发上限);失败 = 没在跑、最近一轮失败了(引擎会话列表 last_failure)
  const failed = status !== 'run' && status !== 'wait' && !!s.last_failure
  const label = status === 'run' ? (s.queued ? 'childs.st.queued' : 'childs.st.run') : status === 'wait' ? 'childs.st.wait' : failed ? 'childs.st.failed' : 'childs.st.done'
  const { retry, busy } = useRetryChild(openerId, s.id)
  return (
    <div className="t2-child-row" role="button" tabIndex={0} data-child-session={s.id} data-status={failed ? 'failed' : status === 'run' && s.queued ? 'queued' : status || 'seen'} onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(e) }}>
      <span className="t2-child-lead"><MessageSquare size={15} /></span>
      <span className="t2-child-title">{title}</span>
      {/* 芯片放在状态格里(行是四列 grid,另起一格会把下一行的 grid-column 2/4 挤歪) */}
      <span className={`t2-child-state${status === 'wait' ? ' wait' : failed ? ' failed' : ''}`} title={failed ? s.last_failure!.error : undefined}>{ownModel && <ModelChip model={ownModel} />}{t(label)}<StatusMark status={status} inline /></span>
      <span className="t2-child-chev"><ChevronRight size={13} /></span>
      {failed
        ? <span className="t2-child-sub" title={s.last_failure!.error}>{t(failureWhyKey(s.last_failure!.kind))}</span>
        : sub && status !== 'run' && <span className="t2-child-sub">{sub}</span>}
      {failed && (
        <div className="t2-taskcard-actions t2-child-actions">
          <button type="button" className="primary" disabled={busy} data-testid="child-retry" onClick={retry}><RotateCcw size={12} /> {t('childs.retry')}</button>
        </div>
      )}
      {status === 'wait' && (
        <div className="t2-taskcard-actions t2-child-actions">
          <button type="button" className="primary" onClick={(e) => { e.stopPropagation(); open(e) }}><CornerDownRight size={12} /> {t('childs.reply')}</button>
          {onSuggest && <button type="button" onClick={(e) => { e.stopPropagation(); onSuggest(t(dm ? 'childs.letAnswerMsg.dm' : 'childs.letAnswerMsg', { title })) }}><Sparkles size={12} /> {t('childs.letAnswer')}</button>}
        </div>
      )}
    </div>
  )
}

export function ChildSessionsBlock({ parentId, ids, onSuggest }: { parentId: string; ids: string[]; onSuggest?: (text: string) => void }) {
  const { t } = useI18n()
  const sessions = useApp((s) => s.sessions)
  const running = useApp((s) => s.runningBySession)
  const unread = useApp((s) => s.unread)
  const attention = useSessionAttention()
  const kids = ids.map((id) => sessions.find((x) => x.id === id)).filter((x): x is SessionRecord => !!x)
  useQueuedRefresh(kids.some((k) => k.queued))
  if (!kids.length) return null // 子会话都归档 / 删掉了:块也不留
  const st = kids.map((k) => rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id)))
  const waiting = st.filter((x) => x === 'wait').length
  const allBack = st.every((x) => x !== 'run' && x !== 'wait')
  return (
    <div className="t2-childs" data-child-sessions={kids.length}>
      <div className="t2-childs-head">
        <b>{t('childs.head')}</b><span>{kids.length}</span><span className="grow" />
        <span>{allBack ? t('childs.allBack') : waiting ? t('childs.waitingN', { n: waiting }) : t('childs.pending')}</span>
      </div>
      {kids.map((k, i) => <ChildRow key={k.id} parentId={parentId} fromId={parentId} s={k} status={st[i]} onSuggest={onSuggest} />)}
    </div>
  )
}

/** 分支那一行:点 = 小窗里打开那一支(⌘ 新标签)。状态照会话列表(在跑 / 等你);平时写「分支」。 */
function BranchRow({ s, status }: { s: SessionRecord; status: RowStatus }) {
  const { t } = useI18n()
  const sub = useLastReply(s.id, status, true)
  const peekHost = useContext(SessionPeekHost)
  // 12-19「随用随走」:点 = 右边小窗里看一眼 / 回一句,眼前这支不换;⌘ 新标签;小窗里「进入完整会话」才整页换
  const go = (e: React.MouseEvent | React.KeyboardEvent): void => peekSession(peekHost, s.id, displaySessionTitle(s.title, t), e)
  return (
    <div className="t2-child-row" role="button" tabIndex={0} data-branch-session={s.id} data-status={status || 'seen'} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) go(e) }}>
      <span className="t2-child-lead"><GitBranch size={15} /></span>
      <span className="t2-child-title">{displaySessionTitle(s.title, t)}</span>
      <span className={`t2-child-state${status === 'wait' ? ' wait' : ''}`}>{t(status === 'run' ? 'childs.st.run' : status === 'wait' ? 'childs.st.wait' : 'fork.branch')}<StatusMark status={status} inline /></span>
      <span className="t2-child-chev"><ChevronRight size={13} /></span>
      {sub && status !== 'run' && <span className="t2-child-sub">{sub}</span>}
    </div>
  )
}

/** 存下来的顺便问那一行:标题 = 第一问,下一行 = 最后一个回答;点了在右边那块面板里重开。 */
function AsideRow({ sessionId, aside }: { sessionId: string; aside: SavedAside }) {
  const { t } = useI18n()
  const first = aside.turns[0]
  const last = aside.turns[aside.turns.length - 1]
  const title = useApp((s) => s.sessions.find((x) => x.id === sessionId)?.title)
  const open = (): void => openBtw({ sessionId, title, asideId: aside.id, messageId: aside.message_id || undefined })
  // 右边面板里正开着的就是这一段:垫一层底色,两边对得上(11-22 方案 A)
  const panelOpen = useChildChat((s) => Object.values(s.selected).some((x) => x?.aside?.sessionId === sessionId))
  const current = useBtw((s) => s.anchors[sessionId]?.asideId === aside.id) && panelOpen
  return (
    <div className="t2-child-row" role="button" tabIndex={0} data-aside={aside.id} data-status="seen" aria-current={current || undefined} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open() }}>
      <span className="t2-child-lead"><MessageCircleQuestion size={15} /></span>
      <span className="t2-child-title">{first?.question || t('btw.title')}</span>
      <span className="t2-child-state">{t('fork.aside')}{aside.turns.length > 1 ? ` · ${aside.turns.length}` : ''}</span>
      <span className="t2-child-chev"><ChevronRight size={13} /></span>
      {last?.answer && <span className="t2-child-sub">{plain(splitRelay(last.answer).body)}</span>}
    </div>
  )
}

const NO_ASIDES: SavedAside[] = []
const NO_BRANCHES: SessionRecord[] = []
const forks = new WeakMap<SessionRecord[], Map<string, SessionRecord[]>>()

function branchesOf(rows: SessionRecord[], messageId: string): SessionRecord[] {
  let index = forks.get(rows)
  if (!index) {
    index = new Map()
    for (const row of rows) {
      const id = row.fork_message_id
      if (id == null) continue
      const group = index.get(id)
      if (group) group.push(row)
      else index.set(id, [row])
    }
    for (const group of index.values()) group.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))
    forks.set(rows, index)
  }
  return index.get(messageId) ?? NO_BRANCHES
}

/** 一条回答下面「从这里分出 N」:分支(fork_message_id = 这条)、挂在这条上的顺便问、这条开出的子会话。都没有就不画。
 *  ponytail: 分支只认来源会话里的这条消息;在分支里看,分叉前那几条是复制出来的新 id,兄弟分支不挂在它们下面(画布那一步按时间对齐)。 */
/** 「从这里分出」画在哪:对话页 = 消息里、分支也列;画布卡 = 分支已经是卡,不列;卡里还要挪到正文外面(长卡的正文会被折起,块不能跟着被裁),
 *  所以 inline:false = 消息里不画,由 ChatCanvas 画在卡底;阅读栏不折,照常画在消息里、只藏分支。 */
/** host:子会话面板挂在哪个会话下(主区正开着的那一支)。画布里共享的祖先卡属于树根,不传就开在树根下、主区看不见 */
/** hideKids:画布开着「显示子会话」时已经画成卡的子会话,这块就不再列它们(顺便问照列) */
export interface ForkScopeValue { inline: boolean; hideBranches: boolean; host?: string; hideKids?: ReadonlySet<string> }
export const ForkScope = createContext<ForkScopeValue>({ inline: true, hideBranches: false })

export function ForkBlock({ sessionId, messageId, childIds, onSuggest }: { sessionId: string; messageId: string; childIds: string[]; onSuggest?: (text: string) => void }) {
  const { hideBranches, host, hideKids } = useContext(ForkScope)
  const branches = useApp((s) => hideBranches ? NO_BRANCHES : branchesOf(s.sessions, messageId))
  const sessions = useApp((s) => childIds.length ? s.sessions : null)
  const saved = useBtw((s) => s.saved[sessionId] || NO_ASIDES)
  useEffect(() => { useBtw.getState().loadSaved(sessionId) }, [sessionId])
  const asides = saved.filter((a) => a.message_id === messageId)
  const kids = sessions ? childIds.filter((id) => !hideKids?.has(id)).map((id) => sessionRow(sessions, id)).filter((x): x is SessionRecord => !!x) : []
  if (!branches.length && !asides.length && !kids.length) return null
  return <ForkRows {...{ sessionId, branches, asides, kids, host, onSuggest }} />
}

// 只有真的画出分支行时，才跟踪运行、未读和待批状态。
function ForkRows({ sessionId, branches, asides, kids, host, onSuggest }: {
  sessionId: string; branches: SessionRecord[]; asides: SavedAside[]; kids: SessionRecord[]; host?: string; onSuggest?: (text: string) => void
}) {
  const { t } = useI18n()
  const running = useApp((s) => s.runningBySession)
  const unread = useApp((s) => s.unread)
  const attention = useSessionAttention()
  const n = branches.length + asides.length + kids.length
  const stOf = (k: SessionRecord): RowStatus => rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id))
  const st = kids.map(stOf)
  const waiting = st.filter((x) => x === 'wait').length
  const allBack = st.every((x) => x !== 'run' && x !== 'wait')
  return (
    <div className="t2-childs" data-forks={n} data-child-sessions={kids.length || undefined}>
      <div className="t2-childs-head">
        <b>{t('fork.head')}</b><span>{n}</span><span className="grow" />
        {kids.length > 0 && <span>{allBack ? t('childs.allBack') : waiting ? t('childs.waitingN', { n: waiting }) : t('childs.pending')}</span>}
      </div>
      {branches.map((b) => <BranchRow key={b.id} s={b} status={stOf(b)} />)}
      {asides.map((a) => <AsideRow key={a.id} sessionId={sessionId} aside={a} />)}
      {kids.map((k, i) => <ChildRow key={k.id} parentId={host ?? sessionId} fromId={sessionId} s={k} status={st[i]} onSuggest={onSuggest} />)}
    </div>
  )
}

/** 一条回答里 hand_off_task 把手头的活挪出去的会话(方案「会话互通升级」11-08 P2-A):不进「从这里分出」,单独一小块,
 *  画在过程行下面、正文前面。行就是子会话那一行(点开走右侧子会话面板,⌘ 开新标签;在等你时照样给「去回复 / 让 Tangu 回答」)。
 *  画布开着「显示子会话」时它已经是一张卡,这里不再列(同 ForkBlock 的 hideKids)。 */
export function HandoffBlock({ sessionId, ids, onSuggest }: { sessionId: string; ids: string[]; onSuggest?: (text: string) => void }) {
  const { t } = useI18n()
  const { host, hideKids } = useContext(ForkScope)
  const sessions = useApp((s) => s.sessions)
  const running = useApp((s) => s.runningBySession)
  const unread = useApp((s) => s.unread)
  const attention = useSessionAttention()
  const kids = ids.filter((id) => !hideKids?.has(id)).map((id) => sessions.find((x) => x.id === id)).filter((x): x is SessionRecord => !!x)
  if (!kids.length) return null // 挪出去的会话归档 / 删掉了:块也不留
  const st = kids.map((k) => rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id)))
  // data-child-sessions:输入框上方的子会话药丸按它找可滚回的块(childBlocks)
  return (
    <div className="t2-childs t2-handoff" data-handoff={kids.length} data-child-sessions={kids.length}>
      <div className="t2-childs-head">
        <Split size={12} /><b>{t('handoff.head')}</b><span className="grow" />
        <span>{t('handoff.note')}</span>
      </div>
      {kids.map((k, i) => <ChildRow key={k.id} parentId={host ?? sessionId} fromId={sessionId} s={k} status={st[i]} onSuggest={onSuggest} />)}
    </div>
  )
}

/** 本会话的子会话(start_session / 任务卡开出的;分支不算)在跑 / 等你各几个。状态与 ForkBlock 每行同一个 rowStatus。 */
export function childPillCounts(
  sessionId: string | null | undefined,
  sessions: SessionRecord[],
  statusOf: (s: SessionRecord) => RowStatus,
): { ids: string[]; run: number; wait: number } {
  const ids: string[] = []
  let run = 0, wait = 0
  if (!sessionId) return { ids, run, wait }
  for (const s of sessions) {
    if (s.parent_session_id !== sessionId || s.fork_message_id || s.id === sessionId) continue
    const st = statusOf(s)
    if (st === 'run') { run++; ids.push(s.id) } else if (st === 'wait') { wait++; ids.push(s.id) }
  }
  return { ids, run, wait }
}

/** 页面里画着这些子会话行的块(ForkBlock / 任务卡原地变成的子会话块)。 */
function childBlocks(root: HTMLElement, ids: string[]): HTMLElement[] {
  const out: HTMLElement[] = []
  for (const el of root.querySelectorAll<HTMLElement>('.t2-childs[data-child-sessions]')) {
    if (ids.some((id) => el.querySelector(`.t2-child-row[data-child-session="${CSS.escape(id)}"]`))) out.push(el)
  }
  return out
}

/** 输入框上方那一排(和「N 件等你」同排)的子会话药丸(方案「借鉴 Comma」第三轮 2.2):本会话有子会话在跑 / 等你、
 *  并且画着它们的块都不在视野里时才露;点了滚回那块并闪两下(等你的那块优先)。都做完了就没有了。
 *  看得见的范围扣掉压在悬浮输入区后面那一截(同 DeckPill)。块还没渲染出来(没有可滚回的地方)不露。 */
export function ChildSessionsPill({ rootRef, sessionId, onJump }: {
  rootRef: RefObject<HTMLElement | null>
  sessionId: string | null | undefined
  onJump: (el: HTMLElement) => void
}) {
  const { t } = useI18n()
  const sessions = useApp((s) => s.sessions)
  const running = useApp((s) => s.runningBySession)
  const unread = useApp((s) => s.unread)
  const attention = useSessionAttention()
  const dm = useIsAgentDm(sessionId)
  const statusById = new Map<string, RowStatus>()
  const { ids, run, wait } = childPillCounts(sessionId, sessions, (k) => {
    const st = rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id))
    statusById.set(k.id, st)
    return st
  })
  const idsKey = ids.join(',')
  const [away, setAway] = useState(false)
  // 不用 IntersectionObserver:它的 rootMargin 定死在建的那一刻,输入区变高(多行草稿 / 附件 / 这颗药丸本身)后就不准;
  // 块也可能晚于会话列表才渲染出来(工具结果后到、任务卡原地变块)。所以滚动 / 流里增删节点 / 输入区高度变了都重量一次,一帧最多一次。
  useEffect(() => {
    const root = rootRef.current
    if (!root || !idsKey) { setAway(false); return }
    const list = idsKey.split(',')
    let raf = 0
    const check = (): void => {
      raf = 0
      const blocks = childBlocks(root, list)
      if (!blocks.length) { setAway(false); return } // 没有可滚回的地方:不露
      const rr = root.getBoundingClientRect()
      const cover = parseFloat(getComputedStyle(root).getPropertyValue('--t2-composer-h')) || 96 // 压在悬浮输入区后面那一截不算看得见
      const bottom = rr.bottom - cover
      setAway(!blocks.some((b) => { const r = b.getBoundingClientRect(); return r.height > 0 && r.bottom > rr.top && r.top < bottom }))
    }
    const schedule = (): void => { if (!raf) raf = requestAnimationFrame(check) }
    root.addEventListener('scroll', schedule, { passive: true })
    const mo = new MutationObserver(schedule)
    mo.observe(root, { childList: true, subtree: true })
    const col = root.closest('.t2-chat-col') // --t2-composer-h 写在这一层的 style 上(ChatView 量输入区实高)
    if (col) mo.observe(col, { attributes: true, attributeFilter: ['style'] })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    ro?.observe(root)
    check()
    return () => { root.removeEventListener('scroll', schedule); mo.disconnect(); ro?.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [rootRef, idsKey])
  if (!away || !(run + wait)) return null
  const jump = (): void => {
    const root = rootRef.current
    if (!root) return
    const blocks = childBlocks(root, ids)
    // 等你的那块优先;只认本会话数进来的子会话行(块里同排的分支也可能在等你,不算)
    const waitIds = ids.filter((id) => statusById.get(id) === 'wait')
    const target = [...blocks].reverse().find((b) => waitIds.some((id) => b.querySelector(`.t2-child-row[data-child-session="${CSS.escape(id)}"]`))) || blocks[blocks.length - 1]
    if (target) onJump(target)
  }
  return (
    <button type="button" className="t2-deckpill t2-childpill" data-child-pill={`${run}:${wait}`} title={t(dm ? 'childs.pill.title.dm' : 'childs.pill.title')} onClick={jump}>
      <Split size={13} />
      <span>{t(dm ? 'childs.head.dm' : 'childs.head')}</span>
      {run > 0 && <><span className="t2-deckpill-sep">·</span><StatusMark status="run" inline /><span>{t('childs.pill.run', { n: run })}</span></>}
      {wait > 0 && <><span className="t2-deckpill-sep">·</span><StatusMark status="wait" inline /><span>{t(wait === 1 ? 'childs.pill.waitOne' : 'childs.pill.wait', { n: wait })}</span></>}
    </button>
  )
}

export function ChildUpdateLine({ content, parentId }: { content: string; parentId?: string }) {
  const { t } = useI18n()
  const rows = parseChildUpdate(content)
  const dm = useIsAgentDm(parentId)
  return (
    <div className="t2-sys t2-child-update" data-child-update={rows.length}>
      <CornerDownRight size={12} />
      <span>{t(dm ? 'childs.update.dm' : 'childs.update')}</span>
      {rows.map((r) => r.status === 'failed'
        ? <FailedChildItem key={r.id} parentId={parentId} row={r} />
        : <span key={r.id} className="t2-child-update-item" data-status={r.status}>{t(`childs.upd.${r.status in UPD ? r.status : 'finished'}`, { title: r.title })}</span>)}
    </div>
  )
}

/** 回报行里失败的那条:写明原因(原文在悬停里),带「重试」。子会话已经又在跑(重试过了 / 用户进去接着聊)就不再给按钮。 */
function FailedChildItem({ parentId, row }: { parentId?: string; row: ReturnType<typeof parseChildUpdate>[number] }) {
  const { t } = useI18n()
  const running = useApp((s) => !!s.runningBySession[row.id] || !!s.sessions.find((x) => x.id === row.id)?.busy)
  const { retry, busy } = useRetryChild(parentId, row.id)
  return (
    <span className="t2-child-update-item" data-status="failed" title={row.failure?.error}>
      {row.failure ? t('childs.upd.failedWhy', { title: row.title, why: t(failureWhyKey(row.failure.kind)) }) : t('childs.upd.failed', { title: row.title })}
      {parentId && !running && <button type="button" className="t2-child-update-retry" disabled={busy} data-testid="child-update-retry" onClick={retry}><RotateCcw size={11} /> {t('childs.retry')}</button>}
    </span>
  )
}
const UPD = { finished: 1, waiting_for_user: 1, failed: 1, stopped: 1 }

/** <session_message from title relation>正文</session_message>(引擎 services/childSessions.ts sendSessionMessage 写的)。
 *  relation:parent / child / sibling(同一棵会话树里),peer = 树外的另一个会话(11-08 起;不加新属性,旧宿主照样认)。 */
export function parseSessionMessage(content: string): { from: string; title: string; relation: string; body: string } | null {
  const m = /^<session_message from="([^"]*)" title="([^"]*)" relation="([a-z]+)">\n([\s\S]*?)\n<\/session_message>/.exec(content)
  return m ? { from: unescape(m[1]), title: unescape(m[2]), relation: m[3], body: m[4] } : null
}

export function SessionMessageLine({ content }: { content: string }) {
  const { t } = useI18n()
  const peekHost = useContext(SessionPeekHost)
  const m = parseSessionMessage(content)
  if (!m) return null
  const title = displaySessionTitle(m.title, t)
  const peer = m.relation === 'peer'
  const go = (e: React.MouseEvent | React.KeyboardEvent): void => peekSession(peekHost, m.from, title, e)
  return (
    <div className="t2-sys t2-session-msg" data-session-message={m.from} data-relation={m.relation}>
      <div className="t2-session-msg-head">
        <CornerUpLeft size={12} />
        <a role="button" tabIndex={0} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(e) }}>{t(peer ? 'sessmsg.fromPeer' : 'sessmsg.from', { title })}</a>
      </div>
      <div className="t2-session-msg-body" title={m.body}>{m.body}</div>
      {/* 树外的会话发来的:这一轮不是用户本人说的,审批档按两边较严的跑(引擎那半保证,这里只说明) */}
      {peer && <div className="t2-session-msg-note"><ShieldCheck size={12} /><span>{t('sessmsg.peerNote')}</span></div>}
    </div>
  )
}

/** 子会话顶上一行:来自哪个主会话(点了回去)。第一条用户消息是主会话写的简报,不是用户本人打的字。 */
export function ChildFromLine({ session }: { session?: SessionRecord | null }) {
  const { t } = useI18n()
  const fromId = session?.fork_message_id ? (session.fork_session_id || session.parent_session_id) : session?.parent_session_id
  const parent = useApp((s) => (fromId ? s.sessions.find((x) => x.id === fromId) || s.archivedSessions.find((x) => x.id === fromId) : undefined))
  const peekHost = useContext(SessionPeekHost)
  // 分支:从哪一支分出(点了回去);第一条不是简报,是那一支到分叉点为止的对话
  if (parent && session?.fork_message_id) {
    return (
      <div className="t2-sys t2-child-from" data-branch-from={parent.id}>
        <GitBranch size={12} /><span>{t('fork.branchFrom')}</span>
        <a role="button" tabIndex={0} data-peek-link={parent.id} onClick={(e) => peekSession(peekHost, parent.id, displaySessionTitle(parent.title, t), e)} onKeyDown={(e) => { if (e.key === 'Enter') peekSession(peekHost, parent.id, displaySessionTitle(parent.title, t), e) }}>{displaySessionTitle(parent.title, t)}</a>
        <span>{t('fork.branchFromTail')}</span>
      </div>
    )
  }
  // 私聊 @项目派遣出的会话也指回私聊,但它在别的项目里、也不回报 —— 只认同一个项目里的主会话(start_session 开的)
  if (!parent || !session || (parent.project_path || '') !== (session.project_path || '') || !!parent.projectless !== !!session.projectless) return null
  return (
    <div className="t2-sys t2-child-from">
      <CornerUpLeft size={12} /><span>{t('childs.from')}</span>
      <a role="button" tabIndex={0} data-peek-link={parent.id} onClick={(e) => peekSession(peekHost, parent.id, displaySessionTitle(parent.title, t), e)} onKeyDown={(e) => { if (e.key === 'Enter') peekSession(peekHost, parent.id, displaySessionTitle(parent.title, t), e) }}>{displaySessionTitle(parent.title, t)}</a>
      <span>· {t('childs.fromBrief')}</span>
    </div>
  )
}
