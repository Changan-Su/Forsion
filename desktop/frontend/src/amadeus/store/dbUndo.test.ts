import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
vi.mock('./pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} } }))
vi.mock('./automationKick', () => ({ kickAutomation: () => {} }))

/** 盘上两张表;conflict 一开,下一次写先撞上别处刚写的一版。 */
let disk: Record<string, { data: any; v: number }>, conflict: ((d: any) => any) | null
const row = (id: string, a: string) => ({ id, cells: { a } })
const set = (id: string, a: string) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.map((r) => (r.id === id ? { ...r, cells: { ...r.cells, a } } : r)) })
const drop = (id: string) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.filter((r) => r.id !== id) })
async function setup() {
  vi.resetModules()
  conflict = null
  disk = Object.fromEntries(['a.db', 'b.db'].map((p) => [p, { v: 1, data: { version: 2, name: p, columns: [{ id: 'a', name: 'A', type: 'text' }], rows: [row('1', 'x'), row('2', 'y')] } }]))
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    readDatabase: async (_: string, ref: string) => ({ status: 'ok', path: ref, data: structuredClone(disk[ref].data), version: `v${disk[ref].v}` }),
    writeDatabaseCas: async (path: string, data: any, base: string) => {
      const f = disk[path]
      if (conflict) { f.data = conflict(f.data); f.v++; conflict = null }
      if (base !== `v${f.v}`) return { ok: false, conflict: true, version: `v${f.v}` }
      f.data = structuredClone(data); f.v++
      return { ok: true, version: `v${f.v}` }
    },
  } })
  const { useDbStore } = await import('./dbStore'), undo = await import('./dbUndo')
  for (const p of ['a.db', 'b.db']) await useDbStore.getState().load(p, p)
  const text = (p = 'a.db') => useDbStore.getState().entries[p].data!.rows.map((r) => `${r.id}${r.cells.a}`).join(' ')
  return { ...undo, useDbStore, text, flush: () => useDbStore.getState().flushAll(true), saved: (p = 'a.db') => disk[p].data.rows.map((r: any) => `${r.id}${r.cells.a}`).join(' ') }
}
let t: Awaited<ReturnType<typeof setup>>
beforeEach(async () => { t = await setup() })
// 存盘是延后的:不等它写完,机器忙的时候会写进下一条测试的盘里
afterEach(() => t.flush())

it('撤销、重做一步步来;又改了新的就没有重做', () => {
  t.mutateWithUndo('a.db', set('1', 'x1')); t.mutateWithUndo('a.db', drop('2'), { label: '删行' })
  expect(t.undoDb('a.db')).toEqual({ done: 1, skipped: 0, label: '删行' })
  t.undoDb('a.db')
  expect(t.text()).toBe('1x 2y')
  t.redoDb('a.db')
  expect(t.text()).toBe('1x1 2y')
  t.mutateWithUndo('a.db', set('2', 'z'))
  expect(t.redoDb('a.db')).toBeNull()
})
it('直接 mutate 的改动(问卷并入、自动化)不进记录,撤销也不退掉它们', () => {
  t.mutateWithUndo('a.db', set('1', 'x1'))
  t.useDbStore.getState().mutate('a.db', (d) => ({ ...d, rows: [...d.rows, row('fr_1', '答案')], intake: { k: 1 } }))
  t.undoDb('a.db')
  expect(t.text()).toBe('1x 2y fr_1答案')
  expect(t.undoDb('a.db')).toBeNull()
})
it('撤销存盘时撞上别处的改动:重放以后两边都在', async () => {
  t.mutateWithUndo('a.db', drop('2')); await t.flush()
  t.undoDb('a.db')
  conflict = (d) => ({ ...d, rows: [...d.rows, row('9', '别处')] })
  await t.flush()
  expect(t.saved().split(' ').sort()).toEqual(['1x', '2y', '9别处'])
  expect(t.text()).toBe(t.saved())
})
it('合成一步:写了两张表,撤一次两张都回来', () => {
  t.undoGroup('a.db', '粘贴', () => { t.mutateWithUndo('a.db', set('1', 'p')); t.mutateWithUndo('a.db', set('2', 'q')); t.mutateWithUndo('b.db', drop('1'), { on: 'a.db' }) })
  expect(t.undoDb('b.db')).toBeNull()
  expect(t.undoDb('a.db')).toMatchObject({ done: 3, label: '粘贴' })
  expect([t.text(), t.text('b.db')]).toEqual(['1x 2y', '1x 2y'])
})
it('提示条上的撤销只撤自己那一步,点两次不会撤到别的', () => {
  t.mutateWithUndo('a.db', drop('2')); const mine = t.lastUndo('a.db')!
  t.mutateWithUndo('a.db', set('1', 'later'))
  expect(t.undoEntry('a.db', mine)).toMatchObject({ done: 1 })
  expect(t.undoEntry('a.db', mine)).toBeNull()
  expect(t.text()).toBe('1later 2y')
})
it('没变化、只改列宽不记;切库以后清空', () => {
  t.mutateWithUndo('a.db', (d) => d)
  t.mutateWithUndo('a.db', (d) => ({ ...d, columns: d.columns.map((c) => ({ ...c, width: 200 })) }))
  expect(t.undoDb('a.db')).toBeNull()
  t.mutateWithUndo('a.db', set('1', 'z'))
  t.useDbStore.setState((s) => ({ gen: s.gen + 1 }))
  expect(t.undoDb('a.db')).toBeNull()
})
it('不在表文件里的改动自己给撤法', () => {
  const run = vi.fn(() => ({ done: 1, skipped: 0 }))
  t.recordUndo('a.db', run, '改属性')
  expect(t.undoDb('a.db')).toEqual({ done: 1, skipped: 0, label: '改属性' })
  t.redoDb('a.db')
  expect(run.mock.calls).toEqual([['undo'], ['redo']])
})
it('不算编辑的改动照写,不进记录', () => {
  t.withoutUndo(() => t.mutateWithUndo('a.db', drop('2')))
  expect(t.text()).toBe('1x')
  expect(t.undoDb('a.db')).toBeNull()
})
it('一组里有一张表正在改名写不了:这一步还在,改完名再撤就好', () => {
  t.undoGroup('a.db', '删行', () => { t.mutateWithUndo('a.db', set('1', 'p')); t.mutateWithUndo('b.db', drop('1'), { on: 'a.db' }) })
  t.useDbStore.setState({ renaming: new Set(['a.db']) })
  expect(() => t.undoDb('a.db')).toThrow()
  t.useDbStore.setState({ renaming: new Set() })
  expect(t.undoDb('a.db')).toMatchObject({ done: 1 })
  expect([t.text(), t.text('b.db')]).toEqual(['1x 2y', '1x 2y'])
})
