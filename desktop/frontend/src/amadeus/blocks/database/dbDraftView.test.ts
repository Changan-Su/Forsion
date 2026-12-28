// @vitest-environment happy-dom
/** 「打开原表」停在没存的条件上:格子照常写,视图配置绝不进文件。断在落盘口(writeDatabaseCas 的载荷),走真 dbStore + 真 DatabaseEmbed。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { todayStr } from '@amadeus-shared/db/formula'
import { emptyDb, emptyNoteView, type DbFile, type DbView } from '@amadeus-shared/db/schema'
import { findColumn } from '../../../../../../tangu-agent/src/services/tableQuery'
import { HostLocaleProvider, setLocaleGlobal } from '../../../i18n'

const disk = vi.hoisted(() => ({ file: null as unknown as DbFile, version: 1, writes: [] as DbFile[], conflictOnce: null as null | ((d: DbFile) => DbFile) }))
const writeProps = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../api', () => ({
  amadeus: {
    setPageFrontmatter: writeProps,
    readDatabase: async (_page: string, path: string) => ({ status: 'ok', path, data: structuredClone(disk.file), version: `v${disk.version}` }),
    writeDatabaseCas: async (_p: string, data: DbFile, base: string) => {
      if (disk.conflictOnce) { disk.file = disk.conflictOnce(structuredClone(disk.file)); disk.version++; disk.conflictOnce = null }
      if (base !== `v${disk.version}`) return { ok: false, version: `v${disk.version}` }
      disk.file = structuredClone(data); disk.version++; disk.writes.push(structuredClone(data))
      return { ok: true, version: `v${disk.version}` }
    },
  },
}))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { useNoteViewStore, flushNoteViewProps } = await import('../../store/noteViewStore')
const { usePageStore } = await import('../../store/pageStore')
const { DRAFT_VIEW_ID, fileHalf, localView, mergeLocalViews } = await import('./draftViews')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const seed = (): DbFile => ({
  version: 2, name: '账单',
  columns: [{ id: 'c1', name: '项目', type: 'text' }, { id: 'c2', name: '金额', type: 'number' }, { id: 'c3', name: '分类', type: 'select', options: ['餐饮', '交通'] }, { id: 'ok', name: '报销', type: 'checkbox' }],
  rows: [{ id: 'r1', cells: { c1: '火锅', c2: 268, c3: '餐饮' } }, { id: 'r2', cells: { c1: '打车', c2: 41, c3: '交通' } }],
  views: [{ id: 'v1', name: '全部', type: 'table' }, { id: 'v2', name: '看板', type: 'kanban' }],
})
const draft = (): DbView => ({ id: DRAFT_VIEW_ID, name: '这次查的', type: 'table', filters: [{ colId: 'c3', op: 'eq', value: '餐饮' }] })
const FILE_VIEWS = JSON.stringify(seed().views)

let root: Root
let el: HTMLElement
const onViewChange = vi.fn()
const q = (s: string): HTMLElement => { const n = document.querySelector<HTMLElement>(s); if (!n) throw new Error('no ' + s); return n }
const click = async (n: Element, type = 'click'): Promise<void> => { await act(async () => { n.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })) }) }
const byText = (sel: string, text: string): HTMLElement => { const n = [...document.querySelectorAll<HTMLElement>(sel)].find((x) => x.textContent?.includes(text)); if (!n) throw new Error(`no ${sel} ${text}`); return n }
const flush = async (): Promise<void> => { await act(async () => { await useDbStore.getState().flushAll() }) }

beforeEach(() => {
  disk.file = seed(); disk.version = 1; disk.writes = []; disk.conflictOnce = null
  writeProps.mockClear()
  onViewChange.mockClear()
  useDbStore.setState({ entries: {} })
  el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => { await act(async () => root.unmount()); el.remove(); await useDbStore.getState().flushAll() })

const tabs = (): string[] => [...document.querySelectorAll('.amx-db-viewtab')].map((n) => n.textContent ?? '')
const rowIds = (): string[] => [...document.querySelectorAll('[data-row]')].map((n) => n.getAttribute('data-row')!)

describe('没存的条件只在本地', () => {
  beforeEach(async () => {
    await act(async () => { root.render(createElement(DatabaseEmbed, { target: '账单.db', pagePath: '账单.db', draftView: draft(), onViewChange })) })
    await act(async () => { await Promise.resolve() })
  })

  it('停在条件上:页签最前是它,只露符合的行', () => {
    expect(tabs()).toEqual(['这次查的', '全部', '看板'])
    expect(rowIds()).toEqual(['r1'])
  })

  it('改排序、复制视图、删存好的视图:一次都不写,也不回写视图名', async () => {
    await click(q('.amx-db-sortbtn'))
    await click(byText('.amx-db-pop button', '金额'))
    expect(q('.amx-db-sortbtn').textContent).toContain('1')
    await click(document.body.querySelector('.amx-db-pop')!.parentElement!, 'mousedown')
    await click(q('.amx-db-viewtab[data-active]'))
    await click(byText('.amx-db-pop button', '复制'))
    expect(tabs().length).toBe(4)
    await click(byText('.amx-db-viewtab', '看板'))
    await click(q('.amx-db-viewtab[data-active]'))
    await click(byText('.amx-db-pop button', '删除'))
    expect(tabs()).not.toContain('看板')
    await flush()
    expect(disk.writes).toEqual([])
    expect(onViewChange).not.toHaveBeenCalled()
  })

  it('动过视图之后改格子:格子进文件,文件里的视图一个字没变', async () => {
    await click(q('.amx-db-viewtab[data-active]'))
    await click(byText('.amx-db-pop button', '复制'))
    const box = q('[data-row="r1"] input[type="checkbox"]')
    await click(box)
    await flush()
    expect(disk.writes.length).toBeGreaterThan(0)
    expect(disk.file.rows[0].cells.ok).toBe(true)
    expect(JSON.stringify(disk.file.views)).toBe(FILE_VIEWS)
    expect(JSON.stringify(disk.writes)).not.toContain(DRAFT_VIEW_ID)
  })

  it('复制出来的本地视图上拖列宽:文件里一次都不写', async () => {
    await click(q('.amx-db-viewtab[data-active]'))
    await click(byText('.amx-db-pop button', '复制'))
    const grip = q('.amx-db-resize')
    grip.setPointerCapture = () => {}
    const wide = (): string => q('.amx-db-grid, .amx-db').outerHTML
    const before = wide()
    for (const [type, x] of [['pointerdown', 100], ['pointermove', 180], ['pointerup', 180]] as const) await act(async () => { grip.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, pointerId: 1 })) })
    expect(wide()).not.toBe(before)
    await flush()
    expect(disk.writes).toEqual([])
  })

  it('落盘时撞上别人的改动:重放后别人的视图和行都在,本地视图仍然没进去', async () => {
    disk.conflictOnce = (d) => ({ ...d, rows: [...d.rows, { id: 'r9', cells: { c1: '别人加的', c3: '餐饮' } }], views: [...d.views!, { id: 'v9', name: '别人的视图', type: 'list' }] })
    await click(q('[data-row="r1"] input[type="checkbox"]'))
    await flush(); await flush()
    expect(disk.file.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r9'])
    expect(disk.file.rows[0].cells.ok).toBe(true)
    expect(disk.file.views!.map((v) => v.id)).toEqual(['v1', 'v2', 'v9'])
  })
})

describe('看板和日历引导补列', () => {
  afterEach(async () => act(async () => {
    setLocaleGlobal('zh')
    useNoteViewStore.setState({ folders: {} })
  }))

  const showGuides = async (db: DbFile): Promise<void> => {
    disk.file = { ...db, views: [{ id: 'b', name: 'Board', type: 'kanban' }, { id: 'c', name: 'Calendar', type: 'calendar' }] }
    await act(async () => root.render(createElement(HostLocaleProvider, null,
      createElement(DatabaseEmbed, { target: 'Work.db', pagePath: 'Work.db' }))))
  }

  it.each([
    { locale: 'en', notes: false },
    { locale: 'zh', notes: false },
    { locale: 'en', notes: true },
    { locale: 'zh', notes: true },
  ] as const)('按点击时的语言保存列名和选项，重放时不变 ($locale, notes=$notes)', async ({ locale, notes }) => {
    const options = locale === 'en' ? ['To do', 'In progress', 'Done'] : ['待办', '进行中', '完成']
    const db = notes ? emptyNoteView('Work', 'Notes') : emptyDb('Work')
    if (notes) {
      const date = new Date()
      date.setDate(15)
      const props = [{ path: 'Notes/Work.md', title: 'Work', fm: { '状态': options[0], '日期': todayStr(date) } }]
      useNoteViewStore.setState({ folders: { Notes: { status: 'ok', props } } })
    }
    await showGuides(db)
    await act(async () => setLocaleGlobal(locale))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    if (notes) expect(q('.amx-db-lane:first-child .amx-db-card-title').textContent).toBe('Work')
    await click(byText('.amx-db-viewtab', 'Calendar'))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    if (notes) {
      const event = q('.amx-db-cal-day:not(.amx-db-cal-out) .amx-db-ev')
      expect(event.textContent).toBe('Work')
      expect(event.closest('.amx-db-cal-day')?.querySelector('.amx-db-cal-num')?.textContent).toBe('15')
    }
    const added = useDbStore.getState().entries['Work.db'].data!.columns.slice(db.columns.length)
    disk.conflictOnce = (d) => ({ ...d, name: 'Updated' })
    await act(async () => setLocaleGlobal(locale === 'en' ? 'zh' : 'en'))
    await flush()
    expect(disk.file.name).toBe('Updated')
    expect(disk.file.columns).toEqual([
      ...db.columns,
      { id: notes ? '状态' : added[0].id, name: locale === 'en' ? 'Status' : '状态', type: 'select', options },
      { id: notes ? '日期' : added[1].id, name: locale === 'en' ? 'Date' : '日期', type: 'calendarDate' },
    ])
  })

  it('英文看板在未分组内拖放保留笔记的中文状态，跨组才写入或清空', async ({ onTestFinished }) => {
    const { vaultRoot } = usePageStore.getState()
    onTestFinished(() => usePageStore.setState({ vaultRoot }))
    usePageStore.setState({ vaultRoot: 'Work' })
    const path = 'Notes/Work.md'
    const props = [{ path, title: 'Work', fm: { '状态': '完成' } }]
    useNoteViewStore.setState({ folders: { Notes: { status: 'ok', props } } })
    setLocaleGlobal('en')
    await showGuides(emptyNoteView('Work', 'Notes'))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    const ungrouped = q('.amx-db-lane:last-child')
    expect(ungrouped.querySelector('.amx-db-card-title')?.textContent).toBe('Work')
    const drop = async (lane: Element): Promise<void> => {
      const dataTransfer = new DataTransfer()
      await act(async () => {
        q('.amx-db-card').dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }))
        lane.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }))
      })
      await flushNoteViewProps()
    }
    await drop(ungrouped)
    expect(useNoteViewStore.getState().folders.Notes.props[0].fm).toEqual({ '状态': '完成' })
    expect(writeProps).not.toHaveBeenCalled()
    const todo = q('.amx-db-lane:first-child')
    await drop(todo)
    await drop(todo)
    await drop(ungrouped)
    expect(writeProps.mock.calls).toStrictEqual([[path, { '状态': 'To do' }, true], [path, { '状态': undefined }, true]])
  })

  it('英文引导补列避开已有列 ID，按新列名写入时保留原值', async () => {
    const db = emptyDb('Work')
    db.columns.push({ id: 'Status', name: 'Source', type: 'text' }, { id: 'Date', name: 'Target', type: 'text' })
    db.rows = [{ id: 'r1', cells: { Status: 'Draft', Date: 'Notes' } }]
    setLocaleGlobal('en')
    await showGuides(db)
    await click(q('.amx-db-state .amx-db-linkbtn'))
    await click(byText('.amx-db-viewtab', 'Calendar'))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    await flush()
    const [status, date] = disk.file.columns.slice(db.columns.length)
    const cells = { ...disk.file.rows[0].cells }
    cells[findColumn(disk.file, status.name).id] = 'Done'
    cells[findColumn(disk.file, date.name).id] = '2026-01-15'
    expect(cells).toEqual({ Status: 'Draft', Date: 'Notes', [status.id]: 'Done', [date.id]: '2026-01-15' })
    expect([status.name, date.name]).toEqual(['Status 2', 'Date 2'])
  })

  it.each([false, true])('补列和冲突重放时只给重名的新列加序号 (notes=%s)', async (notes) => {
    const db = notes ? emptyNoteView('Work', 'Notes') : emptyDb('Work')
    if (notes) useNoteViewStore.setState({ folders: { Notes: { status: 'ok', props: [] } } })
    db.columns.push({ id: 'stage', name: 'Status', type: 'text' }, { id: 'when', name: ' DATE ', type: 'text' })
    setLocaleGlobal('en')
    await showGuides(db)
    await click(q('.amx-db-state .amx-db-linkbtn'))
    await click(byText('.amx-db-viewtab', 'Calendar'))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    const added = useDbStore.getState().entries['Work.db'].data!.columns.slice(db.columns.length)
    expect(added.map((c) => c.name)).toEqual(['Status 2', 'Date 2'])
    const concurrent = [...db.columns, { id: ' STATUS 3 ', name: 'status 2 ', type: 'text' }, { id: ' date 3 ', name: 'Date 2', type: 'text' }]
    disk.conflictOnce = (d) => ({ ...d, columns: concurrent })
    await act(async () => setLocaleGlobal('zh'))
    await flush()
    expect(disk.file.columns).toEqual([
      ...concurrent,
      { ...added[0], id: notes ? '状态' : added[0].id, name: 'Status 4' },
      { ...added[1], id: notes ? '日期' : added[1].id, name: 'Date 4' },
    ])
  })

  it('笔记视图遇到同键列时不改动已有列，也不重复添加', async () => {
    const db = emptyNoteView('Work', 'Notes')
    db.columns.push({ id: '状态', name: 'Stage', type: 'text' }, { id: '日期', name: 'When', type: 'text' })
    useNoteViewStore.setState({ folders: { Notes: { status: 'ok', props: [] } } })
    setLocaleGlobal('en')
    await showGuides(db)
    await click(q('.amx-db-state .amx-db-linkbtn'))
    await click(byText('.amx-db-viewtab', 'Calendar'))
    await click(q('.amx-db-state .amx-db-linkbtn'))
    await flush()
    expect(disk.file.columns).toEqual(db.columns)
  })
})

describe('拆改动', () => {
  const d = seed()
  const local = [draft(), ...d.views!].map((v) => localView(d, v))
  it('拖列序、列宽写本地视图,文件原样', () => {
    const order = fileHalf((x) => ({ ...x, views: x.views!.map((v) => (v.id === DRAFT_VIEW_ID ? { ...v, order: ['c1', 'c3', 'c2', 'ok'] } : v)) }), local)
    expect(order(d)).toBe(d)
    expect(local.every((v) => v.order && v.widths)).toBe(true)
  })
  it('刚新建、还没有列序列宽的本地视图上拖列:先补齐再改,仍然只写本地', () => {
    const fresh: DbView[] = [...local, { id: 'nv', name: '新的', type: 'table' }]
    let filled: DbView | undefined
    const edit = fileHalf((x) => { filled = x.views!.find((v) => v.id === 'nv'); return { ...x, rows: [...x.rows], views: x.views!.map((v) => (v.id === 'nv' ? { ...v, widths: { c1: 320 } } : v)) } }, fresh)
    const out = edit(d)
    expect(JSON.stringify(out.views)).toBe(FILE_VIEWS)
    expect(filled?.order).toEqual(['c1', 'c2', 'c3', 'ok'])
    expect(filled?.widths).toBeTruthy()
    expect(out.columns).toBe(d.columns)
  })
  it('文件没有 views 字段时也不给它添上', () => {
    const { views: _v, ...bare } = d
    const out = fileHalf((x) => ({ ...x, rows: [] }), local)(bare as DbFile)
    expect('views' in out).toBe(false)
  })
  it('文件里的视图变了:没动过的跟着走,动过的留本地,本地删的不回来', () => {
    const next: DbFile = { ...d, views: [{ id: 'v1', name: '全部改名', type: 'table' }, { id: 'v2', name: '看板改名', type: 'kanban' }, { id: 'v3', name: '新的', type: 'list' }, { id: 'v4', name: '删过的', type: 'list' }] }
    const out = mergeLocalViews(next, local, new Set(['v2', 'v4']))
    expect(out.map((v) => v.name)).toEqual(['这次查的', '全部改名', '看板', '新的'])
  })
})

describe('在没存的条件上改选项名', () => {
  it('文件里别的视图按旧名字筛的也跟着改,这边没存的条件不进文件', async () => {
    disk.file.views![0].filters = [{ colId: 'c3', op: 'eq', value: '餐饮' }]
    await act(async () => { root.render(createElement(DatabaseEmbed, { target: '账单.db', pagePath: '账单.db', draftView: draft(), onViewChange })) })
    await act(async () => { await Promise.resolve() })
    await click(q('[data-row="r1"] .amx-db-chip'))
    await click(q('[data-option="餐饮"] .amx-db-opt-more'))
    const input = q('.amx-db-type-menu .amx-db-pop-input') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '吃饭')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(rowIds()).toEqual(['r1'])
    await flush()
    expect(disk.file.views![0].filters).toEqual([{ colId: 'c3', op: 'eq', value: '吃饭' }])
    expect(disk.file.views!.map((v) => v.id)).toEqual(['v1', 'v2'])
    expect(disk.file.rows[0].cells.c3).toBe('吃饭')
  })
})
