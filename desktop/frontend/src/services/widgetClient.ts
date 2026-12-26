// 小组件原件的读取缓存:对话卡、卡片区、仪表盘、主页按 id 读同一份(本机引擎 GET /agent/widgets/:id),不拷字节。
// 工具结果回来(intelligent_ui / sketch / manage_widget)、窗口回到前台时整表作废重读,不轮询。
// ⚠️ 读不到 ≠ 删了:unreadable / missing 只画占位,摆放原样留着。
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { engineFetch, homeTarget } from './engine/targets'
import { currentPlatform } from './platform'
import { looksLikeComponentKey } from '@amadeus-shared/componentRef'
import type { WidgetTableLink } from '../../../../tangu-agent/src/contracts/widgetLink'
import type { TableChange, TableUndoResult } from '../../../../tangu-agent/src/contracts/tableChange'

export interface WidgetRecordRow { id: string; cells: Record<string, unknown> }
export interface WidgetOriginal {
  createdAt?: string
  id: string
  rev: number
  name: string
  title: string
  entry: 'widget.html' | 'widget.json'
  scope: 'project' | 'agent' | 'user'
  agentSlug?: string
  deletedAt?: string
  updatedAt?: string
  summary?: string
  content: string
  records: { status: 'ok'; rows: WidgetRecordRow[] } | { status: 'none' } | { status: 'error'; error: string }
  /** 连着一张多维表:记录是那张表的行,由界面从表里读(components/WidgetTable)。own = 还留在卡里的旧记录条数;move = 上次搬进去的改动。 */
  link?: WidgetTableLink
  own?: number
  move?: { changes: TableChange[]; undone?: TableUndoResult } | null
}
/** 卡上的行属于哪个小组件、哪张表、哪个视图:对不上的不画。 */
export const viewKey = (id: string, link: WidgetTableLink): string => `${id} ${link.t} ${link.view ?? ''}`
export type WidgetListItem = Omit<WidgetOriginal, 'content' | 'records'>
export type WidgetState =
  | { status: 'loading' }
  | { status: 'ok'; widget: WidgetOriginal }
  | { status: 'missing' }
  | { status: 'unreadable'; error: string }

// 项目级小组件要带项目目录才找得到;看板里只写 id(笔记会同步,不写本机绝对路径),目录记在本机。
const PROJECT_KEY = 'forsion.widgets.projects.v1'
function projects(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(PROJECT_KEY) || '{}') as Record<string, string> } catch { return {} }
}
export function rememberWidgetProject(id: string, dir: string | null | undefined): void {
  if (!dir) return
  const all = projects()
  if (all[id] === dir) return
  try { localStorage.setItem(PROJECT_KEY, JSON.stringify({ ...all, [id]: dir })) } catch { return }
  if (cache.has(id) || inflight.has(id)) ensure(id, true)
}
export const projectOf = (id: string): string | undefined => projects()[id]
const query = (id?: string): string => {
  const dir = id ? projects()[id] : undefined
  return dir ? `?project=${encodeURIComponent(dir)}` : ''
}

const cache = new Map<string, WidgetState>()
const inflight = new Map<string, Promise<void>>()
const subs = new Set<() => void>()
let version = 0
const emit = (): void => { version++; for (const f of subs) f() }
const subscribe = (f: () => void): (() => void) => { subs.add(f); return () => subs.delete(f) }

async function load(id: string): Promise<void> {
  let next: WidgetState
  try {
    const r = await engineFetch(homeTarget(), `/agent/widgets/${encodeURIComponent(id)}${query(id)}`, { method: 'GET' }, { timeoutMs: 10_000 })
    if (r.ok) next = { status: 'ok', widget: ((await r.json()) as { widget: WidgetOriginal }).widget }
    else {
      const body = (await r.json().catch(() => ({}))) as { error?: string; unreadable?: number }
      next = r.status === 404 && body.error === 'WIDGET_NOT_FOUND' && !body.unreadable ? { status: 'missing' } : { status: 'unreadable', error: body.error || `HTTP ${r.status}` }
    }
  } catch (e) {
    next = { status: 'unreadable', error: String(e) }
  }
  if (next.status === 'ok' && next.widget?.id === id && next.widget.rev > (knownRev.get(id) ?? 0)) knownRev.set(id, next.widget.rev)
  cache.set(id, next)
}

// A failed refresh cannot make an earlier document a writable current copy again.
const knownRev = new Map<string, number>()
export function useKnownWidgetRevision(id?: string, rev?: number): number {
  useEffect(() => {
    if (id && rev && rev > (knownRev.get(id) ?? 0)) {
      knownRev.set(id, rev)
      emit()
    }
  }, [id, rev])
  return useSyncExternalStore(subscribe, () => id ? knownRev.get(id) ?? 0 : 0)
}

const stale = new Set<string>()
function ensure(id: string, force = false): void {
  // 插件组件的引用键不是引擎里的原件:不问引擎(各处在画之前按键分流,见 components/PluginWidgetFace.tsx)
  if (looksLikeComponentKey(id)) return
  if (!force && cache.has(id)) return
  // 读的半路原件又变了:这次读回来的可能是旧的,读完再读一遍
  if (inflight.has(id)) { if (force) stale.add(id); return }
  if (!cache.has(id)) cache.set(id, { status: 'loading' })
  const p = load(id).finally(() => {
    inflight.delete(id)
    if (stale.delete(id)) ensure(id, true)
    emit()
  })
  inflight.set(id, p)
}

/** A failed read is final only once any refresh queued by a tool result has finished. */
export function isSettledWidget(id: string, state: WidgetState): boolean {
  return !inflight.has(id) && cache.get(id) === state
}

let listGen = 0
/** 原件变了(工具结果 / 回前台 / 恢复):重读所有正在看的。旧值留着画,读回来再换,不闪。 */
export function invalidateWidgets(): void {
  for (const id of cache.keys()) ensure(id, true)
  if(typeof window!=='undefined') window.dispatchEvent(new Event('forsion-widget-change'))
  listGen++
  emit()
}

let wired = false
function wire(): void {
  if (wired || typeof window === 'undefined') return
  wired = true
  window.addEventListener('focus', invalidateWidgets)
}

const LOADING: WidgetState = { status: 'loading' }
export function useWidget(id: string | null | undefined, minRev?: number): WidgetState {
  useEffect(() => {
    wire()
    if (!id) return
    const cached = cache.get(id)
    const behind = !!minRev && !!cached && cached.status !== 'loading' && (cached.status !== 'ok' || cached.widget.rev < minRev)
    ensure(id, behind)
  }, [id, minRev])
  return useSyncExternalStore(subscribe, () => (id ? cache.get(id) ?? LOADING : LOADING))
}

/** 一组 id 的状态(卡片区按归属筛卡要先知道每张是谁的)。 */
export function useWidgets(ids: readonly string[]): WidgetState[] {
  const key = ids.join(',')
  useEffect(() => { wire(); for (const id of ids) ensure(id) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = useSyncExternalStore(subscribe, () => version)
  return useMemo(() => ids.map((id) => cache.get(id) ?? LOADING), [key, v]) // eslint-disable-line react-hooks/exhaustive-deps
}

export async function restoreWidget(id: string): Promise<void> {
  const r = await engineFetch(homeTarget(), `/agent/widgets/${encodeURIComponent(id)}/restore${query(id)}`, { method: 'POST' }, { timeoutMs: 10_000 })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  invalidateWidgets()
}

/** 卡头那个菜单和「搬不搬」对连着的表做的事。code = TABLE_GONE / TABLE_ELSEWHERE / TABLE_UNREAD / TABLE_REFUSED / 别的。 */
export class WidgetTableError extends Error { constructor(readonly code: string, detail: string, readonly trash?: string) { super(detail) } }
export interface WidgetMovePlan {
  records: number
  fields: Array<{ f: string; c: string | null }>
  empty: string[]
  unfit: { n: number; field: string; column: string } | null
  /** 表里已有这一行、内容却不一样的;映射到的字段全空的。两种都留在卡里。 */
  differ: number
  bare: number
  columns: Array<{ id: string; name: string; type: string }>
}
export type WidgetTableCall =
  | { op: 'link'; table: string; view?: string; fields?: Record<string, string>; expect: { root?: string; vault?: string } }
  // t / at = 点的时候卡上是哪张表、哪次搬:别的窗口中途换过就什么也不做(TABLE_CHANGED)
  | { op: 'plan' | 'move'; t: string; fields?: Record<string, string | null>; expect: { root?: string; vault?: string } }
  | { op: 'keep'; t: string } | { op: 'undo'; t: string; at?: string } | { op: 'unlink' }
export async function widgetTable<T = { ok: true }>(id: string, call: WidgetTableCall): Promise<T> {
  try {
    const r = await engineFetch(homeTarget(), `/agent/widgets/${encodeURIComponent(id)}/table${query(id)}`,
      { method: 'POST', body: JSON.stringify(call) }, { timeoutMs: call.op === 'move' || call.op === 'undo' ? 120_000 : 20_000 })
    const body = (await r.json().catch(() => ({}))) as { error?: string; detail?: string; trash?: string }
    if (!r.ok) throw new WidgetTableError(body.error || `HTTP ${r.status}`, body.detail || '', body.trash)
    return body as T
  } finally { if (call.op !== 'plan') invalidateWidgets() }
}

export function placeableWidget(w: WidgetListItem): boolean {
  return w.entry === 'widget.json' || (w.entry === 'widget.html' && currentPlatform() === 'desktop')
}

/** 收纳面板「小组件」页:本机所有原件(不含删了的)。 */
export async function listWidgets(projectDir?: string | null): Promise<WidgetListItem[]> {
  const q = projectDir ? `?project=${encodeURIComponent(projectDir)}` : ''
  const r = await engineFetch(homeTarget(), `/agent/widgets${q}`, { method: 'GET' }, { timeoutMs: 10_000 })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return ((await r.json()) as { widgets: WidgetListItem[] }).widgets.filter((w) => !w.deletedAt)
}
export const useWidgetListGen = (): number => useSyncExternalStore(subscribe, () => listGen)

/** 工具结果里认出这次调用存的小组件:`Saved widget "name" (id w_…, rev N, saved to you)` / `Updated widget …`。 */
const SAVED_RE = /(?:Saved|Updated) widget "([^"]*)" \(id (w_[A-Za-z0-9_-]+), rev (\d+), (saved to this project|saved to you|available to all agents)\)/
export interface SavedWidget { name: string; id: string; rev: number; scope: WidgetOriginal['scope'] }
export function savedWidgetOf(result: unknown): SavedWidget | null {
  if (typeof result !== 'string' || /^Error[:\s]/i.test(result)) return null
  const m = SAVED_RE.exec(result)
  if (!m) return null
  const scope = m[4] === 'saved to this project' ? 'project' : m[4] === 'saved to you' ? 'agent' : 'user'
  return { name: m[1], id: m[2], rev: Number(m[3]), scope }
}

/** Saved calls use the widget's identity instead of a chat anchor on desktop only. */
export function savedChatWidget(event: { done?: boolean; isError?: boolean; result?: unknown }): SavedWidget | null {
  return event.done && !event.isError && currentPlatform() === 'desktop' ? savedWidgetOf(event.result) : null
}

const WIDGET_TOOLS = new Set(['intelligent_ui', 'intelligent_ui_html', 'sketch', 'manage_widget'])
/** tanguSlice 的 tool_result 钩子:动过小组件的工具一回来就作废缓存。 */
export function noteToolResult(name: string | undefined): void {
  if (name && WIDGET_TOOLS.has(name)) invalidateWidgets()
}
