// @vitest-environment happy-dom
/** 在真的表格上动手、按 ⌘Z,核对存下来的表和笔记属性。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'

const disk = vi.hoisted(() => ({ files: {} as Record<string, unknown>, fm: {} as Record<string, Record<string, unknown>> }))
const wrote = vi.hoisted(() => [] as unknown[])
vi.mock('../../api', () => ({ amadeus: {
  readDatabase: async (_: string, ref: string) => ({ status: 'ok', path: ref, data: structuredClone(disk.files[ref]), version: 'v1' }),
  listPageProps: async () => Object.entries(disk.fm).map(([path, fm]) => ({ path, title: path, fm: structuredClone(fm) })),
  setPageFrontmatter: async (_: string, patch: unknown) => { wrote.push(patch) },
} }))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { useNoteViewStore, flushNoteViewProps } = await import('../../store/noteViewStore')
const { usePageStore } = await import('../../store/pageStore')
const { undoDb, redoDb, undoGroup, mutateWithUndo, forgetUndo } = await import('../../store/dbUndo')
const { mutateLinked, setNoteCell } = await import('./undoableEdits')
const { useNotifications } = await import('../../../stores/notificationStore')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const table = (over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T', columns: [{ id: 'a', name: '标题', type: 'text' }, { id: 'done', name: '好了', type: 'checkbox' }],
  rows: [{ id: 'r1', cells: { a: '一' } }, { id: 'r2', cells: { a: '二' } }], ...over,
} as unknown as DbFile)
const put = (files: Record<string, DbFile>): void => useDbStore.setState({ entries: Object.fromEntries(Object.entries(files).map(([ref, data]) => [ref, { status: 'ok', path: ref, data }])) } as never)
const data = (ref = 'x.db'): DbFile => useDbStore.getState().entries[ref]!.data as DbFile
const ids = (ref = 'x.db'): string => data(ref).rows.map((r) => r.id).join(' ')

let root: Root | null = null
const host = (): HTMLElement => document.getElementById('host')!
const frame = (): Promise<void> => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(undefined))) })
async function mount(): Promise<void> {
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(host())
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: 'x.db', pagePath: 'n.md' })) })
}
const key = (el: Element, init: KeyboardEventInit): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => { el.dispatchEvent(e) })
  return e
}
const toasts = () => { const s = useNotifications.getState(); return [...s.items, ...s.queue] }
const undoKey = { key: 'z', metaKey: true }

beforeEach(async () => {
  await act(async () => { root?.unmount() }); root = null
  useDbStore.setState((s) => ({ gen: s.gen + 1, entries: {} })) // 换库 = 撤销记录清空
  useNotifications.setState({ items: [], queue: [] })
})

describe('⌘Z', () => {
  it('删行不问,焦点留在表里,紧接着 ⌘Z 拿回来,⇧⌘Z 再删', async () => {
    put({ 'x.db': table() }); await mount()
    const del = host().querySelector<HTMLElement>('[data-row="r1"] .amx-db-rowdel')!
    act(() => { del.focus(); del.click() })
    await frame()
    expect(ids()).toBe('r2')
    const table0 = host().querySelector('.amx-db')!
    expect(document.activeElement).toBe(table0)
    expect(key(document.activeElement!, undoKey).defaultPrevented).toBe(true)
    expect(ids()).toBe('r1 r2')
    await frame()
    key(document.activeElement!, { key: 'Z', metaKey: true, shiftKey: true })
    expect(ids()).toBe('r2')
  })
  it('正在格子里打字归输入框;勾选框上归表格;没有可撤的放行', async () => {
    put({ 'x.db': table() }); await mount()
    const box = host().querySelector<HTMLInputElement>('[data-row="r1"] .amx-db-checkbox')!
    expect(key(box, undoKey).defaultPrevented).toBe(false)
    act(() => { box.click() })
    expect(data().rows[0].cells.done).toBe(true)
    act(() => { host().querySelector<HTMLElement>('.amx-db-value-display')!.click() })
    expect(key(host().querySelector('.amx-db-input')!, undoKey).defaultPrevented).toBe(false)
    expect(data().rows[0].cells.done).toBe(true)
    expect(key(box, undoKey).defaultPrevented).toBe(true)
    expect(data().rows[0].cells.done).toBeUndefined()
  })
  it('提示条上的撤销只退自己那一步,别处改过的那一处跳过并说一声', async () => {
    put({ 'x.db': table() }); await mount()
    act(() => { host().querySelector<HTMLElement>('[data-row="r1"] .amx-db-rowdel')!.click() })
    act(() => { mutateWithUndo('x.db', (d) => ({ ...d, rows: d.rows.map((r) => ({ ...r, cells: { ...r.cells, a: '改' } })) })) })
    const toast = toasts().find((n) => n.action)!
    act(() => { toast.action!.run() })
    expect(data().rows.map((r) => r.cells.a)).toEqual(['一', '改'])
    act(() => { useDbStore.getState().mutate('x.db', (d) => ({ ...d, rows: d.rows.map((r) => (r.id === 'r2' ? { ...r, cells: { a: '别处' } } : r)) })) })
    key(host().querySelector('.amx-db-rowdel')!, undoKey)
    expect(data().rows[1].cells.a).toBe('别处')
    expect(toasts().some((n) => !n.action && n.text.includes('1'))).toBe(true)
  })
})

describe('改的是另一张表', () => {
  const link = (add: string) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.map((r) => (r.id === 'r1' ? { ...r, cells: { ...r.cells, a: add } } : r)) })
  it('目标表在手里:和本表的改动合成一步', () => {
    put({ 'x.db': table(), 'y.db': table() })
    undoGroup('x.db', undefined, () => { mutateLinked('y.db', 'x.db', link('连上')); mutateWithUndo('x.db', link('本表')) })
    expect([data('y.db').rows[0].cells.a, data().rows[0].cells.a]).toEqual(['连上', '本表'])
    expect(undoDb('y.db')).toBeNull()
    expect(undoDb('x.db')).toMatchObject({ done: 2, skipped: 0 })
    expect([data('y.db').rows[0].cells.a, data().rows[0].cells.a]).toEqual(['一', '一'])
  })
  it('目标表要现读:晚到的那一步仍记在本表名下', async () => {
    put({ 'x.db': table() }); disk.files['late.db'] = table()
    undoGroup('x.db', undefined, () => { mutateLinked('late.db', 'x.db', link('连上')); mutateWithUndo('x.db', link('本表')) })
    await vi.waitFor(() => expect(data('late.db').rows[0].cells.a).toBe('连上'))
    undoDb('x.db')
    expect([data('late.db').rows[0].cells.a, data().rows[0].cells.a]).toEqual(['一', '本表'])
  })
  it('目标表那一格又被别处改了:不覆盖', () => {
    put({ 'x.db': table(), 'y.db': table() })
    mutateLinked('y.db', 'x.db', link('连上'))
    useDbStore.getState().mutate('y.db', link('别处'))
    expect(undoDb('x.db')).toMatchObject({ done: 0, skipped: 1 })
    expect(data('y.db').rows[0].cells.a).toBe('别处')
  })
})

describe('笔记视图', () => {
  const fm = (path = 'n1.md'): Record<string, unknown> => useNoteViewStore.getState().folders.F.props.find((p) => p.path === path)!.fm
  beforeEach(() => {
    usePageStore.setState({ vaultRoot: '/vault' } as never)
    disk.fm = { 'n1.md': { 天数: '12 天' }, 'n2.md': {} }
    useNoteViewStore.setState({ folders: { F: { status: 'ok', props: Object.entries(disk.fm).map(([path, f]) => ({ path, title: path, fm: { ...f } })) } } } as never)
    put({ 'x.db': table({ columns: [{ id: '天数', name: '天数', type: 'number' }] } as never) })
  })
  it('改回去的是笔记里原来的字,不是格子里折算过的数', () => {
    setNoteCell('x.db', 'F', 'n1.md', '天数', 5, 'number'); setNoteCell('x.db', 'F', 'n2.md', '天数', 7, 'number')
    undoDb('x.db'); undoDb('x.db')
    expect([fm(), fm('n2.md')]).toEqual([{ 天数: '12 天' }, {}])
    redoDb('x.db')
    expect(fm()).toEqual({ 天数: 5 })
  })
  it('笔记里又被改过、笔记没了:不动', () => {
    setNoteCell('x.db', 'F', 'n1.md', '天数', 5, 'number'); setNoteCell('x.db', 'F', 'n2.md', '天数', 7, 'number')
    useNoteViewStore.setState((s) => ({ folders: { F: { ...s.folders.F, props: s.folders.F.props.filter((p) => p.path === 'n1.md').map((p) => ({ ...p, fm: { 天数: 99 } })) } } }))
    expect(undoDb('x.db')).toMatchObject({ done: 0, skipped: 1 })
    expect(undoDb('x.db')).toMatchObject({ done: 0, skipped: 1 })
    expect(fm()).toEqual({ 天数: 99 })
  })
  it('改属性名退不了:清掉记录,后面的 ⌘Z 不会退掉它前面那一步', () => {
    setNoteCell('x.db', 'F', 'n1.md', '天数', 5, 'number')
    forgetUndo('x.db')
    expect([undoDb('x.db'), fm()]).toEqual([null, { 天数: 5 }])
  })
  it('改属性名先把等着写的格子写完,旧键不会再被写回来', async () => {
    await flushNoteViewProps() // 上面几条还没写完的
    wrote.length = 0
    setNoteCell('x.db', 'F', 'n1.md', '天数', 5, 'number')
    await useNoteViewStore.getState().renameProp('F', '天数', '几天')
    expect(wrote).toEqual([{ 天数: 5 }, { 天数: undefined, 几天: 5 }])
  })
})
