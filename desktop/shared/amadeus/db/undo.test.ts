import { describe, expect, it } from 'vitest'
import { applyUndo, diffDb, isUndoable } from './undo'
import { addFill, pinFields, withFields } from './formView'
import { renameOption } from './options'
import { convertColumn } from './convert'
import type { DbFile } from './schema'

const db = (): DbFile => ({
  version: 2, name: 't',
  columns: [{ id: 'a', name: 'A', type: 'text' }, { id: 's', name: 'S', type: 'select', options: ['x', 'y'], optionColors: { x: 'red' } }, { id: 'u', name: 'U', type: 'updated' }],
  rows: ['1', '2', '3', '4', '5'].map((id) => ({ id, cells: { a: `v${id}`, s: 'x' } })),
  views: [{ id: 't', name: 'T', type: 'table', filters: [{ colId: 's', op: 'is', value: 'x' }] }, { id: 'f', name: 'F', type: 'form', form: { fields: ['a', 's'] } }],
})
const setCell = (row: string, col: string, v: string) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.map((r) => (r.id === row ? { ...r, cells: { ...r.cells, [col]: v } } : r)) })
const dropRows = (...ids: string[]) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.filter((r) => !ids.includes(r.id)) })
const ids = (d: DbFile): string => d.rows.map((r) => r.id).join('')
/** 改 → 撤销回到原样 → 重做回到改完的样子。 */
const roundTrip = (d: DbFile, fn: (d: DbFile) => DbFile): void => {
  const after = fn(d), patch = diffDb(d, after)
  expect(applyUndo(after, patch, 'undo')).toMatchObject({ db: d, skipped: 0 })
  expect(applyUndo(d, patch, 'redo')).toMatchObject({ db: after, skipped: 0 })
  expect(isUndoable(patch)).toBe(true)
}

describe('多维表撤销', () => {
  it('每一种改动都能来回', () => {
    roundTrip(db(), setCell('2', 'a', 'z'))
    roundTrip(db(), dropRows('1'))
    roundTrip(db(), dropRows('2', '3', '5'))
    roundTrip(db(), dropRows('1', '2', '3', '4', '5'))
    roundTrip(db(), (d) => ({ ...d, rows: [d.rows[3], ...d.rows.filter((r) => r.id !== '4')] }))
    roundTrip(db(), (d) => ({ ...d, rows: [...d.rows, { id: '6', cells: { a: 'new' } }] }))
    roundTrip(db(), (d) => ({ ...d, columns: d.columns.filter((c) => c.id !== 's'), rows: d.rows.map((r) => ({ ...r, cells: { a: r.cells.a } })) }))
    roundTrip(db(), (d) => renameOption(d, 's', 'x', '新'))
    roundTrip(db(), (d) => convertColumn(d, 'a', { type: 'select', base: 'select' }))
    const pinned = { ...db(), views: db().views!.map((v) => (v.type === 'form' ? pinFields(db().columns, v) : v)) }
    roundTrip(pinned, (d) => ({ ...d, views: d.views!.map((v) => (v.type === 'form' ? withFields(d.columns, v, ['s']) : v)) }))
    roundTrip(db(), (d) => ({ ...d, views: d.views!.slice(0, 1) }))
  })
  it('撤销期间别处加的行、改的别的格子、并入的问卷答案都留着', () => {
    const before = db(), after = dropRows('2')(setCell('1', 'a', 'mine')(before)), patch = diffDb(before, after)
    const now: DbFile = { ...setCell('3', 'a', 'other')(after), intake: { t: 7 } }
    const live = { ...now, rows: [...now.rows, { id: 'fr_9', cells: { a: '答案' } }] }
    const r = applyUndo(live, patch, 'undo')
    expect(ids(r.db)).toBe('12345fr_9')
    expect(r.db.rows[0].cells.a).toBe('v1')
    expect(r.db.rows[2].cells.a).toBe('other')
    expect(r.db.intake).toEqual({ t: 7 })
  })
  it('我改过的格子又被别处改了:不覆盖,记成没动', () => {
    const before = db(), patch = diffDb(before, setCell('1', 'a', 'mine')(before))
    const live = setCell('1', 'a', 'theirs')(before)
    expect(applyUndo(live, patch, 'undo')).toEqual({ db: live, done: 0, skipped: 1, applied: [] })
  })
  it('撤销新加的行:后来被别处填过就留着', () => {
    const before = db(), after = { ...before, rows: [...before.rows, { id: '6', cells: {} }] }, patch = diffDb(before, after)
    const live = setCell('6', 'a', 'theirs')(after)
    expect(applyUndo(live, patch, 'undo').db).toBe(live)
    // 修改时间列是程序写的,不算被改过
    expect(ids(applyUndo(setCell('6', 'u', '2026-01-01T00:00')(after), patch, 'undo').db)).toBe('12345')
  })
  it('删掉的行,邻居也不在了还是放得回去;已经有同编号的行就不再放', () => {
    const before = db(), after = dropRows('3')(before), patch = diffDb(before, after)
    expect(ids(applyUndo(dropRows('2')(after), patch, 'undo').db)).toBe('1345')
    expect(ids(applyUndo(dropRows('2', '4')(after), patch, 'undo').db)).toBe('153')
    expect(applyUndo(before, patch, 'undo').db).toBe(before)
  })
  it('连着删的几行,前后的邻居分别没了,还是挨着、不乱序', () => {
    const before = db(), after = dropRows('2', '3', '4')(before), patch = diffDb(before, after)
    expect(ids(applyUndo(dropRows('1')(after), patch, 'undo').db)).toBe('2345')
    expect(ids(applyUndo(dropRows('5')(after), patch, 'undo').db)).toBe('1234')
    expect(ids(applyUndo(dropRows('1', '5')(after), patch, 'undo').db)).toBe('234')
  })
  it('撤销时跳过的,重做也不动它', () => {
    const before = db(), after = dropRows('2', '3')(before), patch = diffDb(before, after)
    const back = { ...after, rows: [after.rows[0], before.rows[1], ...after.rows.slice(1)] } // 别处先把 2 加了回来
    const r = applyUndo(back, patch, 'undo')
    expect([ids(r.db), r.skipped]).toEqual(['12345', 1])
    expect(ids(applyUndo(r.db, r.applied, 'redo').db)).toBe('1245')
  })
  it('撤销新加的列:别处又填了格子或改了列名就留着;删掉的列里不往回写格子', () => {
    const before = db(), after = { ...before, columns: [...before.columns, { id: 'n', name: '新', type: 'text' }] }, patch = diffDb(before, after)
    const live = setCell('1', 'n', 'theirs')(after)
    expect(applyUndo(live, patch, 'undo').db).toBe(live)
    const renamed = { ...after, columns: after.columns.map((c) => (c.id === 'n' ? { ...c, name: '改过' } : c)) }
    expect(applyUndo(renamed, patch, 'undo').db).toBe(renamed)
    const edit = diffDb(before, setCell('1', 'a', 'mine')(before)), gone = { ...setCell('1', 'a', 'mine')(before), columns: before.columns.slice(1) }
    expect(applyUndo(gone, edit, 'undo').done).toBe(0)
  })
  it('撤销新加的列:问卷还拿它当题目、填空或条件就留着,算没有动', () => {
    const before = db(), after = { ...before, columns: [...before.columns, { id: 'n', name: '新', type: 'text' }] }, patch = diffDb(before, after)
    const using = [{ fields: ['a', 's', 'n'] }, { fields: ['a', 's'], fills: { s: { x: { col: 'n' } } } }, { fields: ['a', 's'], when: { a: { col: 'n', in: ['x'] } } }]
    for (const form of using) {
      const live = { ...after, views: after.views!.map((v) => (v.type === 'form' ? { ...v, form } : v)) }
      expect(applyUndo(live, patch, 'undo')).toMatchObject({ db: live, done: 0, skipped: 1 })
    }
  })
  it('撤销打开填空:同一步里先退掉填空,再去掉那一列', () => {
    const d = db()
    d.views![1].form = { fields: ['a', 's'], fills: {} }
    roundTrip(d, (x) => addFill(x, 'f', 's', 'x', { id: 'n', name: 'S（补充）' }))
  })
  it('存盘冲突后重放两次,结果一样', () => {
    const before = db(), after = dropRows('2', '4')(before), patch = diffDb(before, after)
    const once = applyUndo(after, patch, 'undo').db
    expect(applyUndo(once, patch, 'undo').db).toBe(once)
  })
  it('第一次给问卷加条件再撤销:条件写回空的,不是把键去掉(键不在会被当成老客户端弄丢的)', () => {
    const d = db(), when = { a: { col: 's', in: ['x'] } }
    d.views![1].form!.fields = ['s', 'a']
    const after = { ...d, views: d.views!.map((v) => (v.type === 'form' ? { ...v, form: { ...v.form, when } } : v)) }
    expect(applyUndo(after, diffDb(d, after), 'undo').db.views![1].form).toEqual({ fields: ['s', 'a'], when: {} })
  })
  it('只改列宽、排序、筛选不记', () => {
    const d = db()
    expect(isUndoable(diffDb(d, { ...d, columns: d.columns.map((c) => ({ ...c, width: 200 })) }))).toBe(false)
    expect(isUndoable(diffDb(d, { ...d, views: d.views!.map((v) => ({ ...v, sorts: [{ colId: 'a', dir: 'asc' as const }] })) }))).toBe(false)
    expect(isUndoable(diffDb(d, d))).toBe(false)
  })
  it('行编号重复的表不记', () => {
    const d = { ...db(), rows: [{ id: '1', cells: { a: 'p' } }, { id: '1', cells: { a: 'q' } }] }
    expect(diffDb(d, setCell('1', 'a', 'z')(d))).toEqual([])
    expect(applyUndo(d, [{ t: 'cell', row: '1', col: 'a', was: 'old', now: 'p' }], 'undo').db).toBe(d)
  })
  it('删几千行再撤销不卡', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => ({ id: `r${i}`, cells: { a: i } }))
    const d = { ...db(), rows }, after = { ...d, rows: rows.filter((_, i) => i % 2) }, patch = diffDb(d, after), t = performance.now()
    expect(applyUndo(after, patch, 'undo').db.rows).toEqual(rows)
    expect(performance.now() - t).toBeLessThan(1500)
  })
})
