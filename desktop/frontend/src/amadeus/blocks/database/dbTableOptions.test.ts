// @vitest-environment happy-dom
/** 在真的选项菜单里改名、合并、删除、排序,核对存下来的表。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'

vi.mock('../../api', () => ({ amadeus: { readDatabase: async () => ({ status: 'missing' }), listPageProps: async () => [{ path: 'a.md', title: 'a', fm: { s: '甲' } }] } }))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { useNoteViewStore } = await import('../../store/noteViewStore')
const { undoDb } = await import('../../store/dbUndo')
const { useNotifications } = await import('../../../stores/notificationStore')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const table = (over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T',
  columns: [{ id: 'a', name: '标题', type: 'text' }, { id: 's', name: '来源', type: 'select', options: ['甲', '乙', '丙'], optionColors: { 乙: 'red' } }],
  rows: [{ id: 'r1', cells: { a: '1', s: '乙' } }, { id: 'r2', cells: { a: '2', s: '乙' } }, { id: 'r3', cells: { a: '3', s: '野' } }, { id: 'r4', cells: { a: '4' } }], ...over,
} as unknown as DbFile)
const put = (data: DbFile): void => useDbStore.setState({ entries: { 'x.db': { status: 'ok', path: 'x.db', data } } } as never)
const data = (): DbFile => useDbStore.getState().entries['x.db']!.data as DbFile
const col = () => data().columns[1]
const cells = (): unknown[] => data().rows.map((r) => r.cells.s)

let root: Root | null = null
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel)
const click = (el: Element | null | undefined): void => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click() }) }
async function open(row = 'r1'): Promise<void> {
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(document.getElementById('host')!)
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: 'x.db', pagePath: 'n.md' })) })
  click($(`[data-row="${row}"] .amx-db-cellbtn`))
}
const more = (name: string): void => click($(`[data-option="${name}"] .amx-db-opt-more`))
function rename(to: string): void {
  const input = $<HTMLInputElement>('.amx-db-type-menu .amx-db-pop-input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, to)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}
const toastTexts = () => { const s = useNotifications.getState(); return [...s.items, ...s.queue].map((x) => x.text) }

beforeEach(async () => {
  await act(async () => { root?.unmount() }); root = null
  useDbStore.setState((s) => ({ gen: s.gen + 1, entries: {} }))
  useNotifications.setState({ items: [], queue: [] })
})

describe('选项菜单', () => {
  it('改名:选项、颜色、填过的格子一起改,一步退回', async () => {
    put(table()); await open()
    more('乙'); rename('朋友')
    expect(col()).toMatchObject({ options: ['甲', '朋友', '丙'], optionColors: { 朋友: 'red' } })
    expect(cells()).toEqual(['朋友', '朋友', '野', undefined])
    act(() => { undoDb('x.db') })
    expect(data()).toEqual(table())
  })
  it('改成已有的名字不会悄悄并过去', async () => {
    put(table()); await open()
    more('乙'); rename('甲')
    expect(data()).toEqual(table())
    expect($('.amx-db-opt-note')!.textContent).toContain('已经有「甲」了')
  })
  it('合并:格子改成另一项,这一项从列表里去掉,提示条能撤', async () => {
    put(table()); await open()
    more('乙'); click($('[data-act="merge"]'))
    expect($('.amx-db-opt-note')!.textContent).toBe('2 格会改成你选的这一项，「乙」从列表里去掉。')
    click($('[data-merge="丙"]'))
    expect(col().options).toEqual(['甲', '丙'])
    expect(cells()).toEqual(['丙', '丙', '野', undefined])
    expect(toastTexts()).toEqual(['「乙」并进了「丙」'])
    act(() => { undoDb('x.db') })
    expect(data()).toEqual(table())
  })
  it('删除:写明几格在用,格子里的字留着', async () => {
    put(table()); await open()
    more('乙')
    expect($('[data-act="delete"]')!.textContent).toContain('2 格在用')
    click($('[data-act="delete"]'))
    expect(col().options).toEqual(['甲', '丙'])
    expect(cells()).toEqual(['乙', '乙', '野', undefined])
    expect($('[data-option="乙"]')!.textContent).toContain('不在选项里')
  })
  it('格子里有、列表里没有的能加进来,也能改名', async () => {
    put(table()); await open('r3')
    expect($('[data-option="野"] .amx-db-opt-grip')).toBeNull()
    more('野'); click($('[data-act="add"]'))
    expect(col().options).toEqual(['甲', '乙', '丙', '野'])
    act(() => { undoDb('x.db') })
    rename('正')
    expect(col().options).toEqual(['甲', '乙', '丙', '正'])
    expect(cells()).toEqual(['乙', '乙', '正', undefined])
  })
  it('上下键排序', async () => {
    put(table()); await open()
    act(() => { $('[data-option="丙"] .amx-db-opt-grip')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    expect(col().options).toEqual(['甲', '丙', '乙'])
  })
  it('双击一项:第二下不会把格子又点开', async () => {
    put(table()); await open()
    const at = { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }
    act(() => { $('[data-option="甲"] .amx-db-opt')!.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 })) })
    expect(cells()[0]).toBe('甲')
    expect($('.amx-db-pop')).toBeNull()
    act(() => { $('[data-row="r1"] .amx-db-cellbtn')!.dispatchEvent(new MouseEvent('click', { ...at, detail: 2 })) })
    expect($('.amx-db-pop')).toBeNull()
    act(() => { $('[data-row="r2"] .amx-db-cellbtn')!.dispatchEvent(new MouseEvent('click', { ...at, clientY: 90, detail: 1 })) })
    expect($('.amx-db-pop')).not.toBeNull()
  })
  it('笔记视图不给改名和合并:格子在各篇笔记里', async () => {
    put(table({ source: { folder: 'F' }, rows: [], columns: [{ id: '__name', name: '名字', type: 'page' }, table().columns[1]] } as never))
    await act(async () => { await useNoteViewStore.getState().load('F') })
    await open('a.md')
    more('甲')
    expect($('.amx-db-type-menu .amx-db-pop-input')).toBeNull()
    expect($('[data-act="merge"]')).toBeNull()
    expect($('[data-act="delete"]')!.textContent).toContain('1 格在用')
  })
})
