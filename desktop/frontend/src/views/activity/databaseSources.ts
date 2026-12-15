import { registerFeed } from '../../amadeus/plugins/databaseCore'
import { nativeFeed, type NativeRecord } from '../../amadeus/plugins/nativeRecords'
import { registerMessages, translate as t, subscribeLocale } from '../../i18n'
import { useInbox, parseUtc, senderOf, isAutomationSender } from '../../stores/inboxStore'
import { currentAuthGeneration, useApp } from '../../stores/appStore'
import { useFeed, refreshFeed } from '../../stores/activitySource'
import { useMailboxes, refreshMailboxes, mailRequest, type Envelope } from '../../stores/agentMail'
import { useAttention, attentionIndex, mergeAttention, localAttentionSignature } from '../../stores/attentionStore'
import { homeAgentDefs } from '../../stores/homeCatalog'
import { agentName } from '../../agentName'
import { homeTarget, targetForSession } from '../../services/engine/targets'
import { readInboxHeaders } from '../../services/backendService'
import { subscribeInboxChannel } from '../../services/inboxChannel'
import { onAccountWillChange } from '../../services/accountTransition'
import { activityLink, type ActivityTarget } from './references'
import { openLetterReference } from './letterReference'

registerMessages({
  'activity.myLetters': {zh:'我的收件箱',en:'My inbox'},
  'activity.agentInbox': {zh:'{name} 的收件箱',en:'Inbox for {name}'},
  'activity.requests': {zh:'等我处理',en:'Needs my attention'},
  'activity.report': {zh:'Agent 来信',en:'Agent letters'},
  'activity.conversation': {zh:'私聊',en:'Direct message'},
  'activity.request': {zh:'审批与询问',en:'Approvals and questions'},
  'activity.interactions': {zh:'小洛书互动',en:'Luoshu interactions'},
})

const agentLabel = (slug:string) => agentName(homeAgentDefs().find(a => a.slug === slug)) || slug
const me = () => t('activity.me')
function date(d: Date | null) {
  if (!d || !Number.isFinite(+d)) return undefined
  return new Date(+d - d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}
function record(target: ActivityTarget, fields: Omit<NativeRecord,'id'|'link'|'open'>): NativeRecord {
  const link = activityLink(target)
  const gen = currentAuthGeneration()
  return { ...fields, id:link, link, open: async () => gen === currentAuthGeneration() && openLetterReference(target) }
}

const watchInbox: Watch = publish => {
  let ticket = 0
  const generation = currentAuthGeneration()
  let scheduled: number | undefined
  const load = async () => {
    const seq = ++ticket
    const live = () => seq === ticket && currentAuthGeneration() === generation
    try {
      const messages = await readInboxHeaders(homeTarget(),live)
      if (!live()) return
      publish(messages.map(m => {
        const report = m.sender_kind === 'agent' && !isAutomationSender(m)
        return record({letter:m.id},{ title:m.title, from:senderOf(m), to:me(), date:date(parseUtc(m.created_at)),
          unread:!m.read_at, report, category:t(report ? 'activity.report' : 'activity.letters') })
      }))
    } catch { if (live()) publish(null) }
  }
  const schedule = () => {
    window.clearTimeout(scheduled)
    scheduled = window.setTimeout(load,250)
  }
  const invalidate = () => { ticket++; publish(null); schedule() }
  const off = [
    subscribeLocale(schedule),subscribeInboxChannel(invalidate),
    useInbox.subscribe((s,p) => { if (s.messages !== p.messages) schedule() }),
    useApp.subscribe((s,p) => { if (s.connState !== p.connState && s.connState === 'ok') schedule() }),
  ]
  const timer = window.setInterval(() => { if (!document.hidden) void load() },30000)
  void load()
  return () => { ticket++; window.clearTimeout(scheduled); window.clearInterval(timer); off.forEach(fn => fn()) }
}

function interactions() {
  const {data,failed} = useFeed.getState()
  const person = data?.recipients.find(p => p.key === 'human')
  if (!person?.events || failed || !data) return null
  return person.events.map(e => {
    const author = data.recipients.find(p => p.uid === e.author)
    const from = author?.key.startsWith('agent:') ? agentLabel(author.key.slice(6)) : t('activity.social')
    const kind = e.kind === 'mention' ? 'mentionedMe' : e.kind === 'reply' ? 'replyEvent' : e.kind === 'discussion' ? 'threadUpdate' : e.kind
    const category = t(`activity.${kind}`)
    return record({recipient:person.uid,event:e.id},{ title:e.excerpt || from + ' · ' + category, from, to:me(),
      date:date(new Date(e.at)), unread:e.unread, category })
  })
}

function sessions(requests:boolean) {
  const {sessions,configBySession,messagesBySession,runningBySession} = useApp.getState()
  const {byTarget,dm} = useAttention.getState()
  const home = homeTarget().key
  const waits = mergeAttention(attentionIndex(byTarget[home] ? {[home]:byTarget[home]} : {}),messagesBySession,runningBySession)
  const rows: NativeRecord[] = []
  for (const s of sessions) {
    if (targetForSession(s.id).key !== home) continue
    const cfg = configBySession[s.id] ?? s.agent_config
    const wait = waits.get(s.id)
    waits.delete(s.id)
    if (requests ? !wait : !(cfg?.soloAgentSlug || cfg?.soloEngineId)) continue
    const title = s.title || cfg?.soloAgentSlug || cfg?.soloEngineId || t('activity.chats')
    const pending = requests && messagesBySession[s.id]?.find(m =>
      m.approvals?.some(a => a.status === 'pending') || m.inquiries?.some(q => q.status === 'pending'))
    rows.push(record(pending ? {session:s.id,message:pending.id} : {session:s.id}, {
      title, date:date(parseUtc(s.updated_at)), unread:requests ? undefined : !!dm[s.id]?.unread,
      from:cfg?.soloAgentSlug ? agentLabel(cfg.soloAgentSlug) : title, to:me(),
      category:requests ? t('activity.wait',{n:wait!.n}) : t('activity.conversation'),
    }))
  }
  // The pending index can outlive the recent-session page. Resolve the
  // exact session on explicit open, without preloading its transcript.
  if (requests) for (const [sid,wait] of waits) {
    if (targetForSession(sid).key !== home) continue
    rows.push(record({session:sid},{title:t('activity.wait',{n:wait.n}),from:t('activity.requests'),
      to:me(),category:t('activity.request')}))
  }
  return rows
}

type Watch = Parameters<typeof nativeFeed>[2]
function observe(kind:'mail'|'social'|'requests'|'chats'): Watch {
  if (kind === 'mail') return watchInbox
  return publish => {
    const gen = currentAuthGeneration()
    const read = () => publish(gen !== currentAuthGeneration() ? null : kind === 'social' ? interactions() : sessions(kind === 'requests'))
    const off = [subscribeLocale(read)]
    if (kind === 'social') {
      off.push(useFeed.subscribe(read))
      void refreshFeed()
    } else {
      off.push(useAttention.subscribe(read),useApp.subscribe((s,p) => {
        if (s.sessions !== p.sessions || s.configBySession !== p.configBySession ||
          (kind === 'requests' && (s.runningBySession !== p.runningBySession || s.messagesBySession !== p.messagesBySession)
            && localAttentionSignature(s) !== localAttentionSignature(p))) read()
      }))
    }
    read()
    return () => off.forEach(fn => fn())
  }
}

function agentInbox(key:string, label:()=>string): Watch {
  return publish => {
    let sequence = 0
    const load = async () => {
      const request = ++sequence
      const rows: NativeRecord[] = []
      try {
        for (;;) {
          const page = await mailRequest<Envelope[]>({op:'list',recipient:key,archived:false,offset:rows.length})
          if (request !== sequence) return
          if (!Array.isArray(page)) throw Error()
          for (const m of page) {
            const [type,slug,identity] = m.sender.split(':')
            const current = useMailboxes.getState().boxes.find(b => b.key === identity)
            const from = type === 'human' ? me() : type === 'plugin' ? t('activity.pluginSender')+' · '+slug
              : current ? agentLabel(current.slug) : slug
            rows.push(record({letter:m.id, mailbox:key},{title:m.title, from, to:label(),
              date:date(new Date(m.sent_at)), category:t('activity.letters'), unread:!m.read_at}))
          }
          if (page.length < 50) break
        }
        publish(rows)
      } catch { if (request === sequence) publish(null) }
    }
    const off = useMailboxes.subscribe((s,p) => {
      if (!s.boxes.some(b => b.key === key)) { sequence++; publish(null) }
      else if (s.revision !== p.revision) void load()
    })
    const timer = window.setInterval(() => { if (!document.hidden) void load() },15000)
    void load()
    return () => { sequence++; window.clearInterval(timer); off() }
  }
}

// Bootstrap installs providers only on the native desktop. The view stores
// provider IDs, never records, titles, links, decisions or receipt state.
export function installActivitySources() {
  const agents = new Map<string,()=>void>()
  let off: (()=>void)[] = []
  const reset = () => {
    for (const stop of [...off,...agents.values()]) stop()
    off = []
    agents.clear()
  }
  const directory = () => {
    const {boxes} = useMailboxes.getState()
    for (const [key,stop] of agents) if (!boxes.some(b => b.key === key)) { stop(); agents.delete(key) }
    for (const box of boxes) if (!agents.has(box.key)) {
      const label = () => agentLabel(useMailboxes.getState().boxes.find(b => b.key === box.key)?.slug ?? box.slug)
      const feed = nativeFeed('agent-'+box.key,() => t('activity.agentInbox',{name:label()}),agentInbox(box.key,label))
      agents.set(box.key,registerFeed('core-activity',feed))
    }
  }
  const install = () => {
    reset()
    for (const [key,name] of [['mail','myLetters'],['chats','chats'],['requests','requests'],['social','interactions']] as const) {
      off.push(registerFeed('core-activity',nativeFeed(key,()=>t(`activity.${name}`),observe(key))))
    }
    off.push(useMailboxes.subscribe(directory))
    if (useApp.getState().connState === 'ok') void refreshMailboxes()
  }
  useApp.subscribe((s,p) => {
    if (off.length && s.connState === 'ok' && p.connState !== 'ok') void refreshMailboxes()
  })
  install()
  onAccountWillChange(reset)
  window.tangu?.onAuthChanged?.(() => queueMicrotask(install))
  window.addEventListener('activity-discover', () => { if (off.length) void refreshMailboxes() })
}
