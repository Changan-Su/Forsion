/** 全库正文 `@` 时间标记的只读投影,供待办视图 / 日历 / 提醒消费。
 *
 *  数据来自主进程 VaultIndex(它本来就持有每篇笔记的清洗全文,且随 watcher 逐文件增量更新)——
 *  所以这里既不读盘也不建第二份索引,一次 IPC 把结果拿回来即可。解析口径单源 @amadeus-shared/mdMarks。
 *
 *  视图挂载、换库、结构变化、v3 换页和提醒轮询时读全库。v4 保存成功后按路径更新。
 */
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { withChecked, withDue, type MdMark } from '@amadeus-shared/mdMarks'
import type { NoteMarkQuery } from '@amadeus-shared/ipc'
import type { CellValue, DbColumn } from '@amadeus-shared/db/schema'
import { amadeus } from '../api'
import { usePageStore } from './pageStore'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate, useI18n } from '../../i18n'
import type { AggDb, AggRow } from './dbAggregateStore'

registerMessages({
  'mdmark.patchFailed': {
    zh: '改不动「{name}」—— 笔记里那一行已经变了',
    en: 'Can’t update “{name}” — that line in the note has changed',
  },
  'mdmark.openNote': { zh: '打开笔记', en: 'Open note' },
  'mdmark.colName': { zh: '事项', en: 'Item' },
  'mdmark.colDate': { zh: '时间', en: 'Time' },
  'mdmark.colNote': { zh: '来源笔记', en: 'Source note' },
  'mdmark.calName': { zh: '笔记', en: 'Notes' },
})

/** 一条标记行的乐观改动(还没落盘 / 正在落盘)。 */
interface MarkPatch { due?: string; checked?: boolean }

interface State {
  vaultRoot: string | null
  marks: MdMark[]
  ready: boolean
  /** 乐观覆盖,key = `路径:行号`。拖动与勾选立刻上屏,不等磁盘往返(拖动是每帧调用的)。 */
  overlay: Record<string, MarkPatch>
  load(saved?: NoteMarkQuery): Promise<void>
  /** 改一条标记行:先覆盖上屏,防抖 400ms 后按内容回写那一行 markdown。 */
  patch(m: MdMark, p: MarkPatch): boolean
}

/** 覆盖表的键。行号在两次 load 之间稳定,而 `raw` 会随回写变(`- [ ]`→`- [x]`),所以不能用 raw。 */
const markKey = (m: Pick<MdMark, 'path' | 'line'>): string => `${m.path}:${m.line}`

// 每次换库都新建一份，即使切回同一目录也不能复用上一次的请求。
function newReads() {
  return {
    issued: 0,
    full: 0,
    notes: new Map<string, number>(),
    calendarRows: new WeakMap<AggRow, MdMark>(),
    flushing: null as Set<string> | null,
  }
}
let reads = newReads()

interface PendingPatch {
  mark: MdMark
  patch: MarkPatch
  timer?: number
}
const pending = new Map<string, PendingPatch>()
const originals = new WeakMap<MdMark, MdMark>()

function matchPending(previous: MdMark[], marks: MdMark[], mark: MdMark): MdMark | undefined {
  const same = (m: MdMark) => m.path === mark.path && m.text === mark.text
  const before = previous.filter(same)
  const after = marks.filter(same)
  if (before.length !== after.length) return
  // 整库刷新可能沿用读失败的笔记。同名项全部原样保留时，行号和同文序号仍能区分它们。
  if (before.length > 1 && before.some((m, i) =>
    m.line !== after[i].line || m.occ !== after[i].occ || m.raw !== after[i].raw || m.heading !== after[i].heading
  )) return
  const next = after[before.indexOf(mark)]
  return next?.raw === mark.raw && next.isTask === mark.isTask ? next : undefined
}

/** 行号只在同一份投影里有效。整篇重排时，覆盖和待写操作必须一起跟随唯一的任务。 */
function publish(marks: MdMark[]): void {
  const previous = useMdMarkStore.getState().marks
  const overlay: State['overlay'] = {}
  const edits = [...pending.values()]
  pending.clear()
  const dropped: MdMark[] = []
  for (const edit of edits) {
    const mark = edit.mark
    if (!marks.includes(mark)) {
      const next = matchPending(previous, marks, mark)
      if (!next) {
        clearTimeout(edit.timer)
        if (edit.timer !== undefined) dropped.push(mark)
        continue
      }
      edit.mark = next
    }
    const key = markKey(edit.mark)
    pending.set(key, edit)
    overlay[key] = edit.patch
  }
  useMdMarkStore.setState({ marks, ready: true, overlay })
  for (const mark of dropped) {
    notifyApp({ event: 'system.generic', level: 'warning', text: translate('mdmark.patchFailed', { name: mark.text }) })
  }
}

export const useMdMarkStore = create<State>((set, get) => ({
  vaultRoot: usePageStore.getState().vaultRoot,
  marks: [],
  ready: false,
  overlay: {},
  async load(saved) {
    const vault = usePageStore.getState().vaultRoot
    if (saved && saved.vaultRoot !== vault) return
    if (!amadeus?.listMarks) {
      if (!saved) set({ marks: [], ready: true })
      return
    }
    if (!vault) return
    const batch = reads
    if (saved && batch.flushing) {
      batch.flushing.add(saved.path)
      return
    }
    if (saved && get().ready) {
      const { path } = saved
      const id = ++batch.issued
      let result: MdMark[]
      try { result = await amadeus.listMarks(saved) }
      catch { return } // 未确认该篇内容，保留已知标记，下一次保存或整库刷新时重试。
      if (!Array.isArray(result) || batch !== reads || id <= batch.full || id <= (batch.notes.get(path) ?? 0)) return
      // 即使两次都是空，也不能让迟到的整库快照复活已删的标记。
      batch.notes.set(path, id)
      const next = result.filter(m => m.path === path) // 旧宿主可能返回全库
      const current = get().marks
      if (!next.length && !current.some(m => m.path === path)) return
      publish(current.filter(m => m.path !== path).concat(next).sort((a, b) => a.path.localeCompare(b.path)))
      return
    }

    // 等 v3 落盘时先记下收到的路径。接下来的全库读取失败时，仍能逐篇刷新。
    const queued = new Set<string>(batch.flushing)
    if (!saved) {
      batch.flushing = queued
      await usePageStore.getState().flushSave().catch(() => {})
      if (batch !== reads || batch.flushing !== queued) return
      batch.flushing = null
    }
    const id = ++batch.issued
    let marks: MdMark[] | undefined
    try { marks = await amadeus.listMarks() }
    catch { /* 查询失败时保留同库快照。 */ }
    if (batch !== reads || id <= batch.full) return
    if (!Array.isArray(marks)) {
      // 尚无快照时，第一条通知就会重读全库。
      const retry = get().ready ? [...queued] : [...queued].slice(0, 1)
      await Promise.all(retry.map(path => get().load({ vaultRoot: vault, path })))
      return
    }
    // 只淘汰已被成功快照覆盖的单篇读取。保留快照发出之后才保存的笔记，包括空结果。
    batch.full = id
    for (const [path, version] of batch.notes) if (version <= id) batch.notes.delete(path)
    if (batch.notes.size) {
      const newer = get().marks.filter(m => batch.notes.has(m.path))
      marks = marks.filter(m => !batch.notes.has(m.path)).concat(newer).sort((a, b) => a.path.localeCompare(b.path))
    }
    publish(marks)
  },

  patch(m, p) {
    const mark = originals.get(m) ?? m
    const st = get()
    if (!st.ready || !st.vaultRoot || st.vaultRoot !== usePageStore.getState().vaultRoot) return false
    const key = markKey(mark)
    const prev = pending.get(key)
    if (prev?.mark !== mark && !st.marks.includes(mark)) return false
    clearTimeout(prev?.timer)
    const edit: PendingPatch = { mark, patch: { ...st.overlay[key], ...p } }
    edit.timer = window.setTimeout(() => { void flush(edit) }, 400)
    pending.set(key, edit)
    set({ overlay: { ...st.overlay, [key]: edit.patch } })
    return true
  },
}))

usePageStore.subscribe((next, prev) => {
  if (next.vaultRoot === prev.vaultRoot && next.onlineVault?.account === prev.onlineVault?.account) return
  reads = newReads()
  for (const edit of pending.values()) clearTimeout(edit.timer)
  pending.clear()
  useMdMarkStore.setState({ vaultRoot: next.vaultRoot, marks: [], overlay: {}, ready: false })
})

async function flush(edit: PendingPatch): Promise<void> {
  const current = () => pending.get(markKey(edit.mark)) === edit
  if (!current() || !amadeus?.patchMark) return
  const batch = reads
  // 等待期间可能换库、重排或收到下一次拖动。只允许仍归这条任务的操作写回。
  await usePageStore.getState().flushSave().catch(() => {})
  if (!current()) return
  edit.timer = undefined // 已提交的操作由写入结果决定是否提示，后续重读只负责收起覆盖。
  const { mark: cur, patch: o } = edit
  let next = cur.raw
  if (o.checked !== undefined) next = withChecked(next, o.checked) ?? next
  if (o.due !== undefined) next = withDue(next, o.due) ?? next
  if (next !== cur.raw) {
    const ok = await amadeus.patchMark(cur.path, cur.raw, cur.occ, next).catch(() => false)
    if (batch !== reads) return
    if (!ok) {
      notifyApp({
        event: 'system.generic', level: 'warning',
        text: translate('mdmark.patchFailed', { name: cur.text }),
        action: {
          label: translate('mdmark.openNote'),
          run: () => { void import('../../amadeusNav').then((n) => n.openNoteAtHeading(cur.path, cur.heading)) },
        },
      })
    }
  }
  await useMdMarkStore.getState().load()
  if (!current()) return
  const key = markKey(edit.mark)
  pending.delete(key)
  useMdMarkStore.setState((s) => {
    const rest = { ...s.overlay }
    delete rest[key]
    return { overlay: rest }
  })
}

/** 订阅全库标记(**已叠加乐观覆盖**);挂载 / 换库 / 换页时自动刷新。 */
export function useMdMarks(): MdMark[] {
  const marks = useMdMarkStore((s) => s.marks)
  const overlay = useMdMarkStore((s) => s.overlay)
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const activePage = usePageStore((s) => s.activePage)
  useEffect(() => {
    const t = setTimeout(() => { void useMdMarkStore.getState().load() }, 250)
    return () => clearTimeout(t)
  }, [vaultRoot, activePage])
  // 没写 @ 的子任务(parentId + 空日期)只给插件画父项里的子任务;宿主自己的待办 / 日历 / 仪表盘照旧「没有 @ 不进视图」
  return useMemo(() => withOverlay(marks.filter((m) => !m.parentId || m.due), overlay), [marks, overlay])
}

function withOverlay(marks: MdMark[], overlay: Record<string, MarkPatch>): MdMark[] {
  if (!Object.keys(overlay).length) return marks
  return marks.map((m) => {
    const o = overlay[markKey(m)]
    if (!o) return m
    const shown = { ...m, due: o.due ?? m.due, checked: o.checked ?? m.checked }
    originals.set(shown, m)
    return shown
  })
}

/** 非 React 版 useMdMarks(插件 ctx.noteTasks):立刻回调一次,之后标记 / 乐观覆盖一变就回调;
 *  换库 / 换页时同样隔 250ms 重拉。ready = 拉过当前这个库(库没恢复 / 刚换库为假;宿主没有这条接缝时拉一次就 ready + 空)。 */
export function watchMdMarks(cb: (marks: MdMark[], ready: boolean) => void): () => void {
  let timer = 0
  const reload = (): void => { clearTimeout(timer); timer = window.setTimeout(() => { void useMdMarkStore.getState().load() }, 250) }
  let last: { st: State; ready: boolean } | null = null
  const emit = (): void => {
    const st = useMdMarkStore.getState()
    const root = usePageStore.getState().vaultRoot
    // ready 同 ctx.databases:拉过**当前这个库**才算。库还没恢复(null)/ 刚换库还没重拉时的空列表 ≠ 笔记里没有任务。
    // 宿主没有这条接缝(web/mobile)照旧:拉一次就 ready + 空。
    const ready = amadeus?.listMarks ? !!root && st.vaultRoot === root && st.ready : st.ready
    if (last && st.marks === last.st.marks && st.overlay === last.st.overlay && ready === last.ready) return
    last = { st, ready }
    cb(withOverlay(st.marks, st.overlay), ready)
  }
  let page = usePageStore.getState()
  const offPage = usePageStore.subscribe((st) => {
    if (st.vaultRoot === page.vaultRoot && st.activePage === page.activePage) return
    page = st
    emit() // 换库那一刻就翻回 ready:false,别让插件拿上一个库的任务当这个库的
    reload()
  })
  const offMarks = useMdMarkStore.subscribe(emit)
  emit()
  reload()
  return () => { clearTimeout(timer); offPage(); offMarks() }
}

/** 按 `路径:行号` 找当前一条标记(插件写口用)。 */
export const findMdMark = (key: string): MdMark | undefined => useMdMarkStore.getState().marks.find((m) => markKey(m) === key)
export { markKey }

/** 就地改一条标记(待办勾选 / 日历改期)。宿主没有回写接缝(web/mobile)时返回 false,调用方退回跳转。 */
export function patchMark(m: MdMark, p: { due?: string; checked?: boolean }): boolean {
  if (!amadeus?.patchMark) return false
  return useMdMarkStore.getState().patch(m, p)
}

export const useMdMarksReady = (): boolean => useMdMarkStore((s) => s.ready)
/** 这一条此刻在界面上的日期(乐观覆盖优先,还没落盘的改动也算)。 */
export const effectiveDue = (m: MdMark): string => useMdMarkStore.getState().overlay[markKey(m)]?.due ?? m.due

// 结构变更(新建/删除/改名笔记)→ 重拉。模块级订阅一次,与 dbAggregateStore 同款。
// ⚠️ 别再弄丢这一行:只靠 hook 的 vaultRoot/activePage 依赖,改的是**别的**笔记时投影不会更新,
// 删掉/改名后的旧待办还会一直挂在列表里跳向失效路径(2026-08-31 更名时漏带,Codex 评审揪出)。
amadeus?.onStructureChange?.(() => { void useMdMarkStore.getState().load() })
amadeus?.onPeerNoteSaved?.((note) => { void useMdMarkStore.getState().load(note) })

const MD_CAL_PATH = 'mdnote://vault-notes'
/** 行号可能被另一条日程占用。换库会丢弃所有旧日历行的关联。 */
export function currentCalendarMark(row: AggRow): MdMark | undefined {
  const source = reads.calendarRows.get(row)
  if (!source) return undefined
  const mark = findMdMark(row.rowId)
  return mark && mark.raw === source.raw && mark.occ === source.occ ? mark : undefined
}

/** 非 React:「笔记」这个日历源此刻在不在(有不带勾选框的 `@` 行才有,同 useMdCalDbs)→ 它的路径;不在 = null。 */
export const mdCalPathNow = (): string | null =>
  useMdMarkStore.getState().marks.some((m) => !m.isTask && (!m.parentId || m.due)) ? MD_CAL_PATH : null
/** ⚠️ 列名是**展示文案**,必须每次求值:写成模块级常量会把语言冻结在模块加载那一刻,切英文不更新。
 *  列 id 定死(buildEvents 用 firstDateCol 找日期列),只有 name 是本地化的。 */
const mdCalColumns = (): DbColumn[] => [
  { id: 'name', name: translate('mdmark.colName'), type: 'text' },
  { id: 'date', name: translate('mdmark.colDate'), type: 'calendarDate' },
  { id: 'note', name: translate('mdmark.colNote'), type: 'text' },
]

/** 笔记正文标记合成的日历源(与 useAgentCalDbs / useOtherVaultCalDbs / useIcsCalDbs 同族)。
 *  只收**非勾选框**的行 —— 带勾选框的归待办列表(用户口径:「只有时间 → 只添加日程;是 checkbox → 进 todo」)。
 *  一张合成表而不是每篇笔记一张:图例里一行「笔记」,不然几十篇笔记刷屏。
 *
 *  **可编辑投影**:`readonly` 仍为真(删除/复制/当默认库照旧关着),但给了 `writeCell` ——
 *  日历上拖动/改期会回写笔记里那个 `@` 串。真源始终只有 markdown 一份,不存在两边不一致。 */
export function useMdCalDbs(): AggDb[] {
  const marks = useMdMarks()
  const { locale } = useI18n() // 库名/列名都是本地化文案 → 必须进 memo 依赖,否则切语言不刷新
  return useMemo(() => {
    const events = marks.filter((m) => !m.isTask)
    if (!events.length) return []
    const byRow = new Map(events.map((m) => [markKey(m), m]))
    const rows = events.map((m) => ({
      rowId: markKey(m),
      name: m.text,
      cells: { name: m.text, date: m.due, note: m.title } as Record<string, CellValue>,
    }))
    rows.forEach((row, i) => reads.calendarRows.set(row, events[i]))
    return [{
      path: MD_CAL_PATH,
      name: translate('mdmark.calName'),
      isNoteView: false,
      readonly: true,
      columns: mdCalColumns(),
      rows,
      writeCell: amadeus?.patchMark
        ? (rowId, colId, value) => {
            const m = byRow.get(rowId)
            if (!m || colId !== 'date' || typeof value !== 'string' || !value) return
            useMdMarkStore.getState().patch(m, { due: value })
          }
        : undefined,
      openRow: (rowId) => {
        const m = byRow.get(rowId)
        if (m) void import('../../amadeusNav').then((n) => n.openNoteAtHeading(m.path, m.heading))
      },
    }]
  }, [marks, locale])
}
