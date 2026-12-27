// @vitest-environment happy-dom
/** 点一下选中、再点编辑,以及对着选区的复制、粘贴、清空、填充、整行批量。核对存下来的表和撤销步数。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'

const disk = vi.hoisted(() => ({ fm: {} as Record<string, Record<string, unknown>> }))
vi.mock('../../api', () => ({ amadeus: {
  listPageProps: async () => Object.entries(disk.fm).map(([path, fm]) => ({ path, title: path, fm: structuredClone(fm) })),
  setPageFrontmatter: async () => {},
} }))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { DRAFT_VIEW_ID } = await import('./draftViews')
const { useDbStore } = await import('../../store/dbStore')
const { undoDb } = await import('../../store/dbUndo')
const { usePageStore } = await import('../../store/pageStore')
const { useNoteViewStore } = await import('../../store/noteViewStore')
const { useNotifications } = await import('../../../stores/notificationStore')
const { pressCell } = await import('./gridTestKit')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const REF = 'x.db'
const table = (over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T',
  columns: [{ id: 'a', name: 'Title', type: 'text' }, { id: 'n', name: 'Num', type: 'number' }, { id: 's', name: 'Pick', type: 'select', options: ['A', 'B'] }, { id: 'ok', name: 'OK', type: 'checkbox' }],
  rows: [1, 2, 3].map((i) => ({ id: `r${i}`, cells: { a: `t${i}`, n: i, s: i === 2 ? 'B' : 'A' } })), ...over,
} as unknown as DbFile)
let root: Root | null = null
const host = (): HTMLElement => document.getElementById('host')!
const data = (): DbFile => useDbStore.getState().entries[REF]!.data as DbFile
const col = (id: string): unknown[] => data().rows.map((r) => r.cells[id])
const row = (id: string): HTMLElement => host().querySelector<HTMLElement>(`.amx-db-row[data-row="${id}"]`)!
const cell = (r: string, c: string): HTMLElement => [...row(r).children].find((el) => (el as HTMLElement).dataset.gcol === c || (el as HTMLElement).dataset.dbCell === c) as HTMLElement
const inner = (r: string, c: string): HTMLElement => cell(r, c).querySelector<HTMLElement>('.amx-db-value-display, .amx-db-cellbtn, .amx-db-checkbox') ?? cell(r, c)
const grid = (): HTMLTextAreaElement => host().querySelector<HTMLTextAreaElement>('[data-grid-input]')!
const editor = (): HTMLInputElement | null => host().querySelector<HTMLInputElement>('.amx-db-input:not([data-grid-input])')
const at = (): string => `${grid().dataset.slot} ${grid().dataset.col}`
const frame = (): Promise<void> => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(undefined))) })
const key = async (k: string, init: KeyboardEventInit = {}, el: Element = document.activeElement!): Promise<boolean> => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  await act(async () => { el.dispatchEvent(e); await new Promise((r) => requestAnimationFrame(() => r(undefined))) })
  return e.defaultPrevented
}
const clip = async (type: 'copy' | 'cut' | 'paste', put: Record<string, string> = {}): Promise<Record<string, string>> => {
  const store = { ...put }
  const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: { getData: (t: string) => store[t] ?? '', setData: (t: string, v: string) => { store[t] = v } } })
  await act(async () => { grid().dispatchEvent(e) })
  await frame()
  return store
}
const land = (el: HTMLTextAreaElement, text: string, type = 'input'): Promise<void> => act(async () => { el.value = text; el.dispatchEvent(new Event(type, { bubbles: true })); await new Promise((r) => setTimeout(r, 1)) })
const toasts = () => { const s = useNotifications.getState(); return [...s.items, ...s.queue] }
async function mount(db: DbFile = table(), props: Record<string, unknown> = {}, wrap = ''): Promise<void> {
  useDbStore.setState({ entries: { [REF]: { status: 'ok', path: REF, data: db } } } as never)
  document.body.innerHTML = `<p id="prose" tabindex="0"></p>${wrap ? `<div class="${wrap}">` : ''}<div id="host"></div>${wrap ? '</div>' : ''}`
  root = createRoot(host())
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: REF, pagePath: 'n.md', ...props })) })
}
beforeEach(() => {
  useDbStore.setState((s) => ({ gen: s.gen + 1, entries: {} }))
  useNotifications.setState({ items: [], queue: [] })
  useNoteViewStore.setState({ folders: {} })
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = null; vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('select first, edit on the second press', () => {
  it('one press selects, the next one edits, and leaving unchanged writes nothing', async () => {
    await mount(); const before = data()
    await pressCell(inner('r1', 'a'))
    expect([at(), editor()]).toEqual(['r1 a', null])
    expect(document.activeElement).toBe(grid())
    await pressCell(inner('r1', 'a'))
    expect(editor()!.value).toBe('t1')
    await pressCell(inner('r2', 'n'))
    expect([at(), editor()]).toEqual(['r2 n', null])
    expect(data()).toBe(before)
  })
  it('typing replaces the cell; Enter commits and moves down', async () => {
    await mount()
    await pressCell(inner('r1', 'a')); await land(grid(), 'x')
    expect(editor()!.value).toBe('x')
    await key('Enter', {}, editor()!); await frame()
    expect([col('a'), at()]).toEqual([['x', 't2', 't3'], 'r2 a'])
    await key('F2'); expect(editor()!.value).toBe('t2')
    await key('Escape', {}, editor()!); await frame()
    expect([at(), editor()]).toEqual(['r2 a', null])
  })
  it('waits for the input method to finish before opening the cell', async () => {
    await mount(); await pressCell(inner('r1', 'a'))
    await act(async () => { grid().dispatchEvent(new Event('compositionstart')) })
    await land(grid(), 'ni')
    expect(editor()).toBeNull()
    await land(grid(), '你', 'compositionend')
    expect(editor()!.value).toBe('你')
  })
  it('a checkbox toggles on the first press and choices open on the second', async () => {
    await mount()
    await pressCell(inner('r1', 'ok'))
    expect([data().rows[0].cells.ok, at()]).toEqual([true, 'r1 ok'])
    await pressCell(inner('r1', 's')); expect(document.querySelector('.amx-db-pop')).toBeNull()
    await pressCell(inner('r1', 's')); expect(document.querySelector('.amx-db-pop')).not.toBeNull()
    await key('Escape', {}, document.querySelector('.amx-db-pop')!)
    expect(document.querySelector('.amx-db-pop')).toBeNull()
    expect(document.activeElement).toBe(grid())
    await key('Escape')
    expect(grid().dataset.slot).toBeUndefined()
  })
  it('keeps the old single press on touch screens and for touches on hybrid ones', async () => {
    await mount()
    await act(async () => { inner('r1', 'a').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); inner('r1', 'a').click() })
    expect(editor()!.value).toBe('t1')
    await act(async () => { root?.unmount() })
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse'), addEventListener() {}, removeEventListener() {} }))
    await mount()
    expect([grid(), host().querySelector('.amx-db-rowcheck'), host().querySelectorAll('.amx-db-rowgutter .amx-db-rowdel').length]).toEqual([null, null, 3])
    await pressCell(inner('r1', 'a'))
    expect(editor()!.value).toBe('t1')
  })
  it('leaves tables whose host opens rows as they were', async () => {
    await mount(table(), { readOnly: true, onRowOpen: () => {} })
    expect([grid(), row('r1').getAttribute('role')]).toEqual([null, 'button'])
  })
})

describe('blocks of cells', () => {
  it('extends with Shift, copies tab separated text plus a table, and clears in one undo step', async () => {
    await mount()
    await pressCell(inner('r1', 'a')); await pressCell(inner('r2', 'n'), { shiftKey: true })
    const out = await clip('copy')
    expect(out['text/plain']).toBe('t1\t1\nt2\t2')
    expect(out['text/html']).toContain('<td>t1</td>')
    await key('Delete')
    expect([col('a'), col('n')]).toEqual([[undefined, undefined, 't3'], [undefined, undefined, 3]])
    await key('z', { metaKey: true })
    expect([col('a'), col('n')]).toEqual([['t1', 't2', 't3'], [1, 2, 3]])
    expect(undoDb(REF)).toBeNull()
  })
  it('pastes over the bottom edge: adds rows, drops extra columns, reports what did not fit, undoes at once', async () => {
    await mount()
    await pressCell(inner('r3', 'n'))
    await clip('paste', { 'text/plain': 'abc\tC\tyes\textra\n7\tB\tno\textra\r\n' })
    expect(data().rows).toHaveLength(4)
    expect(data().rows[2].cells).toEqual({ a: 't3', n: 3, s: 'C', ok: true })
    expect(data().rows[3].cells).toEqual({ n: 7, s: 'B' })
    expect(data().columns[2].options).toEqual(['A', 'B', 'C'])
    expect(toasts().map((n) => n.text).join()).toMatch(/1.*1/s)
    act(() => { undoDb(REF) })
    expect(data()).toMatchObject({ rows: table().rows, columns: table().columns })
    expect(undoDb(REF)).toBeNull()
  })
  it('selects everything with Cmd+A, fills down with Cmd+D and survives a filter', async () => {
    await mount(table({ views: [{ id: 'v', name: 'V', type: 'table', filters: [{ colId: 's', op: 'eq', value: 'A' }] }] } as never))
    expect(row('r2')).toBeNull()
    await pressCell(inner('r1', 'a')); expect(await key('a', { metaKey: true })).toBe(true)
    expect((await clip('copy'))['text/plain'].split('\n')).toHaveLength(2)
    await key('d', { metaKey: true })
    expect([col('a'), col('n')]).toEqual([['t1', 't2', 't1'], [1, 2, 1]])
  })
  it('moves with the arrows without leaving the table', async () => {
    await mount(); await pressCell(inner('r1', 'a'))
    await key('ArrowLeft'); expect(at()).toBe('r1 a')
    await key('ArrowDown'); await key('ArrowRight'); expect(at()).toBe('r2 n')
    await key('Tab'); await key('Tab'); await key('Tab'); expect(at()).toBe('r3 a')
  })
})

describe('whole rows and columns', () => {
  const check = (r: string, init: MouseEventInit = {}): Promise<void> => act(async () => { row(r).querySelector('.amx-db-rowcheck')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
  const bulk = (name: string): HTMLElement | null => host().querySelector<HTMLElement>(`[data-bulk="${name}"]`)
  it('sets one property on the checked rows, then deletes them, each as one step', async () => {
    await mount(); await check('r1'); await check('r3')
    expect(host().querySelector('.amx-db-bulkbar span')!.textContent).toContain('2')
    await act(async () => { bulk('edit')!.click() })
    await act(async () => { host().querySelector<HTMLElement>('[data-bulk-col="s"]')!.click() })
    await act(async () => { host().querySelector<HTMLElement>('[data-bulk-option="B"]')!.click() })
    expect(col('s')).toEqual(['B', 'B', 'B'])
    await act(async () => { bulk('delete')!.click() })
    expect(data().rows.map((r) => r.id)).toEqual(['r2'])
    expect(bulk('delete')).toBeNull()
    act(() => { undoDb(REF) }); expect(data().rows).toHaveLength(3)
    act(() => { undoDb(REF) }); expect(col('s')).toEqual(['A', 'B', 'A'])
  })
  it('checks a range with Shift and everything from the header', async () => {
    await mount(); await check('r1'); await check('r3', { shiftKey: true })
    expect(host().querySelectorAll('.amx-db-row[data-checked]')).toHaveLength(3)
    await act(async () => { host().querySelector<HTMLElement>('.amx-db-hrow .amx-db-rowcheck')!.click() })
    expect(host().querySelectorAll('.amx-db-row[data-checked]')).toHaveLength(0)
  })
  it('a header selects its column and opens the menu; the first Escape closes the menu, the second the selection', async () => {
    await mount()
    await act(async () => { host().querySelectorAll<HTMLElement>('.amx-db-thbtn')[1].click() })
    expect(document.querySelector('.amx-db-pop')).not.toBeNull()
    expect((await clip('copy'))['text/plain']).toBeUndefined()
    await key('Escape', {}, document.querySelector('.amx-db-pop')!)
    expect([document.querySelector('.amx-db-pop'), document.activeElement === grid()]).toEqual([null, true])
    expect((await clip('copy'))['text/plain']).toBe('1\n2\n3')
    await key('Escape')
    expect((await clip('copy'))['text/plain']).toBeUndefined()
  })
  it('keeps one message while rows are deleted one after another, and its Undo brings all of them back', async () => {
    await mount()
    for (const r of ['r1', 'r2']) await act(async () => { row(r).querySelector<HTMLElement>('.amx-db-rowdel')!.click() })
    expect(toasts().map((n) => [n.text.match(/\d+/)![0], n.count])).toEqual([['2', 1]])
    act(() => { toasts()[0].action!.run() })
    expect(data().rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r3'])
  })
})

describe('groups', () => {
  it('works on the copy that was pressed and skips collapsed groups', async () => {
    const tags = { id: 't', name: 'Tags', type: 'multiselect', options: ['x', 'y'] }
    const db = table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, tags], rows: [{ id: 'r1', cells: { a: 'one', t: ['x', 'y'] } }, { id: 'r2', cells: { a: 'two', t: ['y'] } }], views: [{ id: 'v', name: 'V', type: 'table', groupBy: 't' }] } as never)
    await mount(db)
    const copies = host().querySelectorAll<HTMLElement>('.amx-db-row[data-row="r1"]')
    expect(copies).toHaveLength(2)
    await pressCell(copies[1].querySelector('.amx-db-value-display')!)
    expect(JSON.parse(grid().dataset.slot!)).toEqual([expect.stringContaining('y'), 'r1'])
    await key('ArrowDown'); expect(JSON.parse(grid().dataset.slot!)).toEqual([expect.stringContaining('y'), 'r2'])
    await key('a', { metaKey: true })
    // r1 在两组里各出现一次,复制只算一行
    expect((await clip('copy'))['text/plain']).toBe('one\tx, y\ntwo\ty')
    await act(async () => { host().querySelectorAll<HTMLElement>('.amx-db-grouphead')[1].click() })
    await pressCell(host().querySelector('.amx-db-row[data-row="r1"] .amx-db-value-display')!)
    await key('a', { metaKey: true })
    expect((await clip('copy'))['text/plain']).toBe('one\tx, y')
  })
})

describe('where the table is mounted', () => {
  it('read only: selects and copies, never writes', async () => {
    await mount(table(), { readOnly: true }); const before = data()
    await pressCell(cell('r1', 'a'))
    expect(grid().readOnly).toBe(true)
    expect((await clip('copy'))['text/plain']).toBe('t1')
    await key('Delete'); await key('Enter'); await clip('paste', { 'text/plain': 'zzz' }); await clip('cut')
    await key('d', { metaKey: true })
    expect([data() === before, editor(), host().querySelector('.amx-db-fillhandle'), undoDb(REF)]).toEqual([true, null, null, null])
  })
  it('draft view: content still goes to the file, as one step', async () => {
    await mount(table(), { draftView: { id: DRAFT_VIEW_ID, name: 'Q', type: 'table' } })
    await pressCell(inner('r1', 'a')); await clip('paste', { 'text/plain': 'p\t9\nq\t8' })
    expect([col('a'), col('n')]).toEqual([['p', 'q', 't3'], [9, 8, 3]])
    act(() => { undoDb(REF) }); expect(col('n')).toEqual([1, 2, 3])
  })
  it('note view: writes the notes’ properties, adds no notes and says so', async () => {
    usePageStore.setState({ vaultRoot: '/v' })
    disk.fm = { 'n/a.md': { k: 'old' }, 'n/b.md': { k: 'old' } }
    await act(async () => { await useNoteViewStore.getState().load('n') })
    await mount({ version: 2, name: 'N', source: { kind: 'notes', folder: 'n' }, columns: [{ id: 'title', name: 'Note', type: 'page' }, { id: 'k', name: 'k', type: 'text' }], rows: [] } as never)
    await frame()
    const rows = [...host().querySelectorAll<HTMLElement>('.amx-db-row[data-row]')]
    expect(rows).toHaveLength(2)
    await pressCell([...rows[0].children].find((c) => (c as HTMLElement).dataset.gcol === 'k')!.querySelector('.amx-db-value-display')!)
    await clip('paste', { 'text/plain': 'one\ntwo\nthree' })
    const props = () => useNoteViewStore.getState().folders.n.props.map((p) => p.fm.k)
    expect(props().sort()).toEqual(['one', 'two'])
    expect(toasts()).toHaveLength(1)
    act(() => { undoDb(REF) })
    expect(props()).toEqual(['old', 'old'])
  })
  it('inside a note: takes the focus only when pressed and lets go when the prose is pressed', async () => {
    await mount(table(), {}, 'amx-embed')
    const prose = document.getElementById('prose')!, heard = vi.fn()
    prose.focus()
    act(() => { useDbStore.getState().mutate(REF, (d) => ({ ...d, name: 'T2' })) })
    expect(document.activeElement).toBe(prose)
    document.querySelector('.amx-embed')!.addEventListener('mousedown', heard)
    document.querySelector('.amx-embed')!.addEventListener('keydown', heard)
    await pressCell(inner('r1', 'a')); await key('ArrowDown'); await key('a', { metaKey: true })
    expect(heard).not.toHaveBeenCalled()
    await pressCell(prose)
    expect(document.activeElement).toBe(prose)
    expect(grid().dataset.slot).toBeUndefined()
  })
})

const alter = (fn: (d: DbFile) => DbFile): Promise<void> => act(async () => { useDbStore.getState().mutate(REF, fn); await new Promise((r) => requestAnimationFrame(() => r(undefined))) })
const tick = (r: string, init: MouseEventInit = {}): Promise<void> => act(async () => { row(r).querySelector('.amx-db-rowcheck')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const checked = (): string[] => [...host().querySelectorAll<HTMLElement>('.amx-db-row[data-checked]')].map((el) => el.dataset.row!)
const said = (): string => toasts().map((n) => n.text).join(' | ')
const pointer = (type: string, target: EventTarget, init: PointerEventInit = {}): Promise<void> => act(async () => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, ...init }))
  await new Promise((r) => requestAnimationFrame(() => r(undefined))) // 拖动按帧处理
})
/** 台架里没有布局:每行 36 高、每格 100 宽,行列按先后排;滚动位置没有上限,钉在 0,免得拖到边上一直滚。 */
const layOut = (): void => {
  Object.defineProperty(host().querySelector('.amx-db-scroll')!, 'scrollLeft', { get: () => 0, set: () => {} })
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const line = this.closest('.amx-db-row[data-slot]'), y = line ? [...host().querySelectorAll('.amx-db-row[data-slot]')].indexOf(line) * 36 : 0
    const box = this.closest('[data-gcol]'), x = box ? [...box.parentElement!.children].indexOf(box) * 100 : 0
    return new DOMRect(x, y, box ? 100 : 1000, line ? 36 : 400)
  })
}
/** 第几行第几格的正中。 */
const spot = (r: number, c: number): PointerEventInit => ({ clientX: c * 100 + 50, clientY: r * 36 + 18 })
const view = (v: Record<string, unknown>): Partial<DbFile> => ({ views: [{ id: 'v', name: 'V', type: 'table', ...v }] }) as never

describe('only the cells that were picked', () => {
  it('pastes on the ticked rows, says what was left out and adds no rows', async () => {
    await mount(); await tick('r1'); await tick('r3')
    await clip('paste', { 'text/plain': 'p\nq\nz' })
    expect([col('a'), data().rows.length]).toEqual([['p', 't2', 'q'], 3])
    expect(toasts()).toHaveLength(1)
    await clip('paste', { 'text/plain': '9' })
    expect(col('a')).toEqual(['9', 't2', '9'])
  })
  it('falls back to the cell it started from when a row or a column comes into the block', async () => {
    await mount(); await pressCell(inner('r1', 'a')); await pressCell(inner('r3', 'n'), { shiftKey: true })
    await alter((d) => ({ ...d, rows: [d.rows[0], { id: 'new', cells: { a: 'n' } }, ...d.rows.slice(1)] }))
    expect((await clip('copy'))['text/plain']).toBe('t1')
    await pressCell(inner('r1', 'a')); await pressCell(inner('r3', 'n'), { shiftKey: true })
    await alter((d) => ({ ...d, columns: [d.columns[0], { id: 'x', name: 'X', type: 'text' }, ...d.columns.slice(1)] }))
    expect((await clip('copy'))['text/plain']).toBe('t1')
    await alter((d) => ({ ...d, rows: d.rows.filter((r) => r.id !== 'r1') }))
    expect((await clip('copy'))['text/plain']).toBeUndefined()
  })
  it('stops a fill when the rows change order on the way', async () => {
    await mount()
    await pressCell(inner('r1', 'n'))
    const knob = host().querySelector('.amx-db-fillhandle')!
    layOut()
    await pointer('pointerdown', knob, spot(0, 2)); await pointer('pointermove', document, spot(2, 2))
    await alter((d) => ({ ...d, rows: [...d.rows].reverse() }))
    await pointer('pointerup', document)
    expect(col('n')).toEqual([3, 2, 1])
    await pointer('pointerdown', knob, spot(0, 2)); await pointer('pointermove', document, spot(2, 2))
    await alter((d) => ({ ...d, rows: d.rows.filter((r) => r.id !== 'r3') }))
    await pointer('pointerup', document)
    expect(col('n')).toEqual([2, 1])
  })
  it('fills down to the row where the button is let go', async () => {
    await mount(); await pressCell(inner('r1', 'n')); layOut()
    await pointer('pointerdown', host().querySelector('.amx-db-fillhandle')!, spot(0, 2)); await pointer('pointermove', document, spot(1, 2)); await pointer('pointerup', document, spot(1, 2))
    expect(col('n')).toEqual([1, 1, 3])
    act(() => { undoDb(REF) }); expect(col('n')).toEqual([1, 2, 3])
  })
  it('selects only the first cell when the pasted rows are sorted apart', async () => {
    await mount(table(view({ sorts: [{ colId: 'n', dir: 'asc' }] })))
    await pressCell(inner('r1', 'n'))
    await clip('paste', { 'text/plain': '1\n9' })
    expect(col('n')).toEqual([1, 9, 3])
    expect((await clip('copy'))['text/plain']).toBe('1')
    await pressCell(inner('r1', 'n')); await clip('paste', { 'text/plain': '1\n2' })
    expect((await clip('copy'))['text/plain']).toBe('1\n2')
  })
  it('writes nothing and says why when two rows share an ID', async () => {
    const db = table(); db.rows = [db.rows[0], { ...db.rows[1], id: 'r1' }, db.rows[2]]
    await mount(db); const before = data()
    await pressCell(inner('r3', 'a')); await clip('paste', { 'text/plain': 'p\nq' }); await key('Delete')
    await tick('r3'); await key('Delete')
    expect(data()).toBe(before)
    expect(said()).toMatch(/编号|same ID/)
  })
})

describe('rows added by a paste', () => {
  it('start like a row added by hand: with the filter and the group they were pasted into', async () => {
    await mount(table(view({ groupBy: 's', filters: [{ colId: 'ok', op: 'checked' }] })))
    await alter((d) => ({ ...d, rows: d.rows.map((r) => ({ ...r, cells: { ...r.cells, ok: true } })) }))
    await pressCell(inner('r2', 'a')); await clip('paste', { 'text/plain': 'p\nq' })
    expect(data().rows).toHaveLength(4)
    expect(data().rows[3].cells).toMatchObject({ a: 'q', s: 'B', ok: true })
  })
  it('are not added, nor any choice, when not one cell fits', async () => {
    await mount(); const before = data()
    await pressCell(inner('r3', 'n')); await clip('paste', { 'text/plain': 'abc\ndef' })
    expect(data()).toBe(before)
    expect(said()).toContain('2')
  })
})

describe('ticked rows and the keyboard', () => {
  it('Delete removes them like the button does, in one step that Undo brings back', async () => {
    for (const k of ['Delete', 'Backspace']) {
      await mount(); await tick('r1'); await tick('r3'); await key(k)
      expect(data().rows.map((r) => r.id)).toEqual(['r2'])
      act(() => { undoDb(REF) })
      expect(data().rows).toHaveLength(3)
      await act(async () => { root?.unmount() })
    }
  })
  it('leaves Cmd+D alone and measures Shift from the row clicked last', async () => {
    await mount(table({ rows: [1, 2, 3, 4, 5].map((i) => ({ id: `r${i}`, cells: { a: `t${i}` } })) } as never)); const before = data()
    await tick('r1'); await tick('r4')
    expect(await key('d', { metaKey: true })).toBe(false)
    expect(data()).toBe(before)
    await tick('r5', { shiftKey: true })
    expect(checked()).toEqual(['r1', 'r4', 'r5'])
  })
  it('says so when the Undo of a message has nothing left to undo', async () => {
    await mount(); await tick('r1'); await key('Delete')
    const undo = toasts()[0].action!
    act(() => { undoDb(REF) })
    act(() => { undo.run() })
    expect(data().rows).toHaveLength(3)
    expect(said()).toMatch(/已经撤销过了|already/)
  })
})

describe('letters and focus', () => {
  const compose = (type: string): Promise<void> => act(async () => { grid().dispatchEvent(new Event(type)); await new Promise((r) => setTimeout(r, 1)) })
  it('text still being composed goes to the cell it was started in, and the focus stays where the user went', async () => {
    await mount(); await pressCell(inner('r1', 'a'))
    await compose('compositionstart'); grid().value = '你'
    await pressCell(inner('r2', 'a'))
    await compose('compositionend')
    expect([col('a'), at(), editor()]).toEqual([['你', 't2', 't3'], 'r2 a', null])
    await compose('compositionstart'); grid().value = '好'
    const prose = document.getElementById('prose')!
    await act(async () => { prose.focus() }); await compose('compositionend')
    expect([col('a')[1], document.activeElement === prose, editor()]).toEqual(['好', true, null])
  })
  it('Shift and a press always extend, also back onto the first cell or onto a link', async () => {
    const db = table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, { id: 'u', name: 'Link', type: 'url' }], rows: [1, 2].map((i) => ({ id: `r${i}`, cells: { a: `t${i}`, u: 'https://example.com' } })) } as never)
    await mount(db); await pressCell(inner('r1', 'a')); await pressCell(inner('r1', 'a'), { shiftKey: true })
    expect(editor()).toBeNull()
    await pressCell(cell('r2', 'u').querySelector('a') ?? inner('r2', 'u'), { shiftKey: true })
    expect((await clip('copy'))['text/plain'].split('\n')).toHaveLength(2)
  })
  it('a person cell saves once on Enter or Tab and not at all on Escape', async () => {
    const db = (): DbFile => table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, { id: 'p', name: 'Who', type: 'person' }], rows: [1, 2].map((i) => ({ id: `r${i}`, cells: { a: `t${i}`, p: 'Ann' } })) } as never)
    const type = (el: HTMLInputElement, v: string): Promise<void> => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await mount(db())
    const field = (r: string): HTMLInputElement => cell(r, 'p').querySelector('input')!
    await pressCell(field('r1')); await key('Enter'); expect(document.activeElement).toBe(field('r1'))
    await type(field('r1'), 'B'); await type(field('r1'), 'Bo'); await key('Escape'); await frame()
    expect([col('p'), field('r1').value, at()]).toEqual([['Ann', 'Ann'], 'Ann', 'r1 p'])
    await key('Enter'); await type(field('r1'), 'B'); await type(field('r1'), 'Bo'); await key('Enter'); await frame()
    expect([col('p'), at()]).toEqual([['Bo', 'Ann'], 'r2 p'])
    act(() => { undoDb(REF) }); expect([col('p'), undoDb(REF)]).toEqual([['Ann', 'Ann'], null])
  })
  it('dragging in a person field that is already selected picks its text, not more cells', async () => {
    await mount(table({ columns: [{ id: 'p', name: 'Who', type: 'person' }, { id: 'a', name: 'Title', type: 'text' }], rows: [1, 2].map((i) => ({ id: `r${i}`, cells: { a: `t${i}`, p: `P${i}` } })) } as never))
    const field = cell('r1', 'p').querySelector('input')!, sweep = async (): Promise<string> => {
      await pointer('pointerdown', field, spot(0, 1)); await pointer('pointermove', document, spot(1, 2)); await pointer('pointerup', document, spot(1, 2))
      return (await clip('copy'))['text/plain']
    }
    await pressCell(field); layOut()
    expect(await sweep()).toBe('P1')
    await pressCell(inner('r2', 'a')); expect(await sweep()).toBe('P1\tt1\nP2\tt2')
  })
  it('Tab while editing saves and selects the next cell; on the last one it goes on below the rows', async () => {
    await mount(table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, { id: 'n', name: 'Num', type: 'number' }] } as never))
    await pressCell(inner('r3', 'a')); await land(grid(), 'x')
    expect(await key('Tab', {}, editor()!)).toBe(true); await frame()
    expect([col('a')[2], at(), editor()]).toEqual(['x', 'r3 n', null])
    await key('Enter')
    await key('Tab', {}, editor()!)
    expect((document.activeElement as HTMLElement).className).toBe('amx-db-addrow')
  })
  it('after Cmd+A, typing changes the cell that was selected before', async () => {
    await mount(); await pressCell(inner('r2', 'a')); await key('a', { metaKey: true })
    await land(grid(), 'x'); await key('Enter', {}, editor()!)
    expect(col('a')).toEqual(['t1', 'x', 't3'])
  })
  it('keeps selection shortcuts away while a menu is open, and starts the menu on its first item', async () => {
    await mount(); await tick('r1'); const before = data()
    await act(async () => { host().querySelector<HTMLElement>('[data-bulk="edit"]')!.click() })
    expect((document.activeElement as HTMLElement).dataset.bulkCol).toBeTruthy()
    await key('Delete', {}, grid()); await clip('paste', { 'text/plain': 'z' }); await clip('cut')
    expect(data()).toBe(before)
    await key('Escape'); expect(document.querySelector('.amx-db-pop')).toBeNull()
    expect(checked()).toEqual(['r1'])
  })
  it('closes a multi choice menu on the second press outside, but not a single choice one', async () => {
    const tags = { id: 't', name: 'Tags', type: 'multiselect', options: ['x'] }
    await mount(table({ columns: [...table().columns, tags] } as never))
    for (const [c, left] of [['s', true], ['t', false]] as const) {
      await pressCell(inner('r1', c)); await pressCell(inner('r1', c))
      const shade = document.querySelector('.amx-db-popwrap')!
      await act(async () => { shade.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 })) })
      expect(!!document.querySelector('.amx-db-popwrap')).toBe(left)
      if (left) await act(async () => { shade.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 })) })
    }
  })
  it('gives up a drag on Escape, on a lost pointer and when the button was let go outside', async () => {
    await mount()
    layOut()
    for (const stop of [() => key('Escape'), () => pointer('pointercancel', document), () => pointer('pointermove', document, { buttons: 0 }), () => act(async () => { window.dispatchEvent(new Event('blur')) })]) {
      await pressCell(inner('r1', 'a'))
      await pointer('pointerdown', inner('r2', 'a'), spot(1, 1)); await pointer('pointermove', document, { pointerId: 2, ...spot(2, 2) })
      expect(at()).toBe('r2 a')
      await pointer('pointermove', document, spot(2, 2))
      expect((await clip('copy'))['text/plain']).toBe('t2\t2\nt3\t3')
      await stop()
      expect((await clip('copy'))['text/plain']).toBe('t2')
      await pointer('pointermove', document, spot(2, 2)); expect((await clip('copy'))['text/plain']).toBe('t2')
    }
  })
  it('Tab from outside selects the first cell and names it; without a selection letters go nowhere', async () => {
    await mount()
    await act(async () => { grid().focus() })
    const e = new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'x' })
    grid().dispatchEvent(e); expect(e.defaultPrevented).toBe(true)
    await act(async () => {
      host().querySelector<HTMLElement>('.amx-db-thbtn')!.focus()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      row('r1').querySelector<HTMLElement>('.amx-db-rowcheck')!.focus()
    })
    expect(at()).toBe('r1 a')
    await key('ArrowRight')
    expect(grid().getAttribute('aria-label')).toMatch(/Num.*t1.*1/)
  })
})

describe('controls that act on the first press', () => {
  it('action buttons in a read-only table', async () => {
    const { ACTIONS_COL_ID } = await import('./DatabaseEmbed')
    await mount(table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, { id: ACTIONS_COL_ID, name: '', type: 'text' }] } as never), { readOnly: true, cellMeta: { r1: { [ACTIONS_COL_ID]: { actions: [{ act: 'go', label: 'Go' }] } } } })
    const heard = vi.fn()
    host().addEventListener('click', (e) => heard((e.target as HTMLElement).textContent))
    await pressCell(host().querySelector('.amx-db-actbtn')!)
    expect(heard).toHaveBeenCalledWith('Go')
  })
  it('Enter opens the picker of a linked cell, not one of the links in it', async () => {
    const link = { id: 'l', name: 'Rel', type: 'rowlink', refDb: REF, multiple: true }
    await mount(table({ columns: [{ id: 'a', name: 'Title', type: 'text' }, link], rows: [{ id: 'r1', cells: { a: 't1', l: ['r2'] } }, { id: 'r2', cells: { a: 't2' } }] } as never))
    await pressCell(cell('r1', 'l')); await key('Enter')
    expect([document.querySelectorAll('.amx-db-pop').length, data().rows[0].cells.l]).toEqual([1, ['r2']])
  })
  it('a bulk edit whose column changed type meanwhile goes back to the list and writes nothing', async () => {
    await mount(); await tick('r1')
    await act(async () => { host().querySelector<HTMLElement>('[data-bulk="edit"]')!.click() })
    await act(async () => { document.querySelector<HTMLElement>('[data-bulk-col="s"]')!.click() })
    await alter((d) => ({ ...d, columns: d.columns.map((c) => (c.id === 's' ? { ...c, type: 'text' } : c)) }))
    expect([document.querySelector('[data-bulk-option]'), !!document.querySelector('[data-bulk-col="s"]')]).toEqual([null, true])
  })
})

describe('notes shown as a table', () => {
  let dir = ''
  const notes = async (type: string, inMemory = false): Promise<HTMLElement[]> => {
    usePageStore.setState({ vaultRoot: '/v' })
    dir = inMemory ? 'mem' : type // 没落盘的改动按路径记着,换个文件夹才不会带进下一条
    disk.fm = { [`${dir}/a.md`]: { k: { deep: 1 } }, [`${dir}/b.md`]: { k: 'old' } }
    await act(async () => { await useNoteViewStore.getState().load(dir) })
    const db = { version: 2, name: 'N', source: { kind: 'notes', folder: dir }, columns: [{ id: 'title', name: 'Note', type: 'page' }, { id: 'k', name: 'k', type }], rows: [] } as never
    await mount(db, inMemory ? { db, target: undefined } : {})
    await frame()
    return [...host().querySelectorAll<HTMLElement>('.amx-db-row[data-row]')]
  }
  const props = (): unknown[] => useNoteViewStore.getState().folders[dir].props.map((p) => p.fm.k)
  it.each(['number', 'checkbox'])('does not wipe a property that a %s column shows as blank', async (type) => {
    await notes(type)
    await act(async () => { host().querySelectorAll<HTMLElement>('.amx-db-thbtn')[1].click() })
    await key('Escape', {}, document.querySelector('.amx-db-pop')!); await key('Delete')
    expect(props()).toEqual([{ deep: 1 }, undefined])
    expect(said()).toContain('1')
  })
  it('kept in memory: writes no property, deletes no note, records nothing', async () => {
    const rows = await notes('text', true), ask = vi.fn(() => true), del = vi.spyOn(useNoteViewStore.getState(), 'deleteNotes')
    vi.stubGlobal('confirm', ask)
    if (rows.length) {
      await act(async () => { host().querySelectorAll<HTMLElement>('.amx-db-thbtn')[1].click() })
      await key('Escape', {}, document.querySelector('.amx-db-pop')!); await key('Delete'); await clip('paste', { 'text/plain': 'z' })
      await act(async () => { rows[0].querySelector<HTMLElement>('.amx-db-rowcheck')!.click() }); await key('Delete')
    }
    expect([rows.length > 0, props(), del.mock.calls.length, ask.mock.calls.length, undoDb(REF)]).toEqual([true, [{ deep: 1 }, 'old'], 0, 0, null])
  })
})
