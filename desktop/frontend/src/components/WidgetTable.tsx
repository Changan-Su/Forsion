/** A widget that records into one of the user's tables: which table (the chip in the head), what to do when it or a column cannot
 *  be read, the question about older records, and "add a record". WidgetHost loads this file only for a linked widget and says
 *  where each part goes; the rows it reads go back through onView. Every write goes through the engine or through dbStore bound
 *  to the table's id. Nothing here records anywhere else when the table cannot be written. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftRight, ArrowRight, ChevronDown, ExternalLink, Eye, FolderInput, Plus, Table2, Undo2, Unlink } from 'lucide-react'
import { OverlayAt } from '@lcl/engine'
import { dbId, selectorForView, viewsOf, type DbFile } from '@amadeus-shared/db/schema'
import type { LocalVaultRow } from '@amadeus-shared/ipc'
import { viewDefaults, type WidgetTableLink } from '../../../../tangu-agent/src/contracts/widgetLink'
import type { UIRecordRow } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import type { TableChange, TableRows, TableUndoResult } from '../../../../tangu-agent/src/contracts/tableChange'
import { amadeus } from '../amadeus/api'
import { DatabaseDirectory } from '../amadeus/blocks/database/DatabaseDirectory'
import { kindOfIn } from '../amadeus/blocks/database/DatabaseEmbed'
import { linkedView, useLinkedRows, useLinkedTable, type LostTable } from '../amadeus/blocks/database/linkedTable'
import { newRowCells } from '../amadeus/blocks/database/propertyTypes'
import { dbBusy, pinnedWritesSupported, useDbStore, writePinnedDb } from '../amadeus/store/dbStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { openDbAt } from '../amadeusNav'
import { registerMessages, useI18n } from '../i18n'
import { WidgetTableError, viewKey, widgetTable, type WidgetMovePlan, type WidgetOriginal } from '../services/widgetClient'
import type { CardTable } from '@tangu/ui/components/IntelligentUi'
import { readTanguIntelligentUi } from '../amadeus/plugins/tanguSeam'
import { panelToast } from './PanelNotice'
import { ContextMenu, type CtxItem, type CtxMenu } from './RightPanel'
import './WidgetTable.css'

registerMessages({
  'wtable.on': { zh: '连着「{name}」', en: 'Linked to {name}' },
  'wtable.gone': { zh: '「{name}」不在了', en: '{name} is gone' },
  'wtable.unread': { zh: '「{name}」现在读不到', en: "Can't read {name} right now" },
  'wtable.open': { zh: '打开「{name}」', en: 'Open {name}' },
  'wtable.view': { zh: '用哪个视图', en: 'View' },
  'wtable.change': { zh: '换一张表…', en: 'Use another table…' },
  'wtable.moveOld': { zh: '搬卡里的旧记录…', en: 'Move older records…' },
  'wtable.unlink': { zh: '断开，以后只存在卡里', en: 'Unlink and keep records in the card' },
  'wtable.unlinked': { zh: '已断开。「{name}」里的记录都还在', en: 'Unlinked. The records in {name} are still there' },
  'wtable.add': { zh: '记一笔', en: 'Add a record' },
  'wtable.addFailed': { zh: '没有记上：「{name}」现在写不进去', en: "Not recorded: {name} can't be written right now" },
  'wtable.addUnknown': { zh: '不确定有没有记上，打开「{name}」看一眼再记', en: "Couldn't confirm the record was saved. Check {name} before adding it again" },
  'wtable.bar.gone': { zh: '「{name}」不在了，之前的记录都在那张表里', en: '{name} was deleted, along with the records in it' },
  'wtable.bar.elsewhere': { zh: '「{name}」在智库「{place}」里，打开那个智库就能看到', en: '{name} is in the {place} vault. Open that vault to see it' },
  'wtable.bar.elsewhereAny': { zh: '「{name}」在另一个智库里，打开那个智库就能看到', en: '{name} is in another vault. Open that vault to see it' },
  'wtable.bar.unread': { zh: '「{name}」现在读不到，可能还没同步过来', en: "{name} can't be read right now. It may not have synced yet" },
  'wtable.bar.column': { zh: '「{names}」这一列不在了', en: 'The {names} column is gone' },
  'wtable.bar.columns': { zh: '{names} 这几列不在了', en: 'These columns are gone: {names}' },
  'wtable.bar.unmatched': { zh: '「{name}」里没有和{names}对应的列', en: 'No column in {name} matches {names}' },
  'wtable.bar.viewGone': { zh: '「{view}」这个视图不在了，先显示全部', en: 'The {view} view is gone. Showing all rows' },
  'wtable.bar.own': { zh: '这张卡里已有 {n} 条记录，没有放进「{name}」', en: 'This card has {n} records that are not in {name}' },
  'wtable.bar.own1': { zh: '这张卡里已有 1 条记录，没有放进「{name}」', en: 'This card has 1 record that is not in {name}' },
  'wtable.restore': { zh: '从回收站恢复', en: 'Restore from trash' },
  'wtable.restoreFailed': { zh: '没能恢复，请到回收站里看看', en: "Couldn't restore it. Look in the trash" },
  'wtable.another': { zh: '换一张表', en: 'Use another table' },
  'wtable.openVault': { zh: '打开「{place}」', en: 'Open {place}' },
  'wtable.retry': { zh: '再读一次', en: 'Try again' },
  'wtable.pickColumn': { zh: '重新选一列', en: 'Choose a column' },
  'wtable.pickView': { zh: '换个视图', en: 'Choose a view' },
  'wtable.move': { zh: '搬进去…', en: 'Move them…' },
  'wtable.ask': { zh: '这张卡里已有 {n} 条记录，也放进「{name}」？', en: 'This card already has {n} records. Move them into {name} too?' },
  'wtable.ask1': { zh: '这张卡里已有 1 条记录，也放进「{name}」？', en: 'This card already has 1 record. Move it into {name} too?' },
  'wtable.field': { zh: '卡里的字段', en: 'In the card' },
  'wtable.column': { zh: '表里的列', en: 'In the table' },
  'wtable.none': { zh: '没有对应的列', en: 'No column' },
  'wtable.quote': { zh: '「{x}」', en: '{x}' },
  'wtable.sep': { zh: '', en: ', ' },
  'wtable.empty': { zh: '「{name}」里的{cols}会空着。', en: '{cols} will stay empty in {name}. ' },
  'wtable.unfit': { zh: '有 {n} 条放不进去（{field}的内容不合「{column}」这一列），会留在卡里。', en: "{n} records don't fit ({field} doesn't suit the {column} column) and will stay in the card. " },
  'wtable.unfit1': { zh: '有 1 条放不进去（{field}的内容不合「{column}」这一列），会留在卡里。', en: "1 record doesn't fit ({field} doesn't suit the {column} column) and will stay in the card. " },
  'wtable.differ': { zh: '有 {n} 条「{name}」里已经有了，但内容不一样，会留在卡里。', en: '{n} records are already in {name} with different content and will stay in the card. ' },
  'wtable.differ1': { zh: '有 1 条「{name}」里已经有了，但内容不一样，会留在卡里。', en: '1 record is already in {name} with different content and will stay in the card. ' },
  'wtable.bare': { zh: '有 {n} 条在这些列里没有内容，会留在卡里。', en: '{n} records have nothing for these columns and will stay in the card. ' },
  'wtable.bare1': { zh: '有 1 条在这些列里没有内容，会留在卡里。', en: '1 record has nothing for these columns and will stay in the card. ' },
  'wtable.left': { zh: '{fields}没有对应的列，只留在卡里的原件上。', en: 'No column for {fields}: left only on the originals in the card. ' },
  'wtable.kept': { zh: '搬过去的，原件也留着，只是卡上不再显示；删掉这张卡时一起删。', en: 'The originals of what is moved are kept but no longer shown. They go when you delete this card.' },
  'wtable.lastMove': { zh: '上次搬的记录…', en: 'Last move…' },
  'wtable.stay': { zh: '留着不动', en: 'Leave them' },
  'wtable.go': { zh: '搬进去', en: 'Move them' },
  'wtable.going': { zh: '正在搬…', en: 'Moving…' },
  'wtable.moveFailed': { zh: '没有搬完。已经搬过去的不会重复，再搬一次就会接着来', en: "The move didn't finish. Try again to continue; nothing is added twice" },
  'wtable.moved': { zh: '从小组件「{title}」搬来，条数对上了', en: 'Moved from the {title} widget. The counts match' },
  'wtable.movedLeft': { zh: '从小组件「{title}」搬来，还有 {n} 条留在卡里', en: 'Moved from the {title} widget. {n} stayed in the card' },
  'wtable.pickTitle': { zh: '这些字段用「{name}」里的哪一列？', en: 'Which columns of {name} go with these fields?' },
  'wtable.choose': { zh: '选一列', en: 'Choose' },
  'wtable.cancel': { zh: '取消', en: 'Cancel' },
  'wtable.use': { zh: '就用这些', en: 'Use these' },
  'wtable.linkFailed': { zh: '没有连上，还是原来那张。这张表或这个视图不能用', en: "Not linked. That table or view can't be used, so nothing changed" },
  'wtable.linkNotes': { zh: '这张表的行是笔记，小组件不能往里记', en: 'The rows of this table are notes, so a widget cannot record into it' },
  'wtable.failed': { zh: '没有改成，稍后再试', en: 'Nothing changed. Try again later' },
})

type T = (key: string, vars?: Record<string, string | number>) => string
const quoted = (t: T, names: readonly string[]): string => names.map((x) => t('wtable.quote', { x })).join(t('wtable.sep'))
const expectVault = (): { root?: string; vault?: string } => {
  const s = usePageStore.getState()
  return s.onlineVault ? { vault: s.onlineVault.vaultId } : { ...(s.vaultRoot ? { root: s.vaultRoot } : {}) }
}

export interface WidgetTableView { /** viewKey */ of: string; records: readonly UIRecordRow[]; table: CardTable }
export interface WidgetTableProps {
  id: string
  title: string
  link: WidgetTableLink
  /** The original from the engine that holds the widget. Absent on web and phone: the card shows the table and changes nothing. */
  widget?: WidgetOriginal
  /** Fields the card's document reads. */
  used: readonly string[]
  slots: { chip: HTMLElement | null; bars: HTMLElement | null; foot: HTMLElement | null }
  /** In the conversation the question about older records is asked in full; elsewhere one line with a button. */
  inChat: boolean
  onView: (v: WidgetTableView) => void
}

const NONE: readonly UIRecordRow[] = []
export function WidgetTable({ id, title, link, widget, used, slots, inChat, onView }: WidgetTableProps): React.JSX.Element {
  const { t } = useI18n()
  const can = !!widget
  const ask = useCallback(async (): Promise<LostTable> => {
    try { await widgetTable(id, { op: 'plan', t: link.t, expect: expectVault() }); return { status: 'unread' } } catch (e) {
      const code = e instanceof WidgetTableError ? e.code : ''
      return code === 'TABLE_GONE' ? { status: 'gone', trash: (e as WidgetTableError).trash } : { status: code === 'TABLE_ELSEWHERE' ? 'elsewhere' : 'unread' }
    }
  }, [id, link.t])
  const src = useLinkedTable(link, can ? ask : undefined)
  const db = src.status === 'ok' ? src.db : null
  const rows = useLinkedRows(link, db, used)
  const state: CardTable['state'] = src.status === 'loading' || (src.status === 'ok' && !rows) ? 'wait' : rows ? 'ok' : 'hide'
  const view = useMemo<WidgetTableView>(() => ({ of: viewKey(id, link), records: rows?.rows ?? NONE, table: { state, sorted: rows?.sorted, dates: rows?.dates } }), [rows, state, id, link])
  useLayoutEffect(() => { onView(view) }, [view, onView]) // before anything is painted: no frame with the rows of another table

  const name = db?.name?.trim() || link.name
  const viewNow = db ? linkedView(db, link) : undefined
  const [menu, setMenu] = useState<CtxMenu>(null)
  const [directory, setDirectory] = useState(false)
  const [pop, setPop] = useState<{ kind: 'fields' | 'move' | 'moved'; x: number; y: number; top: number } | null>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const under = (el: HTMLElement | null | undefined): { x: number; y: number; top: number } => {
    const r = (el ?? chip.current)?.getBoundingClientRect()
    return { x: r?.left ?? 0, y: (r?.bottom ?? 0) + 4, top: (r?.top ?? 0) - 4 }
  }
  const failed = (e: unknown, key = 'wtable.failed'): void => { console.error('[widget-table]', e); panelToast(t(key), true) }

  const linkTo = async (table: string, viewId: string | undefined, fields?: Record<string, string>): Promise<void> => {
    try {
      const r = await widgetTable<{ unmatched: string[] }>(id, { op: 'link', table, view: viewId, fields, expect: expectVault() })
      if (r.unmatched.length) setPop({ kind: 'fields', ...under(null) })
    } catch (e) { failed(e, e instanceof WidgetTableError && e.code === 'TABLE_REFUSED' ? 'wtable.linkFailed' : 'wtable.failed') }
  }
  const viewItems = (): CtxItem[] => (db?.views ?? []).filter((v) => v.type !== 'combined').map((v) => ({
    id: v.id, label: v.name, checked: v.id === viewNow?.id, run: () => { if (src.status === 'ok' && v.id !== viewNow?.id) void linkTo(src.path, v.id) },
  }))
  const openTable = (row?: string): void => {
    if (src.status === 'ok') openDbAt(src.path, { ...(viewNow ? { view: selectorForView(viewsOf(src.db), viewNow) } : {}), row, table: link.t })
  }
  const unlink = (): void => void widgetTable(id, { op: 'unlink' }).then(() => panelToast(t('wtable.unlinked', { name })), failed)
  const openMenu = (el: HTMLElement): void => {
    const at = under(el), views = viewItems()
    setMenu({ x: at.x, y: at.y, anchorTop: at.top, items: [
      ...(src.status === 'ok' ? [{ id: 'wtable.open', label: t('wtable.open', { name }), icon: <ExternalLink size={14} />, run: () => openTable() }] : []),
      ...(can && views.length ? [{ id: 'wtable.view', label: t('wtable.view'), icon: <Eye size={14} />, children: views, run: () => {} }] : []),
      ...(can ? [{ id: 'wtable.change', label: t('wtable.change'), icon: <ArrowLeftRight size={14} />, run: () => setDirectory(true) }] : []),
      ...(can && widget.own && src.status === 'ok' ? [{ id: 'wtable.moveOld', label: t('wtable.moveOld'), icon: <FolderInput size={14} />, run: () => setPop({ kind: 'move', ...under(null) }) }] : []),
      ...(can && widget.move && !widget.move.undone ? [{ id: 'wtable.lastMove', label: t('wtable.lastMove'), icon: <Undo2 size={14} />, run: () => setPop({ kind: 'moved', ...under(null) }) }] : []),
      ...(can ? [{ id: 'wtable.unlink', label: t('wtable.unlink'), icon: <Unlink size={14} />, run: unlink }] : []),
    ] })
  }

  const chipText = src.status === 'gone' ? t('wtable.gone', { name }) : src.status === 'ok' || src.status === 'loading' ? t('wtable.on', { name }) : t('wtable.unread', { name })
  const chipNode = <button ref={chip} type="button" className="wgt-btn wtable-chip" data-widget-table={src.status} aria-haspopup="menu" disabled={!can && src.status !== 'ok'} onClick={(e) => openMenu(e.currentTarget)}>
    <Table2 size={13} aria-hidden /><span className="wtable-name">{chipText}{viewNow ? ` · ${viewNow.name}` : ''}</span>{(can || src.status === 'ok') && <ChevronDown size={12} aria-hidden />}
  </button>

  // ── what is wrong, one line each, with the way out ──
  const bar = (key: string, text: string, acts?: ReactNode): ReactNode => <div key={key} className="wtable-bar" role="status" data-widget-table-bar={key}><span>{text}</span>{can && acts && <span className="wtable-acts">{acts}</span>}</div>
  const act = (key: string, label: string, run: (el: HTMLElement) => void): ReactNode => <button key={key} type="button" className="wtable-act" data-act={key} onClick={(e) => run(e.currentTarget)}>{label}</button>
  const other = act('wtable.another', t('wtable.another'), () => setDirectory(true))
  const vault = useVaultNamed(src.status === 'elsewhere' && !link.vault ? link.vaultName : undefined)
  const bars: ReactNode[] = []
  if (src.status === 'gone') {
    const trash = src.trash
    bars.push(bar('gone', t('wtable.bar.gone', { name }), <>
      {trash && amadeus.restoreTrash && act('wtable.restore', t('wtable.restore'), () => void amadeus.restoreTrash!(trash).then(() => usePageStore.getState().refreshStructure()).then(src.retry, (e) => failed(e, 'wtable.restoreFailed')))}{other}</>))
  } else if (src.status === 'elsewhere') {
    bars.push(bar('elsewhere', link.vaultName ? t('wtable.bar.elsewhere', { name, place: link.vaultName }) : t('wtable.bar.elsewhereAny', { name }),
      vault ? act('wtable.openVault', t('wtable.openVault', { place: vault.name }), () => void usePageStore.getState().switchLocalVault(vault.root).catch(failed)) : other))
  } else if (src.status === 'unread') bars.push(bar('unread', t('wtable.bar.unread', { name }), act('wtable.retry', t('wtable.retry'), src.retry)))
  else if (db && rows) {
    const pick = act('wtable.pickColumn', t('wtable.pickColumn'), (el) => setPop({ kind: 'fields', ...under(el) }))
    if (rows.gone.length) bars.push(bar('column', rows.gone.length === 1 ? t('wtable.bar.column', { names: rows.gone[0].n }) : t('wtable.bar.columns', { names: quoted(t, rows.gone.map((x) => x.n)) }), pick))
    if (rows.unmatched.length) bars.push(bar('unmatched', t('wtable.bar.unmatched', { name, names: quoted(t, rows.unmatched) }), pick))
    if (link.view && !viewNow) bars.push(bar('view', t('wtable.bar.viewGone', { view: link.viewName || link.view }), viewItems().length ? act('wtable.pickView', t('wtable.pickView'), (el) => { const at = under(el); setMenu({ x: at.x, y: at.y, anchorTop: at.top, items: viewItems() }) }) : undefined))
  }
  const own = widget?.own ?? 0
  const asking = own > 0 && src.status === 'ok' && !link.keep
  const keep = (): void => { setPop(null); void widgetTable(id, { op: 'keep', t: link.t }).catch(failed) }
  if (asking && !inChat) bars.push(bar('own', t(own === 1 ? 'wtable.bar.own1' : 'wtable.bar.own', { n: own, name }), <>{act('wtable.stay', t('wtable.stay'), keep)}{act('wtable.move', t('wtable.move'), (el) => setPop({ kind: 'move', ...under(el) }))}</>))

  // A new row of the table, with what the view asks for filled in, opened as the table opens a new row.
  const [adding, setAdding] = useState(false)
  const add = async (): Promise<void> => {
    if (src.status !== 'ok' || adding) return
    setAdding(true)
    const row = dbId()
    try {
      const done = await addRow(src.path, src.ref, link, row)
      if (done === 'ok') openTable(row); else panelToast(t(done === 'unknown' ? 'wtable.addUnknown' : 'wtable.addFailed', { name }), true)
    } finally { setAdding(false) }
  }
  const footNode = src.status === 'ok' && rows && <button type="button" className="wtable-add" data-act="wtable.add" disabled={adding} onClick={() => void add()}><Plus size={14} aria-hidden />{t('wtable.add')}</button>

  const moved = widget?.move
  return <>
    {slots.chip && createPortal(chipNode, slots.chip)}
    {slots.bars && createPortal(<>
      {bars}
      {asking && inChat && <div className="wtable-ask"><MovePanel id={id} table={link.t} name={name} onKeep={keep} /></div>}
      {moved && inChat && !asking && <MovedCard id={id} link={link} title={title} move={moved} left={own} open={src.status === 'ok' ? () => openTable() : undefined} />}
    </>, slots.bars)}
    {slots.foot && createPortal(footNode, slots.foot)}
    {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    {directory && <DatabaseDirectory current={src.status === 'ok' ? src.path : undefined} close={() => setDirectory(false)} choose={(path, v) => {
      const file = useDbStore.getState().entries[path]?.data
      if (file?.source) { panelToast(t('wtable.linkNotes'), true); return }
      void linkTo(path, file?.views?.some((x) => x.id === v.id) ? v.id : undefined)
    }} />}
    {pop && db && <Pop at={pop} label={t(pop.kind === 'fields' ? 'wtable.pickTitle' : pop.kind === 'moved' ? 'wtable.lastMove' : own === 1 ? 'wtable.ask1' : 'wtable.ask', { name, n: own })} close={() => setPop(null)}>
      {pop.kind === 'fields' && rows ? <FieldsPanel name={name} db={db} link={link} fields={[...rows.gone.map((x) => x.f), ...rows.unmatched]} cancel={() => setPop(null)}
        use={(fields) => { setPop(null); if (src.status === 'ok') void linkTo(src.path, viewNow?.id, fields) }} />
        : own > 0 && pop.kind === 'move' ? <MovePanel id={id} table={link.t} name={name} onKeep={keep} /> : moved ? <MovedCard id={id} link={link} title={title} move={moved} left={own} /> : null}
    </Pop>}
  </>
}

/** The local vault with this name, when exactly one other vault on this computer has it. */
function useVaultNamed(name: string | undefined): LocalVaultRow | null {
  const [hit, setHit] = useState<LocalVaultRow | null>(null)
  useEffect(() => {
    setHit(null)
    if (!name || !amadeus.listVaults) return
    let live = true
    void amadeus.listVaults().then((rows) => {
      const root = usePageStore.getState().vaultRoot
      const same = rows.filter((v) => v.exists && v.root !== root && (v.name === name || v.root.split(/[\\/]/).filter(Boolean).pop() === name))
      if (live && same.length === 1) setHit(same[0])
    }, () => {})
    return () => { live = false }
  }, [name])
  return hit
}

/** Only into the table with this id, at this place. `unknown`: the write went out and no answer came. */
async function addRow(path: string, ref: string, link: WidgetTableLink, id: string): Promise<'ok' | 'failed' | 'unknown'> {
  const add = (d: DbFile): DbFile => {
    if (d.rows.some((r) => r.id === id)) return d
    const kindOf = kindOfIn(d.columns)
    return { ...d, rows: [...d.rows, { id, cells: { ...newRowCells(d), ...viewDefaults(d, linkedView(d, link), {}, (c) => kindOf(c.id) ?? 'text') } }] }
  }
  const has = (): boolean => !!useDbStore.getState().entries[ref]?.data?.rows.some((r) => r.id === id)
  if (pinnedWritesSupported()) {
    const r = await writePinnedDb(path, (d) => (d.tableId === link.t ? { table: link.t, next: add(d) } : null), Date.now() + 8000)
    if (r.status === 'ok') return 'ok'
    if (r.status !== 'unknown') return 'failed'
    await useDbStore.getState().reloadByPath(path)
    return has() ? 'ok' : 'unknown'
  }
  const store = useDbStore.getState(), gen = store.gen
  // Nothing here can compare before writing (phone, online): what is saved has to start from the file as it is now, and only when it
  // is still this table. Edits made meanwhile elsewhere would otherwise be written over by the copy this card was showing.
  const now = await amadeus.readDatabase(path, path).catch(() => null)
  if (now?.status !== 'ok' || now.path !== path || now.data.tableId !== link.t) return 'failed'
  if (useDbStore.getState().gen !== gen || !await store.reload(path, path)) return 'failed'
  const current = useDbStore.getState()
  const refreshed = current.entries[path]
  if (current.gen !== gen || refreshed?.path !== path || refreshed !== current.entries[ref] || refreshed.data?.tableId !== link.t) return 'failed'
  store.mutate(ref, (d) => (d.tableId === link.t ? add(d) : d))
  await store.flushAll()
  if (useDbStore.getState().gen !== gen) return 'unknown'
  return !dbBusy(ref) && has() ? 'ok' : 'unknown'
}

// ── floating panel ──
function Pop({ at, label, close, children }: { at: { x: number; y: number; top: number }; label: string; close: () => void; children: ReactNode }): React.JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const setBox = useCallback((el: HTMLDivElement | null) => { box.current = el }, [])
  const back = useRef(document.activeElement)
  const done = useRef(close)
  done.current = close
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true })
    const armed = performance.now()
    const out = (e: PointerEvent): void => { if (e.timeStamp >= armed && !box.current?.contains(e.target as Node)) done.current() }
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); done.current() } }
    window.addEventListener('pointerdown', out, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', out, true); window.removeEventListener('keydown', esc, true)
      if (back.current instanceof HTMLElement && back.current.isConnected) back.current.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(<OverlayAt x={at.x} y={at.y} anchorTop={at.top} innerRef={setBox} className="ui-popover wtable-pop" role="dialog" aria-label={label}>{children}</OverlayAt>, document.body)
}

type Column = { id: string; name: string }
function Fields({ fields, columns, value, set, none, disabled }: { fields: readonly string[]; columns: readonly Column[]; value: Record<string, string | null>; set: (f: string, c: string | null) => void; none: string; disabled?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const taken = new Set(Object.values(value).filter(Boolean))
  return <div className="wtable-map">
    <span className="wtable-dim">{t('wtable.field')}</span><span /><span className="wtable-dim">{t('wtable.column')}</span>
    {fields.map((f) => <div key={f} className="wtable-pair">
      <span className="wtable-f">{f}</span><ArrowRight size={14} aria-hidden />
      <select value={value[f] ?? ''} disabled={disabled} aria-label={f} onChange={(e) => set(f, e.target.value || null)}>
        <option value="">{none}</option>
        {columns.map((c) => <option key={c.id} value={c.id} disabled={taken.has(c.id) && value[f] !== c.id}>{c.name}</option>)}
      </select>
    </div>)}
  </div>
}

const FIXED = new Set(['formula', 'lookup', 'autonumber', 'created', 'updated', 'page'])
/** Fields without a column: the user says which one, once. */
function FieldsPanel({ name, db, link, fields, cancel, use }: { name: string; db: DbFile; link: WidgetTableLink; fields: readonly string[]; cancel: () => void; use: (fields: Record<string, string>) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [value, setValue] = useState<Record<string, string | null>>({})
  const used = new Set(link.fields.filter((x) => !fields.includes(x.f)).map((x) => x.c))
  const picked = Object.fromEntries(Object.entries(value).filter((x): x is [string, string] => !!x[1]))
  return <>
    <b>{t('wtable.pickTitle', { name })}</b>
    <Fields fields={fields} columns={db.columns.filter((c) => !used.has(c.id) && !FIXED.has(c.type))} value={value} set={(f, c) => setValue((v) => ({ ...v, [f]: c }))} none={t('wtable.choose')} />
    <div className="wtable-btns">
      <button type="button" className="btn ghost sm" onClick={cancel}>{t('wtable.cancel')}</button>
      <button type="button" className="btn primary sm" disabled={!Object.keys(picked).length} onClick={() => use(picked)}>{t('wtable.use')}</button>
    </div>
  </>
}

/** "This card already has 4 records, move them too?" The engine works out what goes where; nothing is written before the click. */
function MovePanel({ id, table, name, onKeep }: { id: string; table: string; name: string; onKeep: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const [got, setGot] = useState<{ plan: WidgetMovePlan; of: object } | null>(null)
  const plan = got?.plan
  const [choice, setChoice] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let live = true
    widgetTable<{ plan: WidgetMovePlan }>(id, { op: 'plan', t: table, fields: choice, expect: expectVault() })
      .then((r) => { if (live) { setGot({ plan: r.plan, of: choice }); setError('') } }, () => { if (live) setError(t('wtable.failed')) })
    return () => { live = false }
  }, [id, table, choice]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!plan) return error ? <span className="wtable-dim" role="status">{error}</span> : <div className="wtable-wait" aria-busy="true" />
  const value = Object.fromEntries(plan.fields.map((x) => [x.f, Object.hasOwn(choice, x.f) ? choice[x.f] : x.c]))
  const stays = Object.entries(value).filter(([, c]) => !c).map(([f]) => f)
  const n = plan.records, goes = n - (plan.unfit?.n ?? 0) - plan.differ - plan.bare
  const ready = got?.of === choice && goes > 0 // what is written below belongs to what is chosen above
  const go = (): void => {
    if (busy || !ready) return
    setBusy(true); setError('')
    widgetTable(id, { op: 'move', t: table, fields: value, expect: expectVault() })
      .catch((e) => { console.error('[widget-table] move', e); if (alive.current) setError(t('wtable.moveFailed')) })
      .finally(() => { if (alive.current) setBusy(false) })
  }
  return <>
    <b>{t(n === 1 ? 'wtable.ask1' : 'wtable.ask', { n, name })}</b>
    <Fields fields={plan.fields.map((x) => x.f)} columns={plan.columns} value={value} set={(f, c) => setChoice({ ...value, [f]: c })} none={t('wtable.none')} disabled={busy} />
    <p className="wtable-dim">
      {plan.unfit && t(plan.unfit.n === 1 ? 'wtable.unfit1' : 'wtable.unfit', { n: plan.unfit.n, field: quoted(t, [plan.unfit.field]), column: plan.unfit.column })}
      {plan.differ > 0 && t(plan.differ === 1 ? 'wtable.differ1' : 'wtable.differ', { n: plan.differ, name })}
      {plan.bare > 0 && t(plan.bare === 1 ? 'wtable.bare1' : 'wtable.bare', { n: plan.bare })}
      {stays.length > 0 && t('wtable.left', { fields: quoted(t, stays) })}
      {plan.empty.length > 0 && t('wtable.empty', { name, cols: quoted(t, plan.empty) })}
      {t('wtable.kept')}
    </p>
    {error && <p className="wtable-dim" role="status">{error}</p>}
    <div className="wtable-btns">
      <button type="button" className="btn ghost sm" data-act="wtable.stay" disabled={busy} onClick={onKeep}>{t('wtable.stay')}</button>
      <button type="button" className="btn primary sm" data-act="wtable.go" disabled={busy || !ready} onClick={go}>{t(busy ? 'wtable.going' : 'wtable.go')}</button>
    </div>
  </>
}

/** A move that was cut off and taken up again has a change for each try; the card shows them as one. */
export function joinChanges(changes: readonly TableChange[]): TableRows & Pick<TableChange, 'name'> {
  const columns = new Map(changes.flatMap((c) => c.columns).map((c) => [c.id, c]))
  const options = new Map<string, { col: string; name: string; values: string[] }>()
  for (const o of changes.flatMap((c) => c.newOptions ?? [])) options.set(o.col, { ...o, values: [...new Set([...(options.get(o.col)?.values ?? []), ...o.values])] })
  return {
    name: changes.at(-1)?.name ?? '', columns: [...columns.values()], added: changes.flatMap((c) => c.added), edited: [], deleted: [],
    counts: { added: changes.reduce((n, c) => n + c.counts.added, 0), edited: 0, deleted: 0 }, ...(options.size ? { newOptions: [...options.values()] } : {}),
  }
}

/** The same card as a change the agent made (views/chat2/TableChangeCards), with where the rows came from. */
function MovedCard({ id, link, title, move, left, open }: { id: string; link: WidgetTableLink; title: string; move: NonNullable<WidgetOriginal['move']>; left: number; open?: () => void }): React.JSX.Element | null {
  const { t } = useI18n()
  const spec = useMemo(() => joinChanges(move.changes), [move.changes])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const undo = (): void => {
    setBusy(true); setError('')
    widgetTable<{ ok: true; result: TableUndoResult } | { ok: false; reason: string }>(id, { op: 'undo', t: link.t, at: link.move?.at })
      .then((r) => { if (!r.ok) setError(t(`tablecard.failed.${r.reason}`)) }, () => setError(t('tablecard.failed')))
      .finally(() => setBusy(false))
  }
  const parts = readTanguIntelligentUi()?.tableChange
  if (!parts) return null
  const from = left ? t('wtable.movedLeft', { title, n: left }) : t('wtable.moved', { title })
  const openButton = open && <button type="button" className="tcc-btn" data-table-open="" onClick={open}>{t('tablecard.open')}</button>
  return <div className="sketch-card plugin-tool-card tcc wtable-moved" data-widget-moved="" data-undone={move.undone ? '' : undefined}>
    <div className="tcc-head">
      <Table2 size={14} className="tcc-ic" aria-hidden="true" /><span className="tcc-title">{parts.title(spec, t)}</span>
      {move.undone ? <span className="tcc-state">{t('tablecard.undone')}</span>
        : <button type="button" className="tcc-btn" data-table-undo="" disabled={busy} onClick={undo}><Undo2 size={13} aria-hidden="true" />{t(busy ? 'tablecard.undoing' : 'tablecard.undo')}</button>}
    </div>
    {move.undone ? <div className="tcc-note tcc-line"><span>{parts.undoNote(move.undone, t)}</span>{openButton}</div>
      : <parts.Rows rows={spec} first={5} mode="record" foot={<>{from}{openButton}</>} />}
    {error && <div className="tcc-note" role="status">{error}</div>}
  </div>
}
