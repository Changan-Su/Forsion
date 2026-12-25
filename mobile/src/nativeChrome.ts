import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { ArrowLeft, ChevronDown, LayoutGrid, MoreHorizontal, PanelLeft, PanelRight, Search, UserRound, X } from 'lucide-react'
import {
  dispatchNativeChromeAction, dispatchNativeChromeSpace, installNativeChromeHost, listFirstNow, readNativeTheme, renderNativeIcons, useSpaceStore, useWorkspace,
  PHONE_APPS, PHONE_GLYPHS, PHONE_ME,
  type NativeChromeAction, type NativeChromeShellState, type NativeChromeSpace, type NativeChromeState, type NativeHaptic, type NativeIcon, type NativeSheetTheme,
} from '@lcl/engine'
import { registerMessages, translate } from '@/i18n'
import { accountChip, subscribeAccountChip } from '@/services/accountChip'
import { useApp } from '@/stores/appStore'
import { attentionIndex, mergeAttention, useAttention } from '@/stores/attentionStore'
import { useInbox } from '@/stores/inboxStore'
import { connectNativeBanner, type NativeBannerPayload } from '@/stores/notificationBanner'
import { installKeyboardRise, keyboardRise, type ImeRise } from './keyboardRise'
import { reducedMotion } from '@lcl/engine/spring'
import { installNativeSlide, slideCapturing } from './nativeSlide'

/** Android-only host for the native top bar seam (lcl/engine/nativeChrome.ts). Kotlin: NativeChromePlugin.
 *  Pushes the effective state + live theme + serialized icons; relays bar actions back to the seam.
 *  Also draws the Space switcher as a bottom navigation bar (`spaces: true`): the shell sends the Space list,
 *  this host adds each Space's icon (serialized once per icon component) and relays taps / long-presses.
 *  The dock holds the Spaces the shell marks `pinned` (five cells; lcl/engine/spaceDock.ts) and an "all" cell for
 *  the rest: its tap comes back as `spacesAll` and the shell shows them in a sheet.
 *  A Space whose icon is a picture (a plugin Space's `iconFile`) gets it as a small PNG beside its line icon.
 *  On the same first-level pages it adds the account avatar (trailing end of the top bar): what to show and
 *  what a tap does come from the mounted account card (services/accountChip.ts); the engine seam is not involved.
 *  And a badge per Space (a dot on its icon): which Spaces have something going on comes from the app's stores, here.
 *  Shell pages ask for the chrome to float over them (`floating`, 2026-10-09): two capsules at the top and a dock at
 *  the bottom, the page running under both. Kotlin then reports where everything is (`layout`); `applyChromeLayout`
 *  turns that into the room the shell keeps clear (`--nc-*` on <body>, see lcl/engine/singleColumn.css) and into the
 *  frosted plates behind the capsules — the blur is the page's to draw: a native view cannot blur the WebView.
 *  Notifications on a phone (2026-11-15): a one-line banner under the status bar, over the capsule row / the detail level's
 *  solid top bar — the page cannot draw over either. `setBanner` hands Kotlin the one on screen (store: notificationStore's
 *  banner mode owns dwell, queue and throttle; NotificationHost picks it through notificationBanner.ts), Kotlin draws it and
 *  reports `banner` events (tap = the card's action, swipe up / × = dismissed by the user). A rejected `setBanner` takes the
 *  presenter away: the page then draws the banner itself, below the capsules.
 *  If the plugin ever rejects, the host uninstalls itself so the shell falls back to its web top bar. */
interface ChromeIcons { left?: NativeIcon; right?: NativeIcon; more?: NativeIcon; back?: NativeIcon; close?: NativeIcon; all?: NativeIcon; search?: NativeIcon; titleMore?: NativeIcon }
/** `png` = the picture as base64, cropped square and downscaled here (Kotlin only decodes and clips it to a circle);
 *  `icon` = what the bar draws without one: the initial, or a person glyph when signed out. */
interface ChromeAccount { label: string; icon?: NativeIcon; png?: string }
/** The session list's three dots (sidebar2.css `.t2s-dot`), one per Space cell. `label` is for screen readers.
 *  `notice` = not a Space's own state: a launcher on the page behind the cell wants a look (a phone's Apps / Me cells,
 *  2026-11-19); drawn danger red like the dot "More" carries. An older Kotlin build does not know the word and draws no dot. */
type SpaceBadgeKind = 'running' | 'attention' | 'unread'
export type DockBadgeKind = SpaceBadgeKind | 'notice'
interface ChromeBadge { kind: DockBadgeKind; label: string }
/** Where the native chrome lies over the page, in dp (see NativeChromePlugin.reportLayout). All zero / empty unless floating. */
export interface ChromeLayout {
  floating: boolean
  /** How much of the page's top / bottom edge is under the chrome; `status` = the status-bar part of `top`. */
  top: number; bottom: number; status: number
  /** Each capsule's rectangle, relative to the page. */
  plates: Array<{ id: string; x: number; y: number; w: number; h: number; motion?: 'in' | 'out' }>
  /** A screen reader (touch exploration) is on. Reported whether or not the chrome floats. */
  reader?: boolean
  /** The window is wide (same line as the shell's WIDE_QUERY, judged on the whole window): the Spaces are a rail at the
   *  left edge instead of the dock, and the WebView starts right of it. Reported whether or not the chrome floats. */
  wide?: boolean
}
interface NativeChromePlugin {
  setState(state: Omit<NativeChromeState, 'spaces'> & {
    theme: NativeSheetTheme; icons: ChromeIcons; spaces?: Array<NativeChromeSpace & { icon?: NativeIcon; png?: string; badge?: ChromeBadge }>
    account?: ChromeAccount
    /** Shell pages only: float the chrome over the page; `frosted` = the page blurs behind the capsules. */
    floating?: boolean; frosted?: boolean
  }): Promise<void>
  haptic(options: { kind: NativeHaptic }): Promise<void>
  /** The notification banner on screen (null = none). */
  setBanner(options: { banner: (NativeBannerPayload & { theme: NativeSheetTheme }) | null }): Promise<void>
  clear(): Promise<void>
  addListener(event: 'action', cb: (e: { action: string; id?: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'layout', cb: (e: ChromeLayout) => void): Promise<PluginListenerHandle>
  addListener(event: 'ime', cb: (e: ImeRise) => void): Promise<PluginListenerHandle>
  addListener(event: 'banner', cb: (e: { id?: string; kind?: string }) => void): Promise<PluginListenerHandle>
}
const ACTIONS: readonly NativeChromeAction[] = ['left', 'right', 'tabs', 'more', 'back', 'close', 'search', 'title', 'spacesAll', 'chip']
const MAX_SPACES = 64 // = ChromeState.MAX_SPACES (Kotlin)
const AVATAR_PX = 96 // the bar draws it at 30dp: enough for a 3x screen, a few KB on the bridge
const MAX_AVATAR_CHARS = 131_072 // = ChromeState.MAX_AVATAR_CHARS (Kotlin); an oversized picture would reject the whole state
const SPACE_ICON_PX = 72 // the bar draws a Space's picture at 24dp: 3x
// Kotlin refuses a state past 512 000 characters and the page would lose the whole native bar: pictures stay well
// inside it. One past its own cap, or past the total, is simply not sent (that Space keeps its line icon).
// ponytail: every state carries all the pictures (a 72px PNG is a few KB); cache them natively by Space id if a bar
// with dozens of plugin Spaces ever makes the pushes slow.
const MAX_SPACE_PNG_CHARS = 24_000
const MAX_SPACE_PNGS_CHARS = 240_000

registerMessages({
  'nativebar.badge.running': { zh: '有会话在运行', en: 'A session is running' },
  'nativebar.badge.attention': { zh: '有会话等你处理', en: 'A session is waiting for you' },
  'nativebar.badge.unread': { zh: '有未读', en: 'Unread' },
})
const BADGE_LABEL: Record<SpaceBadgeKind, () => string> = {
  running: () => translate('nativebar.badge.running'),
  attention: () => translate('nativebar.badge.attention'),
  unread: () => translate('nativebar.badge.unread'),
}

/** Which Spaces carry a dot right now. Tangu rolls up what its session list shows per row — waiting for the user
 *  (approvals / questions, this device and "my computer") beats running beats unread, one dot per cell; Inbox = unread
 *  mail. Unread only counts sessions that are still listed: the persisted set can outlive a deleted session.
 *  ponytail: keyed by the two built-in Space ids; give SpaceDefinition a badge seam when a plugin Space needs one. */
export function spaceBadges(): Record<string, SpaceBadgeKind> {
  const app = useApp.getState()
  const out: Record<string, SpaceBadgeKind> = {}
  // dm = 引擎 attention 端点(10-18 Muse 私聊方案 B):Muse 主动发来没看的、它在等回答 / 后台有待批的,与桌面 Tangu 角标同一份。
  const dm = useAttention.getState().dm
  const dmHas = (k: 'awaiting' | 'unread'): boolean => app.sessions.some((x) => !!dm[x.id]?.[k])
  const waiting = mergeAttention(attentionIndex(useAttention.getState().byTarget), app.messagesBySession, app.runningBySession).size > 0 || dmHas('awaiting')
  if (waiting) out.tangu = 'attention'
  else if (Object.keys(app.runningBySession).length) out.tangu = 'running'
  else if ((app.unread.size && app.sessions.some((x) => app.unread.has(x.id))) || dmHas('unread')) out.tangu = 'unread'
  if (useInbox.getState().unreadCount > 0) out.inbox = 'unread'
  return out
}

const PRESSING: readonly DockBadgeKind[] = ['attention', 'running', 'unread', 'notice']
/** The dot each dock cell wears. A Space's own (spaceBadges); a phone's fixed dock (lcl phoneDock.ts) also has two cells
 *  that are pages, not Spaces: Apps rolls up the most pressing dot of the Spaces it lists (what the old "all" cell did) and
 *  then its own `notice`; Me shows its `notice`. Both hosts (Android bridge, browser DOM) use this one rule. */
export function dockBadges(cells: readonly NativeChromeSpace[], badges: Record<string, SpaceBadgeKind>, spaceIds: readonly string[]): Record<string, { kind: DockBadgeKind; label?: string }> {
  const out: Record<string, { kind: DockBadgeKind; label?: string }> = {}
  const inDock = new Set(cells.map((c) => c.id))
  for (const c of cells) {
    if (c.id === PHONE_APPS) {
      const behind = spaceIds.filter((id) => !inDock.has(id)).map((id) => badges[id]).filter((k): k is SpaceBadgeKind => !!k)
      const kind = PRESSING.find((k) => behind.includes(k as SpaceBadgeKind))
      if (kind) out[c.id] = { kind }
      else if (c.notice) out[c.id] = { kind: 'notice', label: c.notice.label }
    } else if (c.id === PHONE_ME) {
      if (c.notice) out[c.id] = { kind: 'notice', label: c.notice.label }
    } else if (badges[c.id]) out[c.id] = { kind: badges[c.id] }
  }
  return out
}

/** Picture → square PNG (base64) of `px` a side. null = cannot be read (broken image, or a remote one without CORS headers taints the canvas). */
function squarePng(src: string, px: number, maxChars: number): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onerror = () => resolve(null)
    img.onload = () => {
      try {
        const side = Math.min(img.naturalWidth, img.naturalHeight)
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = px
        canvas.getContext('2d')!.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, px, px)
        const png = canvas.toDataURL('image/png').split(',')[1] ?? ''
        resolve(png && png.length <= maxChars ? png : null)
      } catch { resolve(null) }
    }
    img.src = src
  })
}

/** The page can blur what is behind an element, and the user has not switched glass off (`data-glass`, DESIGN §1). */
export function pageFrosts(): boolean {
  try {
    if (document.documentElement.dataset.glass === 'off') return false
    return CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)')
  } catch { return false }
}

const dpNumber = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 10_000 ? v : 0)
/** dp → a length inside the page: the shell's px are scaled by the app's zoom (`--uiz`), the screen's dp are not. */
const dpLength = (v: number): string => `calc(${v}px / var(--uiz, 1))`

/** Applies a `layout` report: the room the shell keeps clear, and one plate per capsule (blur + shadow; the capsule's
 *  fill, hairline and content are native). Plates sit above everything the page draws — so does the native chrome —
 *  and take no touches. Anything unusable in the report counts as "not floating": the page then reads as before. */
export function applyChromeLayout(e: ChromeLayout | null | undefined, doc: Document = document): void {
  const body = doc.body
  if (!body) return
  // lcl reads this (SingleColumnHost `readerOn`): what is only there for a screen reader is only done while one is on.
  doc.documentElement.toggleAttribute('data-reader', e?.reader === true)
  // lcl reads this (SingleColumnHost `wideNow`): judged on the whole window, so the rail taking its width off the page
  // does not flip the page back to narrow. No report (fallback to the web bar) = the page judges by itself again.
  if (typeof e?.wide === 'boolean') doc.documentElement.dataset.nativeWide = e.wide ? '1' : '0'
  else delete doc.documentElement.dataset.nativeWide
  const floating = !!e && e.floating === true
  const vars: Array<[string, number]> = [['--nc-top', floating ? dpNumber(e?.top) : 0], ['--nc-bottom', floating ? dpNumber(e?.bottom) : 0], ['--nc-status', floating ? dpNumber(e?.status) : 0]]
  // The main view of a list-first Space: the dock is away, so the report says bottom = 0. The dock's room is left
  // standing instead of being cleared. It is an inherited custom property on <body>: clearing it here and writing the
  // same number back on the way to the list restyles the whole page twice per visit (measured 2026-10-11, the stall
  // around "back"). Nothing reads it meanwhile: the main view's own room is a constant 0 there (singleColumn.css,
  // `[data-list-first] .mb-main`), and the list — off screen — keeps the room it needs when it returns.
  const keepDockRoom = floating && !dpNumber(e?.bottom) && listFirstNow() && !useWorkspace.getState().leftVisible
  for (const [name, value] of vars) {
    if (value) body.style.setProperty(name, String(value))
    else if (!(keepDockRoom && name === '--nc-bottom')) body.style.removeProperty(name)
  }
  const plates = (floating && Array.isArray(e?.plates) ? e.plates : [])
    .filter((p) => p && /^[A-Za-z]{1,24}$/.test(String(p.id)) && dpNumber(p.w) > 0 && dpNumber(p.h) > 0)
  capsuleWidths(plates, doc)
  let box = doc.getElementById('nc-plates')
  if (!plates.length) { box?.remove(); return }
  if (!box) {
    box = doc.createElement('div')
    box.id = 'nc-plates'
    box.className = 'nc-plates'
    box.setAttribute('aria-hidden', 'true')
    body.appendChild(box)
  }
  const wanted = new Set(plates.map((p) => p.id))
  for (const el of Array.from(box.children) as HTMLElement[]) if (!wanted.has(el.dataset.plate ?? '')) el.remove()
  for (const p of plates) {
    let el = (Array.from(box.children) as HTMLElement[]).find((x) => x.dataset.plate === p.id)
    const fresh = !el
    if (!el) { el = doc.createElement('div'); el.className = 'nc-plate'; el.dataset.plate = p.id; box.appendChild(el) }
    const x = typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : 0
    const y = typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : 0
    el.style.cssText = `left:${dpLength(x)};top:${dpLength(y)};width:${dpLength(p.w)};height:${dpLength(p.h)}`
    if (p.motion && p.motion !== el.dataset.motion) movePlate(el, p.motion, fresh)
    el.dataset.motion = p.motion ?? ''
  }
}

/** The dock sinks and fades (NativeChromeBar: DOCK_SINK, DOCK_MOTION_MS, DOCK_EASE); the blur under it has to go along. */
function movePlate(el: HTMLElement, motion: 'in' | 'out', fresh: boolean): void {
  if (typeof el.animate !== 'function') return
  const quiet = reducedMotion()
  const gone = { transform: quiet ? 'none' : `translateY(${dpLength(40)})`, opacity: '0' }
  const here = { transform: 'none', opacity: '1' }
  const style = getComputedStyle(el) // from where it is: it may turn round half way
  const from = fresh ? gone : { transform: style.transform, opacity: style.opacity }
  el.getAnimations().forEach((a) => a.cancel())
  el.animate([from, motion === 'in' ? here : gone], { duration: quiet ? 120 : 380, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: motion === 'out' ? 'forwards' : 'none' })
}

/** The two top capsules' widths (dp) for what lays itself out in their row (the board's top islands, base.css). Not on
 *  <body> like the --nc-* above: they change on every navigation (the title), and an inherited custom property on <body>
 *  restyles the whole page — a rule that only matches `[data-nc-caps]` restyles only the elements that asked. */
function capsuleWidths(plates: ChromeLayout['plates'], doc: Document): void {
  const w = (id: string): number => dpNumber(plates.find((p) => p.id === id)?.w)
  const css = `[data-nc-caps]{--nc-capl-w:${w('capLeft')};--nc-capr-w:${w('capRight')}}`
  let el = doc.getElementById('nc-caps')
  if (!el) { el = doc.createElement('style'); el.id = 'nc-caps'; doc.head.appendChild(el) }
  if (el.textContent !== css) el.textContent = css
}

let installed = false
export function installNativeChrome(): void {
  if (installed || Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('NativeChrome')) return
  installed = true
  const plugin = registerPlugin<NativeChromePlugin>('NativeChrome')
  const icons: Promise<ChromeIcons> = renderNativeIcons([PanelLeft, PanelRight, MoreHorizontal, ArrowLeft, X, LayoutGrid, Search, ChevronDown])
    .then(([left, right, more, back, close, all, search, titleMore]) => ({ left, right, more, back, close, all, search, titleMore }))
  // Space icons are React components: serialize each once (keyed by the component, so a re-registered Space re-renders).
  const spaceIcons = new Map<unknown, NativeIcon | undefined>()
  // A picture icon (a plugin Space's own `iconFile`) cannot be flattened into paths. It is sent as a small PNG, converted
  // once per source; like the avatar it never holds up a bar update: the bar goes out with the Space's line icon first
  // (SpaceIcon.nativeFallback) and once more when the PNG is ready. An SVG picture keeps the line icon.
  const spacePngs = new Map<string, string | null>()
  const spacePng = (url: string | undefined): string | null => {
    if (!url?.startsWith('data:image/png')) return null
    if (!spacePngs.has(url)) {
      spacePngs.set(url, null)
      // `has`: the source may have left the bar (plugin updated / removed) while its picture was converting
      void squarePng(url, SPACE_ICON_PX, MAX_SPACE_PNG_CHARS).then((png) => { if (png && spacePngs.has(url)) { spacePngs.set(url, png); send() } })
    }
    return spacePngs.get(url) ?? null
  }
  const withIcons = async (all: NativeChromeSpace[]): Promise<Array<NativeChromeSpace & { icon?: NativeIcon; png?: string }>> => {
    // ponytail: the bar scrolls, but a payload is still capped (Kotlin MAX_SPACES). Past it the tail is not shown —
    // far beyond any real Space count; a rejected setState would instead take the whole native chrome down.
    const list = all.slice(0, MAX_SPACES)
    const defs = useSpaceStore.getState().spaces
    // a phone's fixed dock: Chats / Apps / Me carry their own glyph (lcl phoneDock.ts), the other cells their Space's icon
    const sources = list.map((sp) => (sp.glyph ? PHONE_GLYPHS[sp.glyph] : defs.find((d) => d.id === sp.id)?.icon) as (typeof defs)[number]['icon'])
    const drawn = sources.map((src) => (src?.imageUrl ? src.nativeFallback : src))
    // pictures of Spaces that are gone (a plugin was updated or removed) do not stay cached for the rest of the session
    const live = new Set(sources.map((src) => src?.imageUrl))
    for (const url of [...spacePngs.keys()]) if (!live.has(url)) spacePngs.delete(url)
    const missing = [...new Set(drawn.filter((src) => src && !spaceIcons.has(src)))]
    if (missing.length) (await renderNativeIcons(missing as never[])).forEach((icon, i) => spaceIcons.set(missing[i], icon))
    let budget = MAX_SPACE_PNGS_CHARS
    return list.map((sp, i) => {
      const icon = drawn[i] ? spaceIcons.get(drawn[i]) : undefined
      const png = spacePng(sources[i]?.imageUrl)
      const fits = !!png && png.length <= budget
      if (fits) budget -= png.length
      // A Space's name can now come from a plugin's recipe: Kotlin refuses a label over 128 — and with it the whole bar.
      // `glyph` / `notice` are the page's words: resolved here (icon) and in withBadges (dot), not sent.
      const { glyph: _glyph, notice: _notice, ...rest } = sp
      return { ...rest, label: String(sp.label ?? '').slice(0, 120), ...(icon ? { icon } : {}), ...(fits ? { png } : {}) }
    })
  }
  // Account avatar: the picture (converted once per source string), else the initial, else — signed out — a person glyph.
  const guest: Promise<NativeIcon | undefined> = renderNativeIcons([UserRound]).then(([icon]) => icon)
  // The picture never holds up a bar update (a remote one can take as long as the network likes): the bar is sent with
  // the initial first and once more when the picture is ready.
  let picture: { src: string; png: string | null } | null = null
  const account = async (): Promise<ChromeAccount | null> => {
    const chip = accountChip()
    if (!chip) return null
    if (chip.avatar && picture?.src !== chip.avatar) {
      const mine = picture = { src: chip.avatar, png: null as string | null }
      void squarePng(mine.src, AVATAR_PX, MAX_AVATAR_CHARS).then((png) => { if (png && picture === mine) { mine.png = png; send() } })
    }
    const png = chip.avatar && picture?.src === chip.avatar ? picture.png : null
    const icon = chip.loggedIn ? { kind: 'text' as const, text: chip.initial } : await guest
    return { label: chip.label.slice(0, 120), ...(icon ? { icon } : {}), ...(png ? { png } : {}) } // Kotlin refuses a label over 128
  }
  // A direct chat's contact avatar (titleAvatar): same shape as the account avatar — the initial first, the picture once
  // it is converted (never holding up a bar update).
  const contactPngs = new Map<string, string | null>()
  const contact = (c: NonNullable<NativeChromeShellState['titleAvatar']>): ChromeAccount => {
    let png: string | null = null
    if (c.src) {
      if (!contactPngs.has(c.src)) {
        contactPngs.set(c.src, null)
        void squarePng(c.src, AVATAR_PX, MAX_AVATAR_CHARS).then((out) => { if (out && contactPngs.has(c.src!)) { contactPngs.set(c.src!, out); send() } })
      }
      png = contactPngs.get(c.src) ?? null
    }
    return { label: c.label.slice(0, 120), icon: { kind: 'text' as const, text: c.initial.slice(0, 4) }, ...(png ? { png } : {}) }
  }
  const withBadges = <T extends NativeChromeSpace>(cells: readonly NativeChromeSpace[], list: T[]): Array<T & { badge?: ChromeBadge }> => {
    const dots = dockBadges(cells, spaceBadges(), useSpaceStore.getState().spaces.map((x) => x.id))
    return list.map((sp) => {
      const dot = dots[sp.id]
      if (!dot) return sp
      return { ...sp, badge: { kind: dot.kind, label: (dot.kind === 'notice' ? dot.label ?? '' : BADGE_LABEL[dot.kind]()).slice(0, 120) } }
    })
  }
  let state: NativeChromeState | null = null
  let lastSent = ''
  let chain: Promise<void> = Promise.resolve()
  let uninstall: (() => void) | null = null

  // Notification banner (see the header; the glue — listener first, a rejected call hands the banner back to the page —
  // lives in notificationBanner.ts with its tests).
  const banner = connectNativeBanner(plugin, { theme: readNativeTheme, live: () => !!uninstall })

  // Settles when the latest state has been handed to the bridge, before the bar has answered. Calls arrive in the order they
  // were made, so whoever calls next (the slide's `run`) comes after it; waiting for the answer costs the slide a round trip.
  let handed: Promise<void> = Promise.resolve()
  const send = (): void => {
    let done = (): void => {}
    handed = new Promise((r) => { done = r })
    chain = chain.then(async () => {
      // the system-driven slide is still photographing the old page: the new bar must not get into that picture
      for (let shot = slideCapturing(); shot; shot = slideCapturing()) await shot
      if (!state || !uninstall) return
      const current = state
      const base = await icons
      // The shell sends `spaces` exactly on first-level pages (a Space's list, a root page): the avatar lives there too —
      // unless the dock has a Me cell (a phone's fixed dock): the account is that cell's page then.
      const avatar = current.mode === 'shell' && current.spaces && !current.spaces.some((sp) => sp.id === PHONE_ME) ? await account() : null
      // a direct chat's contact avatar goes out in the account avatar's shape (initial + converted picture)
      const titleAvatar = current.mode === 'shell' ? current.titleAvatar : undefined
      const payload = {
        ...current,
        ...(titleAvatar ? { titleAvatar: contact(titleAvatar) } : {}),
        // two-level navigation, detail level: the left button goes back to the Space's list → back arrow, not the panel icon
        theme: readNativeTheme(), icons: current.mode === 'shell' && current.leftBack ? { ...base, left: base.back } : base,
        ...(current.mode === 'shell' && current.spaces ? { spaces: withBadges(current.spaces, await withIcons(current.spaces)) } : {}),
        ...(avatar ? { account: avatar } : {}),
        // The shell's own pages run under the chrome. A page / overlay that took the bar does not: it never learned to
        // keep clear of the capsules, so Kotlin keeps the WebView between two strips for it.
        ...(current.mode === 'shell' ? { floating: true, frosted: pageFrosts() } : {}),
      }
      const key = JSON.stringify(payload)
      if (key === lastSent) return
      try {
        const answer = plugin.setState(payload)
        done()
        await answer
        lastSent = key
      } catch (e) {
        // Broken native side: never leave the user without a top bar.
        console.error('[tangu-mobile] native chrome failed, falling back to web top bar:', e)
        uninstall?.(); uninstall = null
        banner.off() // clear() below takes the native banner down too: the page draws it
        applyChromeLayout(null) // the web bar's shell must not keep room for capsules that are not there
        void plugin.clear().catch(() => {})
      }
    }).finally(done)
  }

  void plugin.addListener('action', (e) => {
    // Native Dock and capsule taps bypass the DOM pointer listeners.
    window.dispatchEvent(new Event('forsion:chrome-interaction'))
    if ((e.action === 'space' || e.action === 'spaceLong') && typeof e.id === 'string') dispatchNativeChromeSpace(e.id, e.action === 'spaceLong')
    // The avatar exists only on a first-level shell page: a tap that arrives after a page / overlay took the bar
    // (settings, a sheet) or after the shell went one level down must not open the account menu over it.
    else if (e.action === 'account') { if (state?.mode === 'shell' && state.spaces && !state.spaces.some((sp) => sp.id === PHONE_ME)) accountChip()?.activate() }
    else if ((ACTIONS as readonly string[]).includes(e.action)) dispatchNativeChromeAction(e.action as NativeChromeAction)
  }).catch(() => {})
  // After a fallback to the web bar (uninstall === null) a late report must not bring the capsules' room back.
  void plugin.addListener('layout', (e) => { if (uninstall) applyChromeLayout(e) }).catch(() => {})
  // What stands at the page's bottom edge travels with the keyboard (keyboardRise.ts). Not tied to the bar: the
  // plugin holds the page's height for the keyboard whether or not the capsules are drawn.
  installKeyboardRise()
  void plugin.addListener('ime', keyboardRise).catch(() => {})
  // Skin / mode / custom colour changes repaint the bar (same attributes the model picker watches + inline vars);
  // switching glass off makes the capsules solid.
  new MutationObserver(() => { send(); banner.repaint() }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-skin', 'data-bg', 'data-theme', 'data-glass', 'data-motion-theme', 'data-motion-fade', 'style', 'class'] })
  subscribeAccountChip(send) // sign-in / sign-out / a new picture repaints the avatar
  // Badges: the stores change far more often than the answer does (every streamed token touches useApp) → re-send only
  // when the set of dots changed.
  let badgeKey = JSON.stringify(spaceBadges())
  const onStores = (): void => { const key = JSON.stringify(spaceBadges()); if (key !== badgeKey) { badgeKey = key; send() } }
  useApp.subscribe(onStores); useAttention.subscribe(onStores); useInbox.subscribe(onStores)
  // A reload (or the auth redirect) tears the native bar down; the new page re-installs and re-pushes.
  uninstall = installNativeChromeHost({
    spaces: true,
    render: (next) => { state = next; send() },
    haptic: (kind) => { void plugin.haptic({ kind }).catch(() => {}) },
  })
  installNativeSlide(() => handed)
}
