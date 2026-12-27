// @vitest-environment happy-dom
/** 在真的表格上换列类型、改换不过去的格子,核对存下来的表。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'

const disk = vi.hoisted(() => ({ fm: {} as Record<string, Record<string, unknown>> }))
vi.mock('../../api', () => ({ amadeus: {
  readDatabase: async () => ({ status: 'missing' }),
  listPageProps: async () => Object.entries(disk.fm).map(([path, fm]) => ({ path, title: path, fm: structuredClone(fm) })),
  setPageFrontmatter: async () => {},
} }))
await import('./propertyTypes.builtins')
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { useNoteViewStore } = await import('../../store/noteViewStore')
const { undoDb } = await import('../../store/dbUndo')
const { useNotifications } = await import('../../../stores/notificationStore')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const table = (cells: unknown[], type = 'text', over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T', columns: [{ id: 'a', name: '标题', type: 'text' }, { id: 'v', name: '值', type }],
  rows: cells.map((v, i) => ({ id: `r${i + 1}`, cells: { a: `第${i + 1}行`, ...(v === undefined ? {} : { v }) } })), ...over,
} as unknown as DbFile)
const put = (data: DbFile): void => useDbStore.setState({ entries: { 'x.db': { status: 'ok', path: 'x.db', data } } } as never)
const data = (): DbFile => useDbStore.getState().entries['x.db']!.data as DbFile
const col = () => data().columns.find((c) => c.id === 'v')!
const values = (): unknown[] => data().rows.map((r) => r.cells.v)

let root: Root | null = null
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel)
async function mount(): Promise<void> {
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(document.getElementById('host')!)
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: 'x.db', pagePath: 'n.md' })) })
}
const click = (el: Element | null | undefined): void => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click() }) }
const button = (text: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('.amx-db-pop button')].find((b) => b.textContent!.trim() === text)
/** 打开「值」列的菜单,点一个类型。 */
function pickType(name: string): void {
  click([...document.querySelectorAll('.amx-db-thbtn')].find((b) => b.textContent!.includes('值')))
  click($('.amx-db-type-trigger'))
  click(button(name))
}
function type(cell: string, text: string): void {
  click($(`${cell} .amx-db-value-display`))
  const input = $<HTMLInputElement>(`${cell} .amx-db-input`)!
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}
const cellOf = (row: string): string => {
  const cells = document.querySelectorAll(`[data-row="${row}"] [data-db-cell]`)
  cells[1].setAttribute('data-t', row)
  return `[data-t="${row}"]`
}

beforeEach(async () => {
  await act(async () => { root?.unmount() }); root = null
  useDbStore.setState((s) => ({ gen: s.gen + 1, entries: {} }))
  useNotifications.setState({ items: [], queue: [] })
})

describe('换列类型', () => {
  it('每格都能换就直接换;撤销把类型和选项一起退回去', async () => {
    put(table(['甲', '乙', '甲'])); await mount()
    pickType('单选')
    expect(col()).toMatchObject({ type: 'select', options: ['甲', '乙'] })
    expect(values()).toEqual(['甲', '乙', '甲'])
    act(() => { undoDb('x.db') })
    expect(col()).toEqual({ id: 'v', name: '值', type: 'text' })
  })
  it('有换不过去的先看一眼:「先不换」什么都不动,点了才换,格子里的字留着、灰字画出来', async () => {
    put(table(['12', '不记得了', '30 分钟'])); await mount()
    pickType('数字')
    expect($('.amx-db-conv-head')!.textContent).toBe('3 格里 2 格能换，1 格换不过去')
    expect(col().type).toBe('text')
    click(button('先不换'))
    expect(col().type).toBe('text')
    click(button('数字')); click(button('换成数字'))
    expect(col().type).toBe('number')
    expect(values()).toEqual(['12', '不记得了', '30 分钟'])
    expect([...document.querySelectorAll('.amx-db-value .amx-db-kept')].map((e) => e.textContent)).toEqual(['不记得了'])
  })
  it('换多选:不开开关只改类型;开了「按逗号、顿号拆开」才改格子,一步退回', async () => {
    const before = ['红、蓝', '绿', undefined]
    put(table(before)); await mount()
    pickType('多选')
    click(button('换成多选'))
    expect(values()).toEqual(before)
    expect(col().options).toEqual(['红、蓝', '绿'])
    act(() => { undoDb('x.db') })
    pickType('多选')
    click($('.amx-db-conv-split'))
    expect([...document.querySelectorAll('.amx-db-conv-new .amx-db-chip')].map((e) => e.textContent)).toEqual(['红', '蓝', '绿'])
    click(button('换成多选'))
    expect(values()).toEqual([['红', '蓝'], ['绿'], undefined])
    expect(col().options).toEqual(['红', '蓝', '绿'])
    act(() => { undoDb('x.db') })
    expect(values()).toEqual(before)
    expect(col().type).toBe('text')
  })
  it('新选项太多先提醒', async () => {
    put(table(Array.from({ length: 51 }, (_, i) => `随手写的 ${i}`))); await mount()
    pickType('单选')
    expect($('.amx-db-conv-new [data-many]')!.textContent).toContain('更像是随便写的文字')
  })
  it('笔记视图:新选项从笔记里算,表文件不长出行;换不过去的字也用灰字画', async () => {
    disk.fm = { 'P/a.md': { v: '甲' }, 'P/b.md': { v: '说不清' } }
    put(table([], 'text', { source: { folder: 'P' }, columns: [{ id: '__name', name: '名字', type: 'page' }, { id: 'v', name: '值', type: 'text' }] } as never))
    await act(async () => { await useNoteViewStore.getState().load('P') })
    await mount()
    await act(async () => { await Promise.resolve() })
    pickType('单选')
    expect(col()).toMatchObject({ type: 'select', options: ['甲', '说不清'] })
    expect(data().rows).toEqual([])
    pickType('数字'); click(button('换成数字'))
    expect([...document.querySelectorAll('.amx-db-value .amx-db-kept')].map((e) => e.textContent)).toEqual(['甲', '说不清'])
  })
})

describe('换不过去的格子', () => {
  it('点开是原文,没改离开不动,清空就写空', async () => {
    put(table(['不记得了'], 'number')); await mount()
    const c = cellOf('r1')
    click($(`${c} .amx-db-value-display`))
    expect($<HTMLInputElement>(`${c} .amx-db-input`)!.value).toBe('不记得了')
    act(() => { $(`${c} .amx-db-input`)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(values()).toEqual(['不记得了'])
    type(c, '')
    expect('v' in data().rows[0].cells).toBe(false)
  })
  it('勾选列里留着字也能清掉', async () => {
    put(table(['也许'], 'checkbox')); await mount()
    click($('.amx-db-kept-clear'))
    expect(values()).toEqual([undefined])
  })
  it('数字格打字母:说一声,原值不动', async () => {
    put(table([7], 'number')); await mount()
    const c = cellOf('r1')
    type(c, '七')
    expect(values()).toEqual([7])
    expect($('.amx-db-cellhint')!.textContent).toBe('这里要填数字')
    type(c, '8')
    expect(values()).toEqual([8])
  })
})
