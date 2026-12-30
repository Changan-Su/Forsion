/**
 * The change card under a reply that wrote to a table: what changed in its setup, which rows were added, edited or deleted, one card per table per message
 * (tableCardPlan). It is a record of that moment and does not follow the table. "Undo" shows only when the engine this
 * session runs on still has the undo record; it puts back cell by cell and leaves alone what was changed since.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Table2, Undo2 } from 'lucide-react'
import type { TableDesign, TableExposure, TableUndoResult } from '../../../../../tangu-agent/src/contracts/tableChange'
import { TableRowsView } from './TableRowsView'
import { DesignLines } from './TableDesignView'
import { cleanTableText } from '../../approvalReason'
import { ConfirmDialog } from '../../amadeus/components/Dialogs'
import { registerMessages, useI18n } from '../../i18n'
import * as api from '../../services/backendService'
import { refForSession, targetForSession } from '../../services/engine/targets'
import { capsForRef } from '../../services/engine/targetCaps'
import type { TableCardSpec, TableQuerySpec } from './tableCardPlan'
import { TableQueryToolCard } from '../../components/PluginToolCard'
import '../../components/PluginToolCard.css'
import './TableChangeCards.css'

registerMessages({
  'tablecard.added': { zh: '加了 {n} 行', en: 'added {n} rows' },
  'tablecard.addedOne': { zh: '加了 1 行', en: 'added 1 row' },
  'tablecard.edited': { zh: '改了 {n} 行', en: 'changed {n} rows' },
  'tablecard.editedOne': { zh: '改了 1 行', en: 'changed 1 row' },
  'tablecard.deleted': { zh: '删了 {n} 行', en: 'deleted {n} rows' },
  'tablecard.deletedOne': { zh: '删了 1 行', en: 'deleted 1 row' },
  'tablecard.design': { zh: '改了 {n} 处', en: 'made {n} changes' },
  'tablecard.designOne': { zh: '改了 1 处', en: 'made 1 change' },
  'tablecard.same': { zh: '没有留下改动', en: 'nothing left changed' },
  'tablecard.sep': { zh: '，', en: ', ' },
  'tablecard.open': { zh: '打开原表', en: 'Open table' },
  'tablecard.openForm': { zh: '打开问卷', en: 'Open form' },
  'tablecard.made': { zh: '新建了「{name}」：{what}', en: 'Created “{name}”: {what}' },
  'tablecard.made.sep': { zh: '、', en: ', ' },
  'tablecard.made.columns': { zh: '{n} 列', en: '{n} columns' },
  'tablecard.made.columnsOne': { zh: '1 列', en: '1 column' },
  'tablecard.made.views': { zh: '{n} 个视图', en: '{n} views' },
  'tablecard.made.viewsOne': { zh: '1 个视图', en: '1 view' },
  'tablecard.made.byHand': { zh: '不要的话，去文件列表里删', en: 'To remove it, delete it in the file list' },
  'tablecard.undone.tableRemoved': { zh: '这张表已移到回收站', en: 'The table is in the trash' },
  'tablecard.undone.tableRemovedOnline': { zh: '这张表已从在线智库里移除', en: 'The table was removed from the online library' },
  'tablecard.undone.tableKept': { zh: '表后来有改动，已保留整张表', en: 'The table changed since, so it stays' },
  'tablecard.undone.tableFailed': { zh: '表还在，这次没能移除，可以再撤销一次', en: 'The table could not be removed this time; undo can be tried again' },
  'tablecard.undone.then': { zh: '{a}。{b}', en: '{a}. {b}' },
  'tablecard.undoNamed': { zh: '撤销对「{name}」的改动', en: 'Undo the changes to “{name}”' },
  'tablecard.undoMade': { zh: '撤销新建「{name}」', en: 'Undo creating “{name}”' },
  'tablecard.failed.table_changed': { zh: '没有撤销：这张表后来有改动。不要的话，去文件列表里删', en: 'Not undone: the table has changed since. To remove it, delete it in the file list' },
  'tablecard.failed.later_changes': { zh: '没有撤销：后面还改过这张表，先撤销那几次', en: 'Not undone: this table was changed again later. Undo that first' },
  'tablecard.undo': { zh: '撤销', en: 'Undo' },
  'tablecard.undoing': { zh: '正在撤销…', en: 'Undoing…' },
  'tablecard.undone': { zh: '已撤销', en: 'Undone' },
  'tablecard.undone.removed': { zh: '已撤销新增的 {n} 行', en: 'removed {n} added rows' },
  'tablecard.undone.removedOne': { zh: '已撤销新增的 1 行', en: 'removed 1 added row' },
  'tablecard.undone.restored': { zh: '还原了 {n} 处', en: 'restored {n} places' },
  'tablecard.undone.restoredOne': { zh: '还原了 1 处', en: 'restored 1 place' },
  'tablecard.undone.reinserted': { zh: '放回了 {n} 行', en: 'put back {n} rows' },
  'tablecard.undone.reinsertedOne': { zh: '放回了 1 行', en: 'put back 1 row' },
  'tablecard.undone.kept': { zh: '{n} 处之后又改过，保留未动', en: 'left {n} that changed since' },
  'tablecard.undone.none': { zh: '没有可撤销的：这些内容之后都改过了', en: 'Nothing to undo: all of it has changed since' },
  'tablecard.undone.already': { zh: '表里已经是改动之前的样子', en: 'The table was already as before' },
  'tablecard.again.title': { zh: '撤销后，这些内容会重新公开', en: 'Undoing makes this public again' },
  'tablecard.again.maybeTitle': { zh: '撤销后，这些内容可能重新公开', en: 'Undoing may make this public again' },
  'tablecard.again.liveForm': { zh: '撤销后，打开问卷的人马上看到下面这些。', en: 'People who open the form will see this right away.' },
  'tablecard.again.unknownForm': { zh: '没查到问卷有没有发布。发布着的话，撤销后打开问卷的人就能看到下面这些。', en: 'Could not find out whether the form is published. If it is, people who open it will see this once you undo.' },
  'tablecard.again.live': { zh: '撤销后，打开链接的人马上看到下面这些，后来填进去的也在内。', en: 'Visitors with the link will see this right away, including anything filled in since.' },
  'tablecard.again.unknown': { zh: '没查到下面这些有没有发布。发布着的话，撤销后打开链接的人就能看到，后来填进去的也在内。', en: 'Could not find out whether this is published. If it is, visitors with the link will see it once you undo, including anything filled in since.' },
  'tablecard.again.cols': { zh: '「{view}」里的{cols}', en: '{cols} in “{view}”' },
  'tablecard.again.form': { zh: '问卷「{view}」里的题目{cols}', en: 'Questions in the form “{view}”: {cols}' },
  'tablecard.again.rows': { zh: '「{view}」里的 {n} 行：{cols}', en: '{n} rows in “{view}”: {cols}' },
  'tablecard.again.rowsOne': { zh: '「{view}」里的 1 行：{cols}', en: '1 row in “{view}”: {cols}' },
  'tablecard.again.maybe': { zh: '{what}（没查到有没有发布）', en: '{what} (could not find out whether it is published)' },
  'tablecard.again.quoted': { zh: '「{name}」', en: '“{name}”' },
  'tablecard.again.and': { zh: '', en: ', ' },
  'tablecard.again.go': { zh: '仍然撤销', en: 'Undo anyway' },
  'tablecard.failed': { zh: '没能撤销，稍后再试', en: 'Could not undo. Try again later' },
  'tablecard.failed.table_gone': { zh: '没有撤销：这张表不在了', en: 'Not undone: the table is gone' },
  'tablecard.failed.table_replaced': { zh: '没有撤销：这个位置现在是另一张表', en: 'Not undone: another table is in its place now' },
  'tablecard.failed.table_unread': { zh: '没有撤销：这张表现在读不到', en: 'Not undone: the table can\'t be read right now' },
  'tablecard.failed.unavailable': { zh: '没有撤销：现在连不上在线智库', en: 'Not undone: the online library cannot be reached right now' },
  'tablecard.failed.not_found': { zh: '没有撤销：找不到这次改动的记录', en: 'Not undone: the record of this change was not found' },
})

type T = (key: string, vars?: Record<string, string | number>) => string
const counted = (t: T, key: string, n: number): string => (n === 0 ? '' : n === 1 ? t(`${key}One`) : t(key, { n }))
const join = (t: T, parts: string[]): string => parts.filter(Boolean).join(t('tablecard.sep'))

/** `账单 · 加了 2 行，改了 1 行`. */
export function tableCardTitle(spec: Pick<TableCardSpec, 'name' | 'counts'> & Partial<Pick<TableCardSpec, 'lines'>>, t: T): string {
  const { added, edited, deleted } = spec.counts
  const what = join(t, [counted(t, 'tablecard.design', spec.lines?.length ?? 0), counted(t, 'tablecard.added', added), counted(t, 'tablecard.edited', edited), counted(t, 'tablecard.deleted', deleted)])
  return `${cleanTableText(spec.name)} · ${what || t('tablecard.same')}`
}

export function tableUndoNote(r: TableUndoResult, t: T, online = false): string {
  if (r.table === 'removed') return t(online ? 'tablecard.undone.tableRemovedOnline' : 'tablecard.undone.tableRemoved')
  const done = [counted(t, 'tablecard.undone.removed', r.removed), counted(t, 'tablecard.undone.restored', r.restored), counted(t, 'tablecard.undone.reinserted', r.reinserted)]
  if (!done.some(Boolean) && !r.table) return t(r.kept ? 'tablecard.undone.none' : 'tablecard.undone.already')
  const text = join(t, [...done, r.kept ? t('tablecard.undone.kept', { n: r.kept }) : ''])
  const rows = text.charAt(0).toUpperCase() + text.slice(1)
  if (!r.table) return rows
  const table = t(r.table === 'failed' ? 'tablecard.undone.tableFailed' : 'tablecard.undone.tableKept')
  return rows ? t('tablecard.undone.then', { a: rows, b: table }) : table
}

/** `新建了「报名问卷」：3 列、2 个视图`. */
export function tableMadeTitle(d: TableDesign, t: T): string {
  const what = [counted(t, 'tablecard.made.columns', d.columns), counted(t, 'tablecard.made.views', d.views)].filter(Boolean).join(t('tablecard.made.sep'))
  return t('tablecard.made', { name: cleanTableText(d.name), what })
}

type Host = typeof import('../../amadeus/chatCardHost')

/** The table can be opened here: the vault or library it is in is the one open now. */
function useOpen(sessionId: string | undefined, spec: { db: string; vault?: string; form?: string }): (() => void) | undefined {
  const [host, setHost] = useState<Host | null>(null)
  const [ok, setOk] = useState(false)
  useEffect(() => {
    let live = true
    import('../../amadeus/chatCardHost').then((h) => { if (live) setHost(h) }, () => {})
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (!host) return
    const check = (): void => setOk(host.tableOpenable(sessionId, spec.vault))
    check()
    return host.watchNoteOpenable(check)
  }, [host, sessionId, spec.vault])
  return host && ok ? () => host.openTable(spec.db, spec.form) : undefined
}

/** One line per view and kind of content that visitors would see again. */
export function exposureLines(list: TableExposure[], t: (k: string, v?: Record<string, string | number>) => string): string[] {
  const mixed = list.some((x) => x.state === 'live')
  return list.flatMap((x) => {
    const view = cleanTableText(x.view), quoted = (names: string[]): string => names.map((name) => t('tablecard.again.quoted', { name: cleanTableText(name) })).join(t('tablecard.again.and')), cols = quoted(x.cols)
    const out = [
      ...(cols ? [t(x.form ? 'tablecard.again.form' : 'tablecard.again.cols', { view, cols })] : []),
      ...(x.rows ? [t(x.rows === 1 ? 'tablecard.again.rowsOne' : 'tablecard.again.rows', { view, n: x.rows, cols: quoted(x.rowCols) })] : []),
    ]
    return mixed && x.state === 'unknown' ? out.map((what) => t('tablecard.again.maybe', { what })) : out
  })
}

/** Asked before an undo that shows visitors of a published view something they cannot see now. In the body, so that the message
 *  list does not clip it. */
export function ExposeConfirm({ exposes, onConfirm, onClose }: { exposes: TableExposure[]; onConfirm: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const live = exposes.some((x) => x.state === 'live'), form = exposes.every((x) => x.form) ? 'Form' : ''
  return createPortal(
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-table-undo-confirm="">
      <ConfirmDialog title={t(live ? 'tablecard.again.title' : 'tablecard.again.maybeTitle')} message={t(`tablecard.again.${live ? 'live' : 'unknown'}${form}`)}
        confirmLabel={t('tablecard.again.go')} danger={false} onConfirm={onConfirm} onClose={onClose}>
        <ul className="tcc-again">{exposureLines(exposes, t).map((l, i) => <li key={i}>{l}</li>)}</ul>
      </ConfirmDialog>
    </div>,
    document.body,
  )
}

/** What the engine still knows about these changes, and taking them back. */
function useTableUndo(ids: string[], sessionId: string | undefined, label: string) {
  const { t } = useI18n()
  const [status, setStatus] = useState<{ for: string; known: boolean; undone?: TableUndoResult } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ask, setAsk] = useState<{ for: string; confirm: string; exposes: TableExposure[] } | null>(null)
  const idKey = ids.join(',')
  // The undo record is on the machine that made the change; a remote page may not write to its tables.
  const here = !!sessionId && !capsForRef(refForSession(sessionId)).remoteApprover
  useEffect(() => {
    if (!here || !sessionId || !idKey) return
    let live = true
    api.tableChangesStatus(targetForSession(sessionId), sessionId, idKey.split(',')).then((s) => { if (live) setStatus({ for: idKey, ...s }) }, () => {})
    return () => { live = false }
  }, [here, sessionId, idKey])
  const now = status?.for === idKey ? status : null
  const undone = now?.undone
  const again = undone?.table === 'failed'
  const undo = (confirm?: string): void => {
    if (!sessionId || busy) return
    setBusy(true); setError(''); setAsk(null)
    api.undoTableChanges(targetForSession(sessionId), sessionId, idKey.split(','), confirm)
      .then((r) => { if (r.ok) setStatus({ for: idKey, known: true, undone: r.result }); else if (r.reason === 'needs_confirm') setAsk({ for: idKey, confirm: r.confirm, exposes: r.exposes }); else setError(t(`tablecard.failed.${r.reason}`)) }, () => setError(t('tablecard.failed')))
      .finally(() => setBusy(false))
  }
  const button = undone && !again ? <span className="tcc-state">{t('tablecard.undone')}</span>
    : now?.known ? <button type="button" className="tcc-btn" data-table-undo="" aria-label={busy ? undefined : label} disabled={busy} onClick={() => undo()}><Undo2 size={13} aria-hidden="true" />{t(busy ? 'tablecard.undoing' : 'tablecard.undo')}</button>
    : null
  const dialog = ask?.for === idKey && <ExposeConfirm exposes={ask.exposes} onConfirm={() => undo(ask.confirm)} onClose={() => setAsk(null)} />
  return { here, undone, button, dialog, error: undone && !again ? '' : error }
}

export function TableChangeCard({ spec, sessionId }: { spec: TableCardSpec; sessionId?: string }) {
  const { t } = useI18n()
  const open = useOpen(sessionId, spec)
  const { here, undone, button, dialog, error } = useTableUndo(spec.ids, sessionId, t('tablecard.undoNamed', { name: cleanTableText(spec.name) }))
  const openButton = open && <button type="button" className="tcc-btn" data-table-open="" onClick={open}>{t(spec.form ? 'tablecard.openForm' : 'tablecard.open')}</button>
  const rows = !!(spec.added.length || spec.edited.length || spec.deleted.length)
  return (
    <div className="sketch-card plugin-tool-card tcc" data-table-card={spec.db} data-setup={spec.lines.length ? '' : undefined} data-undone={undone ? '' : undefined}>
      {spec.made && <div className="tcc-note" data-table-made="">{tableMadeTitle(spec.made, t)}</div>}
      <div className="tcc-head">
        <Table2 size={14} className="tcc-ic" aria-hidden="true" />
        <span className="tcc-title">{tableCardTitle(spec, t)}</span>
        {button}{dialog}
      </div>
      {!undone && spec.lines.length > 0 && <DesignLines lines={spec.lines} foot={!rows && openButton} />}
      {undone || (!rows && !spec.lines.length) ? <div className="tcc-note tcc-line"><span role="status">{undone ? tableUndoNote(undone, t, !!spec.vault) : ''}</span>{undone?.table !== 'removed' && openButton}</div>
        : rows && <TableRowsView rows={spec} first={5} mode="record" foot={openButton} />}
      {error && <div className="tcc-note" role="status">{error}</div>}
      {/* Undo here covers the rows only. */}
      {here && spec.made && !spec.made.changeId && <div className="tcc-note">{t('tablecard.made.byHand')}</div>}
    </div>
  )
}

/** The live table card after a query. It reads the table by itself, so it is drawn only where that is surely the same table: an
 *  online library is named in the params and the card compares it; a local path means nothing in another vault or machine. */
export function TableQueryCard({ spec, sessionId }: { spec: TableQuerySpec; sessionId?: string }) {
  const here = !!useOpen(sessionId, spec)
  const card = (here || spec.vault) && !spec.lineOnly ? <TableQueryToolCard event={spec.query} /> : null
  return spec.made ? <TableMade made={spec.made} sessionId={sessionId}>{card}</TableMade> : card
}

/** The line above the card of a table this message made. Once undone there is no table left to draw. */
function TableMade({ made, sessionId, children }: { made: TableDesign; sessionId?: string; children: ReactNode }) {
  const { t } = useI18n()
  const { here, undone, button, dialog, error } = useTableUndo(made.changeId ? [made.changeId] : [], sessionId, t('tablecard.undoMade', { name: cleanTableText(made.name) }))
  return (
    <div className="tcc-made" data-table-made="" data-undone={undone ? '' : undefined}>
      <div className="tcc-head">
        <Table2 size={14} className="tcc-ic" aria-hidden="true" />
        <span className="tcc-title">{tableMadeTitle(made, t)}</span>
        {button}{dialog}
      </div>
      {undone ? <div className="tcc-note" role="status">{tableUndoNote(undone, t, !!made.vault)}</div>
        : error ? <div className="tcc-note" role="status">{error}</div>
        : here && !made.changeId ? <div className="tcc-note">{t('tablecard.made.byHand')}</div> : null}
      {undone?.table === 'removed' ? null : children}
    </div>
  )
}
