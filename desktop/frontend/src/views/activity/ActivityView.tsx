import { Suspense, useId, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Bell, Check, ChevronLeft, Inbox, Mail, Maximize2, MessageCircle, Reply, Search, X } from 'lucide-react'
import { activeMainPanel, closePreview, openPanel, OverlayAt, setActiveSpace, useWorkspace, type Droplet, type ViewProps } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { clearMailboxes, refreshMailboxes, useMailboxes } from '../../stores/agentMail'
import { useAgentLetters } from './AgentMail'
import { useInbox, senderOf, parseUtc } from '../../stores/inboxStore'
import { useApp } from '../../stores/appStore'
import { useAttention, useSessionAttention, useSoloStatus } from '../../stores/attentionStore'
import { subscribeInboxChannel } from '../../services/inboxChannel'
import { readTanguChatViews } from '../../amadeus/plugins/tanguSeam'
import { openSession } from '../../sessionNav'
import { formatListTime } from '../../format/time'
import { InboxReaderView } from '../inbox/InboxReaderView'
import { onAccountWillChange } from '../../services/accountTransition'
import { knownTargets } from '../../services/engine/targets'
import { openRemoteSession } from '../../stores/deviceSessionsStore'
import { openSessionFromApproval } from '../../stores/attentionOpen'
import { activityBadge } from './badge'
import { inboxSnippet } from '../inbox/inboxListSource'
import { chooseLetter, openActivity, useActivity } from './activity'
import { discussions, refreshFeed, resetFeed, useFeed } from '../../stores/activitySource'
import { RecipientPicker, InteractionReader, useInteractions } from './Interactions'
import './activity.css'

registerMessages({
  'activity.title': { zh: '动态', en: 'Activity' },
  'activity.all': { zh: '全部', en: 'All' },
  'activity.chats': { zh: '私聊', en: 'Chats' },
  'activity.letters': { zh: '信件', en: 'Mail' },
  'activity.unread': { zh: '未读信件', en: 'Unread mail' },
  'activity.archive': { zh: '已归档', en: 'Archived' },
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
  'activity.readAll': { zh: '信件全部已读', en: 'Mark all mail read' },
})

const filters = ['all','chats','letters','unread','archive'] as const
function ActivityChat({ id, back, expand }: { id: string; back(): void; expand?(): void }) {
  const { t } = useI18n()
  const instance = useId()
  const session = useApp(s => s.sessions.find(row => row.id === id))
  const config = useApp(s => s.configBySession[id]) ?? session?.agent_config
  const Chat = readTanguChatViews()?.Chat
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
      <strong>{session?.title || config?.soloAgentSlug || config?.soloEngineId || t('activity.chats')}</strong>
      {expand && <button className="icon-btn" title={t('activity.open')} onClick={expand}><Maximize2 size={15}/></button>}
    </header>
    {Chat && session && (config?.soloAgentSlug || config?.soloEngineId)
      ? <Suspense fallback={loading}><Chat leaf={leaf} params={params}/></Suspense>
      : <div className="act-empty">{t('inbox.approvalOpenFail')}</div>}
  </section>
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

function ActivityList({ compact, close, dismiss, onSelect, onReply }: { onReply?: (id: string) => void; compact?: boolean; close?: () => void; /** 标题栏 × = 倒放缩回;缺省同 close */ dismiss?: () => void; onSelect?: () => void }) {
  const { t } = useI18n()
  const filterState = useActivity(s => s.filter)
  const search = useActivity(s => s.query)
  const selected = useActivity(s => s.mail)
  const replying = useActivity(s => s.reply)
  const [localRecipient, setLocalRecipient] = useState<string | null>(null)
  const recipient = useActivity(s => s.recipient)
  const group = useActivity(s => s.discussion)
  const uid = compact ? localRecipient : recipient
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
  const attention = useSessionAttention()
  const solo = useSoloStatus()
  const dm = useAttention(s => s.dm)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void refreshFeed()
    if (uid) return
    if (filter === 'archive') void useInbox.getState().refreshArchived()
    else void useInbox.getState().refreshList()
  }, [filter, uid])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = compact ? 0 : useActivity.getState().listScroll
  }, [compact, filter, query, uid])
  const selectFeed = (user: string | null, discussion: string | null) => {
    useActivity.setState({ recipient: user, discussion, query: '', filter: 'all', listScroll: 0 })
  }
  const expand = async (id?: string, thread?: string) => {
    if (!await openActivity(id)) return
    if (!id && (thread || uid !== recipient)) selectFeed(uid, thread ?? null)
    close?.()
  }
  const rows: { key: string; date: number; priority: number; element: React.ReactNode }[] = []
  const messages = filter === 'archive' ? inbox.archived : inbox.messages
  if (filter === 'all') for (const [key, items] of discussions(feed.events)) {
    if (query && !items.some(e => (feed.title(e) + ' ' + (e.excerpt ?? '')).toLowerCase().includes(query))) continue
    const first = items.find(e => e.unread && e.kind === 'mention') ?? items[0]
    const unread = items.filter(e => e.unread).length
    rows.push({ key, date: Date.parse(first.at), priority: unread && !first.muted ? 1 : 0, element:
      <button className="act-item" data-feed="" data-unread={unread > 0 || undefined}
        aria-current={!compact && group === key || undefined}
        onClick={() => {
          if (compact) void expand(undefined, key)
          else { useActivity.setState({ discussion: key }); onSelect?.() }
        }}>
        <BookOpen size={17}/><span><b>{feed.title(first)}</b><span>{first.excerpt || t('activity.social')}</span>
          <small>{t('activity.social')}{first.muted && ' · ' + t('activity.muted')}{items.length > 1 && ' · ' + t('activity.group', {total:items.length, unread})}</small>
        </span><time>{formatListTime(Date.parse(first.at))}</time>
      </button> })
  }
  const agentLetter = (id:string) => {
    const key = 'letter:' + feed.box?.key + ':' + id
    if (compact) void expand(undefined, key)
    else { useActivity.setState({ discussion:key }); onSelect?.() }
  }
  if (uid && feed.box) for (const m of letters.rows) {
    const from = feed.sender(m.sender)
    if (query && ![from, m.title].some(v => v.toLowerCase().includes(query))) continue
    const date = Date.parse(m.sent_at)
    rows.push({ key:m.id, date, priority:m.read_at ? 0 : 1, element:
      <button className="act-item" data-agent-letter="" aria-current={group?.endsWith(':' + m.id) || undefined}
        data-unread={!m.read_at || undefined} onClick={() => agentLetter(m.id)}>
        <Mail size={17}/><span><b>{from}</b><span>{m.title}</span></span><time>{formatListTime(date)}</time>
      </button> })
  }
  if (!uid && filter !== 'chats') for (const m of messages) {
    if (filter === 'unread' && m.read_at) continue
    const sender = senderOf(m)
    if (query && ![sender, m.title, m.body].some(v => v?.toLowerCase().includes(query))) continue
    const date = parseUtc(m.created_at)?.getTime() ?? 0
    rows.push({ key: 'mail:' + m.id, date, priority: m.read_at ? 0 : 1, element:
      <button className="act-item" aria-current={!compact && !group && selected === m.id ? 'true' : undefined} data-unread={!m.read_at || undefined}
        onClick={() => { if (compact) void expand(m.id); else { chooseLetter(m.id); onSelect?.() } }}>
        <Mail size={17}/><span><b>{sender}</b><span>{m.title}</span>{!compact && <small>{inboxSnippet(m.body, m.title)}</small>}</span><time>{formatListTime(date)}</time>
      </button> })
  }
  if (!uid && (filter === 'all' || filter === 'chats')) for (const s of sessions) {
    const n = attention.get(s.id)?.n ?? 0
    const cfg = configs[s.id] ?? s.agent_config
    const chat = !!(cfg?.soloAgentSlug || cfg?.soloEngineId || solo.has(s.id))
    if ((!chat && !n) || (filter === 'chats' && !chat) || (query && !s.title?.toLowerCase().includes(query))) continue
    const fresh = !!dm[s.id]?.unread || solo.get(s.id) === 'done'
    const snippet = histories[s.id]?.slice().reverse().find(m => m.role === 'assistant' && m.content && m.status !== 'streaming' && (!dm[s.id]?.unread || m.origin?.startsWith('proactive')))
    const title = s.title || cfg?.soloAgentSlug || cfg?.soloEngineId || t('activity.chats')
    const reply = () => {
      if (onReply) onReply(s.id)
      else { useActivity.setState({ reply: s.id, mail: null, discussion: null }); onSelect?.() }
    }
    const go = () => {
      if (!compact && chat && !n) return reply()
      close?.(); closePreview(); setActiveSpace('tangu'); openSession(s.id)
    }
    rows.push({ key: 'session:' + s.id, date: parseUtc(s.updated_at)?.getTime() ?? 0, priority: n ? 3 : fresh || dm[s.id]?.awaiting ? 2 : 0, element:
      <div className="act-session">
        <button className="act-item" onClick={go} aria-current={!compact && !group && replying === s.id || undefined} data-unread={fresh || undefined}>
          <MessageCircle size={17}/><span><b>{title}</b><span>{n ? t('activity.wait',{n}) : snippet?.content.slice(0,100) || t('activity.latest')}</span></span>
        </button>
        {compact && chat && !n && <button className="act-answer" onClick={reply}><Reply size={14}/>{t('activity.reply')}</button>}
      </div> })
  }
  if (!uid && filter === 'all' && !query) for (const [id, wait] of attention) {
    if (sessions.some(s => s.id === id)) continue
    rows.push({ key: 'request:' + id, date: 0, priority: 3, element:
      <button className="act-item" onClick={() => {
        close?.()
        closePreview()
        void openRequest(id).then(ok => { if (!ok) useApp.getState().toast(t('inbox.approvalOpenFail'), true) })
      }}><Bell size={17}/>{t('activity.wait', {n:wait.n})}</button> })
  }
  rows.sort((a,b) => b.priority - a.priority || b.date - a.date)
  const loading = uid ? false : filter === 'archive' ? !inbox.archivedLoaded : !inbox.listLoaded
  return <section className="act-list">
    <header><strong>{t('activity.title')}</strong>
      <RecipientPicker uid={uid} change={next => compact ? setLocalRecipient(next) : selectFeed(next, null)}/>
      {compact && <><button title={t('activity.open')} onClick={() => void expand()}><Maximize2 size={15}/></button>
        <button title={t('activity.close')} onClick={dismiss ?? close}><X size={15}/></button></>}
    </header>
    {uid && <small className="act-observe">{t('activity.observe')}</small>}
    {uid && feed.box && <div className="act-filters">
      <button data-agent-write="" onClick={() => agentLetter('new')}>{t('activity.write')}</button>
      {!compact && (['all','archive'] as const).map(k => <button key={k} aria-pressed={filter === k}
        onClick={() => useActivity.setState({ filter:k, discussion:null, listScroll:0 })}>{t(`activity.${k}`)}</button>)}
    </div>}
    {(letters.failed || (mailFailure && uid)) && <button onClick={() => void refreshMailboxes()}>{t('activity.mailFailed')}</button>}
    {feed.unavailable && <button onClick={() => void refreshFeed()}>{t('activity.error')}</button>}
    {!compact && <>
      <label><Search size={14}/><input placeholder={t('activity.find')} value={search}
        onChange={e => useActivity.setState({ query: e.target.value, listScroll: 0 })}/></label>
      {!uid && <div className="act-filters">{filters.map(k => <button key={k} aria-pressed={filter === k} onClick={() => useActivity.setState({ filter:k, listScroll:0 })}>{t(`activity.${k}`)}</button>)}</div>}
      {(filter === 'letters' || filter === 'unread') && inbox.unreadCount > 0 && <button onClick={() => inbox.readAll()}><Check size={14}/>{t('activity.readAll')}</button>}
    </>}
    <div className="act-scroll" ref={list} onScroll={e => { if (!compact) useActivity.setState({ listScroll: e.currentTarget.scrollTop }) }}>
      {rows.map(r => <div key={r.key}>{r.element}</div>)}
      {uid && letters.more && <button onClick={letters.more}>{t('activity.moreMail')}</button>}
      {!letters.failed && !rows.length && !feed.unavailable && <p>{t(loading ? 'activity.loading' : 'activity.none')}</p>}
    </div>
  </section>
}

export function ActivityButton({ expanded }: { expanded: boolean }) {
  const { t } = useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [mini, setMini] = useState<string | null>(null)
  const count = useInbox(s => s.unreadCount)
  const waits = useSessionAttention()
  const statuses = useSoloStatus()
  const dm = useAttention(s => s.dm)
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
  const {count:n, dot} = activityBadge(count + (humanUnread ? 1 : 0), waits, statuses, dm)
  const name = t('activity.title')
  const desc = t(n ? 'ribbon.spaceWaiting' : dot ? 'ribbon.spaceDot' : 'activity.title', { name, n })
  // 浮层从铃铛里流出来(openPanel 跟动效主题:液滴 / 拉伸 / 淡入微缩,同左下角账号面板)。
  // 点空白 / Esc / 再点铃铛 = 倒放缩回;展开成整页、切账号等马上有别的事的,直接撤(drop 在 layout effect 里清场)。
  const popRef = useRef<HTMLDivElement | null>(null)
  const drop = useRef<Droplet | null>(null)
  const dropClosing = useRef(false)
  const close = () => { setMini(null); setAnchor(null); ref.current?.focus() }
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
      setMini(null)
      setAnchor(null)
      useActivity.setState(useActivity.getInitialState(), true)
    }
    const offChannel = subscribeInboxChannel(reset)
    const offAccount = onAccountWillChange(reset)
    const open = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (!ref.current || !useApp.getState().sessions.some(s => s.id === id)) return
      setMini(id)
      setAnchor(ref.current.getBoundingClientRect())
    }
    window.addEventListener('activity-reply', open)
    return () => { offChannel(); offAccount(); window.removeEventListener('activity-reply', open) }
  }, [])
  useEffect(() => {
    if (!anchor) return
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      if (mini) setMini(null)
      else dismiss()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [anchor, mini])
  return <>
    <button ref={ref} className={'rb-btn rb-space'+(anchor?' on':'')} data-activity="" aria-expanded={!!anchor} data-rb-tip={expanded ? undefined : desc} aria-label={desc}
      onClick={e => { if (anchor) dismiss(); else setAnchor(e.currentTarget.getBoundingClientRect()) }}>
      <Bell size={18}/><span className="rb-label">{name}</span>
      {!!n ? <span className="rb-badge">{n}</span> : dot && <span className="rb-badge rb-dot"/>}
    </button>
    {anchor && createPortal(<div className="ui-popover-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) dismiss() }}>
      <OverlayAt innerRef={el => { popRef.current = el }} className="ui-popover act-pop" x={anchor.right + 8} y={anchor.bottom} anchorTop={anchor.bottom} prefer="above">
        {mini ? <ActivityChat key={mini} id={mini} back={() => setMini(null)} expand={() => {
          const state = useActivity.getState()
          useActivity.setState({ reply: mini, recipient: null, discussion: null, mail: null, filter: 'all', query: '', listScroll: 0 })
          void openActivity().then(ok => {
            if (ok) close()
            else if (useActivity.getState().reply === mini) useActivity.setState(state)
          })
        }}/> : <ActivityList compact close={close} dismiss={dismiss} onReply={setMini}/>}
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
