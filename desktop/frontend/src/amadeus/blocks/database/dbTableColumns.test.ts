// @vitest-environment happy-dom
/** 在真的列菜单里加列、复制列、冻结、改名,核对存下来的表。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'

vi.mock('../../api', () => ({ amadeus: { readDatabase: async () => ({ status: 'missing' }), listPageProps: async () => [{ path: 'a.md', title: 'a', fm: {} }] } }))
await import('./propertyTypes.builtins')
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { undoDb } = await import('../../store/dbUndo')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const table = (over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T', columns: [{ id: 'a', name: '标题', type: 'text' }, { id: 'b', name: '数', type: 'number' }],
  rows: [{ id: 'r1', cells: { a: '一', b: 3 } }, { id: 'r2', cells: { a: '二' } }],
  views: [{ id: 'v', name: '表', type: 'table' }, { id: 'f', name: '问卷', type: 'form' }], ...over,
} as unknown as DbFile)
const put = (data: DbFile): void => useDbStore.setState({ entries: { 'x.db': { status: 'ok', path: 'x.db', data } } } as never)
const data = (): DbFile => useDbStore.getState().entries['x.db']!.data as DbFile
const names = (): string => data().columns.map((c) => c.name).join(' ')

let root: Root | null = null
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel)
const click = (el: Element | null | undefined): void => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click() }) }
async function mount(): Promise<void> {
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(document.getElementById('host')!)
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: 'x.db', pagePath: 'n.md' })) })
}
const header = (name: string): void => click([...document.querySelectorAll('.amx-db-thbtn')].find((b) => b.textContent!.includes(name)))
const nameInput = (): HTMLInputElement => $<HTMLInputElement>('.amx-db-pop > .amx-db-pop-input')!
function typeName(name: string): void {
  act(() => { nameInput().value = name; nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}

beforeEach(async () => {
  await act(async () => { root?.unmount() }); root = null
  useDbStore.setState((s) => ({ gen: s.gen + 1, entries: {} }))
})

describe('加列', () => {
  it('点加号:列名已选中,接着打字、选类型;没进问卷', async () => {
    put(table()); await mount()
    click($('.amx-db-addcol'))
    expect(names()).toBe('标题 数 列 3')
    expect(document.activeElement).toBe(nameInput())
    expect(nameInput().selectionEnd! - nameInput().selectionStart!).toBe('列 3'.length)
    click([...document.querySelectorAll('.amx-db-pop .amx-db-opt')].find((b) => b.textContent === '单选'))
    expect(data().columns[2].type).toBe('select')
    typeName('来源')
    expect(names()).toBe('标题 数 来源')
    expect($('.amx-db-pop')).toBeNull()
    expect(data().views![1].hidden).toEqual([data().columns[2].id])
  })
  it('选了公式就换成完整的菜单,接着配置', async () => {
    put(table()); await mount()
    click($('.amx-db-addcol'))
    click([...document.querySelectorAll('.amx-db-pop .amx-db-opt')].find((b) => b.textContent === '更多类型'))
    click([...document.querySelectorAll('.amx-db-pop .amx-db-opt')].find((b) => b.textContent === '公式'))
    expect(data().columns[2].type).toBe('formula')
    expect($('[data-act="insert-left"]')).not.toBeNull()
  })
  it('左边插入,跟着起名;标题列只能往右插', async () => {
    put(table()); await mount()
    header('数'); click($('[data-act="insert-left"]'))
    typeName('中间')
    expect(names()).toBe('标题 中间 数')
    header('标题')
    expect($('[data-act="insert-left"]')).toBeNull()
    click($('[data-act="insert-right"]')); typeName('二')
    expect(names()).toBe('标题 二 中间 数')
  })
  it('笔记视图:新列的编号是没用过的属性名,插在对的位置;不给复制', async () => {
    put(table({ source: { folder: 'F' }, rows: [], columns: [{ id: '__name', name: '名字', type: 'page' }, { id: '属性', name: '属性', type: 'text' }] } as never)); await mount()
    header('属性')
    expect($('[data-act="copy"]')).toBeNull()
    click($('[data-act="insert-left"]'))
    expect(data().columns.map((c) => c.id)).toEqual(['__name', '属性2', '属性'])
    expect(document.activeElement).toBe(nameInput())
  })
})

describe('列菜单', () => {
  it('复制连数据,一步退回', async () => {
    put(table()); await mount()
    header('数'); click($('[data-act="copy"]'))
    const id = data().columns[2].id
    expect(names()).toBe('标题 数 数 副本')
    expect(data().rows.map((r) => r.cells[id])).toEqual([3, undefined])
    act(() => { undoDb('x.db') })
    expect(data()).toMatchObject(table({ views: data().views }))
  })
  it('冻结到这一列存进视图,再点取消', async () => {
    put(table()); await mount()
    header('数'); click($('[data-act="freeze"]'))
    expect(data().views![0].freezeCol).toBe('b')
    header('数')
    expect($('[data-act="freeze"]')!.textContent).toBe('取消冻结')
    click($('[data-act="freeze"]'))
    expect(data().views![0].freezeCol).toBeUndefined()
  })
  it('改列名,问卷上的题目还是原来的', async () => {
    put(table()); await mount()
    header('数'); typeName('分数')
    expect(names()).toBe('标题 分数')
    expect(data().views![1].form!.labels).toEqual({ b: '数' })
    act(() => { undoDb('x.db') })
    expect(names()).toBe('标题 数')
    expect(data().views![1].form?.labels).toBeUndefined()
  })
})

describe('记录页', () => {
  const openRecord = async (): Promise<void> => { put(table()); await mount(); await act(async () => { $('[data-row="r1"] .amx-db-rowopen')!.click() }) }
  const label = (name: string): HTMLElement => [...document.querySelectorAll<HTMLElement>('button.amx-db-rowed-label')].find((b) => b.textContent!.includes(name))!
  it('点属性名打开同一个列菜单:改名、在视图里隐藏,记录不关', async () => {
    await openRecord()
    click(label('数'))
    expect($('[data-act="insert-left"]')).toBeNull()
    typeName('分数')
    expect(names()).toBe('标题 分数')
    click($('[data-act="hide"]'))
    expect(data().views![0].hidden).toEqual(['b'])
    expect(label('分数')).toBeTruthy()
  })
  it('文本属性 Shift+回车换行,回车写入;表格里照旧', async () => {
    put(table({ columns: [...table().columns, { id: 't', name: '备注', type: 'text' }] } as never)); await mount()
    await act(async () => { $('[data-row="r1"] .amx-db-rowopen')!.click() })
    const cell = $('.amx-db-peek [data-db-cell="t"]')!
    click(cell.querySelector('.amx-db-value-display'))
    const box = cell.querySelector('textarea')!
    const press = (init: KeyboardEventInit): boolean => { const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }); act(() => { box.dispatchEvent(e) }); return e.defaultPrevented }
    expect(press({ key: 'Enter', shiftKey: true })).toBe(false)
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, '上\n下')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(press({ key: 'Enter' })).toBe(true)
    expect(data().rows[0].cells.t).toBe('上\n下')
  })
})
