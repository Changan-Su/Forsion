// 小组件的两个笔记库去处:卡片区(Dashboards/卡片区.dashboard.md)与「存到仪表盘」的今天(Dashboards/今天.dashboard.md)。
// 板名跟随界面语言(英文 Cards / Today),找的时候两个名字都认,切语言不会生出第二块。主页的摆放在本机,见 views/homeWidgets.ts。
// 写走 CAS(带 base 的 writeTextFile),对不上就重读重放;读不到一块已存在的板 = 拒绝,绝不当空板覆盖。
import { useEffect, useSyncExternalStore } from 'react'
import { amadeus } from '../amadeus/api'
import { reconcileLocalWrite, usePageStore } from '../amadeus/store/pageStore'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { parseFrontmatter } from '@amadeus-shared/compiler/split'
import { layoutParses } from '@amadeus-shared/compiler/manifest'
import {
  addWidgetToBoard, moveWidgetOnBoard, readBoardWidgets, removeWidgetFromBoard, setWidgetScope,
  type BoardEdit, type BoardWidget, type WidgetRef,
} from '@amadeus-shared/widgetBoard'
import { currentLocale, translateFor } from '../i18n'

export type BoardKind = 'rail' | 'today'
const NAME_KEY: Record<BoardKind, string> = { rail: 'amadeus.default.cardsBoard', today: 'amadeus.default.todayBoard' }
export const boardPath = (kind: BoardKind, locale: 'zh' | 'en'): string => `Dashboards/${translateFor(locale, NAME_KEY[kind])}.dashboard.md`

/** 当前语言的名字在前;两份都在时取当前语言那份。 */
async function locate(kind: BoardKind): Promise<{ path: string; raw: string | null }> {
  const mine = currentLocale() === 'en' ? 'en' : 'zh'
  const paths = [boardPath(kind, mine), boardPath(kind, mine === 'zh' ? 'en' : 'zh')]
  for (const path of paths) {
    const raw = await amadeus.readTextFile(path).catch(() => null)
    if (raw != null) return { path, raw }
  }
  return { path: paths[0], raw: null } // 可能不存在;建的时候 create:true 会告诉我们它其实在不在
}

// ── 订阅:谁在看哪块板 ──
/** root = 读的是哪个库(换库后旧库读到的不能当新库的)。 */
type BoardState = { status: 'loading' } | { status: 'ok'; root: string; path: string; items: BoardWidget[] } | { status: 'unreadable'; root: string; error: string }
const states: Record<BoardKind, BoardState> = { rail: { status: 'loading' }, today: { status: 'loading' } }
const subs = new Set<() => void>()
const emit = (): void => { for (const f of subs) f() }
const paths = new Set<string>()

// ⚠️ 库还没装上时 readTextFile 也回 null(和「文件不存在」分不开):这时只能说「还不知道」,
// 不能当没有这块板 —— 重启后落在对话里,卡片区先读到 null 就再也不重读了(真机台架 W7b 实证)。
const vaultOpen = (): boolean => !!usePageStore.getState().vaultRoot

const seq: Record<BoardKind, number> = { rail: 0, today: 0 }
const rootNow = (): string | null => usePageStore.getState().vaultRoot ?? null

async function refresh(kind: BoardKind): Promise<void> {
  const mine = ++seq[kind]
  const root = rootNow()
  if (!vaultOpen() || !root) { states[kind] = { status: 'loading' }; emit(); return }
  // 换了库:旧库那份先撤掉(还没读到新库的 = 不知道),不让订阅方拿旧库的板当新库的
  const cur = states[kind]
  if (cur.status !== 'loading' && cur.root !== root) { states[kind] = { status: 'loading' }; emit() }
  // 读的过程中换了库 / 又起了更新的一次:这次读到的作废
  const stale = (): boolean => mine !== seq[kind] || rootNow() !== root
  try {
    const { path, raw } = await locate(kind)
    if (stale()) return
    paths.add(path)
    const r = raw == null ? { ok: true as const, items: [] } : readBoardWidgets(raw, path)
    states[kind] = r.ok ? { status: 'ok', root, path, items: r.items } : { status: 'unreadable', root, error: r.error }
  } catch (e) {
    if (stale()) return
    states[kind] = { status: 'unreadable', root, error: String(e) }
  }
  emit()
}

let wired = false
function wire(): void {
  if (wired || !amadeus) return
  wired = true
  amadeus.onExternalChange?.((p) => { if (paths.has(p)) { void refresh('rail'); void refresh('today') } })
  amadeus.onStructureChange?.(() => { void refresh('rail'); void refresh('today') })
  window.addEventListener('focus', () => { void refresh('rail'); void refresh('today') })
  // 库装上 / 换了库:板是相对路径,按新库重读
  usePageStore.subscribe((s, prev) => { if (s.vaultRoot !== prev.vaultRoot) { void refresh('rail'); void refresh('today') } })
}

/** 测试用:跑一次重读 / 看当前状态。 */
export const refreshBoardForTest = (kind: BoardKind): Promise<void> => refresh(kind)
export const boardStateForTest = (kind: BoardKind): BoardState => states[kind]

export function useBoardWidgets(kind: BoardKind): BoardState {
  useEffect(() => { wire(); void refresh(kind) }, [kind])
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => states[kind])
}

export function boardItems(kind: BoardKind): BoardWidget[] {
  const s = states[kind]
  return s.status === 'ok' ? s.items : []
}

/** 主页那份仪表盘的写法:still() = 落点没变(库 / 账号),读回来后和每次写前都核;变了就抛,不写。 */
export interface HomeWriteGuard { still: () => void }

/** kind = 两块固定板之一;{ path } = 用户挑的一块现有仪表盘(不存在就不建)。
 *  home = 写的是主页:钉住库根(主进程锁内再核一次)、只改现有文件 —— 被删了报失败,不重建、不另存 recovered 副本。 */
async function mutate(target: BoardKind | { path: string }, edit: (raw: string | null, path: string, title: string) => BoardEdit, home?: HomeWriteGuard): Promise<void> {
  const kind = typeof target === 'string' ? target : null
  const title = kind ? translateFor(currentLocale() === 'en' ? 'en' : 'zh', NAME_KEY[kind]) : ''
  if (!vaultOpen()) throw new Error('vault is not open')
  const root = usePageStore.getState().vaultRoot ?? ''
  for (let attempt = 0; attempt < 4; attempt++) {
    home?.still()
    const { path, raw } = kind ? await locate(kind) : { path: (target as { path: string }).path, raw: await amadeus.readTextFile((target as { path: string }).path) }
    home?.still() // 读的途中换了库 / 账号:读到的可能是另一份,不写
    const r = edit(raw, path, title)
    if (!r.ok) throw new Error(r.error)
    if (!r.changed) return
    home?.still()
    const opts = home
      ? { base: textFingerprint(raw ?? ''), strictExisting: true, expectedRoot: root }
      : raw == null ? { create: true, base: textFingerprint('') } : { base: textFingerprint(raw) }
    const res = await amadeus.writeTextFile(path, r.text, opts)
    if (res && res.ok === false) {
      if (home && res.current === null) throw new Error('home is gone') // 别处删了:不重建
      continue // 别处同时改了(或其实已存在)→ 重读重放
    }
    paths.add(path)
    if (raw == null) void usePageStore.getState().refreshStructure().catch(() => {})
    reconcileLocalWrite(path)
    await Promise.all([refresh('rail'), refresh('today')])
    return
  }
  throw new Error('board changed too often, try again')
}

/** 主页原文读不懂就不改:零字节、布局 JSON 坏了(解析器会静默当空布局,改完整篇重写就把原布局丢了)。先验原文,再编辑。 */
export function homeSourceProblem(raw: string | null): string | null {
  if (raw == null) return 'home is not readable'
  if (!raw.trim()) return 'home is not understood'
  const layout = parseFrontmatter(raw).amadeus_layout
  if (layout !== undefined && !layoutParses(layout)) return 'home is not understood'
  return null
}
const homeEdit = (raw: string | null, edit: (raw: string) => BoardEdit): BoardEdit => {
  const problem = homeSourceProblem(raw)
  return problem ? { ok: false, error: problem } : edit(raw as string)
}

export const placeOnBoard = (kind: BoardKind, ref: WidgetRef): Promise<void> =>
  mutate(kind, (raw, path, title) => addWidgetToBoard(raw, path, title, ref))
export const placeOnDashboard = (path: string, ref: WidgetRef): Promise<void> =>
  mutate({ path }, (raw, p, title) => addWidgetToBoard(raw, p, title, ref))
/** 主页用的现有仪表盘:读不到 / 读不懂(不存在 / 库没装上 / 零字节 / 布局坏)就拒绝,绝不在主页的位置上新建一块空板。 */
export const placeOnExistingDashboard = (path: string, ref: WidgetRef, guard: HomeWriteGuard): Promise<void> =>
  mutate({ path }, (raw, p, title) => homeEdit(raw, (text) => addWidgetToBoard(text, p, title, ref)), guard)
export const removeFromDashboard = (path: string, id: string, guard: HomeWriteGuard): Promise<void> =>
  mutate({ path }, (raw, p) => homeEdit(raw, (text) => removeWidgetFromBoard(text, p, id)), guard)
/** 一块现有仪表盘上的小组件;读不到 = null(不知道),不当空板。 */
export async function dashboardWidgetIds(path: string): Promise<string[] | null> {
  if (!vaultOpen()) return null
  const raw = await amadeus.readTextFile(path).catch(() => null)
  if (raw == null) return null
  const r = readBoardWidgets(raw, path)
  return r.ok ? r.items.map((w) => w.ref.id) : null
}
export const removeFromBoard = (kind: BoardKind, id: string): Promise<void> =>
  mutate(kind, (raw, path) => (raw == null ? { ok: true, text: '', changed: false } : removeWidgetFromBoard(raw, path, id)))
export const moveOnBoard = (kind: BoardKind, id: string, beforeId: string | null): Promise<void> =>
  mutate(kind, (raw, path) => (raw == null ? { ok: true, text: '', changed: false } : moveWidgetOnBoard(raw, path, id, beforeId)))
export const setRailScope = (id: string, scope: WidgetRef['scope']): Promise<void> =>
  mutate('rail', (raw, path) => (raw == null ? { ok: true, text: '', changed: false } : setWidgetScope(raw, path, id, scope)))
