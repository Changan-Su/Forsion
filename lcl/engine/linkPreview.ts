/** One transient navigation stack for this workbench. No Dockview panels, layout persistence
 *  or second renderer in the background. History holds data, never mounted editors. */
import { activeMainPanel, useWorkspace } from './workspaceStore'
import { useSpaceStore } from './spaceRegistry'
import { getView, subscribeViews } from './viewRegistry'
import { getDetachApi } from './detachSeam'
import { copyOfView, viewCopyable } from './viewCopy'
import type { OpenOptions, OpenResult, OpenTarget } from './workspaceOpen'

export const LINK_MODES = ['preview', 'current', 'newTab', 'split', 'newWindow'] as const
export type LinkMode = typeof LINK_MODES[number]
const pref = 'forsion.linkPreview'
export function linkPreviewEnabled(): boolean {
  try { return localStorage.getItem(pref) !== 'off' } catch { return true }
}
export function setLinkPreviewEnabled(on: boolean): void {
  try { localStorage.setItem(pref, on ? 'on' : 'off') } catch { /* private browsing */ }
}

/** Explicit gestures win. A layer/form or legacy dock request keeps its own placement rules. */
export function linkMode(opts: OpenOptions): LinkMode | undefined {
  if (opts.event?.metaKey || opts.event?.ctrlKey) return 'newTab'
  if (opts.mode) return opts.mode
  if (opts.layer || opts.form || opts.dock) return
  if (session || linkPreviewEnabled()) return 'preview'
}

interface Entry extends OpenTarget {
  id: string
  title: string
  params: Record<string, unknown>
  closed: Promise<void>
  finish(): void
  close(): void
  beforeLeave?: () => Promise<void | (() => void)>
}
interface Session {
  space: string
  origin?: string
  source: string
  entries: Entry[]
  index: number
  error?: 'save' | 'open'
  busy?: boolean
}
let seq = 0
let session: Session | null = null
let unwatch: (() => void) | undefined
const listeners = new Set<() => void>()
export const previewSnapshot = (): Session | null => session
export const subscribePreview = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
function publish(next: Session | null): void {
  session = next
  if (!next) { unwatch?.(); unwatch = undefined }
  for (const fn of listeners) fn()
}
export function resetPreview(): void {
  if (!session) return
  for (const e of session.entries) e.finish()
  publish(null)
}
function prune(keep: (e: Entry) => boolean): void {
  const s = session
  if (!s) return
  const entries = s.entries.filter(keep)
  if (entries.length === s.entries.length) return
  if (!entries.length) return resetPreview()
  for (const e of s.entries) if (!entries.includes(e)) e.finish()
  const index = entries.indexOf(s.entries[s.index])
  publish({ ...s, entries, index: index >= 0 ? index : Math.max(0, s.entries.slice(0, s.index).filter(keep).length - 1), busy: false })
}

// The same file mutations that move normal tabs also apply to unmounted preview history.
export function remapPreview(map: (type: string, params: Record<string, unknown>) => Record<string, unknown> | null | undefined): void {
  const s = session
  if (!s) return
  const removed = new Set<Entry>()
  let changed = false
  for (const entry of s.entries) {
    const patch = map(entry.type, entry.params)
    if (patch === null) removed.add(entry)
    else if (patch) {
      entry.params = { ...entry.params, ...patch }
      changed = true
    }
  }
  if (removed.size) prune(e => !removed.has(e))
  else if (changed) publish({ ...s, busy: false })
}

const unavailable = { ok: false, reason: 'unavailable' } as const
/** Save before replacing or unmounting. Stale completions must not affect a later session. */
async function leave(action: (s: Session) => Promise<OpenResult> | OpenResult): Promise<OpenResult> {
  if (!session || session.busy) return unavailable
  const s = { ...session, busy: true, error: undefined }
  // Source editors commit on blur. Commit their draft before the strict save barrier.
  const focused = document.activeElement
  if (focused instanceof HTMLElement && focused.closest('.lcl-preview-body')) focused.blur()
  publish(s)
  let restore: void | (() => void)
  try {
    restore = await s.entries[s.index].beforeLeave?.()
  } catch {
    if (session === s) publish({ ...s, busy: false, error: 'save' })
    return unavailable
  }
  if (session !== s) return unavailable
  let result: OpenResult
  try { result = await action(s) } catch { result = unavailable }
  if (session === s) {
    if (result.ok) resetPreview()
    else {
      restore?.()
      publish({ ...s, busy: false, error: 'open' })
    }
  }
  return result
}
const opened = (entry: Entry): OpenResult => ({
  ok: true, layer: { float: 'space' }, form: 'main', close: entry.close, closed: entry.closed,
})
export function closePreview(): void {
  void leave(s => opened(s.entries[s.index]))
}
export function movePreview(delta: number): void {
  if (!session?.entries[session.index + delta]) return
  void leave(s => {
    publish({ ...s, index: s.index + delta, busy: false })
    return opened(s.entries[s.index + delta])
  })
}
function source(): Pick<Session, 'origin' | 'source'> {
  const ws = useWorkspace.getState()
  const panel = ws.api ? activeMainPanel(ws.api) : null
  const tab = ws.mainTabs?.find(t => panel ? t.id === panel.id : t.active)
  return { origin: panel?.id ?? tab?.id, source: panel?.title || tab?.title || '' }
}
function push(target: OpenTarget, title: string, from?: string): OpenResult {
  const s = session ?? { space: useSpaceStore.getState().activeSpaceId, ...source(), ...(from ? { source: from } : {}), entries: [], index: -1 }
  const entries = s.entries.slice(0, s.index + 1)
  for (const e of s.entries.slice(entries.length)) e.finish()
  let finish!: () => void
  const closed = new Promise<void>(resolve => { finish = resolve })
  const entry: Entry = {
    id: `preview-${++seq}`, type: target.type, params: { ...target.params }, title, closed, finish,
    close: () => {
      if (session?.entries[session.index] === entry) closePreview()
      else prune(e => e !== entry)
    },
  }
  entries.push(entry)
  if (entries.length > 50) entries.shift()!.finish()
  if (!unwatch) unwatch = subscribeViews(() => prune(e => !!getView(e.type)))
  publish({ ...s, entries, index: entries.length - 1, busy: false })
  return opened(entry)
}

async function place(view: OpenTarget, mode: LinkMode, origin?: string): Promise<OpenResult> {
  // 卡片上的「当前页」「新标签页」先问视图自己能不能开(会话要回到它自己的 Space,不能带着卡的参数放进当前页)
  if ((mode === 'current' || mode === 'newTab') && session && getView(view.type)?.openInMain?.(view.params ?? {}, mode)) {
    return { ok: true, layer: { dock: 'main' }, form: 'main' }
  }
  const ws = useWorkspace.getState()
  if (mode === 'newWindow') {
    const api = getDetachApi()
    const copy = api && copyOfView(view)
    if (!api || !copy) return unavailable
    if (api.openWindow) {
      if (!await api.openWindow(copy)) return unavailable
    } else api.detach([copy])
    return { ok: true, layer: { float: 'desktop' }, form: 'main' }
  }
  if (mode === 'split' && (!ws.api || !viewCopyable(view.type).split)) return unavailable
  const target = mode === 'split' ? copyOfView(view) : view
  if (!target) return unavailable
  const leaf = ws.openView(target.type, target.params ?? {}, 'main', {
    sourceId: origin, newTab: mode === 'newTab', split: mode === 'split',
  })
  if (!leaf) return unavailable
  return { ok: true, layer: { dock: 'main' }, form: 'main', leaf, close: () => leaf.close() }
}

export async function openLinkMode(target: OpenTarget, mode: LinkMode, title: string, from?: string): Promise<OpenResult> {
  const go = (): Promise<OpenResult> | OpenResult => mode === 'preview'
    ? push(target, title, from)
    : place(target, mode, session?.origin ?? source().origin)
  if (session) return leave(go)
  try { return await go() } catch { return unavailable }
}
