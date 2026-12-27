// @vitest-environment happy-dom
/** 笔记里嵌的多维表自带「共享 / 发布」。钉三件事:分享的是引用解析到的那个文件(同名表、改名都不能指错);
 *  从笔记正文走真编辑器的嵌入层;访客页、只读、仪表盘、别人共享来的库里没有入口。 */
import * as React from 'react'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'

const api = vi.hoisted(() => ({ hostCaps: undefined as { dbViewRefs?: boolean } | undefined, readDatabase: vi.fn() }))
const cards = vi.hoisted(() => ({ last: null as { path: string; viewId?: string; initialTab?: string; onClose: () => void } | null }))
vi.mock('../api', () => ({ amadeus: api }))
vi.mock('../../components/ShareCard', () => ({
  ShareCard: (p: NonNullable<typeof cards.last>) => { cards.last = p; return createElement('div', { 'data-card': p.path }) },
}))

const { bootEditor } = await import('../blocks/markdown/parseFidelity.testkit')
const { createEmbedLayer } = await import('./embedLayer')
const { EmbeddedDatabase } = await import('../blocks/database/EmbeddedDatabase')
const { InDashboardCard } = await import('../plugins/databaseCore')
const { useDbStore } = await import('../store/dbStore')
const { usePageStore } = await import('../store/pageStore')
const { useSharedVault } = await import('../../stores/sharedVaultStore')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, React })
const db = (): DbFile => ({
  version: 1, name: 'Tasks', columns: [{ id: 'name', name: 'Name', type: 'text' }], rows: [],
  views: [{ id: 'v1', name: 'Table', type: 'table' }, { id: 'f1', name: 'Survey', type: 'form' }],
}) as DbFile

let root: Root | null = null
let host: HTMLElement
let editor: Awaited<ReturnType<typeof bootEditor>> | null = null
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const button = (): HTMLButtonElement | null => document.querySelector('[data-db-share]')
const card = (): string | null | undefined => document.querySelector('[data-card]')?.getAttribute('data-card')
/** 分享卡点开才加载,点完等它出来。 */
const click = async (el: Element | null): Promise<void> => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }); await settle() }

async function mount(props: { share?: boolean; readOnly?: boolean; initialView?: string } = { share: true }, wrap = (n: ReactNode): ReactNode => n): Promise<void> {
  root = createRoot(host)
  await act(async () => root!.render(wrap(createElement(EmbeddedDatabase, { target: 'Tasks.db', pagePath: 'B/Note.md', placement: 'p', onViewChange: () => {}, ...props }))))
  await settle()
  expect(host.querySelector('.amx-db')).toBeTruthy()
}
async function note(opts: { shareTables?: boolean; readOnly?: boolean }): Promise<void> {
  await act(async () => { editor = await bootEditor('Before\n\n![[Tasks.db]]\n\nAfter\n', { extra: createEmbedLayer({ path: 'B/Note.md', ...opts }) }) })
  await settle()
  expect(document.querySelector('.unified-embed .amx-db')).toBeTruthy()
}

beforeEach(() => {
  api.hostCaps = undefined
  // 两个文件夹里都有 Tasks.db:引用只写文件名,解析到笔记旁边那张
  api.readDatabase.mockReset().mockImplementation(async (page: string, ref: string) => ({ status: 'ok', path: ref.includes('/') ? ref : `${page.split('/')[0]}/${ref}`, data: db(), version: '1' }))
  window.amadeusCollab = {} as never
  cards.last = null
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  if (editor) await act(async () => { await editor!.destroy(); await new Promise((r) => setTimeout(r, 10)) })
  root = null; editor = null
  document.body.innerHTML = ''
  useDbStore.setState({ entries: {} })
  usePageStore.setState({ onlineVault: null, vaultSurface: undefined } as never)
  useSharedVault.setState({ onlineReceived: null, items: [], activeVault: '', ownVaults: [] })
  delete window.amadeusCollab
})

it('笔记正文里的表有入口,打开的是解析后的完整路径和当前视图;关掉后选区不变', async () => {
  await note({ shareTables: true })
  const before = editor!.view.state.selection.toJSON()
  await click(button())
  expect(cards.last).toMatchObject({ path: 'B/Tasks.db', viewId: 'v1' })
  expect(document.querySelector('[data-card]')!.closest('.ProseMirror')).toBeNull()
  expect(editor!.view.state.selection.toJSON()).toEqual(before)
  await act(async () => cards.last!.onClose())
  expect(card()).toBeUndefined()
  expect(editor!.view.state.selection.toJSON()).toEqual(before)
})
it('同名的表各指各的;移动后指向新位置,卡不收;引用改指另一张表时卡收起', async () => {
  await mount()
  await act(async () => { await useDbStore.getState().load('A/Tasks.db', 'A/Tasks.db') })
  await click(button())
  expect(card()).toBe('B/Tasks.db')
  const key = Object.keys(useDbStore.getState().entries).find((k) => k !== 'A/Tasks.db' && useDbStore.getState().entries[k].path === 'B/Tasks.db')!
  const move = (over: object): Promise<void> => act(async () => useDbStore.setState((s) => ({
    entries: Object.fromEntries(Object.entries(s.entries).map(([k, e]) => [k, e.path === s.entries[key].path ? { ...e, ...over } : e])),
  })))
  await move({ path: 'C/Renamed.db' })
  expect(card()).toBe('C/Renamed.db')
  const other = Object.values(useDbStore.getState().entries).find((e) => e.path === 'A/Tasks.db')!
  await move(other)
  expect(card()).toBeUndefined()
})
it('提示文字写明分享的是这张表', async () => {
  await mount()
  expect(button()!.title).toMatch(/^(共享 \/ 发布这张表|Share or publish this database)$/)
})

it('没有入口:公开链接的访客页', async () => { api.hostCaps = { dbViewRefs: true }; await mount(); expect(button()).toBeNull() })
it('没有入口:只读的笔记', async () => { await note({ shareTables: true, readOnly: true }); expect(button()).toBeNull() })
it('没有入口:仪表盘里的笔记、仪表盘直接摆的表、仪表盘卡片', async () => {
  await note({ shareTables: false })
  expect(button()).toBeNull()
  await mount({})
  expect(button()).toBeNull()
  await act(async () => root!.unmount())
  await mount({ share: true }, (n) => createElement(InDashboardCard.Provider, { value: 'card' }, n))
  expect(button()).toBeNull()
})
it('没有入口:别人共享来的库', async () => {
  const ref = {} as never
  usePageStore.setState({ onlineVault: ref })
  useSharedVault.setState({ onlineReceived: { ref } as never })
  await mount()
  expect(button()).toBeNull()
  // 网页切到对方的库
  await act(async () => { usePageStore.setState({ onlineVault: null }); useSharedVault.setState({ onlineReceived: null, items: [{ vaultId: 'theirs' }] as never, activeVault: 'theirs', ownVaults: ['mine'] }) })
  expect(button()).toBeNull()
  // 桌面的共享镜像
  await act(async () => { useSharedVault.setState({ items: [], activeVault: '', ownVaults: [] }); usePageStore.setState({ vaultSurface: 'shared' } as never) })
  expect(button()).toBeNull()
  await act(async () => usePageStore.setState({ vaultSurface: undefined } as never))
  expect(button()).toBeTruthy()
})
