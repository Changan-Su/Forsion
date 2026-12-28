// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { DbFile } from '@amadeus-shared/db/schema'
import { bootEditor, type Booted } from '../blocks/markdown/parseFidelity.testkit'
import { registerBlockType } from '../blocks/registry'
import { useDbStore } from '../store/dbStore'
import { flushNoteViewProps, useNoteViewStore, type FolderView } from '../store/noteViewStore'
import { usePageStore } from '../store/pageStore'
import { createBlockLayer } from './blockLayer'
import { createEmbedLayer } from './embedLayer'
import { flushUnifiedPath } from './lifecycle'
import { UnifiedPage } from './UnifiedPage'
import * as viewMemory from './viewMemory'

const disk = vi.hoisted(() => ({
  readDatabase: vi.fn(), writeDatabase: vi.fn(), resolveEmbed: vi.fn(), setPageFrontmatter: vi.fn(),
  readTextFile: vi.fn(), writeTextFile: vi.fn(), listPages: async () => [],
}))
vi.mock('../api', () => ({ amadeus: disk }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

let editor: Booted
let unmountPage: (() => void) | undefined
const vaultRoot = usePageStore.getState().vaultRoot
function table(): DbFile {
  return {
    version: 2, name: 'Work',
    columns: [
      { id: 'title', name: 'Title', type: 'text' },
      { id: 'status', name: 'Status', type: 'select', options: ['Open', 'Done'] },
      { id: 'details', name: 'Details', type: 'text' },
    ],
    rows: [
      { id: 'r1', cells: { title: 'First', status: 'Open' } },
      { id: 'r2', cells: { title: 'Second', status: 'Done' } },
    ],
    views: [
      { id: 'v1', name: 'Board', type: 'kanban', groupBy: 'status' },
      { id: 'v2', name: 'Table', type: 'table' },
      { id: 'v3', name: 'Groups', type: 'table', groupBy: 'status' },
    ],
  }
}

function noteTable(folder: string): DbFile {
  const db = table()
  db.columns[0].type = 'page'
  return { ...db, source: { folder }, rows: [] }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // happy-dom 有 DataTransfer，缺少 DragEvent 构造器。
  vi.stubGlobal('DragEvent', class extends MouseEvent {
    readonly dataTransfer: DataTransfer | null
    constructor(type: string, init: DragEventInit) {
      super(type, init)
      this.dataTransfer = init.dataTransfer ?? null
    }
  })
})

async function open(ref: string | string[] = 'Work.db', tables: Record<string, DbFile> = { 'Work.db': table() }) {
  disk.readDatabase.mockImplementation(async (_page, path) => ({ status: 'ok', path, data: tables[path] }))
  const blocks = createBlockLayer({ onMenu: vi.fn() })
  const embeds = [ref].flat().map(name => `![[${name}]]`).join('\n\n')
  await act(async () => {
    editor = await bootEditor(`Start\n\nBefore\n\nMiddle\n\n${embeds}\n\nAfter\n`, {
      extra: [clipboard, ...blocks.plugins, ...createEmbedLayer({ path: 'Notes.md' })],
    })
  })
  return editor.view
}

async function openPage(mode: 'doc' | 'canvas') {
  vi.useFakeTimers()
  const path = 'Notes.md'
  const initial = 'Start\n\nBefore\n\nMiddle\n\n![[Work.db]]\n\nAfter\n'
  let text = initial
  disk.readTextFile.mockImplementation(async () => text)
  disk.writeTextFile.mockImplementation(async (_path, next) => { text = next; return { ok: true } })
  disk.readDatabase.mockResolvedValue({ status: 'ok', path: 'Work.db', data: table() })
  usePageStore.setState({ vaultRoot: 'Work' })
  vi.spyOn(viewMemory, 'readNoteSurfaceMode').mockReturnValue(mode)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  unmountPage = () => { root.unmount(); host.remove() }
  const probe: { view?: () => Booted['view'] | null } = {}
  await act(async () => {
    root.render(createElement(UnifiedPage, { path, initial, compact: true, probe }))
  })
  const view = probe.view?.()
  if (!view) throw new Error('Editor did not mount')
  const stage = view.dom.closest<HTMLElement>('.amx-stage')!
  return { view, stage, initial, text: () => text }
}

afterEach(async () => {
  await act(async () => {
    unmountPage?.()
    unmountPage = undefined
    if (editor && !editor.view.isDestroyed) await editor.destroy()
    await useDbStore.getState().flushAll(true)
    await flushNoteViewProps()
  })
  usePageStore.setState({ vaultRoot })
  useNoteViewStore.setState({ folders: {} })
  useDbStore.setState({ entries: {} })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const ROW_MIME = 'application/x-forsion-db-row'
const find = (selector: string) => editor.view.dom.querySelector<HTMLElement>(selector)!
async function drag(target: Element, type: string, dataTransfer: DataTransfer, clientY = 0, clientX = 75) {
  const event = new DragEvent(type, { bubbles: true, cancelable: true, clientX, clientY, dataTransfer })
  await act(async () => { target.dispatchEvent(event) })
  return event
}
async function dragTo(from: Element, to: Element, y = 0) {
  const data = new DataTransfer()
  await drag(from, 'dragstart', data)
  await drag(to, 'dragover', data, y)
  await drag(to, 'drop', data, y)
  await drag(from, 'dragend', data)
  return data
}
function select(view: Booted['view'], kind: string) {
  const { doc, tr } = view.state
  view.dispatch(tr.setSelection(TextSelection.create(doc, 1, kind === 'caret' ? 1 : doc.child(0).nodeSize + 2)))
}
/** 顶层块各占 20px，从上到下排开；返回某块下半区的 y。 */
function stack(view: Booted['view'], block: Element) {
  const blocks = [...view.dom.children]
  vi.spyOn(view.dom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 200))
  blocks.forEach((el, i) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, i * 20, 100, 20)))
  return blocks.indexOf(block) * 20 + 15
}
async function settle() {
  await act(async () => {
    await useDbStore.getState().flushAll(true)
    await flushNoteViewProps()
    await flushUnifiedPath('Notes.md', true)
  })
}
const plan = (status: string, title = 'Plan') => ({ path: 'Tasks/Plan.md', title, fm: { status } })
function showNotes(...props: ReturnType<typeof plan>[]) {
  usePageStore.setState({ vaultRoot: 'Work' })
  useNoteViewStore.setState({ folders: { Tasks: { status: 'ok', props } as FolderView } })
}

describe('嵌入看板拖卡', () => {
  it.each(['caret', 'paragraphs'])('换组写回表，正文不动（%s）', async selection => {
    const { view, initial, text } = await openPage('doc')
    const before = view.state.doc
    select(view, selection)
    await dragTo(view.dom.querySelector('.amx-db-card')!, view.dom.querySelector('.amx-db-lane:nth-child(2)')!)
    await settle()
    expect(disk.writeDatabase).toHaveBeenCalledOnce()
    const [first, second] = table().rows
    expect(disk.writeDatabase.mock.calls[0][1].rows).toEqual([{ ...first, cells: { ...first.cells, status: 'Done' } }, second])
    expect(view.state.doc.eq(before)).toBe(true)
    expect(text()).toBe(initial)
    expect(disk.writeTextFile).not.toHaveBeenCalled()
  })

  it('外层编辑器不接手起拖，拖动数据里只有行的专用类型', async () => {
    const view = await open()
    const data = new DataTransfer()
    data.setData('text/html', '<b>stale</b>')
    await drag(find('.amx-db-card'), 'dragstart', data)
    expect(view.dragging).toBeNull()
    expect(Array.from(data.types)).toEqual([ROW_MIME])
  })

  // 固定 posAtCoords 的返回值，编辑器才会走到正文落点处理；happy-dom 算不出坐标，不固定就提前返回。
  it.each(['doc', 'canvas'] as const)('松在嵌入外的正文上什么都不做（%s）', async mode => {
    const { view, stage, initial, text } = await openPage(mode)
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
    const before = view.state.doc
    for (const target of [view.dom.querySelector('p')!, stage]) await dragTo(view.dom.querySelector('.amx-db-card')!, target)
    await settle()
    expect(view.state.doc.eq(before)).toBe(true)
    expect(text()).toBe(initial)
    expect(disk.writeTextFile).not.toHaveBeenCalled()
    expect(disk.writeDatabase).not.toHaveBeenCalled()
  })

  it('跨段选区下松在正文上，不搬走选中的段落', async () => {
    const { view } = await openPage('doc')
    const last = view.dom.querySelector(':scope > p:last-of-type')!
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: view.state.doc.content.size - 2, inside: -1 })
    const y = stack(view, last)
    const before = view.state.doc
    select(view, 'paragraphs')
    await dragTo(view.dom.querySelector('.amx-db-card')!, last, y)
    expect(view.state.doc.eq(before)).toBe(true)
  })

  it('笔记视图：松在正文上不插入笔记路径，换组写松手那一刻的行', async () => {
    showNotes(plan('Open'))
    const view = await open('Work.db', { 'Work.db': noteTable('Tasks') })
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
    const before = view.state.doc
    await dragTo(find('.amx-db-card'), find('p'))
    expect(view.state.doc.eq(before)).toBe(true)
    await dragTo(find('.amx-db-card'), find('.amx-db-lane:nth-child(2)'))
    await settle()
    expect(disk.setPageFrontmatter.mock.calls).toEqual([['Tasks/Plan.md', { status: 'Done' }, true]])
    expect(view.state.doc.eq(before)).toBe(true)
  })

  it('拖动期间那一行没了，松手不写', async () => {
    showNotes(plan('Open'))
    await open('Work.db', { 'Work.db': noteTable('Tasks') })
    const data = new DataTransfer()
    await drag(find('.amx-db-card'), 'dragstart', data)
    await act(async () => showNotes())
    await drag(find('.amx-db-lane:nth-child(2)'), 'drop', data)
    await settle()
    expect(disk.setPageFrontmatter).not.toHaveBeenCalled()
  })

  it('两张表的行 id 相同，互拖不写', async () => {
    const copy = table()
    await open(['Work.db', 'Copy.db'], { 'Work.db': table(), 'Copy.db': copy })
    const boards = editor.view.dom.querySelectorAll('.amx-db-kanban')
    expect(boards).toHaveLength(2)
    await dragTo(boards[0].querySelector('.amx-db-card')!, boards[1].querySelector('.amx-db-lane:nth-child(2)')!)
    await settle()
    expect(disk.writeDatabase).not.toHaveBeenCalled()
  })

  it.each(['caret', 'paragraphs'])('嵌入表格的行手柄照样能排序（%s）', async selection => {
    const view = await open('Work.db|Table')
    const before = view.state.doc
    select(view, selection)
    const [source, target] = view.dom.querySelectorAll('.amx-db-rowdrag')
    await dragTo(source, target, 15)
    await settle()
    expect(disk.writeDatabase.mock.calls[0]?.[1].rows.map((r: { id: string }) => r.id)).toEqual(['r2', 'r1'])
    expect(view.state.doc.eq(before)).toBe(true)
  })
})

describe('不是拖行的拖放照旧', () => {
  it('外部文件松在嵌入上，块层仍把光标送到落点', async () => {
    const view = await open()
    const y = stack(view, find('.unified-embed-host'))
    const data = new DataTransfer()
    data.items.add(new File(['x'], 'report.pdf'))
    vi.spyOn(data, 'types', 'get').mockReturnValue(['Files']) // happy-dom 不给文件报 Files
    select(view, 'caret')
    await drag(find('.amx-db-lane'), 'dragover', data, y)
    const drop = await drag(find('.amx-db-lane'), 'drop', data, y)
    expect(view.state.selection.$from.parent.textContent).toBe('![[Work.db]]')
    expect(drop.dataTransfer!.files).toHaveLength(1)
    await settle()
    expect(disk.writeDatabase).not.toHaveBeenCalled()
  })

  it('手柄拖段落到嵌入上仍能放下', async () => {
    const view = await open()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(find('p'))
    find('p').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    const handle = view.dom.parentElement!.querySelector<HTMLElement>('.unified-gutter .drag-handle')!
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    const embed = find('.unified-embed-host')
    vi.spyOn(embed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 20))
    const data = new DataTransfer()
    data.setDragImage = vi.fn()
    await drag(handle, 'dragstart', data)
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: view.posAtDOM(embed, 0), inside: -1 })
    await drag(find('.amx-db'), 'dragover', data, 15)
    await drag(find('.amx-db'), 'drop', data, 15)
    const { doc } = view.state
    expect(doc.textBetween(0, doc.content.size, '|')).toBe('Before|Middle|![[Work.db]]|Start|After')
  })

  it('只读嵌入笔记里拖字，仍由外层编辑器写拖动数据', async () => {
    const inner = await bootEditor('Text', { v3: true, extra: [clipboard] })
    disk.resolveEmbed.mockResolvedValue({ owner: 'Source.md', content: 'Text', type: 'text-source' })
    registerBlockType({
      id: 'text-source', fileExtensions: [],
      Editor: ({ readOnly }) => createElement('div', { ref: (el: HTMLDivElement | null) => {
        if (!el) return
        inner.view.setProps({ editable: () => !readOnly })
        el.appendChild(inner.view.dom)
      } }),
    })
    try {
      const view = await open('Source.md')
      expect(inner.view.editable).toBe(false)
      inner.view.dispatch(inner.view.state.tr.setSelection(TextSelection.create(inner.view.state.doc, 1, 4)))
      vi.spyOn(inner.view, 'posAtCoords').mockReturnValue({ pos: 2, inside: 0 })
      const outerText = view.serializeForClipboard(view.state.selection.content()).text
      const start = vi.fn()
      find('.embed-body').addEventListener('dragstart', e => start(e.dataTransfer?.getData('text/plain').trim()))
      const data = new DataTransfer()
      await drag(find('.embed-body .ProseMirror p'), 'dragstart', data)
      expect(start).toHaveBeenCalledExactlyOnceWith('Tex')
      expect(view.dragging).not.toBeNull()
      expect(data.getData('text/plain')).toBe(outerText)
    } finally {
      await inner.destroy()
    }
  })
})
