// @vitest-environment happy-dom
/** 视图设置 →「更改布局」:换的是当前这个视图,配置和 id 都留着。走真 dbStore + 真 DatabaseEmbed,断在落盘的文件上。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile, DbView } from '@amadeus-shared/db/schema'

const disk = vi.hoisted(() => ({ file: null as unknown as DbFile, version: 1, writes: 0, conflictOnce: null as null | ((d: DbFile) => DbFile) }))
vi.mock('../../api', () => ({
  amadeus: {
    readDatabase: async (_page: string, path: string) => ({ status: 'ok', path, data: structuredClone(disk.file), version: `v${disk.version}` }),
    writeDatabaseCas: async (_p: string, data: DbFile, base: string) => {
      if (disk.conflictOnce) { disk.file = disk.conflictOnce(structuredClone(disk.file)); disk.version++; disk.conflictOnce = null }
      if (base !== `v${disk.version}`) return { ok: false, version: `v${disk.version}` }
      disk.file = structuredClone(data); disk.version++; disk.writes++
      return { ok: true, version: `v${disk.version}` }
    },
  },
}))
const { DatabaseEmbed } = await import('./DatabaseEmbed')
const { useDbStore } = await import('../../store/dbStore')
const { DRAFT_VIEW_ID } = await import('./draftViews')
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const CONFIG: Partial<DbView> = {
  filters: [{ colId: 'c2', op: 'gt', value: 1 }], sort: { colId: 'c2', dir: 'asc' }, sorts: [{ colId: 'c2', dir: 'asc' }],
  hidden: ['c4'], order: ['c1', 'c3', 'c2', 'c4'], widths: { c1: 200 }, stats: { c2: 'sum' }, fold: { by: ['c3'] },
}
const seed = (views?: DbView[]): DbFile => ({
  version: 2, name: '账单',
  columns: [{ id: 'c1', name: '项目', type: 'text' }, { id: 'c2', name: '金额', type: 'number' }, { id: 'c3', name: '分类', type: 'select', options: ['餐饮', '交通'] }, { id: 'c4', name: '日期', type: 'calendarDate' }],
  rows: [{ id: 'r1', cells: { c1: '火锅', c2: 268, c3: '餐饮', c4: '2026-12-01' } }],
  ...(views ? { views } : {}),
})
let root: Root
let el: HTMLElement
const onViewChange = vi.fn()
const click = async (sel: string): Promise<void> => {
  const n = document.querySelector<HTMLElement>(sel)
  if (!n) throw new Error('no ' + sel)
  await act(async () => { n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}
const flush = async (): Promise<void> => { await act(async () => { await useDbStore.getState().flushAll() }) }
const open = async (props: Record<string, unknown> = {}): Promise<void> => {
  await act(async () => { root.render(createElement(DatabaseEmbed, { target: '账单.db', pagePath: '账单.db', onViewChange, ...props })) })
  await act(async () => { await Promise.resolve() })
}
const openLayouts = async (): Promise<void> => { await click('.amx-db-viewtab[data-active]') }

beforeEach(() => {
  disk.version = 1; disk.writes = 0; disk.conflictOnce = null
  onViewChange.mockClear()
  useDbStore.setState({ entries: {} })
  el = document.createElement('div'); document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => { await act(async () => root.unmount()); el.remove(); await useDbStore.getState().flushAll() })

describe('更改布局', () => {
  it('逐个换一圈再换回来:还是同一个视图,配置一项不少,别的视图不动', async () => {
    const mine: DbView = { id: 'v1', name: '本月', type: 'table', ...CONFIG }
    const other: DbView = { id: 'v2', name: '看板', type: 'kanban' }
    disk.file = seed([mine, other])
    await open()
    await openLayouts()
    for (const type of ['list', 'kanban', 'calendar', 'gallery', 'chart', 'gantt', 'table']) {
      await click(`[data-layout="${type}"]`)
      expect(document.querySelector(`[data-layout="${type}"]`)!.getAttribute('aria-pressed')).toBe('true')
      await flush()
      expect(disk.file.views).toEqual([{ ...mine, type }, other])
    }
    expect(onViewChange.mock.calls.every(([name]) => name === '本月')).toBe(true)
  })

  it('没改过名的跟着新布局叫,和别的视图撞名就加序号;旧名字的嵌入仍认得它', async () => {
    disk.file = seed([{ id: 'v1', name: 'Table', type: 'table' }, { id: 'v2', name: '看板', type: 'kanban' }])
    await open()
    await openLayouts()
    await click('[data-layout="kanban"]')
    await flush()
    expect(disk.file.views![0]).toMatchObject({ id: 'v1', type: 'kanban', name: '看板 2', previousNames: ['Table'] })
    expect(onViewChange).toHaveBeenLastCalledWith('看板 2')
    await click('[data-layout="gallery"]')
    await flush()
    expect(disk.file.views![0]).toMatchObject({ type: 'gallery', name: '画廊' })
  })

  it('换完布局再关菜单:名字输入框跟着更新,不会把旧名字提交回去', async () => {
    disk.file = seed([{ id: 'v1', name: '表格', type: 'table' }])
    await open()
    await openLayouts()
    await click('[data-layout="kanban"]')
    const input = document.querySelector<HTMLInputElement>('.amx-db-pop-input')!
    expect(input.value).toBe('看板')
    await act(async () => { input.focus(); input.blur() })
    await flush()
    expect(disk.file.views![0].name).toBe('看板')
  })

  it('名字正在改、还没提交时,别处改名不冲掉正在输入的字', async () => {
    disk.file = seed([{ id: 'v1', name: '表格', type: 'table' }])
    await open()
    await openLayouts()
    const input = document.querySelector<HTMLInputElement>('.amx-db-pop-input')!
    input.focus(); input.value = '本月账单'
    await act(async () => { useDbStore.getState().mutate('账单.db', (d) => ({ ...d, views: [{ ...d.views![0], name: '别处的名字' }] })) })
    expect(input.value).toBe('本月账单')
    await act(async () => { input.blur() })
    await flush()
    expect(disk.file.views![0].name).toBe('本月账单')
  })

  it('名字带年份的是自己起的,换布局不改', async () => {
    disk.file = seed([{ id: 'v1', name: '表格 2026', type: 'table' }])
    await open()
    await openLayouts()
    await click('[data-layout="kanban"]')
    await flush()
    expect(disk.file.views![0]).toMatchObject({ type: 'kanban', name: '表格 2026' })
  })

  it('方向键在方格里走,到边停住', async () => {
    disk.file = seed([{ id: 'v1', name: '全部', type: 'table' }])
    await open()
    await openLayouts()
    const at = (): string | undefined => (document.activeElement as HTMLElement).dataset.layout
    const key = async (k: string): Promise<void> => { await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) }) }
    document.querySelector<HTMLElement>('[data-layout="table"]')!.focus()
    await key('ArrowRight'); expect(at()).toBe('list')
    await key('ArrowDown'); expect(at()).toBe('chart')
    await key('ArrowDown'); expect(at()).toBe('chart')
    await key('ArrowUp'); expect(at()).toBe('list')
    document.querySelector<HTMLElement>('[data-layout="calendar"]')!.focus()
    await key('ArrowRight'); expect(at()).toBe('calendar')
  })

  it('别的视图的曾用名也算撞名', async () => {
    disk.file = seed([{ id: 'v1', name: '表格', type: 'table' }, { id: 'v2', name: '进度', previousNames: ['看板'], type: 'kanban' }])
    await open()
    await openLayouts()
    await click('[data-layout="kanban"]')
    await flush()
    expect(disk.file.views![0].name).toBe('看板 2')
  })

  it('落盘时撞上别处刚改的名字:留别人的名字,布局照换,新写进嵌入的名字仍找得到它', async () => {
    disk.file = seed([{ id: 'v1', name: '表格', type: 'table' }])
    await open()
    await openLayouts()
    disk.conflictOnce = (d) => ({ ...d, views: [{ ...d.views![0], name: '我的账', previousNames: ['表格'] }] })
    await click('[data-layout="kanban"]')
    await flush(); await flush()
    expect(disk.file.views![0]).toEqual({ id: 'v1', type: 'kanban', name: '我的账', previousNames: ['表格', '看板'] })
  })

  it('文件里还没存过视图的老表也能换', async () => {
    disk.file = seed()
    await open()
    await openLayouts()
    await click('[data-layout="list"]')
    await flush()
    expect(disk.file.views).toHaveLength(1)
    expect(disk.file.views![0]).toMatchObject({ id: 'v-default', type: 'list', name: '列表' })
  })

  it('没存的条件只在本地换,不写文件', async () => {
    disk.file = seed([{ id: 'v1', name: '全部', type: 'table' }])
    await open({ draftView: { id: DRAFT_VIEW_ID, name: '这次查的', type: 'table' } })
    await openLayouts()
    await click('[data-layout="gallery"]')
    expect(document.querySelector('[data-layout="gallery"]')!.getAttribute('aria-pressed')).toBe('true')
    await flush()
    expect(disk.writes).toBe(0)
  })

  it('表单和只读表没有这一项', async () => {
    disk.file = seed([{ id: 'v1', name: '问卷', type: 'form' }])
    await open()
    await click('.amx-db-viewtab[data-active]')
    expect(document.querySelector('.amx-db-pop')).not.toBeNull()
    expect(document.querySelector('.amx-db-layouts')).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(el)
    useDbStore.setState({ entries: {} })
    disk.file = seed([{ id: 'v1', name: '全部', type: 'table' }, { id: 'v2', name: '看板', type: 'kanban' }])
    await open({ readOnly: true })
    await click('.amx-db-viewtab[data-active]')
    expect(document.querySelector('.amx-db-pop')).not.toBeNull()
    expect(document.querySelector('.amx-db-layouts')).toBeNull()
  })
})
