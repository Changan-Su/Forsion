/**
 * `ctx.ui` 上那五个聊天零件的宿主一侧:查形状、合补丁、记账、等界面那半装好。画在 Tangu 界面里
 * (views/chat2/parts,和本机私聊同一份),经 tanguSeam 的 chatParts 取;没有对话界面的宿主上这五个方法不存在。
 */
import { claimHostMount } from '@lcl/components'
import type { ChatPartsHost, TanguChatParts } from './tanguSeam'
import type { EffectHandle } from './effectScope'
import { checkPluginIcon, vocabIcon } from './pluginIcon'
import { markPluginSurface, trackPart } from './pluginSurfaces'
import { isPluginText, pluginText } from './pluginText'
import type { PluginChatItem, PluginContactBar, PluginContactHero, PluginContext, PluginConversationList, PluginMessageList, PluginProfileCard } from './types'

type Obj = Record<string, unknown>
type Ui = NonNullable<PluginContext['ui']>
export type ChatPartsUi = Required<Pick<Ui, 'openProfileCard' | 'mountContactBar' | 'mountMessageList' | 'mountConversationList' | 'mountContactHero'>>

export interface ChatPartsDeps {
  pluginId: string
  load: () => Promise<TanguChatParts>
  alive: () => boolean
  guard: <T>(fn: () => T) => T | undefined
  own: (dispose: () => void, label: string) => EffectHandle
}

/** 聊天零件肯画的头像地址:插件自己的 blob、位图 data、https。别的(http、本机路径、SVG data……)当没有头像。 */
const AVATAR = /^(?:https:\/\/|blob:|data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,])/i
const chatAvatar = (v: unknown): string | undefined => (typeof v === 'string' && AVATAR.test(v) ? v : undefined)

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/** 画不了的头像地址每个插件提醒一次(画的那半照没有头像画)。 */
const warnedAvatars = new Set<string>()

/** 形状错当场抛:插件作者在自己的调用栈里看得到,不用等到画的时候。可选的给 null 当没给。 */
function checks(pluginId: string, where: string) {
  const need = (ok: unknown, what: string): void => { if (!ok) throw new TypeError(`${where}: ${what}`) }
  const text = (v: unknown, field: string): void => need(v == null || isPluginText(v), `${field} must be a string, a function or { zh, en }`)
  const label = (v: unknown, field: string): void => need(isPluginText(v), `${field} is required (a string, a function or { zh, en })`)
  const fn = (v: unknown, field: string): void => need(v == null || typeof v === 'function', `${field} must be a function`)
  const el = (v: unknown, field: string): void => need(v == null || v instanceof HTMLElement, `${field} must be an HTMLElement`)
  const id = (v: unknown, field: string): void => need(typeof v === 'string' && v, `${field} must be a non-empty string`)
  const icon = (v: unknown): void => { if (v != null && v !== '') checkPluginIcon(pluginId, String(v), where) }
  const button = (o: Obj, at: string): void => { id(o.id, `${at}.id`); label(o.label, `${at}.label`); need(typeof o.icon === 'string' && o.icon, `${at}.icon is required`); icon(o.icon) }
  const list = (v: unknown, field: string, each: (x: Obj, at: string) => void): void => {
    if (v == null) return
    need(Array.isArray(v), `${field} must be an array`)
    // 空洞(new Array(3))也要走到,所以不用 forEach
    Array.from(v as unknown[]).forEach((x, i) => { need(isObj(x), `${field}[${i}] must be an object`); each(x as Obj, `${field}[${i}]`) })
  }
  const face = (o: Obj, at = ''): void => {
    label(o.name, `${at}name`)
    need(o.avatar == null || typeof o.avatar === 'string', `${at}avatar must be an image address`)
    if (o.avatar && !chatAvatar(o.avatar) && !warnedAvatars.has(pluginId)) {
      warnedAvatars.add(pluginId)
      console.warn(`[amadeus] plugin "${pluginId}" ${where}: ${at}avatar is not drawn (only blob:, bitmap data:image/ and https: addresses are)`)
    }
    icon(o.icon); icon(o.badge)
  }
  const sub = (o: Obj, field: string, run?: boolean): void => {
    const v = o[field]
    if (v == null) return
    need(isObj(v), `${field} must be an object`)
    label((v as Obj).label, `${field}.label`); icon((v as Obj).icon)
    if (run) need(typeof (v as Obj).run === 'function', `${field}.run must be a function`)
  }
  return {
    need, face,
    card(o: Obj): void {
      face(o); text(o.tag, 'tag'); text(o.subtitle, 'subtitle'); text(o.note, 'note'); sub(o, 'status'); fn(o.onClose, 'onClose')
      list(o.rows, 'rows', (r, at) => { id(r.id, `${at}.id`); label(r.label, `${at}.label`); text(r.value, `${at}.value`) })
      list(o.actions, 'actions', (a, at) => { button(a, at); text(a.title, `${at}.title`); need(typeof a.run === 'function', `${at}.run must be a function`) })
    },
    bar(o: Obj): void { face(o); sub(o, 'status'); sub(o, 'back', true); sub(o, 'action', true); fn(o.onProfile, 'onProfile') },
    hero(o: Obj): void { face(o); text(o.about, 'about') },
    messages(o: Obj): void {
      need(Array.isArray(o.items), 'items must be an array')
      const used = new Set<unknown>(), ids = new Set<unknown>()
      const slot = (v: unknown, field: string): void => { if (v == null) return; need(!used.has(v), `${field} is already used elsewhere in this list; one element has one place`); used.add(v) }
      list(o.items, 'items', (m, at) => {
        id(m.id, `${at}.id`)
        const drawn = !ids.has(m.id) // id 重复的那条不画,它的元素不算占了地方
        ids.add(m.id)
        need(m.at == null || Number.isFinite(m.at), `${at}.at must be a number (milliseconds)`)
        if (m.kind === 'note') { label(m.text, `${at}.text`); return }
        if (m.kind === 'block') { need(m.content instanceof HTMLElement, `${at}.content must be an HTMLElement`); if (drawn) slot(m.content, `${at}.content`); return }
        need(m.kind == null || m.kind === 'message', `${at}.kind is 'message', 'note' or 'block'`)
        need(m.side === 'left' || m.side === 'right', `${at}.side is 'left' or 'right'`)
        need(Number.isFinite(m.at), `${at}.at must be a number (milliseconds)`)
        need(isObj(m.author), `${at}.author must be an object`)
        id((m.author as Obj).id, `${at}.author.id`); face(m.author as Obj, `${at}.author.`); text((m.author as Obj).tag, `${at}.author.tag`)
        list(m.bubbles, `${at}.bubbles`, (b, where) => { text(b.text, `${where}.text`); el(b.content, `${where}.content`); if (drawn) slot(b.content, `${where}.content`) })
        text(m.text, `${at}.text`); text(m.foot, `${at}.foot`)
        el(m.before, `${at}.before`); el(m.content, `${at}.content`); el(m.below, `${at}.below`)
        if (drawn) for (const k of (m.bubbles as unknown[] | null)?.length ? ['before', 'below'] : ['before', 'content', 'below']) slot(m[k], `${at}.${k}`)
        list(m.actions, `${at}.actions`, button)
      })
      if (o.hero != null) { need(isObj(o.hero), 'hero must be an object'); face(o.hero as Obj, 'hero.'); text((o.hero as Obj).about, 'hero.about') }
      for (const k of ['onProfile', 'onAction', 'onContextMenu', 'onReady']) fn(o[k], k)
    },
    conversations(o: Obj): void {
      need(Array.isArray(o.items), 'items must be an array')
      list(o.items, 'items', (c, at) => {
        id(c.id, `${at}.id`); face(c, `${at}.`); text(c.preview, `${at}.preview`)
        need(c.at == null || Number.isFinite(c.at), `${at}.at must be a number (milliseconds)`)
        need(c.unread == null || Number.isFinite(c.unread), `${at}.unread must be a number`)
      })
      text(o.label, 'label'); need(typeof o.onOpen === 'function', 'onOpen is required'); fn(o.onPeek, 'onPeek'); fn(o.onContextMenu, 'onContextMenu')
    },
  }
}

export function createChatPartsUi({ pluginId, load, alive, guard, own }: ChatPartsDeps): ChatPartsUi {
  const failed = (where: string, e: unknown): void => console.error(`[amadeus] plugin "${pluginId}" ${where} failed`, e)
  /** 收掉之后还留在插件手里的旧按钮、还没卸完的旧树,都不再碰插件的函数。 */
  const hostWhile = (live: () => boolean): ChatPartsHost => ({
    guard: (fn) => (live() ? guard(fn) : undefined), text: (v) => (live() ? pluginText(v) : ''), icon: vocabIcon, avatar: chatAvatar, mark: (el) => markPluginSurface(el, pluginId),
  })

  /** 认领 el → 等界面那半 → 落地时 el 还归这次才挂(同 pluginStore 的 mountPart);落地前的 update 只改 cur。
   *  结束有四条路:插件 dispose、所在的视图关掉(trackPart)、停用(own)、后来的挂载接走 el(gone),都走同一个 dispose。 */
  const mount = <V extends object, H extends { update(v: V): void; dispose(): void }>(
    where: string, el: HTMLElement, value: V, check: (o: Obj) => void, draw: (parts: TanguChatParts, v: V, host: ChatPartsHost, gone: () => void) => H, more: { ready?: (v: V) => void; after?: () => void } = {},
  ) => {
    let cur: V | null = value
    let mounted: H | null = null
    let gone = false
    let drawing = false
    let untrack = (): void => {}
    const dispose = own(() => {
      gone = true; cur = null; untrack()
      const m = mounted
      mounted = null
      m?.dispose(); more.after?.()
    }, where)
    const host = hostWhile(() => !gone)
    /** 画的途中(文字函数里)又来一次更新:等这一轮画完接着画,不在 React 里面再画一层。 */
    const paint = (): void => {
      if (drawing) return
      drawing = true
      try {
        for (let i = 0, shown: V | null = null; mounted && cur && shown !== cur; i++) {
          if (i === 20) { console.error(`[amadeus] plugin "${pluginId}" ${where}: update() is called on every draw, stopped`); break }
          shown = cur
          mounted.update(cur)
        }
      } finally { drawing = false }
    }
    if (!gone) {
      untrack = trackPart(el, () => dispose())
      const mine = claimHostMount(el)
      void load().then((p) => {
        if (gone) return
        if (!mine()) { dispose(); return }
        const first = cur!
        drawing = true
        let m: H
        try { m = draw(p, first, host, () => dispose()) } finally { drawing = false }
        if (gone) { m.dispose(); return } // 第一次画的时候就被收掉了
        mounted = m
        if (cur !== first) paint()
        if (cur) more.ready?.(cur)
      }).catch((e) => { failed(where, e); dispose() })
    }
    return {
      get cur() { return cur },
      get handle() { return mounted },
      update(patch: Partial<V>): void {
        if (!cur || !isObj(patch)) return
        const next = { ...cur, ...patch }
        check(next as Obj)
        cur = next
        paint()
      },
      dispose: () => dispose(),
    }
  }

  const start = (where: string, el: unknown, value: unknown, check: (o: Obj) => void): void => {
    const c = checks(pluginId, where)
    c.need(el instanceof HTMLElement, 'the first argument must be an HTMLElement')
    c.need(isObj(value), 'the second argument must be an object')
    check(value as Obj)
  }
  const inert = { update() {}, dispose() {} }

  return {
    openProfileCard(anchor, card) {
      const { card: check } = checks(pluginId, 'openProfileCard')
      start('openProfileCard', anchor, card, check)
      if (!alive()) return inert
      let cur = card
      let open: ReturnType<TanguChatParts['card']> | null = null
      let gone = false
      let told = false
      const dispose = own(() => { gone = true; if (open) open.close(); else closed() }, 'profileCard')
      const closed = (): void => {
        if (told) return
        told = true
        const { onClose } = cur
        if (onClose) guard(() => onClose.call(cur))
      }
      const on = { gone: () => { gone = true; dispose.forget() }, closed }
      void load().then((p) => {
        if (gone) return
        if (!anchor.isConnected) { dispose(); return }
        const first = cur
        open = p.card(anchor, first, hostWhile(() => !gone), on)
        if (gone) open.close()
        else if (cur !== first) open.update(cur)
      }).catch((e) => { failed('openProfileCard', e); dispose() })
      return {
        update(patch: Partial<PluginProfileCard>) {
          if (gone || !isObj(patch)) return
          const next = { ...cur, ...patch }
          check(next as unknown as Obj)
          cur = next
          open?.update(next)
        },
        dispose: () => dispose(),
      }
    },
    mountContactBar(el, bar) {
      const { bar: check } = checks(pluginId, 'mountContactBar')
      start('mountContactBar', el, bar, check)
      if (!alive()) return inert
      const m = mount<PluginContactBar, ReturnType<TanguChatParts['bar']>>('contactBar', el, bar, check, (p, v, host, gone) => p.bar(el, v, host, gone))
      return { update: m.update, dispose: m.dispose }
    },
    mountContactHero(el, hero) {
      const { hero: check } = checks(pluginId, 'mountContactHero')
      start('mountContactHero', el, hero, check)
      if (!alive()) return inert
      const m = mount<PluginContactHero, ReturnType<TanguChatParts['hero']>>('contactHero', el, hero, check, (p, v, host, gone) => p.hero(el, v, host, gone))
      return { update: m.update, dispose: m.dispose }
    },
    mountMessageList(el, list) {
      const { messages: check } = checks(pluginId, 'mountMessageList')
      start('mountMessageList', el, list, check)
      // 外框和滚动容器当场就建:插件挂载那一刻就能绑 scroll、量高、记位置
      const wrap = document.createElement('div')
      wrap.className = 'cp-list'
      const scroller = document.createElement('div')
      scroller.className = 't2-stream'
      wrap.append(scroller)
      if (!alive()) return { ...inert, scroller, patchItem() {}, element: () => null }
      el.append(wrap)
      const m = mount<PluginMessageList, ReturnType<TanguChatParts['list']>>('messageList', el, list, check, (p, v, host, gone) => p.list(el, { wrap, scroller }, v, host, gone), {
        ready: (v) => { if (v.onReady) guard(() => v.onReady!()) },
        after: () => wrap.remove(),
      })
      return {
        scroller,
        update: m.update,
        patchItem(id, patch) {
          const items = m.cur && patched(m.cur.items, id, patch, ['kind'])
          if (items) m.update({ items: items as PluginChatItem[] })
        },
        element: (id) => m.handle?.element(id) ?? null,
        dispose: m.dispose,
      }
    },
    mountConversationList(el, list) {
      const { conversations: check } = checks(pluginId, 'mountConversationList')
      start('mountConversationList', el, list, check)
      if (!alive()) return { ...inert, patchItem() {}, element: () => null }
      const m = mount<PluginConversationList, ReturnType<TanguChatParts['conversations']>>('conversationList', el, list, check, (p, v, host, gone) => p.conversations(el, v, host, gone))
      return {
        update: m.update,
        patchItem(id, patch) {
          const items = m.cur && patched(m.cur.items, id, patch, [])
          if (items) m.update({ items })
        },
        element: (id) => m.handle?.element(id) ?? null,
        dispose: m.dispose,
      }
    },
  }
}

/** 换掉一条,别的原样;id(和 kind)不许借补丁改。认不出 id = null。 */
function patched<I extends { id: string }>(items: I[], id: string, patch: unknown, fixed: string[]): I[] | null {
  const at = items.findIndex((x) => x.id === id)
  if (at < 0 || !isObj(patch)) return null
  const old = items[at] as unknown as Obj
  const next = { ...old, ...patch, id }
  for (const k of fixed) (next as Obj)[k] = old[k]
  return items.map((x, i) => (i === at ? next as unknown as I : x))
}
