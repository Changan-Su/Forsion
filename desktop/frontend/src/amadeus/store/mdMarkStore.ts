/** 全库正文 `@` 时间标记的只读投影,供待办视图 / 日历 / 提醒消费。
 *
 *  数据来自主进程 VaultIndex(它本来就持有每篇笔记的清洗全文,且随 watcher 逐文件增量更新)——
 *  所以这里既不读盘也不建第二份索引,一次 IPC 把结果拿回来即可。解析口径单源 @amadeus-shared/mdMarks。
 *
 *  视图挂载、换库、结构变化、v3 换页和提醒轮询时读全库。v4 保存成功后按路径更新。
 */
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { resolveMark, withChecked, withDue, type MdMark } from '@amadeus-shared/mdMarks'
import type { NoteMarkQuery } from '@amadeus-shared/ipc'
import type { CellValue, DbColumn } from '@amadeus-shared/db/schema'
import { amadeus } from '../api'
import { usePageStore } from './pageStore'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate, useI18n } from '../../i18n'
import type { AggDb } from './dbAggregateStore'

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
  marks: MdMark[]
  ready: boolean
  /** 乐观覆盖,key = `路径:行号`。拖动与勾选立刻上屏,不等磁盘往返(拖动是每帧调用的)。 */
  overlay: Record<string, MarkPatch>
  load(saved?: NoteMarkQuery): Promise<void>
  /** 改一条标记行:先覆盖上屏,防抖 400ms 后按内容回写那一行 markdown。 */
  patch(m: MdMark, p: MarkPatch): void
}

/** 覆盖表的键。行号在两次 load 之间稳定,而 `raw` 会随回写变(`- [ ]`→`- [x]`),所以不能用 raw。 */
const markKey = (m: Pick<MdMark, 'path' | 'line'>): string => `${m.path}:${m.line}`

const timers = new Map<string, number>()
let inflight = 0
let loadedVault: string | null = null
/** 最近一次落定(成功或失败)的 load 拉的是哪个库 —— 插件订阅的 ready 看它(watchMdMarks)。
 *  不复用 loadedVault:那个还管着换库时清乐观覆盖,失败分支里动它会把上一个库的覆盖套到新库上。 */
let settledVault: string | null | undefined

// 等 v3 落盘时尚未读索引，接下来的查询会包含刚保存的 v4 笔记。
// 已发出的整库查询可能返回旧快照，须重新读取。只有完整快照能合入单篇结果。
interface FullRead { vault: string | null; phase: 'flushing' | 'reading' | 'ready' }
let fullRead: FullRead | null = null
const noteReads = new Map<string, symbol>()
export const useMdMarkStore = create<State>((set, get) => ({
  marks: [],
  ready: false,
  overlay: {},
  async load(saved) {
    const vault = usePageStore.getState().vaultRoot
    if (saved && saved.vaultRoot !== vault) return
    if (!amadeus?.listMarks) {
      if (saved) return
      fullRead = null
      noteReads.clear()
      set({ marks: [], ready: true }) // 宿主没有这条接缝(web/mobile 壳)→ 静默降级成「只有多维表待办」
      return
    }
    if (saved && fullRead?.vault === vault && fullRead.phase === 'flushing') return
    if (saved && fullRead?.vault === vault && fullRead.phase === 'ready') {
      const { path } = saved
      const token = Symbol()
      noteReads.set(path, token)
      try {
        const result = await amadeus.listMarks(saved)
        if (noteReads.get(path) !== token || usePageStore.getState().vaultRoot !== vault) return
        // 旧宿主会忽略参数，返回全库标记。
        const next = result.filter(m => m.path === path)
        const current = get().marks
        if (!next.length && !current.some(m => m.path === path)) return
        const marks = current.filter(m => m.path !== path).concat(next)
        set({ marks: marks.sort((a, b) => a.path.localeCompare(b.path)) })
      } catch {
        // 未读到该篇的索引时保留已知标记，等下一次刷新。
      } finally {
        if (noteReads.get(path) === token) noteReads.delete(path)
      }
      return
    }
    const request: FullRead = { vault, phase: 'flushing' }
    fullRead = request
    try {
      // v4 写入回执已等过索引更新，当前面板此时可能在编辑另一篇。
      if (!saved) await usePageStore.getState().flushSave().catch(() => {})
      if (fullRead !== request) return
      request.phase = 'reading'
      noteReads.clear()
      const marks = await amadeus.listMarks()
      // 迟到的结果不许污染新库(换 vault 后旧请求可能才回来)。
      if (fullRead === request && usePageStore.getState().vaultRoot === vault) {
        // 换了库:上一个库排着的乐观覆盖与回写一并作废(key 是「路径:行号」,会套到新库同位置的另一条上)
        if (vault !== loadedVault) { for (const t of timers.values()) clearTimeout(t); timers.clear(); set({ overlay: {} }) }
        loadedVault = vault
        settledVault = vault
        request.phase = 'ready'
        set({ marks, ready: true })
      }
    } catch {
      if (fullRead !== request) return
      fullRead = null
      if (!saved) { settledVault = vault; set({ marks: [], ready: true }) }
    }
  },

  patch(m, p) {
    const key = markKey(m)
    set((s) => ({ overlay: { ...s.overlay, [key]: { ...s.overlay[key], ...p } } }))
    const prev = timers.get(key)
    if (prev) clearTimeout(prev)
    const vault = usePageStore.getState().vaultRoot
    // 防抖:日历拖动每帧都会调进来,不能每帧写一次盘。
    timers.set(key, window.setTimeout(() => { timers.delete(key); void flush(key, m, vault) }, 400))
  },
}))

/** 把覆盖表里那条改动真正写回 markdown。失败**只报不猜** —— 退回「去笔记里改」。 */
async function flush(key: string, fallback: MdMark, vault: string | null): Promise<void> {
  const st = useMdMarkStore.getState()
  const o = st.overlay[key]
  if (!o || !amadeus?.patchMark) return
  // 改动是在别的库里排的队:key 只是「路径:行号」,换库后同一个 key 指向另一条任务 —— 丢掉,别写过去。
  if (usePageStore.getState().vaultRoot !== vault) {
    useMdMarkStore.setState((s) => { const rest = { ...s.overlay }; delete rest[key]; return { overlay: rest } })
    return
  }
  // 用**最近一次 load 的**那一行原文当基准:它才是磁盘上此刻的样子。
  const cur = st.marks.find((x) => markKey(x) === key) ?? fallback
  // 排队期间笔记重排过(插 / 删 / 换了行):这个「路径:行号」上已经是别的任务了 → 丢掉这笔,别写到别人头上。
  if (resolveMark([cur], fallback) !== cur) {
    useMdMarkStore.setState((s) => { const rest = { ...s.overlay }; delete rest[key]; return { overlay: rest } })
    notifyApp({ event: 'system.generic', level: 'warning', text: translate('mdmark.patchFailed', { name: fallback.text }) })
    return
  }
  let next = cur.raw
  if (o.checked !== undefined) next = withChecked(next, o.checked) ?? next
  if (o.due !== undefined) next = withDue(next, o.due) ?? next
  if (next !== cur.raw) {
    inflight++
    try {
      // 先把编辑中的内容落盘:不然我们读到的是旧文本,回写完还会被那发防抖保存整份盖掉。
      await usePageStore.getState().flushSave().catch(() => {})
      const ok = await amadeus.patchMark(cur.path, cur.raw, cur.occ, next).catch(() => false)
      if (!ok) {
        notifyApp({
          event: 'system.generic', level: 'warning',
          text: translate('mdmark.patchFailed', { name: cur.text }),
          action: {
            label: translate('mdmark.openNote'),
            // 动态 import:store 层不静态依赖导航层,免得绕出模块环。
            run: () => { void import('../../amadeusNav').then((n) => n.openNoteAtHeading(cur.path, cur.heading)) },
          },
        })
      }
    } finally {
      inflight--
    }
  }
  await useMdMarkStore.getState().load()
  // ⚠️ 只有「这条没有待发防抖、且没有别的回写在飞」才收覆盖:否则第二笔拖动会被第一笔的
  // load 清掉覆盖 → 事件闪回原位一帧。
  if (!timers.has(key) && inflight === 0) {
    useMdMarkStore.setState((s) => {
      const rest = { ...s.overlay }
      delete rest[key]
      return { overlay: rest }
    })
  }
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
    return o ? { ...m, due: o.due ?? m.due, checked: o.checked ?? m.checked } : m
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
    const ready = amadeus?.listMarks ? !!root && settledVault === root : st.ready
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
  useMdMarkStore.getState().patch(m, p)
  return true
}

export const useMdMarksReady = (): boolean => useMdMarkStore((s) => s.ready)
/** 这一条此刻在界面上的日期(乐观覆盖优先,还没落盘的改动也算)。 */
export const effectiveDue = (m: MdMark): string => useMdMarkStore.getState().overlay[markKey(m)]?.due ?? m.due

// 结构变更(新建/删除/改名笔记)→ 重拉。模块级订阅一次,与 dbAggregateStore 同款。
// ⚠️ 别再弄丢这一行:只靠 hook 的 vaultRoot/activePage 依赖,改的是**别的**笔记时投影不会更新,
// 删掉/改名后的旧待办还会一直挂在列表里跳向失效路径(2026-08-31 更名时漏带,Codex 评审揪出)。
amadeus?.onStructureChange?.(() => { void useMdMarkStore.getState().load() })

const MD_CAL_PATH = 'mdnote://vault-notes'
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
