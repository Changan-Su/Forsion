/** Optional native top app bar ("NativeChrome") seam.
 *
 *  The engine never imports a platform: a platform entry (mobile/src/nativeChrome.ts on Android) installs a
 *  host; without one the single-column shell keeps rendering its web `.mb-topbar` exactly as before.
 *  JS owns all state. Two producers feed the bar:
 *    - the shell (`setNativeChromeShell`): title, drawer availability, tab count + its action handlers;
 *    - full-screen overlays (`claimNativeChrome` / `useNativeChromeClaim`): 'hidden' while they cover the
 *      shell, or 'page' (title + back) for overlays that want a native back bar. Last claim wins.
 *  The host receives the effective state (deduplicated) and reports user actions via
 *  `dispatchNativeChromeAction`.
 *  A host may also draw the Space switcher as a bottom navigation bar (`spaces: true`): the shell then sends
 *  the Space list with its state and drops the web Space row from the drawer foot; taps come back through
 *  `dispatchNativeChromeSpace`. With such a host the shell navigates in two levels (SingleColumnHost,
 *  `listFirstNow`): the Space list is sent only on a Space's first level, so the bar is gone one level down.
 *  The bar holds a handful of Spaces (`pinned`, see spaceDock.ts); the rest are behind its "all" cell (`spacesAll`).
 *  A view on screen may add to the shell's bar (`useNativeChromeExtras`): a search button, a second title part, a cap on
 *  the left capsule's width, and the rows of the page's own "more" menu.
 *  On a phone (a host that draws the Space bar, narrow layout) "more" holds only what belongs to the page on screen; a
 *  page with nothing of its own has no button (`more: false`). See moreSheet.ts for where the app-wide entries went. */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { NativeIconSource } from './nativeIcon'

export type NativeChromeAction = 'left' | 'right' | 'tabs' | 'more' | 'back' | 'close' | 'search' | 'title' | 'spacesAll' | 'chip'
export interface NativeChromeShellLabels { left: string; right: string; tabs: string; more: string }
/** One destination of the bottom navigation bar. Data only: the host resolves the icon from the Space registry. */
export interface NativeChromeSpace {
  id: string; label: string; active: boolean
  /** Opaque identity of the Space's icon component: changes when only the icon was replaced, so the state is re-sent. */
  iconRev?: number
  /** The user keeps it in the bar; the others are reached through the bar's "all" cell. */
  pinned?: boolean
  /** A phone's fixed dock (phoneDock.ts): the cell is not drawn with its Space's icon but with this one (`phoneGlyphIcon`);
   *  the Apps / Me cells are not Spaces at all. Hosts resolve it; the native side never sees the word. */
  glyph?: PhoneGlyph
  /** Something on the page behind this cell wants a look (a launcher with its dot lit): hosts put a dot on the cell unless
   *  a Space behind it already shows a more pressing one. `label` = what a screen reader says. */
  notice?: { label: string }
}
/** See `NativeChromeSpace.glyph`. */
export type PhoneGlyph = 'chats' | 'apps' | 'me'
/** Width of the Space rail that stands at the left edge of a wide layout instead of the bottom dock (2026-10-20, Pad A2).
 *  = NATIVE_RAIL_WIDTH (Android NativeChromeBar.kt); the browser host draws the same rail (mobile/src/browserChrome.tsx). */
export const NATIVE_RAIL_WIDTH = 76
/** The rail's cells for `fit` places: every Space while they fit; past that the pinned ones (Home is among them) and then
 *  the rest in list order, one place kept for "all". List order on screen either way. Returns the cells and the Spaces
 *  behind "all"; room for one place or none: "all" alone. ⚠️ Same rule as `ChromeState.railCells`
 *  (mobile/android/.../NativeChromeState.kt) — change both. */
export function nativeRailCells<T extends { id: string; pinned?: boolean }>(spaces: readonly T[], fit: number): { cells: T[]; more: T[] } {
  if (spaces.length <= fit) return { cells: [...spaces], more: [] }
  if (fit <= 1) return { cells: [], more: [...spaces] }
  const ids = new Set([...spaces.filter((s) => s.pinned), ...spaces.filter((s) => !s.pinned)].slice(0, fit - 1).map((s) => s.id))
  return { cells: spaces.filter((s) => ids.has(s.id)), more: spaces.filter((s) => !ids.has(s.id)) }
}
export interface NativeChromeShellState {
  mode: 'shell'
  title: string
  /** Left button shown: the left drawer is reachable, or (two-level navigation) there is a list to go back to. */
  left: boolean
  /** The left button is "back to the Space's list" (two-level navigation, detail level): hosts draw a back arrow. */
  leftBack?: boolean
  right: boolean
  tabCount: number
  labels: NativeChromeShellLabels
  /** Sent only to hosts that draw the Space switcher (see `NativeChromeHost.spaces`); fewer than two = no bar. */
  spaces?: NativeChromeSpace[]
  /** With `spaces`: what the bar's "all Spaces" cell is called. */
  allLabel?: string
  /** Label of a search button (the view on screen has something to search); absent = no button. */
  search?: string
  /** A second, quieter part of the title (which vault); `titleTap` = the title is a button. */
  titleSub?: string
  titleTap?: boolean
  /** A direct chat (2026-12-18, mock-up A): the contact's avatar before the title (`initial` + an optional picture URL the
   *  host turns into a PNG) and `titleSub` stacked under the title as its status. Older hosts ignore both: the title and
   *  `titleSub` still read as "Name | status". */
  titleAvatar?: { label: string; initial: string; src?: string }
  titleStack?: boolean
  /** A short text button at the head of the right capsule ("Topics 3"); `dot` = something behind it waits. Reports `chip`. */
  chip?: { label: string; dot?: boolean }
  /** Something behind "more" wants a look (a `RibbonItem.dot` is lit): hosts put a dot on the button. `label` = what a screen reader says. */
  moreDot?: { label: string }
  /** `false` = no "more" button: on a phone it is the page's own menu and this page has nothing to put in it.
   *  Absent = the button is there (every other layout, and what an older host draws regardless). */
  more?: false
  /** With `spaces`: an entry behind the bar's "all" cell wants a look (a launcher that lives in the all-Spaces sheet has
   *  its dot lit): hosts put a dot on that cell unless a Space behind it already shows one. `label` = for a screen reader. */
  allDot?: { label: string }
  /** dp the docked left column (wide layout) takes from the shell's left edge: hosts start the left capsule after it (and
   *  after their Space rail), so the column's own top is not under a capsule. Absent = no docked column. */
  leftInset?: number
  /** Most dp the left capsule may take: the view on screen lays something out in the capsule row right of it (the board's
   *  menu button and tool island). A longer title is cut. Absent = no limit. */
  capLeftMax?: number
}
/** `close` = label of an optional trailing × (e.g. a settings sub-page: back = settings home, × = leave settings). */
export interface NativeChromePageState { mode: 'page'; title: string; back: string; close?: string }
export interface NativeChromeHiddenState { mode: 'hidden' }
export type NativeChromeState = NativeChromeShellState | NativeChromePageState | NativeChromeHiddenState

/** Touch feedback a page moment may ask for: 'tick' = something small went through (a message was sent).
 *  A long-press needs none from here: the WebView gives its own as soon as the page takes `contextmenu`
 *  (measured on Android 15: one LONG_PRESS per long-press; a second one from the page only cut the first short). */
export type NativeHaptic = 'tick'
export interface NativeChromeHost {
  /** Receives every change of the effective state (already deduplicated). */
  render(state: NativeChromeState): void
  /** The host draws the Space switcher itself (bottom navigation bar). */
  spaces?: boolean
  /** The device can give touch feedback (see `nativeHaptic`). */
  haptic?(kind: NativeHaptic): void
}
export type NativeChromeShellHandlers = Partial<Record<Exclude<NativeChromeAction, 'back' | 'close'>, () => void>>
  & { space?: (id: string) => void; spaceLong?: (id: string) => void }
export type NativeChromeClaim = NativeChromeHiddenState | (NativeChromePageState & { onBack: () => void; onClose?: () => void })
export interface NativeChromeClaimHandle { update(next: NativeChromeClaim): void; release(): void }

const HIDDEN: NativeChromeHiddenState = { mode: 'hidden' }
let host: NativeChromeHost | undefined
let shell: { state: NativeChromeShellState; handlers: NativeChromeShellHandlers } | null = null
const claims: Array<{ claim: NativeChromeClaim }> = []
let lastSent = ''
const subscribers = new Set<() => void>()

function effective(): NativeChromeState {
  const top = claims[claims.length - 1]?.claim
  if (top) return top.mode === 'page' ? { mode: 'page', title: top.title, back: top.back, ...(top.close && top.onClose ? { close: top.close } : {}) } : HIDDEN
  return shell?.state ?? HIDDEN
}
function flush(): void {
  if (!host) return
  const state = effective()
  const key = JSON.stringify(state)
  if (key === lastSent) return
  lastSent = key
  try { host.render(state) } catch { /* a broken host must not break the shell */ }
}

export function installNativeChromeHost(next: NativeChromeHost): () => void {
  host = next
  lastSent = ''
  subscribers.forEach((fn) => fn())
  flush()
  return () => {
    if (host !== next) return
    host = undefined
    lastSent = ''
    subscribers.forEach((fn) => fn())
  }
}
export function nativeChromeInstalled(): boolean { return !!host }
/** Whether the installed platform host can supply native touch feedback. */
export function nativeHapticAvailable(): boolean { return typeof host?.haptic === 'function' }
/** Touch feedback, where a host offers it; a no-op everywhere else (desktop, web, a phone browser). Never throws. */
export function nativeHaptic(kind: NativeHaptic): void {
  try { host?.haptic?.(kind) } catch { /* feedback is never worth an error */ }
}
/** Whether the installed host draws the Space switcher (non-React callers: store subscriptions). */
export function nativeChromeDrawsSpaces(): boolean { return !!host?.spaces }
/** React: true while the installed host draws the Space switcher — the drawer foot then omits its web Space row. */
export function useNativeChromeSpaces(): boolean {
  return useSyncExternalStore(
    (fn) => { subscribers.add(fn); return () => { subscribers.delete(fn) } },
    () => !!host?.spaces,
    () => false,
  )
}
/** React: re-renders when a host is installed / removed (the shell hides its web bar while one exists). */
export function useNativeChromeInstalled(): boolean {
  return useSyncExternalStore(
    (fn) => { subscribers.add(fn); return () => { subscribers.delete(fn) } },
    () => !!host,
    () => false,
  )
}

/** The shell's own bar state; null when the shell unmounts. */
export function setNativeChromeShell(state: Omit<NativeChromeShellState, 'mode'> | null, handlers: NativeChromeShellHandlers = {}): void {
  shell = state ? { state: { mode: 'shell', ...state }, handlers } : null
  flush()
}

export function claimNativeChrome(claim: NativeChromeClaim): NativeChromeClaimHandle {
  const entry = { claim }
  claims.push(entry)
  flush()
  return {
    update(next) { entry.claim = next; flush() },
    release() {
      const i = claims.indexOf(entry)
      if (i >= 0) { claims.splice(i, 1); flush() }
    },
  }
}

/** Hold a claim while `claim` is non-null. `onBack` / `onClose` may change between renders without re-claiming. */
export function useNativeChromeClaim(claim: NativeChromeClaim | null): void {
  const onBack = useRef<(() => void) | undefined>(undefined)
  const onClose = useRef<(() => void) | undefined>(undefined)
  onBack.current = claim && claim.mode === 'page' ? claim.onBack : undefined
  onClose.current = claim && claim.mode === 'page' ? claim.onClose : undefined
  const key = claim ? JSON.stringify(claim.mode === 'page'
    ? { m: 'page', t: claim.title, b: claim.back, c: claim.close && claim.onClose ? claim.close : '' }
    : { m: 'hidden' }) : ''
  const handle = useRef<NativeChromeClaimHandle | null>(null)
  useEffect(() => {
    if (!key) return
    const parsed = JSON.parse(key) as { m: string; t?: string; b?: string; c?: string }
    const next: NativeChromeClaim = parsed.m === 'page'
      ? {
        mode: 'page', title: parsed.t ?? '', back: parsed.b ?? '', onBack: () => onBack.current?.(),
        ...(parsed.c ? { close: parsed.c, onClose: () => onClose.current?.() } : {}),
      }
      : HIDDEN
    if (handle.current) handle.current.update(next)
    else handle.current = claimNativeChrome(next)
  }, [key])
  useEffect(() => () => { handle.current?.release(); handle.current = null }, [])
  useEffect(() => { if (!key && handle.current) { handle.current.release(); handle.current = null } }, [key])
}

/** Called by the host for user actions. Returns whether something handled it. */
export function dispatchNativeChromeAction(action: NativeChromeAction): boolean {
  const top = claims[claims.length - 1]?.claim
  if (top) {
    if (action === 'back' && top.mode === 'page') { top.onBack(); return true }
    if (action === 'close' && top.mode === 'page' && top.close && top.onClose) { top.onClose(); return true }
    return false
  }
  if (action === 'back' || action === 'close' || !shell) return false
  const fn = shell.handlers[action]
  if (!fn) return false
  fn()
  return true
}

/** Called by the host when a Space of the bottom bar is tapped (or long-pressed). Ignored while an overlay claims the bar. */
export function dispatchNativeChromeSpace(id: string, long = false): boolean {
  if (claims.length || !shell) return false
  const fn = long ? shell.handlers.spaceLong : shell.handlers.space
  if (!fn) return false
  fn(id)
  return true
}

/** Current effective state (tests / diagnostics). */
export function nativeChromeState(): NativeChromeState { return effective() }

// ── what a view adds to the shell's bar ────────────────────────────────────────

/** `where` = the level the view lives on in two-level navigation: a Space's list (the left panel) or its main area.
 *  The shell shows the additions of the level that is on screen; the last view to ask wins. */
/** One row of the page's own "more" menu (see `NativeChromeExtras.more`). `section` groups rows (rows of one number
 *  stand together, a rule between numbers); `on` = a toggle that is on (drawn checked). */
export interface NativeChromePageAction {
  id: string; label: string; run: () => void
  icon?: NativeIconSource; detail?: string; on?: boolean; danger?: boolean; section?: number
}
export interface NativeChromeExtras {
  where: 'list' | 'main'
  /** A list opened from the Space's first list keeps the floating back button and hides the dock. */
  nestedList?: { title: string; onBack: () => void }
  search?: { label: string; run: () => void }
  /** `sub` = second part of the title; `run` = the title is a button. */
  title?: { sub: string; run?: () => void }
  /** A direct chat: the contact's avatar before the title and `title.sub` stacked under it (see `NativeChromeShellState.titleAvatar`). */
  contact?: { label: string; initial: string; src?: string; name?: string }
  /** See `NativeChromeShellState.chip`. */
  chip?: { label: string; dot?: boolean; run: () => void }
  /** See `NativeChromeShellState.capLeftMax`. */
  capLeftMax?: number
  /** What "more" offers for the page on screen (this conversation: pin, rename, archive…). Read when the menu opens;
   *  whether there are any decides if a phone shows the button at all. */
  more?: NativeChromePageAction[]
}
const extras: Array<{ value: NativeChromeExtras }> = []
const extrasSubscribers = new Set<() => void>()
export function nativeChromeExtras(where: NativeChromeExtras['where']): NativeChromeExtras | undefined {
  for (let i = extras.length - 1; i >= 0; i--) if (extras[i].value.where === where) return extras[i].value
  return undefined
}
export function subscribeNativeChromeExtras(fn: () => void): () => void {
  extrasSubscribers.add(fn)
  return () => { extrasSubscribers.delete(fn) }
}
/** Hold additions while `value` is non-null. Handlers may change between renders without the bar being re-sent. */
export function useNativeChromeExtras(value: NativeChromeExtras | null): void {
  const latest = useRef(value)
  latest.current = value
  // What a host is told about: labels and whether there is anything. Handlers, icons and the rows' own state are read
  // from `latest` when the menu opens, so they may change between renders without the bar being re-sent.
  const key = value ? JSON.stringify({ w: value.where, n: value.nestedList?.title ?? null, s: value.search?.label ?? null, t: value.title?.sub ?? null, r: !!value.title?.run, c: value.capLeftMax ?? 0, m: !!value.more?.length,
    a: value.contact ?? null, p: value.chip ? { label: value.chip.label, dot: !!value.chip.dot } : null }) : ''
  useEffect(() => {
    if (!key) return
    const parsed = JSON.parse(key) as { w: NativeChromeExtras['where']; n: string | null; s: string | null; t: string | null; r: boolean; c: number; m: boolean; a: NativeChromeExtras['contact'] | null; p: { label: string; dot: boolean } | null }
    const value: NativeChromeExtras = {
      where: parsed.w,
      ...(parsed.n !== null ? { nestedList: { title: parsed.n, onBack: () => latest.current?.nestedList?.onBack() } } : {}),
      ...(parsed.s !== null ? { search: { label: parsed.s, run: () => latest.current?.search?.run() } } : {}),
      ...(parsed.t !== null ? { title: { sub: parsed.t, ...(parsed.r ? { run: () => latest.current?.title?.run?.() } : {}) } } : {}),
      ...(parsed.c > 0 ? { capLeftMax: parsed.c } : {}),
      ...(parsed.a ? { contact: parsed.a } : {}),
      ...(parsed.p ? { chip: { ...parsed.p, run: () => latest.current?.chip?.run() } } : {}),
    }
    // A getter, defined on the object itself (a spread would read it once and copy the rows of that moment): the rows
    // are the view's latest ones every time the shell asks — a pin toggled from the menu reads "unpin" the next time.
    if (parsed.m) Object.defineProperty(value, 'more', { enumerable: true, get: () => latest.current?.more ?? [] })
    const entry = { value }
    extras.push(entry)
    extrasSubscribers.forEach((fn) => fn())
    return () => {
      const i = extras.indexOf(entry)
      if (i >= 0) extras.splice(i, 1)
      extrasSubscribers.forEach((fn) => fn())
    }
  }, [key])
}
