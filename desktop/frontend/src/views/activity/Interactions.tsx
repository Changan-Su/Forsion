import { useState } from 'react'
import { BookOpen, ExternalLink, MessageCircle } from 'lucide-react'
import { closePreview } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { agentName } from '../../agentName'
import { useHomeAgentDefs } from '../../stores/homeCatalog'
import { discussions, refreshFeed, useFeed, type Interaction } from '../../stores/activitySource'
import { useMailboxes } from '../../stores/agentMail'
import { ReferenceButton } from './ReferenceButton'
import { AgentLetter } from './AgentMail'
import { useApp } from '../../stores/appStore'
import { formatListTime } from '../../format/time'

registerMessages({
  'activity.recipient': { zh: '收件人', en: 'Recipient' },
  'activity.me': { zh: '我', en: 'Me' },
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

export function RecipientPicker({ uid, change }: { uid: string | null; change(id: string | null): void }) {
  const { t } = useI18n()
  const { people, name, person, mailbox } = useInteractions(uid)
  const agents = people.filter(p => p.key !== 'human')
  if (!agents.length && !uid) return null
  return <select className="act-recipient" aria-label={t('activity.recipient')} value={uid ? person?.uid ?? uid : ''} onChange={e => change(e.target.value || null)}>
    <option value="">{t('activity.me')}</option>
    {uid && !person && <option disabled value={uid}>{t('activity.error')}</option>}
    {agents.map(p => {
      const count = (p.events?.filter(e => e.unread).length ?? 0) + (mailbox(p.uid)?.unread ?? 0)
      const label = name(p.uid)
      const duplicate = agents.some(other => other.uid !== p.uid && name(other.uid) === label)
      return <option key={p.uid} value={p.uid}>{label}{duplicate ? ' · ' + p.key.slice(6) : ''}{count ? ' · ' + count : ''}</option>
    })}
  </select>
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
