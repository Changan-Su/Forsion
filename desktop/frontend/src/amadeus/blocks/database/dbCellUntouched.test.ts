// @vitest-environment happy-dom
/** 打开一格、内容没改就离开,盘上的原值必须一字不动。
 *
 *  换列类型只改 column.type,格子里留着原值,输入框里显示的是折算后的文字(数字列里的「abc」显示为空)。
 *  折算后的文字不能当成用户输入写回去,否则点一下格子就丢数据。
 *  「不写」断言的是 entries 里的 data 引用没变:写回一个相等的值也算写。
 *  ponytail: 用 createElement 而非 JSX,免为一个用例把 vitest include 扩到 .tsx。 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { CellValue, ColumnType, DbFile } from '@amadeus-shared/db/schema'

vi.mock('../../api', () => ({ amadeus: {} }))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { pressCell } = await import('./gridTestKit')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const REF = 'x.db'
let root: Root | null = null
const host = (): HTMLElement => document.getElementById('host')!
const cell = (col = 'c1'): HTMLElement => host().querySelector<HTMLElement>(`[data-db-cell="${col}"]`)!
const input = (): HTMLInputElement => host().querySelector<HTMLInputElement>('.amx-db-input')!
const data = (): DbFile => useDbStore.getState().entries[REF]!.data as DbFile
const raw = (col = 'c1'): CellValue | undefined => data().rows[0].cells[col]

async function mount(cells: Record<string, CellValue>, types: ColumnType[]): Promise<void> {
  const db = {
    version: 1, name: 'T',
    columns: types.map((type, i) => ({ id: `c${i + 1}`, name: `列${i + 1}`, type })),
    rows: [{ id: 'r1', cells }],
  } as unknown as DbFile
  useDbStore.setState({ entries: { [REF]: { status: 'ok', path: REF, data: db } } })
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(host())
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: REF, pagePath: 'n.md' })) })
}
const retype = (type: ColumnType): Promise<void> => act(async () => {
  useDbStore.getState().mutate(REF, (d) => ({ ...d, columns: d.columns.map((c) => c.id === 'c1' ? { ...c, type } : c) }))
})
/** 点一下选中,再点一下编辑。 */
const open = async (col = 'c1'): Promise<void> => {
  const el = cell(col).querySelector<HTMLElement>('.amx-db-value-display')!
  await pressCell(el)
  expect(input()).toBeNull()
  await pressCell(el)
  await act(async () => { input()?.focus() })
}
const blur = (): Promise<void> => act(async () => { input().blur() })
const press = (el: HTMLElement, key: string): Promise<void> => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
})
/** 受控 input 的真打字:走原生 setter + input 事件,React 的 onChange 才会触发。 */
const type = (value: string): Promise<void> => act(async () => {
  const el = input()
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
  el.selectionStart = el.selectionEnd = value.length
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(async () => { await act(async () => { root?.unmount() }); root = null })

describe('没改内容就离开:不写', () => {
  const cases: [string, CellValue, ColumnType, ColumnType][] = [
    ['文本「abc」→ 数字', 'abc', 'text', 'number'],
    ['文本「12abc」→ 数字', '12abc', 'text', 'number'],
    ['多选 → 文本', ['甲', '乙'], 'multiselect', 'text'],
    ['勾选 → 文本', true, 'checkbox', 'text'],
    ['文本里认不出的日期 → 旧日期列', '下周三', 'text', 'date'],
    ['带时刻的日期串 → 旧日期列', '2026-09-01T10:00', 'text', 'date'],
    ['数字 → 文本', 42, 'number', 'text'],
    ['没写协议的网址 → 网址列', 'example.com/a', 'text', 'url'],
    ['首尾有空格的文字 → 网址列', ' https://a.example ', 'text', 'url'],
  ]
  for (const [name, value, from, to] of cases) {
    it(`${name}:点开再点别处,原值不变,换回去还在`, async () => {
      await mount({ c1: value }, [from])
      const shown = cell().innerHTML
      await retype(to)
      const before = data()
      await open()
      expect(input()).toBeTruthy()
      await blur()
      expect(raw()).toEqual(value)
      expect(data()).toBe(before)
      await retype(from)
      expect(raw()).toEqual(value)
      expect(cell().innerHTML).toBe(shown)
    })
  }

  it('Enter 离开不写', async () => {
    await mount({ c1: 'abc' }, ['number'])
    const before = data()
    await open()
    await press(input(), 'Enter')
    expect(data()).toBe(before)
  })

  it('连按 Tab 走过一整行,每格原值不变', async () => {
    const cells = { c1: 'abc', c2: ['甲', '乙'], c3: '下周三', c4: 'example.com' }
    await mount(cells, ['number', 'text', 'date', 'url'])
    const before = data()
    await open()
    for (const col of ['c1', 'c2', 'c3', 'c4']) {
      expect(cell(col).contains(input())).toBe(true)
      await press(input(), 'Tab')
      expect(input()).toBeNull() // 下一格只是选中,回车才进去
      if (col !== 'c4') await press(document.activeElement as HTMLElement, 'Enter')
    }
    expect(data()).toBe(before)
    expect(raw('c2')).toEqual(['甲', '乙'])
  })

  it('编辑中整张表被卸载不写', async () => {
    await mount({ c1: 'abc' }, ['number'])
    const before = data()
    await open()
    await act(async () => { root!.unmount() })
    root = null
    expect(data()).toBe(before)
  })

  it('改了又改回原样不写', async () => {
    await mount({ c1: '12abc' }, ['number'])
    const before = data()
    await open()
    await type('128')
    await type('12')
    await blur()
    expect(data()).toBe(before)
  })

  it('打开期间别处改了这一格,没动过的草稿不盖回去', async () => {
    await mount({ c1: '旧' }, ['text'])
    await open()
    await act(async () => { useDbStore.getState().mutate(REF, (d) => ({ ...d, rows: [{ ...d.rows[0], cells: { c1: '新' } }] })) })
    await blur()
    expect(raw()).toBe('新')
  })
})

describe('改了内容:照旧写', () => {
  it('改成别的数字', async () => {
    await mount({ c1: '12abc' }, ['number'])
    await open(); await type('15'); await blur()
    expect(raw()).toBe(15)
  })
  it('多选换成文本后追加文字', async () => {
    await mount({ c1: ['甲', '乙'] }, ['text'])
    await open(); await type('甲, 乙, 丙'); await blur()
    expect(raw()).toBe('甲, 乙, 丙')
  })
  it('清空', async () => {
    await mount({ c1: '12abc' }, ['number'])
    await open(); await type(''); await blur()
    expect(raw()).toBeUndefined()
  })
  it('选中格子直接打字覆盖', async () => {
    await mount({ c1: 'abc' }, ['number'])
    await act(async () => { cell().focus() })
    await press(cell(), '7')
    expect(input().value).toBe('7')
    await press(input(), 'Enter')
    expect(raw()).toBe(7)
  })
  it('数字列里打了非法内容退回原值,不写', async () => {
    await mount({ c1: 'abc' }, ['number'])
    const before = data()
    await open(); await type('xyz'); await blur()
    expect(data()).toBe(before)
  })
  it('手打的网址照旧补 https://', async () => {
    await mount({ c1: 'example.com' }, ['url'])
    await open(); await type('example.org'); await blur()
    expect(raw()).toBe('https://example.org')
  })
})
