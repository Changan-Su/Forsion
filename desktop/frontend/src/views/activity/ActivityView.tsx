import { businessSections, menuKey, useBusinessMenu } from '../../components/CtxMenuButtons'
import { Suspense, useId, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Archive, ArchiveRestore, BookOpen, Bell, Check, CheckCheck, ChevronLeft, Inbox, Mail, MailOpen, Maximize2, MessageCircle, MessageCircleQuestion, MessageSquare, Reply, Search, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { activeMainPanel, closePreview, openPanel, OverlayAt, setActiveSpace, useWorkspace, type Droplet, type ViewProps } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { clearMailboxes, refreshMailboxes, useMailboxes } from '../../stores/agentMail'
import { useAgentLetters } from './AgentMail'
import { useInbox, senderOf, parseUtc, registerLetterPeek } from '../../stores/inboxStore'
import { useApp } from '../../stores/appStore'
import { useAttention, useSessionAttention, useSoloStatus } from '../../stores/attentionStore'
import { useHomeAgentAvatars, useHomeAgentDefs } from '../../stores/homeCatalog'
import { agentName } from '../../agentName'
import { subscribeInboxChannel } from '../../services/inboxChannel'
import { readTanguChatViews } from '../../amadeus/plugins/tanguSeam'
import { openSessionHome, peekSession } from '../../sessionNav'
import { dmTaskParents } from '../../../../../tangu-agent/src/contracts/dmTasks'
import { useChildChat, visiblePeekHosts } from '../../stores/childChatStore'
import { formatListTime } from '../../format/time'
import { chatWithAgent, InboxReaderView } from '../inbox/InboxReaderView'
import { SenderGlyph } from '../inbox/SenderGlyph'
import { onAccountWillChange } from '../../services/accountTransition'
import { knownTargets, refForSession } from '../../services/engine/targets'
import { openRemoteSession } from '../../stores/deviceSessionsStore'
import { openSessionFromApproval } from '../../stores/attentionOpen'
import { useItemSelect } from '../itemSelect'
import { failureWhyKey } from '../../services/engine/messages'
import { isTaskSession, useTaskNotes, type TaskNote } from './taskNotes'
import { previousRows, retained, settle, type Stay } from './settle'
import { activityBadge } from './badge'
import { inboxSnippet } from '../inbox/inboxListSource'
import { activityEnabled, chooseLetter, openActivity, useActivity } from './activity'
import { openReplyCard } from './replyCard'
import { discussions, refreshFeed, resetFeed, useFeed } from '../../stores/activitySource'
import { RecipientPicker, InteractionReader, useInteractions } from './Interactions'
import { dropReadAll, markDiscussionsNow, readChatsNow, readTasksNow, planBulk, planReadAll, readAll, undoReadAll, useReadHold, type BulkAction } from './readAll'
import './activity.css'

registerMessages({
  'activity.title': { zh: '动态', en: 'Activity' },
  'activity.all': { zh: '全部', en: 'All' },
  'activity.chats': { zh: '私聊', en: 'Chats' },
  'activity.letters': { zh: '信件', en: 'Mail' },
  'activity.unread': { zh: '未读', en: 'Unread' },
  'activity.archive': { zh: '已归档', en: 'Archived' },
  'activity.failed': { zh: '失败 · {why}', en: 'Failed · {why}' },
  'activity.asked': { zh: '在等你回一句', en: 'Waiting for your reply' },
  'activity.wait': { zh: '待处理 · {n}', en: 'Needs you · {n}' },
  'activity.reply': { zh: '回复', en: 'Reply' },
  'activity.open': { zh: '展开动态', en: 'Open activity' },
  'activity.close': { zh: '关闭', en: 'Close' },
  'activity.find': { zh: '搜索动态', en: 'Search activity' },
  'activity.none': { zh: '暂无匹配的动态', en: 'No matching activity' },
  'activity.choose': { zh: '选择一封信阅读', en: 'Select a letter to read' },
  'activity.latest': { zh: '查看最新消息', en: 'View latest message' },
  'activity.loading': { zh: '正在加载…', en: 'Loading…' },
  'activity.show': { zh: '显示列表', en: 'Show list' },
  'activity.back': { zh: '返回列表', en: 'Back to list' },
  'activity.readAll': { zh: '全部已读', en: 'Mark all read' },
  'activity.readAllHint': { zh: '信件、私聊、任务和讨论标为已读，待处理请求不变', en: 'Marks mail, chats, tasks and discussions as read. Requests stay open' },
  'activity.readAllDone': { zh: '已全部标为已读', en: 'All marked as read' },
  'activity.undo': { zh: '撤销', en: 'Undo' },
  'activity.selected': { zh: '已选 {n} 条', en: '{n} selected' },
  'activity.bulkRead': { zh: '已读', en: 'Read' },
  'activity.bulkUnread': { zh: '未读', en: 'Unread' },
  'activity.bulkArchive': { zh: '归档', en: 'Archive' },
  'activity.clearSelection': { zh: '取消选择', en: 'Clear selection' },
})

const filters = ['all','chats','letters','unread','archive'] as const

/** 小窗里正在看的那一页:私聊照旧是迷你私聊;信件 / Agent 来信 / 讨论是速览页(12-18 方案 A)。 */
export type Mini = { kind: 'chat' | 'mail' | 'letter' | 'thread'; id: string; uid: string | null; title?: string }

function ActivityChat({ id, back, expand }: { id: string; back(): void; expand?(): void }) {
  const { t } = useI18n()
  const instance = useId()
  const session = useApp(s => s.sessions.find(row => row.id === id))
  const config = useApp(s => s.configBySession[id]) ?? session?.agent_config
  const Chat = readTanguChatViews()?.Chat
  const task = !!Chat && !!session && !config?.soloAgentSlug && !config?.soloEngineId
  useEffect(() => {
    if (task) useApp.getState().clearUnread([id])
  }, [id, task])
  // Pin the original session. The child surface excludes global share/prefill
  // and the underlying note. Composer2 owns the single per-session draft.
  const params = { sessionId: id, followActive: false, miniSurface: true, childSurface: true }
  const leaf: ViewProps['leaf'] = {
    id: 'activity-chat-' + instance, type: 'activity-chat', loc: 'main', params,
    setTitle() {}, setParams() {}, close: back,
  }
  const loading = <div className="act-empty">{t('activity.loading')}</div>
  return <section className="act-chat">
    <header>
      <button className="icon-btn" title={t('activity.show')} onClick={back}><ChevronLeft size={16}/></button>
      <strong>{session?.title || config?.soloAgentSlug || config?.soloEngineId || t('ntf.untitledSession')}</strong>
      {expand && <button className="icon-btn" title={t('activity.open')} onClick={expand}><Maximize2 size={15}/></button>}
    </header>
    {Chat && session
      ? <Suspense fallback={loading}><Chat leaf={leaf} params={params}/></Suspense>
      : <div className="act-empty">{t('inbox.approvalOpenFail')}</div>}
  </section>
}

/** 这位 Agent 最近一场能在小窗里开的私聊。 */
function agentChat(slug: string) {
  const { sessions, configBySession } = useApp.getState()
  // 来信是本机收件箱的:只认本机引擎上的私聊,别打开另一台设备上同名 Agent 的会话
  return sessions.filter(s => refForSession(s.id).kind === 'home' && (configBySession[s.id] ?? s.agent_config)?.soloAgentSlug === slug)
    .sort((a, b) => (parseUtc(b.updated_at)?.getTime() ?? 0) - (parseUtc(a.updated_at)?.getTime() ?? 0))[0]?.id
}

/** 速览页:同迷你私聊的尺寸与进出,正文复用 InboxReaderView / InteractionReader,不另写阅读器。 */
function ActivityPeek({ peek, back, expand, close, chat }: { peek: Mini; back(): void; expand(): void; close(): void; chat(id: string): void }) {
  const { t } = useI18n()
  const msg = useInbox(s => peek.kind === 'mail' ? s.messages.find(m => m.id === peek.id) ?? s.archived.find(m => m.id === peek.id) : undefined)
  const defs = useHomeAgentDefs()
  const marked = useRef(false)
  // 全文显示出来 = 读过(同浮层);只在这一页第一次显示时记一次,之后「标为未读」不会被它又标回去。旁观 Agent 时从不代标。
  useEffect(() => {
    if (peek.kind !== 'mail' || peek.uid || !msg || marked.current) return
    marked.current = true
    useInbox.getState().select(peek.id, { preserveSelection: true })
  }, [peek.kind, peek.id, peek.uid, !!msg])
  const agent = msg?.sender_kind === 'agent' && msg.sender_id ? defs.find(a => a.slug === msg.sender_id) : undefined
  const talk = () => {
    if (!agent) return
    const id = agentChat(agent.slug)
    if (id) return chat(id)
    close()
    chatWithAgent(agent.slug)
  }
  const inbox = useInbox.getState()
  return <section className="act-peek" data-kind={peek.kind}>
    <header>
      <button className="icon-btn" title={t('activity.back')} onClick={back}><ChevronLeft size={16}/></button>
      <strong>{msg?.title || peek.title || t('activity.title')}</strong>
      <button className="icon-btn" data-peek-expand="" title={t('activity.open')} onClick={expand}><Maximize2 size={15}/></button>
      <button className="icon-btn" title={t('activity.close')} onClick={close}><X size={15}/></button>
    </header>
    <div className="act-peek-body">
      {peek.kind === 'mail' ? <InboxReaderView letter={peek.id} onNavigate={close}/>
        : <InteractionReader uid={peek.uid} group={peek.id} sent={() => {}} onNavigate={close}/>}
    </div>
    {msg && !peek.uid && <footer>
      {agent && <button className="act-peek-main" onClick={talk}><MessageSquare size={15}/>{t('inbox.action.chat', { name: agentName(agent) })}</button>}
      <button onClick={() => inbox.markArchived(msg.id, !msg.archived_at)}>
        {msg.archived_at ? <ArchiveRestore size={15}/> : <Archive size={15}/>}{t(msg.archived_at ? 'inbox.action.unarchive' : 'inbox.action.archive')}</button>
      <button onClick={() => inbox.markRead(msg.id, !msg.read_at)}>
        {msg.read_at ? <MailOpen size={15}/> : <Mail size={15}/>}{t(msg.read_at ? 'inbox.action.markUnread' : 'inbox.action.markRead')}</button>
    </footer>}
  </section>
}

/** 行首:发件人头像,类型缩成右下角标;多选时角标换成实心勾。 */
function Avatar({ face, url, text, icon, kind: Kind, picked }: { face?: ReactNode; url?: string | null; text?: string; icon?: ReactNode; kind: LucideIcon; picked?: boolean }) {
  return <span className="act-ava">
    {face ?? (url ? <img className="ibx-ava" src={url} alt=""/>
      : <span className="ibx-ava-fallback">{icon ?? (text || '?').slice(0, 1).toUpperCase()}</span>)}
    <span className="act-kind" data-picked={picked || undefined}>{picked ? <Check size={10} strokeWidth={3}/> : <Kind size={9} strokeWidth={2.4}/>}</span>
  </span>
}

function Tail({ time, unread }: { time?: number; unread?: boolean }) {
  return <span className="act-tail">{time ? <time>{formatListTime(time)}</time> : null}{unread && <i className="act-dot"/>}</span>
}

async function openRequest(id: string) {
  const { byTarget } = useAttention.getState()
  const sources = Object.entries(byTarget).filter(([, t]) => !t.disabled && t.sessions.some(s => s.sessionId === id))
  if (!sources.length) return openSessionFromApproval(id)
  if (sources.length !== 1) return false
  const ref = knownTargets().find(t => t.key === sources[0][0])?.ref
  if (!ref) return false
  return ref.kind === 'unit' ? openRemoteSession(ref.unitId, id) : openSessionFromApproval(id)
}

type ListProps = {
  compact?: boolean
  close?: () => void
  /** 标题栏 × = 倒放缩回;缺省同 close */
  dismiss?: () => void
  onSelect?: () => void
  /** 小窗:点信件 / Agent 来信 / 讨论在小窗里翻页速览 */
  onPeek?: (peek: Mini) => void
  /** 小窗自己的收件人与滚动位置:速览页回来时原样还原(列表在速览时卸载) */
  local?: { uid: string | null; setUid(uid: string | null): void; scroll: MutableRefObject<number>; stay: MutableRefObject<Stay | null> }
}

function useUnreadTasks(waits: ReturnType<typeof useSessionAttention>) {
  const notes = useTaskNotes(waits)
  const held = useReadHold(s => s.tasks)
  return held.size ? new Map([...notes].filter(([id, note]) => held.get(id) !== note.key)) : notes
}

function ActivityList({ compact, close, dismiss, onSelect, onPeek, local }: ListProps) {
  const { t } = useI18n()
  const filterState = useActivity(s => s.filter)
  const search = useActivity(s => s.query)
  const selected = useActivity(s => s.mail)
  const replying = useActivity(s => s.reply)
  const recipient = useActivity(s => s.recipient)
  const group = useActivity(s => s.discussion)
  const uid = compact ? local?.uid ?? null : recipient
  const feed = useInteractions(uid)
  const filter = compact ? 'all' : uid && filterState !== 'archive' ? 'all' : filterState
  const letters = useAgentLetters(feed.box?.key, filter === 'archive')
  const mailFailure = useMailboxes(s => s.failed)
  useEffect(() => { void refreshMailboxes() }, [])
  const query = compact ? '' : search.trim().toLowerCase()
  const inbox = useInbox()
  const sessions = useApp(s => s.sessions)
  const histories = useApp(s => s.messagesBySession)
  const configs = useApp(s => s.configBySession)
  const done = useApp(s => s.unread)
  const me = useApp(s => s.authInfo?.avatar)
  const avatars = useHomeAgentAvatars()
  const account = useApp(s => s.authInfo?.accountId ?? s.authInfo?.username)
  const attention = useSessionAttention()
  const tasks = useUnreadTasks(attention)
  const ownStay = useRef<Stay | null>(null)
  const stay = local?.stay ?? ownStay
  const scope = JSON.stringify([filter, compact ? '' : search, uid, account])
  const solo = useSoloStatus()
  const dm = useAttention(s => s.dm)
  const held = useReadHold(s => s.chats)
  const undo = useReadHold(s => s.undo)
  const list = useRef<HTMLDivElement>(null)
  const sel = useItemSelect(list)
  const [multi, setMulti] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; keys: string[] } | null>(null)
  const picked = (key: string) => !compact && multi && sel.has(key)
  useEffect(() => {
    void refreshFeed()
    if (uid) return
    if (filter === 'archive') void useInbox.getState().refreshArchived()
    else void useInbox.getState().refreshList()
  }, [filter, uid])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = compact ? local?.scroll.current ?? 0 : useActivity.getState().listScroll
  }, [compact, filter, query, uid])
  useEffect(() => { sel.clear(); setMulti(false) }, [filter, query, uid]) // eslint-disable-line react-hooks/exhaustive-deps
  // 切账号 / 换收件通道:旧菜单和选区不能对下一个账号的同 id 信件生效
  useEffect(() => {
    const reset = () => { stay.current = null; setMenu(null); sel.clear(); setMulti(false) }
    const offChannel = subscribeInboxChannel(reset)
    const offAccount = onAccountWillChange(reset)
    return () => { offChannel(); offAccount() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // 小洛书重连 / 停用:旧选区里的线程 key 不能落到新数据源上
  const feedSource = useFeed(s => s.source)
  const seen = previousRows(stay.current, scope, feedSource)
  useEffect(() => { setMenu(null); sel.clear(); setMulti(false) }, [feedSource]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!menu) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); setMenu(null) } }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [menu])
  const selectFeed = (user: string | null, discussion: string | null) => {
    useActivity.setState({ recipient: user, discussion, query: '', filter: 'all', listScroll: 0 })
  }
  const expand = async (id?: string, thread?: string) => {
    if (!await openActivity(id)) return
    if (!id && (thread || uid !== recipient)) selectFeed(uid, thread ?? null)
    close?.()
  }
  /** 浮层:⌘ / Ctrl / Alt 点 = 逐个加减,Shift 点 = 连续一段(同文件树的多选,只是 ⌘ 在这里不开新标签);裸点 = 打开并清掉多选。 */
  const pick = (key: string, e: ReactMouseEvent, open: () => void) => {
    if (!compact && (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)) {
      e.preventDefault()
      if (!multi && !e.shiftKey) sel.clear() // Shift 从刚才裸点的那行拉范围
      sel.click(key, { shiftKey: e.shiftKey, altKey: !e.shiftKey, metaKey: false, ctrlKey: false })
      setMulti(true)
      return
    }
    if (!compact) { sel.only(key); setMulti(false) }
    open()
  }
  const context = (key: string) => (e: ReactMouseEvent) => {
    if (compact || uid) return
    e.preventDefault(); e.stopPropagation()
    const keys = multi ? sel.batch(key) : [key]
    if (keys.length === 1) { sel.only(key); setMulti(false) }
    setMenu({ x: e.clientX, y: e.clientY, keys })
  }
  // 私聊开出的后台任务没有自己的私聊标记,按父会话归到「私聊」
  const dmTasks = dmTaskParents(sessions, configs)
  const chats = new Set([...dmTasks.keys(), ...sessions.filter(s => { const cfg = configs[s.id] ?? s.agent_config; return !!(cfg?.soloAgentSlug || cfg?.soloEngineId || solo.has(s.id)) }).map(s => s.id)])
  // 讨论回执只在看自己的收件箱、数据源能写、「我」这份读到了时纳入(看别人的收件箱时同 key 的线程不能写到「我」头上)。
  // 别的身份读坏了(incomplete)不拦「我」:引擎写前还会按当前收件箱再筛一遍。
  const mine = useFeed(s => s.data?.recipients.find(r => r.key === 'human'))
  const feedWrite = !uid && feedSource?.mark && mine?.events ? { source: feedSource, uid: mine.uid, events: mine.events } : null
  const writeInput = { tasks, mail: [...inbox.messages, ...inbox.archived], sessions, chats, dm, done, waits: attention, feed: feedWrite }
  const readPlan = planReadAll({ ...writeInput, mail: inbox.messages, unreadCount: inbox.unreadCount, sessions: sessions.filter(s => !held.includes(s.id)) })
  const canReadAll = !uid && (readPlan.tasks.length > 0 || readPlan.letters.length > 0 || readPlan.chats.length > 0 || readPlan.more || readPlan.discussions.length > 0)
  const bulk = (keys: string[], action: BulkAction) => {
    if (uid || compact) return
    const plan = planBulk(keys, action, writeInput)
    const store = useInbox.getState()
    for (const id of plan.letters) action === 'archive' ? store.markArchived(id, true) : store.markRead(id, action === 'read')
    if (plan.chats.length) void readChatsNow(plan.chats).catch(() => {})
    if (plan.tasks.length) void readTasksNow(plan.tasks).catch(() => {})
    if (plan.discussions.length) void markDiscussionsNow(plan, action === 'read')
    sel.clear(); setMulti(false); setMenu(null)
  }
  const applicable = (keys: string[], action: BulkAction) => {
    const p = planBulk(keys, action, writeInput)
    return p.letters.length + p.chats.length + p.tasks.length + p.discussions.length
  }
  const usable = (keys: string[], action: BulkAction) => applicable(keys, action) > 0
  const rows: { key: string; date: number; priority: number; note?: TaskNote; element: React.ReactNode }[] = []
  const messages = filter === 'archive' ? inbox.archived : inbox.messages
  const face = (author: string) => {
    const key = feed.people.find(p => p.uid === author)?.key
    if (key === 'human') return { url: me, text: feed.name(author) }
    return { url: key?.startsWith('agent:') ? avatars[key.slice(6)] : undefined, text: feed.name(author) }
  }
  if (filter === 'all' || filter === 'unread') for (const [key, items] of discussions(feed.events)) {
    if (query && !items.some(e => (feed.title(e) + ' ' + (e.excerpt ?? '')).toLowerCase().includes(query))) continue
    const first = items.find(e => e.unread && e.kind === 'mention') ?? items[0]
    const unread = items.filter(e => e.unread).length
    if (filter === 'unread' && !unread && !retained(seen, key)) continue
    const latest = items.reduce((a, b) => Date.parse(b.at) > Date.parse(a.at) ? b : a)
    rows.push({ key, date: Date.parse(first.at), priority: unread && !first.muted ? 1 : 0, element:
      <button className="act-item" data-feed="" data-sel-id={key} data-picked={picked(key) || undefined} data-unread={unread > 0 || undefined}
        aria-current={!compact && group === key || undefined} onKeyDown={menuKey} onContextMenu={context(key)}
        onClick={e => pick(key, e, () => {
          if (compact) onPeek ? onPeek({ kind: 'thread', id: key, uid, title: feed.title(first) }) : void expand(undefined, key)
          else { useActivity.setState({ discussion: key }); onSelect?.() }
        })}>
        <Avatar {...face(latest.author)} kind={BookOpen} picked={picked(key)}/>
        <span className="act-text"><b>{feed.title(first)}</b><span>{first.excerpt || t('activity.social')}</span>
          <small>{t('activity.social')}{first.muted && ' · ' + t('activity.muted')}{items.length > 1 && ' · ' + t('activity.group', {total:items.length, unread})}</small>
        </span><Tail time={Date.parse(first.at)} unread={unread > 0}/>
      </button> })
  }
  const agentLetter = (id: string, title?: string) => {
    const key = 'letter:' + feed.box?.key + ':' + id
    if (compact && onPeek && id !== 'new') onPeek({ kind: 'letter', id: key, uid, title })
    else if (compact) void expand(undefined, key)
    else { useActivity.setState({ discussion:key }); onSelect?.() }
  }
  if (uid && feed.box) for (const m of letters.rows) {
    const from = feed.sender(m.sender)
    if (query && ![from, m.title].some(v => v.toLowerCase().includes(query))) continue
    const date = Date.parse(m.sent_at)
    const [kind, slug] = m.sender.split(':')
    rows.push({ key:m.id, date, priority:m.read_at ? 0 : 1, element:
      <button className="act-item" data-agent-letter="" aria-current={group?.endsWith(':' + m.id) || undefined}
        data-unread={!m.read_at || undefined} onClick={() => agentLetter(m.id, m.title)}>
        <Avatar url={m.sender === 'human' ? me : kind === 'agent' ? avatars[slug] : undefined} text={from} kind={Mail}/>
        <span className="act-text"><b>{from}</b><span>{m.title}</span></span><Tail time={date} unread={!m.read_at}/>
      </button> })
  }
  if (!uid && filter !== 'chats') for (const m of messages) {
    const key = 'mail:' + m.id
    if (filter === 'unread' && m.read_at && (m.archived_at || !retained(seen, key))) continue
    const sender = senderOf(m)
    if (query && ![sender, m.title, m.body].some(v => v?.toLowerCase().includes(query))) continue
    const date = parseUtc(m.created_at)?.getTime() ?? 0
    rows.push({ key, date, priority: m.read_at ? 0 : 1, element:
      <button className="act-item" data-sel-id={key} data-picked={picked(key) || undefined}
        aria-current={!compact && !group && selected === m.id ? 'true' : undefined} data-unread={!m.read_at || undefined} onKeyDown={menuKey} onContextMenu={context(key)}
        onClick={e => pick(key, e, () => {
          if (compact) onPeek ? onPeek({ kind: 'mail', id: m.id, uid: null, title: m.title }) : void expand(m.id)
          else { chooseLetter(m.id); onSelect?.() }
        })}>
        <Avatar face={<SenderGlyph msg={m} size={30}/>} kind={Mail} picked={picked(key)}/>
        <span className="act-text"><b>{sender}</b><span>{m.title}</span><small>{inboxSnippet(m.body, m.title)}</small></span>
        <Tail time={date} unread={!m.read_at}/>
      </button> })
  }
  if (!uid && filter !== 'letters' && filter !== 'archive') for (const s of sessions) {
    const n = attention.get(s.id)?.n ?? 0
    const cfg = configs[s.id] ?? s.agent_config
    const chat = chats.has(s.id)
    if (s.archived || (filter === 'chats' && !chat) || (query && !s.title?.toLowerCase().includes(query))) continue
    const key = 'session:' + s.id
    const prior = retained(seen, key)
    const current = tasks.get(s.id)
    const note = current ?? (!n && prior?.note && isTaskSession(s, configs) ? prior.note : undefined)
    if (!chat && !n && !note) continue
    const fresh = !held.includes(s.id) && (!!dm[s.id]?.unread || solo.get(s.id) === 'done')
    const waiting = !!(dm[s.id]?.awaiting || s.awaiting_user)
    const unread = note ? !!current : fresh || n > 0 || waiting
    if (filter === 'unread' && !unread && !prior) continue
    const snippet = note ? undefined : histories[s.id]?.slice().reverse().find(m => m.role === 'assistant' && m.content && m.status !== 'streaming' && (!dm[s.id]?.unread || m.origin?.startsWith('proactive')))
    const title = s.title || cfg?.soloAgentSlug || cfg?.soloEngineId || t(note ? 'ntf.untitledSession' : 'activity.chats')
    const reply = () => { useActivity.setState({ reply: s.id, mail: null, discussion: null }); onSelect?.() }
    // 铃铛弹层里回一段会话:弹出点双链那张卡,在卡里回,关掉就回到原处。⌘ / Ctrl 点 = 直接进 Tangu 的这段会话。
    const card = (e?: ReactMouseEvent) => {
      close?.()
      if (e?.metaKey || e?.ctrlKey) { setActiveSpace('tangu'); openSessionHome(s.id) }
      else openReplyCard(s.id)
    }
    const go = (e?: ReactMouseEvent) => {
      // 私聊的后台任务:落到那段私聊里任务开始的地方,不在这里回复、也不开迷你小窗
      if (dmTasks.has(s.id)) { close?.(); closePreview(); setActiveSpace('tangu'); openSessionHome(s.id); return }
      if (compact) return card(e)
      if (note || (chat && !n)) return reply()
      close?.(); closePreview()
      // 随用随走(12-19):眼前有一块看得见的聊天,就在它右边的迷你会话小窗里打开这个会话(和聊天里点会话链接同一个小窗),
      // 小窗头上「进入完整会话」= 原来的整页。这里只有整页动态会走到(铃铛弹层走上面的卡);
      // 没有可挂的聊天(别的 Space、Mini、手机)、就是眼前这段对话 → 照旧切到 tangu 整页打开。
      const hosts = e?.metaKey || e?.ctrlKey ? [] : visiblePeekHosts()
      // 它已经在眼前(某块看得见的聊天就是它):收掉那块上开着的小窗再整页聚焦,别让旧小窗挡着它(同 peekSession 指回自己)
      if (hosts.includes(s.id)) useChildChat.getState().close(s.id)
      else if (hosts.length) { peekSession(hosts[hosts.length - 1], s.id, title); return }
      setActiveSpace('tangu'); openSessionHome(s.id)
    }
    const date = note?.at ?? parseUtc(s.updated_at)?.getTime() ?? 0
    const priority = n ? 3 : unread ? 2 : 0
    const icon = n ? Bell : note?.kind === 'failed' ? TriangleAlert : note ? MessageCircleQuestion : MessageCircle
    const detail = n ? t('activity.wait', { n })
      : note?.kind === 'failed' ? t('activity.failed', { why: t(failureWhyKey(note.why)) })
      : note ? note.text || t('activity.asked') : snippet?.content.slice(0, 100) || t('activity.latest')
    rows.push({ key, date, priority, note, element:
      <div className="act-session">
        <button className="act-item" data-task={note?.kind} data-sel-id={key} data-picked={picked(key) || undefined} onKeyDown={menuKey} onContextMenu={context(key)}
          onClick={e => pick(key, e, () => go(e))} aria-current={!compact && !group && replying === s.id || undefined} data-unread={unread || undefined}>
          <Avatar url={cfg?.soloAgentSlug ? avatars[cfg.soloAgentSlug] : undefined} text={title} kind={icon} picked={picked(key)}/>
          <span className="act-text"><b>{title}</b><span className={note?.kind === 'asked' ? 'act-question' : undefined}>{detail}</span>
            {note?.kind === 'failed' && note.why === 'other' && <small>{note.error}</small>}
          </span>
          <Tail time={note?.at} unread={unread}/>
        </button>
        {compact && chat && !n && <button className="act-answer" onClick={card}><Reply size={14}/>{t('activity.reply')}</button>}
      </div> })
  }
  if (!uid && (filter === 'all' || filter === 'unread') && !query) for (const [id, wait] of attention) {
    if (sessions.some(s => s.id === id)) continue
    const key = 'request:' + id
    const open = () => {
      close?.()
      closePreview()
      void openRequest(id).then(ok => { if (!ok) useApp.getState().toast(t('inbox.approvalOpenFail'), true) })
    }
    rows.push({ key, date: 0, priority: 3, element:
      <button className="act-item" data-sel-id={key} data-picked={picked(key) || undefined} data-unread="" onKeyDown={menuKey} onContextMenu={context(key)}
        onClick={e => pick(key, e, open)}>
        <Avatar icon={<Bell size={15}/>} kind={Bell} picked={picked(key)}/>
        <span className="act-text"><b>{t('activity.wait', {n:wait.n})}</b></span><Tail unread/>
      </button> })
  }
  const { sorted, next } = settle(rows, seen)
  useLayoutEffect(() => { stay.current = { scope, source: feedSource, seen: next } })
  const loading = uid ? false : filter === 'archive' ? !inbox.archivedLoaded : !inbox.listLoaded
  const chosen = !compact && multi ? sel.ids : []
  const menuItems = (keys: string[]) => ([
    { id: 'read', label: t('inbox.action.markRead'), icon: <CheckCheck size={14}/> },
    { id: 'unread', label: t('inbox.action.markUnread'), icon: <MailOpen size={14}/> },
    { id: 'archive', label: t('inbox.action.archive'), icon: <Archive size={14}/> },
  ] as const).map(item => {
    const n = applicable(keys, item.id)
    return { ...item, label: keys.length > 1 ? `${item.label} (${n})` : item.label, disabled: !n, run: () => bulk(keys, item.id) }
  })
  useBusinessMenu(menu, menu && !uid && !compact ? {
    sections: businessSections(menuItems(menu.keys), ['read', 'unread']),
  } : null, () => setMenu(null))
  return <section className="act-list">
    <header><RecipientPicker uid={uid} change={next => compact ? local?.setUid(next) : selectFeed(next, null)}/>
      <span className="act-head-gap"/>
      {!uid && <button className="act-readall" title={t('activity.readAllHint')} aria-label={t('activity.readAll')} disabled={!canReadAll} onClick={() => readAll(readPlan)}>
        <CheckCheck size={15}/></button>}
      {compact && <><button title={t('activity.open')} onClick={() => void expand()}><Maximize2 size={15}/></button>
        <button title={t('activity.close')} onClick={dismiss ?? close}><X size={15}/></button></>}
    </header>
    {!!undo && !uid && <div className="act-undo" role="status"><span>{t('activity.readAllDone')}</span>
      <button onClick={undoReadAll}>{t('activity.undo')}</button></div>}
    {uid && <small className="act-observe">{t('activity.observe')}</small>}
    {uid && feed.box && <div className="act-filters">
      <button data-agent-write="" onClick={() => agentLetter('new')}>{t('activity.write')}</button>
      {!compact && (['all','archive'] as const).map(k => <button key={k} aria-pressed={filter === k}
        onClick={() => useActivity.setState({ filter:k, discussion:null, listScroll:0 })}>{t(`activity.${k}`)}</button>)}
    </div>}
    {(letters.failed || (mailFailure && uid)) && <button onClick={() => void refreshMailboxes()}>{t('activity.mailFailed')}</button>}
    {feed.unavailable && <button onClick={() => void refreshFeed()}>{t('activity.error')}</button>}
    {!compact && <>
      {chosen.length ? <div className="act-bulk" role="toolbar">
        <strong>{t('activity.selected', { n: chosen.length })}</strong>
        <button disabled={!usable(chosen, 'read')} onClick={() => bulk(chosen, 'read')}><CheckCheck size={14}/>{t('activity.bulkRead')}</button>
        <button disabled={!usable(chosen, 'unread')} onClick={() => bulk(chosen, 'unread')}><MailOpen size={14}/>{t('activity.bulkUnread')}</button>
        <button disabled={!usable(chosen, 'archive')} onClick={() => bulk(chosen, 'archive')}><Archive size={14}/>{t('activity.bulkArchive')}</button>
        <button title={t('activity.clearSelection')} onClick={() => { sel.clear(); setMulti(false) }}><X size={14}/></button>
      </div> : <label><Search size={14}/><input placeholder={t('activity.find')} value={search}
        onChange={e => useActivity.setState({ query: e.target.value, listScroll: 0 })}/></label>}
      {!uid && <div className="act-filters">{filters.map(k => <button key={k} aria-pressed={filter === k} onClick={() => useActivity.setState({ filter:k, listScroll:0 })}>{t(`activity.${k}`)}</button>)}</div>}
    </>}
    <div className="act-scroll" ref={list} onScroll={e => {
      if (compact) { if (local) local.scroll.current = e.currentTarget.scrollTop }
      else useActivity.setState({ listScroll: e.currentTarget.scrollTop })
    }}>
      {sorted.map(r => <div key={r.key}>{r.element}</div>)}
      {uid && letters.more && <button onClick={letters.more}>{t('activity.moreMail')}</button>}
      {!letters.failed && !rows.length && !feed.unavailable && <p>{t(loading ? 'activity.loading' : 'activity.none')}</p>}
    </div>
  </section>
}

export function ActivityButton({ expanded }: { expanded: boolean }) {
  const { t } = useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [mini, setMini] = useState<Mini | null>(null)
  const [recipient, setRecipient] = useState<string | null>(null)
  const scroll = useRef(0)
  const stay = useRef<Stay | null>(null)
  const count = useInbox(s => s.unreadCount)
  const waits = useSessionAttention()
  const tasks = useUnreadTasks(waits)
  const statuses = useSoloStatus()
  const dm = useAttention(s => s.dm)
  const held = useReadHold(s => s.chats)
  const source = useFeed(s => s.source)
  useEffect(() => {
    const refresh = () => { if (!document.hidden && useActivity.getState().recipient) void refreshMailboxes() }
    const timer = window.setInterval(refresh, 15000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [])
  const humanUnread = useFeed(s => s.data?.recipients.find(r => r.key === 'human')?.events?.some(e => e.unread && !e.muted))
  useEffect(() => {
    if (!source) return
    const refresh = () => { if (!document.hidden) void refreshFeed() }
    refresh()
    const timer = window.setInterval(refresh, 15000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [source])
  // 撤销窗口里压着的私聊按已读算(5 秒后真写回引擎)
  const shown = held.length ? Object.fromEntries(Object.entries(dm).map(([id, d]) => [id, held.includes(id) ? { ...d, unread: false } : d])) : dm
  const shownStatuses = held.length ? new Map([...statuses].filter(([id, v]) => !(v === 'done' && held.includes(id)))) : statuses
  const {count:n, dot} = activityBadge(count + (humanUnread ? 1 : 0), waits, shownStatuses, shown, tasks.size > 0)
  const name = t('activity.title')
  const desc = t(n ? 'ribbon.spaceWaiting' : dot ? 'ribbon.spaceDot' : 'activity.title', { name, n })
  // 浮层从铃铛里流出来(openPanel 跟动效主题:液滴 / 拉伸 / 淡入微缩,同左下角账号面板)。
  // 点空白 / Esc / 再点铃铛 = 倒放缩回;展开成整页、切账号等马上有别的事的,直接撤(drop 在 layout effect 里清场)。
  const popRef = useRef<HTMLDivElement | null>(null)
  const drop = useRef<Droplet | null>(null)
  const dropClosing = useRef(false)
  const close = () => {
    // 焦点还在小窗里才还给铃铛:信里的按钮把人带走时(资料页的模型菜单已经接过焦点),抢回来会把那个菜单关掉
    const at = document.activeElement
    const mine = !at || at === document.body || !!popRef.current?.contains(at)
    setMini(null); setAnchor(null); setRecipient(null); scroll.current = 0; stay.current = null
    if (mine) ref.current?.focus()
  }
  const dismiss = () => {
    const d = drop.current
    if (!d) { close(); return }
    if (dropClosing.current) return
    dropClosing.current = true
    void d.retract().then(() => { if (drop.current === d) close() })
  }
  const open = !!anchor
  useLayoutEffect(() => {
    const el = popRef.current
    if (!open || !el) { drop.current?.cancel(); drop.current = null; dropClosing.current = false; return }
    if (!drop.current && ref.current) drop.current = openPanel(ref.current, el)
  }, [open])
  useEffect(() => () => { drop.current?.cancel() }, [])
  useEffect(() => {
    const reset = () => {
      resetFeed()
      clearMailboxes()
      dropReadAll()
      setMini(null)
      setAnchor(null)
      setRecipient(null)
      scroll.current = 0
      stay.current = null
      useActivity.setState(useActivity.getInitialState(), true)
    }
    const offChannel = subscribeInboxChannel(reset)
    const offAccount = onAccountWillChange(reset)
    return () => { offChannel(); offAccount() }
  }, [])
  // 外部按 id 停在某封信的速览页(Muse 卡的收件箱条目)。铃铛看不见(Mini 窗口、侧栏收起)或小窗正在收起时不接,调用方退回整页。
  useEffect(() => registerLetterPeek(({ id, title }) => {
    const bell = ref.current
    // checkVisibility 连 display:none 祖先 / visibility:hidden 一起算;零尺寸(被收起)也不接
    const rect = bell?.getBoundingClientRect()
    if (!activityEnabled() || !bell || !rect || !bell.checkVisibility({ visibilityProperty: true }) || !rect.width || !rect.height
      || dropClosing.current) return false
    setMini({ kind: 'mail', id, uid: null, title })
    if (!anchor) setAnchor(rect)
    return true
  }), [anchor])
  useEffect(() => {
    if (!anchor) return
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      if (e.repeat) return // 按住不放不连跳两级
      if (mini) setMini(null)
      else dismiss()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [anchor, mini])
  /** 速览页「展开」:浮层定位到同一封 / 同一组,成功才收起小窗,失败留在原处(同 openActivity 的约定)。 */
  const expandPeek = async (peek: Mini) => {
    // 速览里已经按规则记过已读;这里只定位,别把用户刚点的「标为未读」又写回去
    if (peek.kind === 'mail') { if (await openActivity(peek.id, { mark: false })) close(); return }
    if (!await openActivity()) return
    useActivity.setState({ recipient: peek.uid, discussion: peek.id, mail: null, reply: null, query: '', filter: 'all', listScroll: 0 })
    close()
  }
  return <>
    <button ref={ref} className={'rb-btn rb-space'+(anchor?' on':'')} data-activity="" aria-expanded={!!anchor} data-rb-tip={expanded ? undefined : desc} aria-label={desc}
      onClick={e => { if (anchor) dismiss(); else setAnchor(e.currentTarget.getBoundingClientRect()) }}>
      <Bell size={18}/><span className="rb-label">{name}</span>
      {!!n ? <span className="rb-badge">{n}</span> : dot && <span className="rb-badge rb-dot"/>}
    </button>
    {anchor && createPortal(<div className="ui-popover-backdrop" onPointerDown={e => {
      if (e.target !== e.currentTarget) return
      // 铃铛压在 backdrop 底下:收回途中点在铃铛上 = 从这一帧掉头、停在打开(DESIGN「液滴展开」;点空白在收的途中照旧不理)
      const b = ref.current?.getBoundingClientRect()
      const onBell = !!b && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom
      if (onBell && dropClosing.current && drop.current?.reopen?.()) { dropClosing.current = false; return }
      dismiss()
    }}>
      <OverlayAt innerRef={el => { popRef.current = el }} className="ui-popover act-pop" x={anchor.right + 8} y={anchor.bottom} anchorTop={anchor.bottom} prefer="above">
        {mini?.kind === 'chat' ? <ActivityChat key={mini.id} id={mini.id} back={() => setMini(null)} expand={() => {
          const state = useActivity.getState()
          useActivity.setState({ reply: mini.id, recipient: null, discussion: null, mail: null, filter: 'all', query: '', listScroll: 0 })
          void openActivity().then(ok => {
            if (ok) close()
            else if (useActivity.getState().reply === mini.id) useActivity.setState(state)
          })
        }}/> : mini ? <ActivityPeek key={mini.kind + mini.id} peek={mini} back={() => setMini(null)} close={dismiss}
          expand={() => void expandPeek(mini)} chat={id => setMini({ kind: 'chat', id, uid: null })}/>
          : <ActivityList compact close={close} dismiss={dismiss} onPeek={setMini}
            local={{ uid: recipient, setUid: next => { scroll.current = 0; stay.current = null; setRecipient(next) }, scroll, stay }}/>}
      </OverlayAt>
    </div>,document.body)}
  </>
}

export function ActivitySide() { return <div className="act-side"><ActivityList/></div> }

export function ActivityView({ leaf }: ViewProps) {
  const { t } = useI18n()
  const uid = useActivity(s => s.recipient)
  const group = useActivity(s => s.discussion)
  const social = !!(uid || group)
  const id = useActivity(s => s.mail)
  const reply = useActivity(s => s.reply)
  // A detached window has its own renderer. Only hand off the lookup key, never a letter body or draft.
  useEffect(() => {
    const target = leaf.params.letter
    if (typeof target === 'string' && !useActivity.getState().mail && !useActivity.getState().reply) {
      useActivity.setState({ mail: target })
      void useInbox.getState().refreshArchived()
    }
  }, [leaf.id])
  const message = useInbox(s => s.messages.find(m => m.id === id) ?? s.archived.find(m => m.id === id))
  const reader = useRef<HTMLDivElement>(null)
  const [list, setList] = useState(!id && !reply)
  useEffect(() => { setList(social ? !group : !id && !reply) }, [id, reply, group, uid, social])
  const [inline, setInline] = useState(false)
  const ws = useWorkspace(s => s.mainTabs)
  const left = useWorkspace(s => s.leftVisible)
  const api = useWorkspace.getState().api
  const active = api ? activeMainPanel(api)?.id === leaf.id : ws.some(x => x.id === leaf.id && x.active)
  const preview = !!leaf.preview
  // Borrow the workspace tab while Activity owns main focus. Respect manual side switches.
  useLayoutEffect(() => {
    if (!active || preview || !left) return
    const state = useWorkspace.getState()
    const prior = state.leftTabs.find(tab => tab.active)
    const workspace = state.leftTabs.find(tab => tab.type === 'workspace')
    if (!prior || !workspace || prior.type === workspace.type) return
    state.showSideView('left', workspace.type)
    return () => {
      const now = useWorkspace.getState()
      if (now.leftVisible && now.leftTabs.some(tab => tab.type === workspace.type && tab.active)
        && now.leftTabs.some(tab => tab.type === prior.type)) now.showSideView('left', prior.type)
    }
  }, [active, preview, left])
  useLayoutEffect(() => {
    if (preview) return
    const update = () => setInline(!active || !left || !document.querySelector('.act-side')?.getClientRects().length)
    update()
    const observer = new ResizeObserver(update)
    if (reader.current) observer.observe(reader.current)
    return () => observer.disconnect()
  }, [active, left, preview, ws])
  useLayoutEffect(() => {
    const el = reader.current?.querySelector('.ibx-reader')
    if (el) el.scrollTop = useActivity.getState().scroll
  }, [id, !!message])
  const ownList = preview || inline
  return <div className="act-main" data-local={ownList || undefined} data-list={list || (!social && !message && !reply) || undefined}>
    {ownList && <ActivityList onSelect={() => setList(false)}/>}
    <div className="act-reader" ref={reader} onScrollCapture={e => {
      const el = e.target as HTMLElement
      if (el.classList.contains('ibx-reader')) useActivity.setState({scroll:el.scrollTop})
    }}>
      {ownList && (social || !reply) && <button className="act-back" onClick={() => setList(true)}><ChevronLeft size={15}/>{t('activity.show')}</button>}
      {social ? <InteractionReader uid={uid} group={group} sent={discussion => useActivity.setState({ discussion, filter:'all' })}/> : reply ? <ActivityChat key={reply} id={reply} back={() => {
        setList(true)
        useActivity.setState({ reply: null })
      }}/> : message ? <InboxReaderView key={message.id} letter={message.id}/> : <div className="act-empty"><Inbox size={26}/>{t('activity.choose')}</div>}
    </div>
  </div>
}
