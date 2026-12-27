/* @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile, DbView } from '@amadeus-shared/db/schema'
import { AUTO_COLUMN_MAX } from './autoColumnWidth'
import { registerPropertyType, unregisterPropertyType, type PropCellProps } from './propertyTypes'

vi.mock('../../api', () => ({ amadeus: { saveAsset: vi.fn(), writeDatabase: vi.fn(async () => {}) } }))
vi.setConfig({ testTimeout: 15_000 })

const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

let root: Root | null = null
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { amadeus } = await import('../../api')
const { useDbStore } = await import('../../store/dbStore')
const { FindBar, closeFindBar, useFind } = await import('../../../findInPage')
type Props = React.ComponentProps<typeof DatabaseEmbed>
const database = (count: number, width = 1, view: Partial<DbView> = {}): DbFile => ({
  version: 1,
  name: 'Notes',
  columns: Array.from({ length: width }, (_, index) => ({ id: 'c' + index, name: 'Column ' + index, type: 'text' as const })),
  rows: Array.from({ length: count }, (_, index) => ({ id: 'row-' + index, cells: { c0: 'Row ' + index } })),
  views: [{ id: 'table', name: 'Table', type: 'table', ...view }],
})
const host = (): HTMLElement => document.getElementById('host')!
const dataRows = (): HTMLElement[] => [...host().querySelectorAll<HTMLElement>('.amx-db-row[data-row]')]
const row = (id: string) => host().querySelector<HTMLElement>('[data-row="' + id + '"]')
const body = () => host().querySelector<HTMLElement>('.amx-db-virtual-body')!
const cell = (element: HTMLElement, col = 'c0') => element.querySelector<HTMLElement>('[data-db-cell="' + col + '"]')!
const activeRow = () => document.activeElement?.closest<HTMLElement>('[data-row]')?.dataset.row
const frame = async () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
const key = async (el: Element, key: string, shiftKey = false) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
})
const type = async (input: HTMLInputElement, text: string) => {
  await act(async () => { input.focus() })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const render = async (db: DbFile, props: Props = {}, beside?: React.ReactNode) => act(async () => {
  root!.render(<>
    <DatabaseEmbed db={db} readOnly {...props} />
    {beside && createPortal(beside, document.getElementById('after')!)}
  </>)
})
function storedTable(db: DbFile, path: string): Props {
  useDbStore.setState(s => ({ entries: { ...s.entries, [path]: { status: 'ok', path, data: db } } }))
  return { target: path, pagePath: path, db: undefined, readOnly: false }
}
function rowDrag(transfer = new DataTransfer()) {
  return async (el: HTMLElement, name: string, y = 355) => {
    const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientY: y })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await act(async () => { el.dispatchEvent(event) })
    return event.defaultPrevented
  }
}

// happy-dom has no layout. The inner grid expands vertically even though its computed
// overflow-y is auto. Only the pane can change the body's position in the viewport.
const paneHeight = 360
const header = 72
let zoom = 1
const heights = new Map<string, number>()
function heightOf(el: HTMLElement): number {
  if (el.style.height) return parseFloat(el.style.height)
  return (heights.get(el.dataset.row ?? '') ?? 36) + (parseFloat(el.style.paddingTop) || 0)
}
function itemTop(el: HTMLElement) {
  let top = header
  for (let prev = el.previousElementSibling as HTMLElement | null; prev; prev = prev.previousElementSibling as HTMLElement | null) top += heightOf(prev)
  return top
}
async function mount(db: DbFile, props: Props = {}, beside?: React.ReactNode) {
  document.body.innerHTML = '<style>.am-app.amx-pane{overflow:auto}.amx-db-scroll{overflow-x:auto;overflow-y:auto;display:grid}</style>' +
    '<div class="am-app amx-pane amx-dbview" id="host"></div><div id="after"></div>'
  const pane = host()
  let offset = 0
  const total = () => body()?.style.height ? heightOf(body()) : db.rows.length * 36
  Object.defineProperties(pane, {
    clientHeight: { value: paneHeight },
    scrollHeight: { get: () => header + total() },
    scrollTop: {
      get: () => offset, set: (v: number) => { offset = Math.max(0, Math.min(v, header + total() - paneHeight)) },
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'currentCSSZoom', { configurable: true, get: () => zoom })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const rect = (top: number, height: number) => new DOMRect(0, top * zoom, 600, height * zoom)
    if (this === pane) return rect(0, paneHeight)
    if (this.classList.contains('amx-db-scroll')) return rect(header - 36 - offset, total() + 36)
    if (this.classList.contains('amx-db-virtual-body')) return rect(header - offset, total())
    if (this.id === 'after') return rect(header + total() - offset, 30)
    if (this.parentElement?.classList.contains('amx-db-virtual-body')) return rect(itemTop(this) - offset, heightOf(this))
    return rect(0, 0)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    const el = this.closest<HTMLElement>('[data-virtual-index]')
    if (!el) return
    const y = itemTop(el)
    if (y < offset) pane.scrollTop = y
    else if (y + heightOf(el) > offset + paneHeight) pane.scrollTop = y + heightOf(el) - paneHeight
    pane.dispatchEvent(new Event('scroll'))
  })
  root = createRoot(pane)
  await render(db, props, beside)
}

async function scroll(y: number) {
  await act(async () => {
    host().scrollTop = y
    host().dispatchEvent(new Event('scroll'))
  })
}
const checkHeight = (total: number) => {
  const children = [...body().children] as HTMLElement[]
  const actual = children.reduce((sum, child) => sum + child.getBoundingClientRect().height / zoom, 0)
  expect(actual).toBeCloseTo(total)
  expect(body().getBoundingClientRect().height / zoom).toBeCloseTo(total)
  expect(document.getElementById('after')!.getBoundingClientRect().top / zoom + host().scrollTop).toBeCloseTo(header + total)
}
const checkVisibility = Element.prototype.checkVisibility
async function findInTable(query: string) {
  // happy-dom lacks checkVisibility and CSS highlights. Supply the scope and
  // prefilled query together so FindBar's first scan already has a matcher.
  Element.prototype.checkVisibility ??= () => true
  const walk = document.createTreeWalker.bind(document)
  const scans: number[] = []
  vi.spyOn(document, 'createTreeWalker').mockImplementation((node, mask, filter) => {
    if (node === host() && mask === NodeFilter.SHOW_TEXT) scans.push(dataRows().length)
    return walk(node, mask, filter)
  })
  await act(async () => { useFind.setState({ open: true, root: host(), query }) })
  expect(useFind.getState().total).toBe(1)
  return scans[0]
}
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  closeFindBar()
  unregisterPropertyType('draft')
  await useDbStore.getState().flushAll()
  useDbStore.setState({ entries: {} })
  vi.mocked(amadeus.writeDatabase).mockClear()
  document.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  if (!checkVisibility) Reflect.deleteProperty(Element.prototype, 'checkVisibility')
  Reflect.deleteProperty(HTMLElement.prototype, 'currentCSSZoom')
  zoom = 1
  heights.clear()
})

describe('large table viewport window', () => {
  it.each([5_500, 11_000])('bounds DOM nodes for %i rows and nine columns', async count => {
    await mount(database(count, 9))
    expect(dataRows().length).toBeGreaterThan(0)
    expect(dataRows().length).toBeLessThan(40)
    expect(host().querySelectorAll('*').length).toBeLessThan(2200)
    expect(host().querySelectorAll('.amx-db-cell').length).toBeLessThan(40 * 9)
    expect(host().querySelector('[data-virtual-table]')?.getAttribute('data-grid-row-count')).toBe(String(count))
  })

  it('uses the vertical pane for middle and end scroll, preserving height through zoom and unequal measurements', async () => {
    heights.set('row-0', 64)
    heights.set('row-1', 24)
    heights.set('row-2750', 57)
    heights.set('row-5499', 61)
    await mount(database(5500), { selectedRowId: 'row-2750' })
    const total = 5501 * 36
    checkHeight(total)
    zoom = 1.2
    await act(async () => { window.dispatchEvent(new Event('forsion:uizoom')) })
    await scroll(header + 2750 * 36)
    const middle = row('row-2750')!
    expect(middle.classList.contains('amx-db-row--selected')).toBe(true)
    expect(middle.getBoundingClientRect().top).toBeLessThan(paneHeight * zoom)
    expect(middle.getBoundingClientRect().bottom).toBeGreaterThan(0)
    expect(row('row-0')).toBeNull()
    checkHeight(total)
    await scroll(total)
    expect(row('row-5499')!.getBoundingClientRect().bottom).toBeCloseTo((paneHeight - 36) * zoom)
    expect(row('row-2750')).toBeNull()
    checkHeight(total)
  })

  it.each([199, 200])('keeps all %i rows and host attributes without a window', async count => {
    await mount(database(count), {
      rowAttrs: () => ({ 'data-grid-row-index': 'host', 'data-virtual-index': 'item' }),
      cellMeta: { 'row-0': { c0: { attrs: { 'data-grid-col-index': 'col', 'data-grid-row-index': 'row' } } } },
    })
    expect(dataRows()).toHaveLength(count)
    expect(body()).toBeNull()
    expect(dataRows()[0].dataset.gridRowIndex).toBe('host')
    expect(dataRows()[0].dataset.virtualIndex).toBe('item')
    expect(dataRows()[0].querySelector('.amx-db-cell')?.getAttribute('data-grid-col-index')).toBe('col')
    expect(dataRows()[0].querySelector('.amx-db-cell')?.getAttribute('data-grid-row-index')).toBe('row')
  })

  it('keeps the same draft across the threshold, then windows 201 rows after editing', async () => {
    await mount(database(200), { readOnly: false })
    await act(async () => { dataRows()[0].querySelector<HTMLElement>('.amx-db-value-display')!.click() })
    const input = host().querySelector<HTMLInputElement>('.amx-db-input')!
    await type(input, 'Draft')
    await render(database(201), { readOnly: false })
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('Draft')
    await act(async () => { input.blur() })
    expect(dataRows().length).toBeLessThan(40)
    expect(row('row-0')!.textContent).toContain('Draft')
  })

  it('preserves the active editor through scroll and a decrease below the threshold', async () => {
    await mount(database(260), { readOnly: false })
    await act(async () => { dataRows()[0].querySelector<HTMLElement>('.amx-db-value-display')!.click() })
    const input = host().querySelector<HTMLInputElement>('.amx-db-input')!
    await type(input, 'Draft')
    await scroll(5100)
    expect(input.isConnected).toBe(true)
    expect(dataRows().length).toBeLessThan(40)
    await render(database(200), { readOnly: false })
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('Draft')
    await key(input, 'Enter')
    await frame()
    expect(row('row-0')!.textContent).toContain('Draft')
  })

  it('moves keyboard focus across the end of the mounted rows', async () => {
    await mount(database(320), { readOnly: false })
    const source = cell(dataRows().at(-1)!)
    const next = 'row-' + dataRows().length
    source.focus()
    expect(document.activeElement === source).toBe(true)
    expect(row(next)).toBeNull()
    await key(source, 'ArrowDown')
    expect(activeRow()).toBe(next)
    expect(host().scrollTop).toBeGreaterThan(0)
    expect(row(next)!.getBoundingClientRect().bottom).toBeLessThanOrEqual(paneHeight)
  })

  it('commits in sorted order and follows the original neighbor, then edits on Tab and Shift+Tab', async () => {
    const db = database(320, 2, { sorts: [{ colId: 'c0', dir: 'asc' }] })
    db.rows.forEach((r, i) => { r.cells.c0 = String(i).padStart(3, '0') })
    heights.set('row-0', 72)
    await mount(db, { readOnly: false })
    const source = cell(dataRows().at(-1)!)
    const next = 'row-' + dataRows().length
    expect(row(next)).toBeNull()
    await act(async () => { source.querySelector<HTMLElement>('.amx-db-value-display')!.click() })
    const input = source.querySelector('input')!
    await type(input, 'ZZZ')
    await key(input, 'Enter')
    await frame()
    expect(activeRow()).toBe(next)
    checkHeight(322 * 36)
    await key(document.activeElement!, 'Enter')
    await key(document.activeElement!, 'Tab')
    await frame()
    expect(document.activeElement?.tagName).toBe('INPUT')
    expect(document.activeElement?.closest('[data-db-cell]')?.getAttribute('data-db-cell')).toBe('c1')
    await key(document.activeElement!, 'Tab', true)
    await frame()
    expect(document.activeElement?.tagName).toBe('INPUT')
    expect(document.activeElement?.closest('[data-db-cell]')?.getAttribute('data-db-cell')).toBe('c0')
  })

  it.each([200, 320])('edits the actual newly appended row after %i records', async count => {
    const db = database(count)
    await mount(db, { readOnly: false })
    await act(async () => { host().querySelector<HTMLButtonElement>('.amx-db-newbtn')!.click() })
    await frame()
    const id = activeRow()
    expect(id).toBeTruthy()
    expect(db.rows.some(r => r.id === id)).toBe(false)
    const input = cell(row(id!)!).querySelector('input')!
    expect(document.activeElement === input).toBe(true)
    await type(input, 'New title')
    await key(input, 'Enter')
    await frame()
    expect(row(id!)!.textContent).toContain('New title')
    expect(row('row-' + (count - 1))!.textContent).toContain('Row ' + (count - 1))
  })

  it('finds unmounted rows while still windowing and uses the record panel for a filtered new row', async () => {
    const db = database(600)
    for (const r of db.rows.slice(300)) r.cells.c0 = 'Work ' + r.id
    await mount(db, { readOnly: false })
    expect(row('row-300')).toBeNull()
    const search = host().querySelector<HTMLInputElement>('.amx-db-search')!
    await type(search, 'Work')
    expect(dataRows()[0].dataset.row).toBe('row-300')
    expect(dataRows().length).toBeLessThan(40)
    expect(host().querySelector('[data-grid-row-count]')?.getAttribute('data-grid-row-count')).toBe('300')
    await act(async () => { host().querySelector<HTMLButtonElement>('.amx-db-newbtn')!.click() })
    await frame()
    expect(document.querySelector('.amx-db-peek')).toBeTruthy()
    await type(search, '')
    await frame()
    expect(document.activeElement === search).toBe(true)
  })

  it('includes row 300 in the first page find scan and keeps the match throughout scrolling', async () => {
    const db = database(320)
    db.rows[299].cells.c0 = 'Only match'
    await mount(db, { readOnly: false }, <FindBar />)
    expect(row('row-299')).toBeNull()
    expect(await findInTable('Only match')).toBe(320)
    const match = row('row-299')!
    for (const offset of [host().scrollHeight, 0]) {
      await scroll(offset)
      expect(host().scrollTop).toBe(offset ? host().scrollHeight - paneHeight : 0)
      expect(match.isConnected).toBe(true)
      expect(dataRows()).toHaveLength(320)
      expect(useFind.getState().total).toBe(1)
    }
    await act(async () => { closeFindBar() })
    expect(dataRows().length).toBeLessThan(40)
    expect(row('row-299')).toBeNull()
  })

  it('limits page find to its pane and excludes filtered rows and collapsed descendants', async () => {
    const db = database(320, 3, {
      treeCol: 'c1', hidden: ['c1', 'c2'], filters: [{ colId: 'c2', op: 'empty' }],
    })
    db.columns[1] = { id: 'c1', name: 'Parent', type: 'rowlink', refDb: 'Notes.db' }
    db.rows[1].cells = { c0: 'Needle', c1: 'row-0' }
    db.rows[2].cells = { c0: 'Needle', c2: 'Excluded' }
    db.rows[299].cells.c0 = 'Needle'
    const other = database(320)
    other.rows[0].cells.c0 = 'Needle'
    await mount(db, { target: 'Notes.db' }, <><DatabaseEmbed db={other} readOnly /><FindBar /></>)
    await act(async () => { row('row-0')!.querySelector<HTMLButtonElement>('.amx-db-treecaret')!.click() })
    expect(await findInTable('Needle')).toBe(318)
    expect(row('row-1')).toBeNull()
    expect(row('row-2')).toBeNull()
    expect(row('row-299')).toBeTruthy()
    const otherRows = document.querySelectorAll('#after .amx-db-row[data-row]')
    expect(otherRows.length).toBeGreaterThan(0)
    expect(otherRows.length).toBeLessThan(40)
  })

  it('keeps a custom portal draft across scrolling and writes only once on confirmation', async () => {
    function DraftCell({ value, onChange }: PropCellProps) {
      const [draft, setDraft] = React.useState<string | null>(null)
      return <>
        <button onClick={() => setDraft(String(value))}>{String(value)}</button>
        {draft !== null && createPortal(<div id="editor">
          <input value={draft} onChange={e => setDraft(e.target.value)} />
          <button onClick={() => { onChange(draft); setDraft(null) }}>Save</button>
        </div>, document.body)}
      </>
    }
    registerPropertyType({ type: 'draft', label: 'Draft', icon: null, baseType: 'text', Cell: DraftCell })
    const db = database(320, 2)
    db.columns[1].type = 'draft'
    db.rows[0].cells.c1 = 'Original'
    await mount(db, storedTable(db, 'Work.db'))
    await act(async () => { cell(row('row-0')!, 'c1').querySelector('button')!.click() })
    const input = document.querySelector<HTMLInputElement>('#editor input')!
    await type(input, 'Pending')
    expect(document.activeElement === input).toBe(true)
    expect(input.closest('[data-row]')).toBeNull()
    await scroll(6000)
    await scroll(0)
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('Pending')
    expect(dataRows()).toHaveLength(320)
    await useDbStore.getState().flushAll()
    expect(amadeus.writeDatabase).not.toHaveBeenCalled()
    expect(useDbStore.getState().entries['Work.db'].data!.rows[0].cells.c1).toBe('Original')
    await act(async () => { document.querySelector<HTMLButtonElement>('#editor button')!.click() })
    await useDbStore.getState().flushAll()
    expect(amadeus.writeDatabase).toHaveBeenCalledTimes(1)
    expect(vi.mocked(amadeus.writeDatabase).mock.calls[0][1].rows[0].cells.c1).toBe('Pending')
  })

  it.each([false, true])('windows tables that do not mount the registered editor (readOnly=%s)', async readOnly => {
    registerPropertyType({ type: 'draft', label: 'Draft', icon: null, baseType: 'text', Cell: () => null })
    const db = database(320, 2, readOnly ? {} : { hidden: ['c1'] })
    db.columns[1].type = 'draft'
    await mount(db, { readOnly })
    expect(body()).toBeTruthy()
    expect(dataRows().length).toBeLessThan(40)
  })

  it('keeps full DOM for printable note blocks and plugin observers', async () => {
    const db = database(201)
    await mount(db, { placement: 'block' })
    expect(dataRows()).toHaveLength(201)
    expect(body()).toBeNull()
    await render(db, { popHost: document.createElement('div') })
    expect(dataRows()).toHaveLength(201)
    expect(body()).toBeNull()
  })

  it('uses the widest value outside the window', async () => {
    const db = database(320)
    db.rows.at(-1)!.cells.c0 = 'W'.repeat(100)
    await mount(db)
    expect(row('row-319')).toBeNull()
    expect(dataRows()[0].style.gridTemplateColumns).toContain(AUTO_COLUMN_MAX + 'px')
  })

  it('keeps the original endpoints and intervening rows during native text selection', async () => {
    await mount(database(210))
    const from = dataRows()[0].querySelector('.amx-db-roprimary')!.firstChild!
    const to = dataRows()[2].querySelector('.amx-db-roprimary')!.firstChild!
    const selection = document.getSelection()!
    const range = document.createRange()
    range.setStart(from, 0)
    range.setEnd(to, 3)
    await act(async () => {
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await scroll(4800)
    expect(from.isConnected && to.isConnected).toBe(true)
    expect(selection.toString()).toContain('Row 1')
    expect(dataRows()).toHaveLength(210)
    await act(async () => {
      selection.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(dataRows().length).toBeLessThan(40)
  })

  it('shows the requested record without taking focus from the panel', async () => {
    const db = database(310)
    const opened = vi.fn()
    await mount(db, { openRowId: 'row-260', onRowOpened: opened })
    await frame()
    expect(opened).toHaveBeenCalledTimes(1)
    expect(host().scrollTop).toBeGreaterThan(0)
    expect(row('row-260')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(paneHeight)
    expect(document.activeElement?.classList.contains('amx-db-peek')).toBe(true)
  })

  it('distinguishes repeated rows in adjacent groups and counts the gap', async () => {
    const db = database(320, 2, { groupBy: 'c1', groupHideEmpty: true })
    db.columns[1] = { id: 'c1', name: 'Tags', type: 'multiselect', options: ['A', 'B'] }
    db.rows[0].cells.c1 = ['A', 'B']
    db.rows[1].cells.c1 = ['A']
    for (const r of db.rows.slice(2)) r.cells.c1 = ['B']
    await mount(db, { readOnly: false })
    expect(dataRows().length).toBeLessThan(40)
    const copies = host().querySelectorAll<HTMLElement>('[data-row="row-0"]')
    expect(copies.length).toBe(2)
    const first = cell(copies[0])
    first.focus()
    await key(first, 'ArrowDown')
    expect(activeRow()).toBe('row-1')
    const groups = host().querySelectorAll<HTMLElement>('[data-group]')
    expect(heightOf(groups[1]) - heightOf(groups[0])).toBe(12)
    checkHeight(326 * 36)
    await act(async () => { groups[0].querySelector('button')!.click() })
    expect(row('row-1')).toBeNull()
    expect(row('row-0')).toBeTruthy()
  })

  it('expands folded summaries independently of their occurrence keys', async () => {
    const db = database(300, 2, { groupBy: 'c1', fold: { by: ['c0'] }, groupHideEmpty: true })
    for (const [i, r] of db.rows.entries()) {
      r.cells.c1 = i < 2 ? 'A' : 'B'
      if (i < 4) r.cells.c0 = 'Work'
    }
    await mount(db)
    expect(host().querySelectorAll('[data-fold]')).toHaveLength(2)
    expect(row('row-0')).toBeNull()
    await act(async () => { host().querySelector<HTMLElement>('[data-fold]')!.click() })
    expect(row('row-0')!.dataset.depth).toBe('1')
    expect(row('row-2')!.dataset.depth).toBe('1')
    expect(dataRows().length).toBeLessThan(40)
  })

  it('keeps tree order and excludes collapsed descendants', async () => {
    const db = database(300, 2, { treeCol: 'c1', hidden: ['c1'] })
    db.columns[1] = { id: 'c1', name: 'Parent', type: 'rowlink', refDb: 'Notes.db' }
    db.rows[255].cells.c1 = 'row-0'
    await mount(db, { target: 'Notes.db' })
    expect(dataRows()[1].dataset.row).toBe('row-255')
    expect(dataRows()[1].dataset.depth).toBe('1')
    await act(async () => { dataRows()[0].querySelector<HTMLButtonElement>('.amx-db-treecaret')!.click() })
    expect(dataRows()[1].dataset.row).toBe('row-1')
    expect(dataRows().length).toBeLessThan(40)
  })

  it('keeps the options trigger while scrolling and tabs to an unmounted row', async () => {
    const db = database(320, 2)
    db.columns[1] = { id: 'c1', name: 'State', type: 'select', options: ['Work'] }
    await mount(db, { readOnly: false })
    const last = dataRows().at(-1)!
    const next = 'row-' + dataRows().length
    expect(row(next)).toBeNull()
    const trigger = cell(last, 'c1').querySelector('button')!
    await act(async () => { trigger.focus(); trigger.click() })
    await scroll(6000)
    expect(trigger.isConnected).toBe(true)
    const search = document.querySelector<HTMLInputElement>('.amx-db-option-search')!
    await key(search, 'Tab')
    await frame()
    expect(activeRow()).toBe(next)
    expect(document.activeElement?.tagName).toBe('INPUT')
  })

  it.each([200, 320])('blocks a foreign row drop into a person input without moving either table (%i rows)', async count => {
    const source = database(3)
    const target = database(count, 2)
    target.columns[1].type = 'person'
    target.rows[3].cells.c1 = 'Team'
    await mount(target, storedTable(target, 'Work.db'), <DatabaseEmbed {...storedTable(source, 'Notes.db')} />)
    if (count === 320) expect(dataRows().length).toBeLessThan(40)
    const input = row('row-3')!.querySelector<HTMLInputElement>('.amx-db-personin')!
    const handle = document.querySelector<HTMLElement>('#after [data-row="row-0"] .amx-db-rowdrag')!
    const transfer = new DataTransfer()
    const drag = rowDrag(transfer)
    await drag(handle, 'dragstart')
    expect(transfer.getData('text/plain')).toBe('row-0')
    await drag(input, 'dragover')
    expect(host().scrollTop).toBe(0)
    expect(await drag(input, 'drop')).toBe(true)
    await drag(handle, 'dragend')
    expect(input.value).toBe('Team')
    const { entries } = useDbStore.getState()
    expect(entries['Notes.db'].data!.rows).toBe(source.rows)
    expect(entries['Work.db'].data!.rows).toBe(target.rows)
    await useDbStore.getState().flushAll()
    expect(amadeus.writeDatabase).not.toHaveBeenCalled()
  })

  it('only scrolls for a local row drag, keeps its handle and uses the drop side at release', async () => {
    await mount(database(320), { readOnly: false })
    const drag = rowDrag()
    expect(await drag(body(), 'dragover')).toBe(false)
    expect(host().scrollTop).toBe(0)
    const handle = row('row-0')!.querySelector<HTMLElement>('.amx-db-rowdrag')!
    await drag(handle, 'dragstart')
    await drag(body(), 'dragover')
    expect(host().scrollTop).toBeGreaterThan(0)
    await scroll(header + 120 * 36)
    expect(handle.isConnected).toBe(true)
    expect(dataRows().length).toBeLessThan(40)
    await drag(handle, 'dragend')
    expect(await drag(body(), 'dragover')).toBe(false)
    await scroll(0)
    await drag(row('row-0')!.querySelector<HTMLElement>('.amx-db-rowdrag')!, 'dragstart')
    await drag(body(), 'dragover')
    expect(host().scrollTop).toBeGreaterThan(0)
    await scroll(header + 120 * 36)
    const target = row('row-124')!
    const rect = target.getBoundingClientRect()
    await drag(target, 'dragover', rect.top + 2)
    await drag(target, 'drop', rect.bottom - 2)
    expect(row('row-124')!.nextElementSibling?.getAttribute('data-row')).toBe('row-0')
  })

  it('retains a pending file cell and appends to the latest contents', async () => {
    const db = database(230, 2)
    db.columns[1] = { id: 'c1', name: 'Files', type: 'file' }
    db.rows[0].cells.c1 = 'A.txt'
    let finish!: (path: string) => void
    vi.mocked(amadeus.saveAsset).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
    await mount(db, { readOnly: false })
    const files = cell(row('row-0')!, 'c1')
    const picker = files.querySelector('input')!
    Object.defineProperty(picker, 'files', { value: [new File(['B'], 'B.txt')] })
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })) })
    await scroll(5000)
    expect(files.isConnected).toBe(true)
    await scroll(0)
    await act(async () => { files.querySelector<HTMLButtonElement>('[aria-label="clear file"]')!.click() })
    await act(async () => { finish('B.txt') })
    expect(files.textContent).toContain('B.txt')
    expect(files.textContent).not.toContain('A.txt')
  })
})
