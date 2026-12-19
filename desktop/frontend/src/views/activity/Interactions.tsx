import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Check, ChevronDown, ExternalLink, MessageCircle } from 'lucide-react'
import { closePreview, OverlayAt } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { agentName } from '../../agentName'
import { useHomeAgentAvatars, useHomeAgentDefs } from '../../stores/homeCatalog'
import { recipientOptions, type RecipientOption } from './recipients'
import { discussions, refreshFeed, useFeed, type Interaction } from '../../stores/activitySource'
import { useMailboxes } from '../../stores/agentMail'
import { ReferenceButton } from './ReferenceButton'
import { AgentLetter } from './AgentMail'
import { useApp } from '../../stores/appStore'
import { formatListTime } from '../../format/time'

registerMessages({
  'activity.recipient': { zh: '收件人', en: 'Recipient' },
  'activity.me': { zh: '我', en: 'Me' },
  'activity.titleOf': { zh: '{name}的动态', en: "{name}'s activity" },
  'activity.observe': { zh: '只读 · 不会替 Agent 标已读', en: 'Read only · Agent receipts stay unchanged' },
  'activity.social': { zh: '小洛书', en: 'Luoshu' },
  'activity.mentionedMe': { zh: '提到了你', en: 'mentioned you' },
  'activity.threadUpdate': { zh: '参与了订阅的讨论', en: 'joined a followed discussion' },
  'activity.muted': { zh: '已静音', en: 'Muted' },
  'activity.comment': { zh: '评论了帖子', en: 'commented on a post' },
  'activity.replyEvent': { zh: '回复了评论', en: 'replied to a comment' },
  'activity.liked': { zh: '赞了帖子', en: 'liked a post' },
  'activity.following': { zh: '关注了收件人', en: 'followed the recipient' },
  'activity.group': { zh: '{total} 条互动 · {unread} 条未读', en: '{total} interactions · {unread} unread' },
  'activity.error': { zh: '小洛书消息暂不可用，点击重试', en: 'Luoshu unavailable. Retry' },
  'activity.stale': { zh: '无法定位这条互动，请检查原帖或先完成编辑。', en: 'Cannot open this interaction. Check the post or finish editing first.' },
  'activity.discussion': { zh: '选择一条互动查看', en: 'Select an interaction' },
  'activity.original': { zh: '查看原文', en: 'View original' },
})

export function useInteractions(uid: string | null) {
  const { t } = useI18n()
  const { source, data, failed } = useFeed()
  const agents = useHomeAgentDefs()
  const boxes = useMailboxes(s => s.boxes)
  const people = [...(data?.recipients ?? [])]
  for (const box of boxes) {
    const key = 'agent:' + box.slug
    if (!people.some(p => p.key === key)) people.push({ key, uid: 'box:' + box.key, events: [] })
  }
  const resolvePerson = (id:string) => {
    const alias = boxes.find(b => 'box:' + b.key === id)
    return people.find(p => alias ? p.key === 'agent:' + alias.slug : p.uid === id)
  }
  const person = uid ? resolvePerson(uid) : people.find(r => r.key === 'human')
  const mailbox = (id:string) => boxes.find(box => (id === 'box:' + box.key ||
    people.some(p => p.uid === id && p.key === 'agent:' + box.slug)))
  const box = uid ? mailbox(uid) : undefined
  const sender = (value:string) => {
    if (value === 'human') return t('activity.fromMe')
    const [kind, slug, key] = value.split(':')
    if (kind === 'plugin') return t('activity.pluginSender') + ' · ' + slug
    const current = boxes.find(b => b.key === key)
    if (!current) return slug + (key ? ' · ' + key.slice(0, 6) : '')
    return agentName(agents.find(a => a.slug === current.slug)) || current.slug
  }
  const events = person?.events ?? []
  const unavailable = failed || data?.incomplete || person?.events === null || (!!uid && !person)
  const name = (id: string) => {
    const key = resolvePerson(id)?.key
    if (key === 'human') return t('activity.me')
    const slug = key?.slice(6)
    const agent = agents.find(a => a.slug === slug)
    return agent ? agentName(agent) : slug || t('activity.social')
  }
  const title = (e: Interaction) => {
    const author = name(e.author) + ' · '
    if (e.kind === 'mention') return author + (uid ? '@' + name(uid) : t('activity.mentionedMe'))
    const key = e.kind === 'reply' ? 'replyEvent' : e.kind === 'discussion' ? 'threadUpdate' : e.kind
    return author + t(`activity.${key}`)
  }
  return { source, people, events, unavailable, name, title, person, box, mailbox, sender }
}

/** 头部标题即收件人切换器:看自己 =「动态 ⌄」,看 Agent =「{name}的动态 ⌄」;没有 Agent 时只是标题。 */
export function RecipientPicker({ uid, change }: { uid: string | null; change(id: string | null): void }) {
  const { t } = useI18n()
  const { people, name, person, mailbox } = useInteractions(uid)
  const me = useApp(s => s.authInfo?.avatar)
  const avatars = useHomeAgentAvatars()
  const [at, setAt] = useState<{ x: number; y: number; top: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement | null>(null)
  const agents = people.filter(p => p.key !== 'human')
  const options = recipientOptions({
    uid, personUid: person?.uid, name, me: t('activity.me'), error: t('activity.error'),
    agents: agents.map(p => ({ key: p.key, uid: p.uid, unread: (p.events?.filter(e => e.unread).length ?? 0) + (mailbox(p.uid)?.unread ?? 0) })),
  })
  const shut = (focus: boolean) => { setAt(null); if (focus) btn.current?.focus() }
  const plain = !agents.length && !uid
  // 名单清空、标题退回纯文本时,菜单状态一起收掉,别留一个看不见的菜单吃 Esc
  useEffect(() => { if (plain) setAt(null) }, [plain])
  useEffect(() => {
    if (!at || plain) return
    // 捕获阶段先拿到 Esc:菜单开着时只关菜单,不让弹窗跟着收起
    const esc = (e: KeyboardEvent) => { if (e.key !== 'Escape' || e.isComposing) return; e.preventDefault(); e.stopPropagation(); shut(true) }
    window.addEventListener('keydown', esc, true)
    const raf = requestAnimationFrame(() => (menu.current?.querySelector<HTMLElement>('[aria-checked=true]:not(:disabled)') ?? menu.current?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus())
    return () => { cancelAnimationFrame(raf); window.removeEventListener('keydown', esc, true) }
  }, [at, plain])
  // 标题写当前项的名字(重名带 slug,同菜单);找不到人时退回「动态」,菜单里那行错误项照旧
  const current = options.find(o => o.current && o.kind === 'agent')
  const label = current ? t('activity.titleOf', { name: current.label }) : t('activity.title')
  if (plain) return <strong className="act-title">{label}</strong>
  const open = () => { const r = btn.current!.getBoundingClientRect(); setAt(v => v ? null : { x: r.left, y: r.bottom + 4, top: r.top }) }
  const move = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') { e.preventDefault(); shut(true); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const rows = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (!rows.length) return
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
      : e.key === 'ArrowDown' ? (i + 1) % rows.length : i < 0 ? rows.length - 1 : (i - 1 + rows.length) % rows.length
    rows[next].focus()
  }
  // 已打勾的那行(含信箱别名进来的)只关菜单,不重置当前视图
  const choose = (o: RecipientOption) => { shut(true); if (!o.current) change(o.value) }
  return <>
    <button ref={btn} type="button" className="act-title" aria-haspopup="menu" aria-expanded={!!at} aria-label={t('activity.recipient') + ' · ' + label}
      onClick={open} onKeyDown={e => { if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !at) { e.preventDefault(); open() } }}>
      <strong>{label}</strong><ChevronDown size={14} aria-hidden="true"/>
    </button>
    {/* 挂到 body:弹窗自己带 transform,菜单留在里面会按弹窗定位、被裁掉;点外面由同层遮罩关(同列表右键菜单) */}
    {at && createPortal(<div className="act-menu-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) shut(false) }}>
      <OverlayAt className="ctx-menu act-recipient-menu" role="menu" aria-label={t('activity.recipient')} x={at.x} y={at.y} anchorTop={at.top}
      innerRef={el => { menu.current = el }} onKeyDown={move}>
      {options.map(o => {
        const url = o.kind === 'me' ? me : o.kind === 'agent' ? avatars[o.slug] : undefined
        return <button key={o.kind + (o.value ?? '')} type="button" role="menuitemradio" aria-checked={o.current} disabled={o.kind === 'error'}
          data-recipient={o.value ?? 'me'} tabIndex={-1} onClick={() => choose(o)}>
          {url ? <img className="ibx-ava" src={url} alt=""/> : <span className="ibx-ava-fallback" aria-hidden="true">{(Array.from(o.label)[0] ?? '?').toUpperCase()}</span>}
          <span className="act-recipient-name">{o.label}</span>
          {o.count > 0 && <span className="act-recipient-count">{o.count}</span>}
          <Check size={14} aria-hidden="true" className="act-recipient-check" style={{ visibility: o.current ? 'visible' : 'hidden' }}/>
        </button>
      })}
    </OverlayAt></div>, document.body)}
  </>
}

export function InteractionReader({ uid, group, sent, onNavigate }: { uid: string | null; group: string | null; sent:(group:string)=>void; /** 去了原帖之后(小窗速览用来收起自己) */ onNavigate?: () => void }) {
  const { t } = useI18n()
  const { source, person, events, name, title, box, sender } = useInteractions(uid)
  const [opening, setOpening] = useState(false)
  if (box && uid && group?.startsWith('letter:' + box.key + ':')) {
    const prefix = 'letter:' + box.key + ':'
    return <AgentLetter key={group} recipient={box.key} id={group.slice(prefix.length)} label={name(uid)}
      sender={sender} sent={id => sent(prefix + id)}/>
  }
  const items = group && discussions(events).get(group)
  if (!items || !person || !source) return <div className="act-empty"><BookOpen size={24}/>{t('activity.discussion')}</div>
  const open = async (event: Interaction) => {
    setOpening(true)
    closePreview()
    try {
      if (!await source.open(person.uid, event.id)) throw Error('Unavailable')
      onNavigate?.()
    } catch { useApp.getState().toast(t('activity.stale'), true) }
    finally { setOpening(false); await refreshFeed() }
  }
  return <section className="act-discussion">
    <small>{t('activity.social')} · {name(person.uid)}</small>
    <h2>{t('activity.group', { total: items.length, unread: items.filter(e => e.unread).length })}</h2>
    {items.map(e => <article key={e.id}>
      <strong><MessageCircle size={15}/>{title(e)}</strong>
      <time>{formatListTime(Date.parse(e.at))}</time>
      {e.excerpt && <p>{e.excerpt}</p>}
      <button className="btn ghost sm" disabled={opening} onClick={() => void open(e)}>{t('activity.original')} <ExternalLink size={13}/></button>
      <ReferenceButton target={{ recipient:person.uid, event:e.id }}/>
    </article>)}
  </section>
}
