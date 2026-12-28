/**
 * 插件用的聊天零件(`ctx.ui.openProfileCard / mountContactBar / mountMessageList / mountConversationList / mountContactHero`)。
 * 结构和类名来自 chatParts.tsx / ProfileCardFrame.tsx,本机私聊、团队、侧栏画的是同一份;这里只把插件给的数据接上去。
 * 数据形状由 pluginStore 先查过;插件的字一律当文本画,回调一律经 host.guard。生命周期由 pluginStore 记账。
 */
import React, { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ChevronLeft } from 'lucide-react'
import { mountHostReact } from '@lcl/components'
import type {
  PluginChatFace, PluginChatItem, PluginChatMessage, PluginContactBar, PluginContactHero, PluginConversation, PluginConversationList, PluginMessageList, PluginProfileCard,
} from '../../../amadeus/plugins/types'
import type { ChatPartsHost, TanguChatParts } from '../../../amadeus/plugins/tanguSeam'
import { AgentAvatar } from '../../../components/AgentAvatar'
import { HostLocaleProvider, registerMessages, useI18n } from '../../../i18n'
import { StatusMark } from '../AttentionDot'
import { dmTimeRows } from '../dm'
import { BarButton, ContactBarFrame, ContactHeroFrame, ConversationRow, MessageRow, TimeRow, continuations, firstChar, pressable } from './chatParts'
import { CardActs, CardChip, CardHero, CardRows, ProfileCardFrame, type ProfileCardControl } from './ProfileCardFrame'
import './chatParts.css'

registerMessages({
  'chatparts.rowMenu': { zh: '更多操作', en: 'More actions' },
})

type At = { x: number; y: number }

// ── 比内容,不比对象 ─────────────────────────────────────────────────────────

const words = (v: unknown): unknown => (v && typeof v === 'object' ? { ...v } : v)
const faceOf = (f: PluginChatFace): PluginChatFace => ({ name: words(f.name) as PluginChatFace['name'], avatar: f.avatar, icon: f.icon, badge: f.badge })

/** 插件可能就地改自己的对象再传回来:留一份快照才比得出变没变。只抄画得到的那几个字段 —— 插件自己挂的别的东西
 *  (指回整个会话的引用之类)不碰。函数和 DOM 元素按引用留。 */
function itemOf(x: PluginChatItem): PluginChatItem {
  if (x.kind === 'note') return { id: x.id, kind: 'note', at: x.at, text: words(x.text) as string }
  if (x.kind === 'block') return { id: x.id, kind: 'block', at: x.at, content: x.content }
  const m = x as PluginChatMessage
  return {
    id: m.id, side: m.side, at: m.at, author: { ...faceOf(m.author), id: m.author.id, tag: words(m.author.tag) as string },
    text: words(m.text) as string, bubbles: m.bubbles?.map((b) => ({ text: words(b.text) as string, content: b.content })), foot: words(m.foot) as string, before: m.before, content: m.content, below: m.below, faded: !!m.faded,
    actions: m.actions?.map((a) => ({ id: a.id, icon: a.icon, label: words(a.label) as string, disabled: !!a.disabled, danger: !!a.danger })),
  }
}
const conversationOf = (c: PluginConversation): PluginConversation => ({ ...faceOf(c), id: c.id, preview: words(c.preview) as string, at: c.at, unread: c.unread, muted: !!c.muted, working: !!c.working })

/** 快照里只有普通对象、数组、函数、元素,不会绕圈。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || a instanceof Node || b instanceof Node) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** 函数写的文字这一刻的值,连成一串:函数还是那个函数,字可能已经变了。没有函数 = 空串。 */
function spoken(v: unknown, text: ChatPartsHost['text']): string {
  if (typeof v === 'function') return `${text(v)}\0`
  if (!v || typeof v !== 'object' || v instanceof Node) return ''
  return Object.values(v).map((x) => spoken(x, text)).join('')
}

interface Kept<I> { item: I; spoken: string }
/** 按 id 对上一轮:内容没变的那条沿用旧快照(memo 的行不重画)。重复的 id 只留第一条。 */
function reconcile<I extends { id: string }>(prev: Map<string, Kept<I>>, items: I[], copy: (x: I) => I, text: ChatPartsHost['text'], where: string): Map<string, Kept<I>> {
  const out = new Map<string, Kept<I>>()
  for (const it of items) {
    if (out.has(it.id)) { console.warn(`[amadeus] ${where}: duplicate id "${it.id}" ignored`); continue }
    const old = prev.get(it.id), next = copy(it), said = spoken(next, text)
    const same = !!old && sameValue(old.item, next)
    out.set(it.id, same && old.spoken === said ? old : { item: same ? old.item : next, spoken: said })
  }
  return out
}

// ── 小件 ─────────────────────────────────────────────────────────────────

const Glyph = ({ host, name, size }: { host: ChatPartsHost; name?: string; size?: number }): React.ReactElement | null => {
  const C = host.icon(name)
  return C ? <C size={size} /> : null
}

function Face({ host, face }: { host: ChatPartsHost; face: PluginChatFace }): React.ReactElement {
  const name = host.text(face.name)
  const avatar = host.avatar(face.avatar)
  if (!avatar && host.icon(face.icon)) return <span className="agent-avatar-initial agent-avatar-fill cp-icon" aria-hidden="true"><Glyph host={host} name={face.icon} /></span>
  return <AgentAvatar name={name} url={avatar} fill initialClassName="cp-initial" />
}

/** 没有角标 = null(不是 undefined):以后可能有,见 withCorner。 */
const corner = (host: ChatPartsHost, face: PluginChatFace): React.ReactNode =>
  (host.icon(face.badge) ? <span className="cp-corner" aria-hidden="true"><Glyph host={host} name={face.badge} /></span> : null)

/** 这次挂载里正搬着的插件元素。React 卸载要晚一拍,收掉那一刻按这份当场归还。 */
type Held = Set<() => void>
const HeldSlots = createContext<Held | null>(null)

/** 插件自己的 DOM:只搬进来、摘下去,不改不克隆。 */
function Slot({ el, className = 'cp-slot', onContextMenu }: { el: HTMLElement; className?: string; onContextMenu?: React.MouseEventHandler }): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  const held = useContext(HeldSlots)
  useLayoutEffect(() => {
    const at = ref.current!
    at.append(el)
    const release = (): void => { held?.delete(release); if (el.parentNode === at) el.remove() }
    held?.add(release)
    return release
  }, [el, held])
  return <div ref={ref} className={className} onContextMenu={onContextMenu} />
}

/** update() 返回时 DOM 已经是新的:插件接着量高度、定滚动位置。 */
function mountSync<V>(el: HTMLElement, value: V, draw: (v: V) => React.ReactNode, gone: () => void = () => {}): { update(v: V): void; dispose(): void } {
  const held: Held = new Set()
  const tree = (v: V): React.ReactElement => <HostLocaleProvider><HeldSlots.Provider value={held}>{draw(v)}</HeldSlots.Provider></HostLocaleProvider>
  let m!: ReturnType<typeof mountHostReact>
  flushSync(() => { m = mountHostReact(el, tree(value), () => { for (const release of [...held]) release(); gone() }) })
  return { update: (v) => flushSync(() => m.render(tree(v))), dispose: m.dispose }
}

// ── 资料卡 ───────────────────────────────────────────────────────────────

function Card({ anchor, card, host, control, onClose }: { anchor: HTMLElement; card: PluginProfileCard; host: ChatPartsHost; control: React.Ref<ProfileCardControl>; onClose: () => void }): React.ReactElement {
  const { t } = useI18n()
  const { text } = host
  const marked = useRef<{ el: HTMLElement; undo: () => void } | null>(null)
  useEffect(() => () => { marked.current?.undo(); marked.current = null }, [])
  const name = text(card.name)
  const tag = text(card.tag), subtitle = text(card.subtitle), state = text(card.status?.label), note = text(card.note)
  const tone = card.status?.tone ?? 'idle'
  return (
    <ProfileCardFrame anchor={anchor} from={card.from === 'name' ? 'name' : 'avatar'} side={card.side === 'left' ? 'left' : 'right'}
      label={t('pc.label', { name })} onClose={onClose} control={control}
      elRef={(el) => { if (marked.current?.el !== el) { marked.current?.undo(); marked.current = { el, undo: host.mark(el) } } }}>
      {(act) => <>
        <CardHero portrait={<Face host={host} face={card} />} corner={corner(host, card)} name={name}
          chip={tag ? <CardChip>{tag}</CardChip> : undefined} handle={subtitle || undefined}
          state={state ? <span className={`pc-state${tone === 'active' ? ' working' : ''}`} data-tone={tone}><i />{state}</span> : undefined} />
        <CardRows rows={(card.rows ?? []).map((r) => ({ key: r.id, label: text(r.label), value: text(r.value) }))} />
        {note && <p className="pc-note">{note}</p>}
        <CardActs items={(card.actions ?? []).slice(0, 4).map((a) => ({
          id: a.id, icon: <Glyph host={host} name={a.icon} size={18} />, label: text(a.label), disabled: a.disabled, title: text(a.title) || undefined,
          run: act(() => host.guard(() => a.run())),
        }))} />
      </>}
    </ProfileCardFrame>
  )
}

/** 插件开着的那张。和本机的卡一起只留一张,由 ProfileCardFrame 管;这里认的是「同一个锚点再点一次」。 */
let openCard: { anchor: HTMLElement; dismiss(): void; close(): void; after: Array<() => void> } | null = null

const card: TanguChatParts['card'] = (anchor, first, host, on) => {
  if (openCard?.anchor === anchor) { // 再点同一个头像 = 收起;这一次的 onClose 排在那张卡后面
    openCard.after.push(on.closed)
    on.gone()
    openCard.dismiss()
    return { update() {}, close() {} }
  }
  openCard?.close()
  const control = React.createRef<ProfileCardControl>()
  let m: ReturnType<typeof mountSync<PluginProfileCard>> | null = null
  let gone = false
  const finish = (): void => {
    m?.dispose()
    // 卡画在 body 上,要等 React 卸完(dispose 排的那个 microtask)才真的不在页面上
    queueMicrotask(() => { for (const f of [on.closed, ...me.after]) f() })
  }
  const close = (): void => {
    if (gone) return
    gone = true
    if (openCard === me) openCard = null
    anchor.setAttribute('aria-expanded', 'false')
    on.gone()
    if (m) finish()
  }
  const me = { anchor, dismiss: () => { if (control.current) control.current.dismiss(); else close() }, close, after: [] as Array<() => void> }
  openCard = me
  anchor.setAttribute('aria-expanded', 'true')
  try {
    m = mountSync(document.createElement('div'), first, (c) => <Card anchor={anchor} card={c} host={host} control={control} onClose={close} />)
  } catch (e) { close(); finish(); throw e }
  if (gone) finish() // 第一次画的时候就被收掉了
  return { update: (c) => { if (!gone) m!.update(c) }, close }
}

// ── 联系人条、空状态头 ─────────────────────────────────────────────────────

function Bar({ bar, host }: { bar: PluginContactBar; host: ChatPartsHost }): React.ReactElement {
  const { t } = useI18n()
  const { text, guard } = host
  const name = text(bar.name)
  const status = text(bar.status?.label)
  const hit = (from: 'avatar' | 'name') => (bar.onProfile
    ? { ...pressable((el) => guard(() => bar.onProfile!(el, from)), t('dm.openProfile', { name })), 'data-profile-hit': from }
    : undefined)
  const { back, action } = bar
  return (
    <ContactBarFrame avatar={<Face host={host} face={bar} />} corner={corner(host, bar)} avatarAttrs={hit('avatar')} name={name} nameAttrs={hit('name')}
      lead={back && <button type="button" className="t2-iconbtn" aria-label={text(back.label)} title={text(back.label)} onClick={() => guard(() => back.run())}><ChevronLeft size={16} /></button>}
      status={status ? <span className="t2-dm-bar-status" data-dm-status={bar.status?.tone === 'warning' ? 'waiting' : 'idle'}>{status}</span> : undefined}>
      {action && <BarButton dot={action.dot} aria-pressed={action.pressed} onClick={(e) => { const el = e.currentTarget; guard(() => action.run(el)) }}><Glyph host={host} name={action.icon} size={14} />{text(action.label)}</BarButton>}
    </ContactBarFrame>
  )
}

function Hero({ hero, host }: { hero: PluginContactHero; host: ChatPartsHost }): React.ReactElement {
  useI18n()
  return <ContactHeroFrame avatar={<Face host={host} face={hero} />} corner={corner(host, hero)} name={host.text(hero.name)} about={host.text(hero.about) || undefined} />
}

// ── 消息列 ───────────────────────────────────────────────────────────────

/** 行拿到的都是不变的东西:回调走这个对象,每次现取插件最新给的那一份。 */
interface ListApi {
  host: ChatPartsHost
  profile(id: string, anchor: HTMLElement, from: 'avatar' | 'name'): void
  action(id: string, actionId: string, anchor: HTMLElement): void
  menu(id: string, e: React.MouseEvent): void
  row(id: string, el: HTMLElement | null): void
}

const Item = memo(function Item({ item, time, withDay, joined, names, hits, menu, presses, api }: {
  item: PluginChatItem
  /** 这条上面的时间行;没有 = undefined。 */
  time?: number
  withDay?: boolean
  /** 和上一条是同一个人连着发的(中间没有时间行):贴紧;左侧的头像和名字不再画。 */
  joined: boolean
  names: boolean
  /** 头像和名字点得动 / 气泡有右键菜单。 */
  hits: boolean
  menu: boolean
  /** 有人听操作按钮;没有就不画,免得画出点了没反应的。 */
  presses: boolean
  /** 函数写的文字现在的值(spoken):只用来让 memo 认出字变了。 */
  said: string
  api: ListApi
}): React.ReactElement {
  const { t } = useI18n()
  const { host } = api
  const { text } = host
  const ref = useMemo(() => (el: HTMLElement | null) => api.row(item.id, el), [api, item.id])
  const timeRow = time !== undefined && <TimeRow at={time} withDay={!!withDay} />
  if (item.kind === 'note') return <>{timeRow}<div ref={ref} className="t2-dm-time cp-note" data-chat-item={item.id}>{text(item.text)}</div></>
  if (item.kind === 'block') return <>{timeRow}<div ref={ref} className="cp-block" data-chat-item={item.id}><Slot el={item.content} /></div></>

  const m = item as PluginChatMessage
  const right = m.side === 'right'
  const name = text(m.author.name)
  const cont = joined && !right
  const tag = text(m.author.tag), foot = text(m.foot)
  const hit = (from: 'avatar' | 'name') => (hits ? { ...pressable((el) => api.profile(m.id, el, from), t('dm.openProfile', { name })), 'data-profile': from } : undefined)
  // 引用坐第一个气泡;什么都没写的气泡不画。按位次当 key,分成几个时前面那几个里的插件元素不挪窝
  const bubbles = (m.bubbles?.length ? m.bubbles : [{ text: m.text, content: m.content }])
    .map((b, i) => ({ body: text(b.text), content: b.content, before: i === 0 ? m.before : undefined }))
    .filter((b) => b.body || b.content || b.before)
  const bubble = bubbles.length > 0
  const acts = (presses && m.actions) || []
  const onMenu = menu ? (e: React.MouseEvent) => api.menu(m.id, e) : undefined
  return <>
    {timeRow}
    <MessageRow side={m.side} rowRef={ref} className={right ? 't2-userwrap--inline' : undefined}
      attrs={{ 'data-chat-item': m.id, 'data-cp-joined': joined ? '' : undefined, ...(right ? {} : { 'data-dm': '', 'data-dm-cont': cont ? '' : undefined, 'data-names': names && !cont ? '' : undefined }) }}
      avatarUrl={host.avatar(m.author.avatar)} avatar={host.icon(m.author.icon) ? <Glyph host={host} name={m.author.icon} size={16} /> : firstChar(name)} avatarAttrs={hit('avatar')}
      name={<>{hits && !right ? <span className="t2-name-hit" {...hit('name')}>{name}</span> : <span className="cp-name">{name}</span>}{tag && <span className="cp-tag">{tag}</span>}</>}
      extra={cont ? null : corner(host, m.author)}>
      {/* 附件槽的位置不随气泡、操作、小字来去变:里面可能是正在打字的输入框,挪一次就丢焦点。摆法全在 chatParts.css */}
      <div className="cp-bubble" data-bare={bubble ? undefined : ''} data-faded={m.faded ? '' : undefined}
        style={{ ...(acts.length ? { '--cp-acts': `${acts.length * 32 + 4}px` } : {}), ...(bubbles.length > 1 ? { '--cp-last': bubbles.length } : {}) } as React.CSSProperties}>
        {bubbles.map((b, i) => (
          <div key={i} className={right ? 't2-user' : 't2-content'} style={i ? { gridRow: i + 1 } : undefined} data-more={i < bubbles.length - 1 ? '' : undefined} onContextMenu={onMenu}>
            {b.before && <Slot el={b.before} />}
            {b.body && <div className="cp-text">{b.body}</div>}
            {b.content && <Slot el={b.content} />}
          </div>
        ))}
        {m.below && <Slot el={m.below} className="cp-below" onContextMenu={bubble ? undefined : onMenu} />}
        {foot && <div className="cp-foot">{foot}</div>}
        {acts.length > 0 && (
          <div className="t2-actions cp-actions">
            {acts.map((a, i) => {
              const label = text(a.label)
              return (
                <button key={i} type="button" className="t2-iconbtn" data-act={a.id} data-danger={a.danger ? '' : undefined} disabled={a.disabled} aria-label={label} title={label}
                  onClick={(e) => api.action(m.id, a.id, e.currentTarget)}><Glyph host={host} name={a.icon} size={14} /></button>
              )
            })}
          </div>
        )}
      </div>
    </MessageRow>
  </>
})

function MessageList({ list, items, api }: { list: PluginMessageList; items: Map<string, Kept<PluginChatItem>>; api: ListApi }): React.ReactElement {
  const kept = [...items.values()], rows = kept.map((x) => x.item)
  // 和本机私聊同一个算法(dm.ts):隔 5 分钟一行、当天第一行带日子;没给时间的 note / block 不参与
  const times = dmTimeRows(rows.flatMap((x) => (typeof x.at === 'number' && x.at > 0 ? [{ id: x.id, role: 'assistant' as const, timestamp: x.at }] : [])))
  const joined = continuations(rows.map((x) => (x.kind === 'note' || x.kind === 'block'
    ? { id: x.id, left: false }
    : { id: x.id, left: true, who: `${(x as PluginChatMessage).side}:${(x as PluginChatMessage).author.id}` })), times)
  return (
    <div className="t2-stream-inner" data-has-messages={rows.length ? '' : undefined}>
      {list.hero && <Hero hero={list.hero} host={api.host} />}
      {kept.map(({ item: x, spoken: said }) => {
        const time = times.get(x.id)
        return <Item key={x.id} item={x} time={time?.at} withDay={time?.withDay} joined={joined.has(x.id)} names={!!list.names} hits={!!list.onProfile} menu={!!list.onContextMenu} presses={!!list.onAction} said={said} api={api} />
      })}
    </div>
  )
}

const list: TanguChatParts['list'] = (el, frame, first, host, gone) => {
  let cur = first
  const read = (prev: Map<string, Kept<PluginChatItem>>, v: PluginMessageList): typeof prev => reconcile(prev, v.items, itemOf, host.text, 'mountMessageList')
  let items = read(new Map(), first)
  const els = new Map<string, HTMLElement>()
  /** 交还给插件的是它自己那个对象(最新一次给的),不是快照。 */
  const own = (id: string): PluginChatMessage | undefined => cur.items.find((x) => x.id === id) as PluginChatMessage | undefined
  const api: ListApi = {
    host,
    profile: (id, anchor, from) => { const m = own(id); if (m) host.guard(() => cur.onProfile?.(m, anchor, from)) },
    action: (id, actionId, anchor) => { const m = own(id); if (m) host.guard(() => cur.onAction?.(m, actionId, anchor)) },
    menu: (id, e) => {
      const m = own(id)
      if (!m || e.defaultPrevented) return // 槽里的东西自己处理了右键
      e.preventDefault()
      host.guard(() => cur.onContextMenu?.(m, { x: e.clientX, y: e.clientY }))
    },
    row: (id, node) => { if (node) els.set(id, node); else els.delete(id) },
  }
  const m = mountSync(el, first, (v) => <>
    <Slot el={frame.wrap} className="cp-list-host" />
    {createPortal(<MessageList list={v} items={items} api={api} />, frame.scroller)}
  </>, gone)
  return {
    update(next) { cur = next; items = read(items, next); m.update(next) },
    element: (id) => els.get(id) ?? null,
    dispose: m.dispose,
  }
}

// ── 会话行 ───────────────────────────────────────────────────────────────

interface RowsApi {
  host: ChatPartsHost
  open(id: string): void
  peek(id: string): void
  menu(id: string, at: At): void
  row(id: string, el: HTMLElement | null): void
}

const Conversation = memo(function Conversation({ c, active, peeks, menu, api }: { c: PluginConversation; said: string; active: boolean; peeks: boolean; menu: boolean; api: RowsApi }): React.ReactElement {
  const { t } = useI18n()
  const { host } = api
  const ref = useMemo(() => (el: HTMLElement | null) => api.row(c.id, el), [api, c.id])
  const name = host.text(c.name)
  const unread = c.unread && c.unread > 0 ? c.unread : 0
  const avatar = host.avatar(c.avatar)
  const glyph = !avatar && host.icon(c.icon)
  const badge = corner(host, c)
  const below = (el: Element): At => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4 } }
  return (
    <ConversationRow rowRef={ref} twoLine active={active} name={name} preview={host.text(c.preview) || undefined} at={c.at}
      leadClass={[glyph && 't2o-lead-box', badge && 'cp-lead-badge'].filter(Boolean).join(' ') || undefined}
      lead={<>
        {glyph ? <Glyph host={host} name={c.icon} size={16} /> : <AgentAvatar name={name} url={avatar} className="t2o-avatar" initialClassName="t2o-avatar-text" size={30} />}
        {badge}
        {c.working && <span className="t2s-dot running" />}
      </>}
      mark={unread ? <StatusMark status="done" count={unread} muted={c.muted} /> : null}
      attrs={{
        'data-chat-item': c.id, 'data-unread': unread && !c.muted ? '' : undefined, 'aria-current': active ? 'true' : undefined,
        ...(peeks ? { onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType !== 'touch') api.peek(c.id) }, onFocus: () => api.peek(c.id) } : {}),
        ...(menu ? {
          onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); api.menu(c.id, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget)) },
        } : {}),
      }}
      onOpen={() => api.open(c.id)} menuLabel={t('chatparts.rowMenu')}
      onMenu={menu ? (e) => { e.preventDefault(); e.stopPropagation(); api.menu(c.id, below(e.currentTarget)) } : undefined}
    />
  )
})

function Conversations({ v, items, api }: { v: PluginConversationList; items: Map<string, Kept<PluginConversation>>; api: RowsApi }): React.ReactElement {
  useI18n()
  return (
    <div className="cp-rows" role="group" aria-label={api.host.text(v.label) || undefined}>
      {[...items.values()].map(({ item: c, spoken: said }) => <Conversation key={c.id} c={c} said={said} active={v.selected === c.id} peeks={!!v.onPeek} menu={!!v.onContextMenu} api={api} />)}
    </div>
  )
}

const conversations: TanguChatParts['conversations'] = (el, first, host, gone) => {
  let cur = first
  const read = (prev: Map<string, Kept<PluginConversation>>, v: PluginConversationList): typeof prev => reconcile(prev, v.items, conversationOf, host.text, 'mountConversationList')
  let items = read(new Map(), first)
  const els = new Map<string, HTMLElement>()
  const api: RowsApi = {
    host,
    open: (id) => { host.guard(() => cur.onOpen(id)) },
    peek: (id) => { host.guard(() => cur.onPeek?.(id)) },
    menu: (id, at) => { const row = els.get(id); if (row) host.guard(() => cur.onContextMenu?.(id, at, row)) },
    row: (id, node) => { if (node) els.set(id, node); else els.delete(id) },
  }
  const m = mountSync(el, first, (v) => <Conversations v={v} items={items} api={api} />, gone)
  return {
    update(next) { cur = next; items = read(items, next); m.update(next) },
    element: (id) => els.get(id) ?? null,
    dispose: m.dispose,
  }
}

export const pluginChatParts: TanguChatParts = {
  card, list, conversations,
  bar: (el, v, host, gone) => mountSync(el, v, (x) => <Bar bar={x} host={host} />, gone),
  hero: (el, v, host, gone) => mountSync(el, v, (x) => <Hero hero={x} host={host} />, gone),
}
