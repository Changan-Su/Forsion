/**
 * 「已归档」View(12-19 方案 D,docs/ToBeImproved/侧栏底栏已归档方案_2026-12-19/d.html)。
 *
 * 同一份内容,两种容器:
 *   - 浮层(缺省):当前 Space 作用域、居中约 560 × 600,经 workspace.open 的 bare 档挂进 Space 浮层层(渲染在壳的 React 树里),
 *     卡面自己画(--surface-float、--radius-md)。从侧栏「已归档 · N」那行按动效主题流出来(openPanel),Esc / 点外面 /
 *     再点那一行关;切走 Space 由浮层层藏起、回来原样。
 *   - 全屏:主区的「已归档」标签页(singleton)。头部「全屏」→ 这里;页头「缩回浮层」→ 关掉标签页、回到浮层。
 *     两头之间是几何连续的补间(clip-path 从浮层那块长到整张纸 / 反过来),内容按新尺寸重排、不缩放;减少动态效果只淡入淡出。
 *   - 手机(单列壳):没有浮层这一档,直接整页。
 *
 * 搜索词、项目筛选、选中、滚动位置放在模块级小仓里:两种容器读同一份,换容器原样带过去。全屏不记住(每次从侧栏进来都是浮层)。
 * 归档时间:引擎没有这一列(updated_at 是消息活动时间,归档不动它),所以组内按最近活动倒序,行尾时间也是它。
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Archive, ArchiveRestore, ChevronDown, Check, Folder, Maximize2, MessageSquare, Minimize2, Pencil, Plus, Search, Smile, Trash2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { OverlayAt, inSingleColumnShell, openPanel, reducedMotion, useSpaceStore, useWorkspace, workspaceOpen, type SheetMenuItem } from '@lcl/engine'
import { registerMessages, translate, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { openSession } from '../../sessionNav'
import { nextSelection, clickAct } from '../itemSelect'
import { SessionIcon, SessionIconPicker } from '../../components/SessionIcon'
import { CtxMenuButtons } from '../../components/CtxMenuButtons'
import { displaySessionTitle, workspaceGroupLabel } from '../../sessionTitle'
import { formatRowTime } from '../../format/time'
import { motion } from '../../theme/motionTokens'
import { confirmDeleteSessions } from './sessionDelete'
import { isHomeSession, sessionWorkspaceKey, type SessionRecord, type WorkspaceDescriptor } from '../../../../../tangu-agent/src/contracts/clientTypes'
import '../../tangu/messages' // sidebar.* 文案片段
import './archivedView.css'
import './composer2.css' // .t2c-pill(项目下拉胶囊,与输入框里的胶囊同一种)

registerMessages({
  'archived.count': { zh: '{n} 条会话', en: '{n} chats' },
  'archived.search': { zh: '搜索已归档', en: 'Search archived' },
  'archived.allProjects': { zh: '全部项目', en: 'All projects' },
  'archived.filterTip': { zh: '按项目筛选', en: 'Filter by project' },
  'archived.restore': { zh: '恢复', en: 'Restore' },
  'archived.restoreN': { zh: '恢复 {n} 条', en: 'Restore {n}' },
  'archived.deleteN': { zh: '删除 {n} 条', en: 'Delete {n}' },
  'archived.empty': { zh: '没有已归档的会话', en: 'No archived chats' },
  'archived.noMatch': { zh: '没有匹配的会话', en: 'No matching chats' },
  'archived.fullscreen': { zh: '全屏', en: 'Full screen' },
  'archived.toFloat': { zh: '缩回浮层', en: 'Back to floating panel' },
  'archived.cmd': { zh: '打开已归档会话', en: 'Open archived chats' },
})

export const ARCHIVED_VIEW = 'archived-sessions'
const HANDOFF_EVENT = 'forsion:archived-handoff'
const FLOAT_W = 560
const FLOAT_H = 600

// ── 两种容器共用的状态 ──
interface ArchState { q: string; project: string | null; sel: string[]; anchor: string | null; scroll: number }
let state: ArchState = { q: '', project: null, sel: [], anchor: null, scroll: 0 }
const listeners = new Set<() => void>()
function setArch(patch: Partial<ArchState>): void { state = { ...state, ...patch }; for (const l of listeners) l() }
function useArch(): ArchState {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => state, () => state)
}

// ── 浮层的开合 ──
interface FloatRun {
  close: () => void
  panel: HTMLElement | null
  motion: { retract(): Promise<void>; cancel(): void } | null
  source: HTMLElement | null
  closing: boolean
  /** 开在哪个 Space(浮层只在那个 Space 可见;别的 Space 的入口不认它)。 */
  space: string
  /** 真正摘掉之后 resolve(收起动画途中再开 = 等它摘完再开,别和正在退场的那张卡共用一个关闭句柄)。 */
  done: Promise<void>
  settle: () => void
}
let float: FloatRun | null = null
const activeSpace = (): string => useSpaceStore.getState().activeSpaceId
/** 当前 Space 里开着的那一张(别的 Space 的卡被浮层层藏着,不算)。 */
const liveHere = (): FloatRun | null => (float && !float.closing && float.space === activeSpace() ? float : null)
const floatListeners = new Set<() => void>()
const emitFloat = (): void => { for (const l of floatListeners) l() }
/** 浮层开着没有(侧栏那一行画按下态、再点 = 关)。 */
export function useArchivedFloatOpen(): boolean {
  useSpaceStore((st) => st.activeSpaceId) // 换 Space 时重算
  return useSyncExternalStore((fn) => { floatListeners.add(fn); return () => { floatListeners.delete(fn) } }, () => !!liveHere(), () => false)
}
/** 下一次挂上的主区实例从这块几何长出来(全屏补间);null = 不补间。 */
let growFrom: DOMRect | null = null

/** 主区那一份的 leaf(挂着时记下):有就聚焦它,没有就显式新开一个标签 —— 主区缺省「就地替换」当前标签,不能拿全屏顶掉正在看的对话。 */
let mainLeafId: string | null = null
function openInMain(): void {
  const ws = useWorkspace.getState()
  if (mainLeafId && ws.leafById(mainLeafId)) ws.openView(ARCHIVED_VIEW, {}, 'main')
  else ws.openView(ARCHIVED_VIEW, {}, 'main', { newTab: true })
}

/** 侧栏行 / 命令面板:开浮层(开着就关)。手机直接整页。source = 液滴从哪儿流出来(命令面板没有)。 */
export function toggleArchived(source?: HTMLElement | null): void {
  if (liveHere()) { void closeArchivedFloat(); return }
  openArchived(source)
}

export function openArchived(source?: HTMLElement | null): void {
  if (inSingleColumnShell()) { openInMain(); return }
  if (liveHere()) return
  // 正在收起,或开在别的 Space(藏着):先让它摘干净,再在当前 Space 开一张新的
  if (float) { const old = float; if (!old.closing) void closeArchivedFloat(false); void old.done.then(() => openArchived(source)); return }
  let settle!: () => void
  const done = new Promise<void>((r) => { settle = r })
  const run: FloatRun = { close: () => {}, panel: null, motion: null, source: source ?? null, closing: false, space: activeSpace(), done, settle }
  float = run
  emitFloat()
  void workspaceOpen({ type: ARCHIVED_VIEW }, { layer: { float: 'space', anchor: 'top-center' }, form: 'bare', size: { width: FLOAT_W, height: FLOAT_H }, title: translate('sidebar.archived') }).then((r) => {
    if (!r.ok || !r.close) { if (float === run) { float = null; emitFloat() } run.settle(); openInMain(); return }
    run.close = r.close
    const finish = (): void => { run.motion?.cancel(); if (float === run) { float = null; emitFloat() } run.settle() }
    if (r.closed) void r.closed.then(finish)
    else { const close = r.close; run.close = () => { close(); finish() } }
    if (run.closing) run.close()
  })
}

/** 关浮层:按动效倒放回源,再摘。animate=false 用于换容器(全屏那头自己补间)。 */
export async function closeArchivedFloat(animate = true): Promise<void> {
  const run = float
  if (!run || run.closing) return
  run.closing = true
  emitFloat()
  if (animate && run.motion) { try { await run.motion.retract() } catch { /* 动画被打断:照样摘 */ } }
  else run.motion?.cancel()
  run.close()
}

/** 浮层里挂上内容后调:定好位、去掉浮层宿主自带的统一入场(动效由 openPanel 接管),从源流出来。 */
function attachFloatPanel(panel: HTMLElement, card: HTMLElement): void {
  const run = float
  if (!run || run.panel === panel) return
  run.panel = panel
  panel.dataset.archivedFloat = ''
  // 没有源(命令面板、缩回浮层)= 留浮层宿主自带的入场
  if (!run.source?.isConnected) return
  delete panel.dataset.motion // 不叠宿主的「从下沿淡入」;摘的时候也不再放淡出替身(倒放已经收完了)
  // 动的是真正画卡面的那一层(.arv):bare 外壳是透明的,液滴从它取色会什么都看不见
  try { run.motion = openPanel(run.source, card) } catch { run.motion = null }
}

// ── 几何补间(第一版:clip-path 长 / 缩,内容不缩放;正式动效选定后再换) ──
function insetOf(inner: DOMRect, outer: DOMRect, radius: string): string {
  return `inset(${Math.max(0, inner.top - outer.top)}px ${Math.max(0, outer.right - inner.right)}px ${Math.max(0, outer.bottom - inner.bottom)}px ${Math.max(0, inner.left - outer.left)}px round ${radius})`
}
function growFromRect(el: HTMLElement, from: DOMRect): void {
  if (typeof el.animate !== 'function') return
  if (reducedMotion()) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motion.ms('fast') }); return }
  const to = el.getBoundingClientRect()
  el.animate([{ clipPath: insetOf(from, to, 'var(--radius-md, 12px)') }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: motion.ms('slow'), easing: motion.css('surface') })
}
async function shrinkToRect(el: HTMLElement, to: DOMRect): Promise<void> {
  if (typeof el.animate !== 'function') return
  const from = el.getBoundingClientRect()
  const a = reducedMotion()
    ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: motion.ms('instant'), fill: 'forwards' })
    : el.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: insetOf(to, from, 'var(--radius-md, 12px)') }], { duration: motion.ms('slow'), easing: motion.css('surface'), fill: 'forwards' })
  try { await a.finished } catch { /* 被打断 */ }
}
/** 浮层会落在哪:Space 浮层层(没有就整窗)正中的 560 × 600(放不下时收在层内)。 */
function floatTargetRect(): DOMRect {
  const layer = document.querySelector<HTMLElement>('.lcl-float-layer[data-scope="space"]') ?? document.querySelector<HTMLElement>('.shell-work')
  const r = layer?.getBoundingClientRect() ?? document.documentElement.getBoundingClientRect()
  const z = layer ? (r.width / (layer.offsetWidth || r.width)) || 1 : 1
  const w = Math.min(FLOAT_W * z, r.width - 24 * z), h = Math.min(FLOAT_H * z, r.height - 24 * z)
  return new DOMRect(r.left + (r.width - w) / 2, r.top + (r.height - h) / 2, w, h)
}

// ── 内容 ──
interface Group { key: string; label: string; items: SessionRecord[] }

function useArchivedData(): { all: SessionRecord[]; groups: Group[]; projects: Array<{ key: string; label: string; n: number }> } {
  const { t } = useI18n()
  const archived = useApp((s) => s.archivedSessions)
  const workspacesOf = useApp((s) => s.workspaces)
  const sessions = useApp((s) => s.sessions)
  return useMemo(() => {
    const all = archived.filter(isHomeSession)
    const workspaces: WorkspaceDescriptor[] = workspacesOf()
    const byKey = new Map<string, Group>()
    for (const s of all) {
      const key = sessionWorkspaceKey(s, workspaces)
      let g = byKey.get(key)
      if (!g) {
        const ws = workspaces.find((w) => w.key === key)
        g = { key, label: ws ? workspaceGroupLabel(ws, t) : (s.project_name || key), items: [] }
        byKey.set(key, g)
      }
      g.items.push(s)
    }
    const at = (s: SessionRecord): number => Date.parse(String(s.updated_at || '').replace(' ', 'T')) || 0
    const groups = [...byKey.values()]
    for (const g of groups) g.items.sort((a, b) => at(b) - at(a))
    // 组按项目在 workspaces() 里的顺序(和侧栏同一份名册),名册里没有的(项目已移除)排最后、按最近一条
    const order = new Map(workspaces.map((w, i) => [w.key, i] as const))
    groups.sort((a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity) || at(b.items[0]) - at(a.items[0]))
    return { all, groups, projects: groups.map((g) => ({ key: g.key, label: g.label, n: g.items.length })) }
    // sessions:workspaces() 由会话撑出来的组会随它变
  }, [archived, workspacesOf, sessions, t]) // eslint-disable-line react-hooks/exhaustive-deps
}

interface ViewProps { surface: 'float' | 'main'; leafId?: string; onClose?: () => void }

/** 恢复 / 删除请求还在路上的会话:同一条不重复发,也不在恢复途中又被删。 */
const busy = new Set<string>()

export const ArchivedView: React.FC<ViewProps> = ({ surface, leafId, onClose }) => {
  const { t } = useI18n()
  const st = useArch()
  const { all, groups, projects } = useArchivedData()
  const archiveSession = useApp((s) => s.archiveSession)
  const deleteSession = useApp((s) => s.deleteSession)
  const renameSession = useApp((s) => s.renameSession)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ id: string; ids: string[]; x: number; y: number } | null>(null)
  const [projMenu, setProjMenu] = useState<{ x: number; y: number } | null>(null)
  const [iconPicker, setIconPicker] = useState<{ id: string; current: string | null; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  // 项目筛选里的项目没了(恢复光了)就真的清掉,免得那个项目以后再有归档时自动套回旧筛选
  const project = st.project && projects.some((p) => p.key === st.project) ? st.project : null
  useEffect(() => { if (st.project && !project) setArch({ project: null }) }, [st.project, project])
  const q = st.q.trim().toLowerCase()
  const shown = useMemo(() => groups
    .filter((g) => !project || g.key === project)
    .map((g) => ({ ...g, items: q ? g.items.filter((s) => displaySessionTitle(s.title, t).toLowerCase().includes(q)) : g.items }))
    .filter((g) => g.items.length > 0), [groups, project, q, t])
  // 选中只算当前看得见的行:筛掉的行不跟着批量恢复 / 删除
  const ids = useMemo(() => new Set(shown.flatMap((g) => g.items.map((s) => s.id))), [shown])
  const sel = st.sel.filter((id) => ids.has(id))

  // 滚动位置:挂上时还原,滚的时候记下
  useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = state.scroll }, [])

  // 浮层:接管入场动效;Esc / 点外面关。全屏:从浮层那块长出来。
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (surface === 'float') {
      const panel = root.closest<HTMLElement>('.lcl-float')
      if (panel) attachFloatPanel(panel, root)
      return
    }
    if (leafId) mainLeafId = leafId
    const from = growFrom
    growFrom = null
    if (from) growFromRect(root, from)
    return () => { if (mainLeafId === leafId) mainLeafId = null }
  }, [surface, leafId])
  // 主区那一份已经挂着时全屏:它不会重挂,滚动位置和补间在这里接
  useEffect(() => {
    if (surface !== 'main') return
    const onHandoff = (): void => {
      if (listRef.current) listRef.current.scrollTop = state.scroll
      const from = growFrom
      growFrom = null
      if (from && rootRef.current) growFromRect(rootRef.current, from)
    }
    window.addEventListener(HANDOFF_EVENT, onHandoff)
    return () => window.removeEventListener(HANDOFF_EVENT, onHandoff)
  }, [surface])
  // 切走 Space:浮层被宿主藏起,挂在 body 上的菜单 / 图标选择 / 重命名一并收掉
  const spaceId = useSpaceStore((x) => x.activeSpaceId)
  const mountSpace = useRef(spaceId)
  useEffect(() => {
    if (spaceId === mountSpace.current) return
    mountSpace.current = spaceId
    setMenu(null); setProjMenu(null); setIconPicker(null); setRenaming(null)
  }, [spaceId])
  useEffect(() => {
    if (surface !== 'float') return
    const panel = (): HTMLElement | null => rootRef.current?.closest<HTMLElement>('.lcl-float') ?? null
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      const p = panel()
      if (!p || p.hidden) return
      // 菜单 / 图标选择 / 重命名开着时 Esc 先收它们
      if (document.querySelector('.ctx-menu, .amx-iconpick') || renamingRef.current) return
      e.preventDefault()
      void closeArchivedFloat()
    }
    const onDown = (e: PointerEvent): void => {
      const p = panel()
      if (!p || p.hidden) return
      const target = e.target as Element | null
      if (!target || p.contains(target)) return
      // 入口行自己会切换;菜单、图标选择、确认框是浮层的一部分
      if (target.closest('[data-archived-entry], .ctx-menu, .amx-db-popwrap, .amx-iconpick, .dialog-overlay, [role="dialog"]')) return
      // 点的是换 Space 的入口(Ribbon 等):等这一下点完再看 —— Space 换了就交给浮层层藏起来(回来原样),没换才关
      const space = activeSpace()
      window.setTimeout(() => { if (activeSpace() === space && !panel()?.hidden) void closeArchivedFloat() }, 250)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown, true)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown, true) }
  }, [surface])
  const renamingRef = useRef(renaming)
  renamingRef.current = renaming

  useEffect(() => {
    if (!menu && !projMenu) return
    const close = (): void => { setMenu(null); setProjMenu(null) }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('click', close); window.removeEventListener('contextmenu', close); window.removeEventListener('keydown', onKey) }
  }, [menu, projMenu])

  const toFull = (): void => {
    const panel = rootRef.current?.closest<HTMLElement>('.lcl-float')
    growFrom = panel?.getBoundingClientRect() ?? null
    setArch({ scroll: listRef.current?.scrollTop ?? state.scroll })
    const reused = !!mainLeafId
    openInMain()
    if (reused) window.dispatchEvent(new Event(HANDOFF_EVENT))
    window.setTimeout(() => { growFrom = null }, 500) // 没有实例接走(主区没开成)就作废,别留给下一次挂载
    void closeArchivedFloat(false)
  }
  const shrinking = useRef(false)
  const toFloat = async (): Promise<void> => {
    if (shrinking.current) return
    shrinking.current = true
    setArch({ scroll: listRef.current?.scrollTop ?? state.scroll })
    const root = rootRef.current
    const space = activeSpace()
    if (root) await shrinkToRect(root, floatTargetRect())
    shrinking.current = false
    // 动画途中标签被关、被就地换掉或切了 Space:不再替用户开浮层 / 关标签
    if (!root?.isConnected || activeSpace() !== space) { root?.getAnimations().forEach((a) => a.cancel()); return }
    openArchived(null)
    onClose?.()
  }

  // 动手前按最新的已归档名单重筛:菜单 / 按钮是打开那一刻的 id,期间别处可能已经恢复了(删除只给已归档的)
  const stillArchived = (list: string[]): string[] => {
    const now = new Set(useApp.getState().archivedSessions.map((x) => x.id))
    return list.filter((id) => now.has(id) && !busy.has(id))
  }
  const run = (list: string[], op: (id: string) => Promise<unknown> | void): void => {
    for (const id of list) {
      busy.add(id)
      void Promise.resolve().then(() => op(id)).finally(() => busy.delete(id))
    }
    setArch({ sel: [], anchor: null })
  }
  const restore = (list: string[]): void => { const ok = stillArchived(list); if (ok.length) run(ok, (id) => archiveSession(id, false)) }
  const remove = (list: string[]): void => {
    const ok = stillArchived(list)
    if (!ok.length) return
    const one = all.find((s) => s.id === ok[0])
    if (!confirmDeleteSessions(ok.length, displaySessionTitle(one?.title, t), t)) return
    run(stillArchived(ok), (id) => deleteSession(id))
  }
  const batchOf = (id: string): string[] => (sel.length > 1 && sel.includes(id) ? [...sel] : [id])

  const onRowClick = (e: React.MouseEvent, s: SessionRecord): void => {
    if (renaming === s.id) return
    // 这一页的修饰键照方案:⇧ 范围、⌘ / Ctrl / ⌥ 逐个加减选;在新标签页打开走右键菜单(全屏态单击本来就开新标签)
    const act = e.metaKey || e.ctrlKey ? { open: 'none' as const, select: 'toggle' as const } : clickAct(e)
    if (act.open === 'none') {
      const visible = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-sel-id]') ?? []).map((el) => el.dataset.selId ?? '').filter(Boolean)
      const r = nextSelection(sel, state.anchor, s.id, act.select, act.select === 'range' ? visible : [])
      setArch({ sel: r.sel, anchor: r.anchor })
      return
    }
    setArch({ sel: [s.id], anchor: s.id, scroll: listRef.current?.scrollTop ?? state.scroll })
    // 浮层 = 在主区打开并关浮层;全屏 = 旁边新标签打开,这页留着(连着处理几条)
    if (surface === 'float') { openSession(s.id); void closeArchivedFloat() }
    else openSession(s.id, { newTab: true })
  }
  const openMenu = (e: React.MouseEvent, s: SessionRecord): void => {
    e.preventDefault(); e.stopPropagation(); setProjMenu(null)
    const list = batchOf(s.id)
    if (list.length === 1) setArch({ sel: [s.id], anchor: s.id })
    setMenu({ id: s.id, ids: list, x: e.clientX, y: e.clientY })
  }
  const menuItems = (m: NonNullable<typeof menu>): SheetMenuItem[] => {
    const one = m.ids.length === 1
    const s = all.find((x) => x.id === m.id)
    const items: SheetMenuItem[] = []
    if (one) items.push({ id: 'open-new-tab', label: t('sidebar.openInNewTab'), icon: <Plus size={13} />, run: () => { setMenu(null); openSession(m.id, { newTab: true }); if (surface === 'float') void closeArchivedFloat() } })
    if (one) items.push({ id: 'set-icon', label: t('session.icon.set'), icon: <Smile size={13} />, run: () => { setMenu(null); setIconPicker({ id: m.id, current: s?.emoji ?? null, x: m.x, y: m.y }) } })
    if (one) items.push({ id: 'rename', label: t('sidebar.rename'), icon: <Pencil size={13} />, run: () => { setMenu(null); setDraft(s?.title || ''); setRenaming(m.id) } })
    items.push({ id: 'unarchive', label: one ? t('sidebar.unarchive') : t('sidebar.unarchiveN', { n: String(m.ids.length) }), icon: <ArchiveRestore size={13} />, run: () => { setMenu(null); restore(m.ids) } })
    items.push({ id: 'delete', danger: true, label: one ? t('sidebar.delete') : t('sidebar.deleteN', { n: String(m.ids.length) }), icon: <Trash2 size={13} />, run: () => { setMenu(null); remove(m.ids) } })
    return items
  }
  const commitRename = (): void => {
    if (renaming) void renameSession(renaming, draft.trim())
    setRenaming(null)
  }

  const projLabel = project ? projects.find((p) => p.key === project)?.label ?? '' : t('archived.allProjects')
  const head = (
    <div className="arv-head" onDoubleClick={surface === 'float' ? (e) => { if (!(e.target as Element).closest('button, input')) toFull() } : undefined}>
      <Archive size={16} className="arv-head-ic" />
      <span className="arv-title">{t('sidebar.archived')}</span>
      {sel.length > 1 ? (
        <span className="arv-batch">
          <button type="button" className="arv-batch-btn" data-act="restore-n" onClick={() => restore(sel)}><ArchiveRestore size={13} />{t('archived.restoreN', { n: sel.length })}</button>
          <button type="button" className="arv-batch-btn danger" data-act="delete-n" onClick={() => remove(sel)}><Trash2 size={13} />{t('archived.deleteN', { n: sel.length })}</button>
        </span>
      ) : <span className="arv-count">{t('archived.count', { n: all.length })}</span>}
      <span className="arv-head-btns">
        {surface === 'float' ? <>
          <button type="button" className="arv-icon-btn" data-act="fullscreen" title={t('archived.fullscreen')} aria-label={t('archived.fullscreen')} onClick={toFull}><Maximize2 size={14} /></button>
          <button type="button" className="arv-icon-btn" data-act="close" title={t('common.close')} aria-label={t('common.close')} onClick={() => void closeArchivedFloat()}><X size={14} /></button>
        </> : !inSingleColumnShell() && (
          <button type="button" className="arv-icon-btn" data-act="to-float" title={t('archived.toFloat')} aria-label={t('archived.toFloat')} onClick={() => void toFloat()}><Minimize2 size={14} /></button>
        )}
      </span>
    </div>
  )

  const body = (
    <div className="arv-body">
      {all.length > 0 && (
        <div className="arv-tools">
          <label className="arv-search">
            <Search size={14} />
            <input value={st.q} placeholder={t('archived.search')} aria-label={t('archived.search')} onChange={(e) => setArch({ q: e.target.value })} />
          </label>
          {(projects.length >= 2 || project) && (
            <button type="button" className={`t2c-pill arv-proj${projMenu ? ' is-open' : ''}`} title={t('archived.filterTip')} aria-haspopup="menu"
              onClick={(e) => { e.stopPropagation(); setMenu(null); if (projMenu) { setProjMenu(null); return } const r = e.currentTarget.getBoundingClientRect(); setProjMenu({ x: r.right, y: r.bottom + 4 }) }}>
              <Folder size={13} />
              <span className="arv-proj-label">{projLabel}</span>
              <ChevronDown size={12} />
            </button>
          )}
        </div>
      )}
      <div className="arv-list" ref={listRef} onScroll={(e) => { state = { ...state, scroll: e.currentTarget.scrollTop } }}>
        {all.length === 0 ? <div className="arv-empty">{t('archived.empty')}</div>
          : shown.length === 0 ? <div className="arv-empty">{t('archived.noMatch')}</div>
            : shown.map((g) => (
              <React.Fragment key={g.key}>
                <div className="arv-ghead"><Folder size={13} /><span className="arv-ghead-label">{g.label}</span><span className="t2s-count">{g.items.length}</span></div>
                {g.items.map((s) => (
                  <div
                    key={s.id}
                    role="button"
                    tabIndex={0}
                    className={`arv-row${sel.includes(s.id) ? ' sel' : ''}`}
                    data-sel-id={s.id}
                    title={s.summary || s.title || undefined}
                    onClick={(e) => onRowClick(e, s)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onRowClick(e as unknown as React.MouseEvent, s) }}
                    onContextMenu={(e) => openMenu(e, s)}
                  >
                    <span className="arv-row-ic"><SessionIcon emoji={s.emoji} fallback={<MessageSquare className="arv-lead-icon" />} /></span>
                    {renaming === s.id ? (
                      <input
                        className="t2s-rename arv-rename"
                        autoFocus
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') { e.preventDefault(); setRenaming(null) } }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : <span className="arv-row-title">{displaySessionTitle(s.title, t)}</span>}
                    <span className="arv-row-time">{formatRowTime(s.updated_at)}</span>
                    <span className="arv-row-acts">
                      <button type="button" data-act="restore" onClick={(e) => { e.stopPropagation(); restore(batchOf(s.id)) }}><ArchiveRestore size={13} />{t('archived.restore')}</button>
                      <button type="button" className="danger" data-act="delete" onClick={(e) => { e.stopPropagation(); remove(batchOf(s.id)) }}><Trash2 size={13} />{t('sidebar.delete')}</button>
                    </span>
                  </div>
                ))}
              </React.Fragment>
            ))}
      </div>
    </div>
  )

  return (
    <div ref={rootRef} className="arv" data-surface={surface}>
      {surface === 'main' ? <div className="arv-inner">{head}{body}</div> : <>{head}{body}</>}
      {/* 菜单挂到 body:浮层卡有 backdrop-filter + overflow hidden,挂在里面会被裁 */}
      {menu && createPortal(
        <OverlayAt className="ctx-menu" x={menu.x} y={menu.y} onClick={(e) => e.stopPropagation()}>
          <CtxMenuButtons items={menuItems(menu)} />
        </OverlayAt>, document.body,
      )}
      {projMenu && createPortal(
        <OverlayAt className="ctx-menu arv-proj-menu" x={projMenu.x} y={projMenu.y} alignEnd onClick={(e) => e.stopPropagation()}>
          <CtxMenuButtons items={[
            { id: 'all', act: 'proj-all', checked: !project, label: t('archived.allProjects'), icon: !project ? <Check size={13} /> : <span className="t2s-menu-blank" />, run: () => { setProjMenu(null); setArch({ project: null }) } },
            ...projects.map((p) => ({ id: `p:${p.key}`, act: 'proj', checked: project === p.key, label: `${p.label} · ${p.n}`, icon: project === p.key ? <Check size={13} /> : <span className="t2s-menu-blank" />, run: () => { setProjMenu(null); setArch({ project: p.key }) } })),
          ]} />
        </OverlayAt>, document.body,
      )}
      {iconPicker && <SessionIconPicker sessionId={iconPicker.id} current={iconPicker.current} x={iconPicker.x} y={iconPicker.y} onClose={() => setIconPicker(null)} />}
    </div>
  )
}

/** 注册给引擎的工厂:浮层档(bare)= 浮层卡;其余 = 主区整页。 */
export function ArchivedViewFactory({ leaf, surface }: { leaf: { id: string; close(): void }; surface?: { form?: string } }): React.ReactElement {
  const float = surface?.form === 'bare'
  return <ArchivedView surface={float ? 'float' : 'main'} leafId={float ? undefined : leaf.id} onClose={() => leaf.close()} />
}
