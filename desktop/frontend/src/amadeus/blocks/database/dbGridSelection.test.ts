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
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = null; vi.unstubAllGlobals() })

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
    expect((await clip('copy'))['text/plain']).toBe('1\n2\n3')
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
    expect((await clip('copy'))['text/plain'].split('\n')).toHaveLength(3)
    await act(async () => { host().querySelector<HTMLElement>('.amx-db-grouphead')!.click() })
    await key('a', { metaKey: true })
    expect((await clip('copy'))['text/plain'].split('\n')).toHaveLength(2)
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
