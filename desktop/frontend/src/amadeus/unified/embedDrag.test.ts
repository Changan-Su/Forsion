// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { TextSelection } from '@milkdown/kit/prose/state'
import { setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import type { DbFile } from '@amadeus-shared/db/schema'
import { setChatRefDrag } from '../../components/chatDragRef'
import { bootEditor, type Booted } from '../blocks/markdown/parseFidelity.testkit'
import { registerBlockType } from '../blocks/registry'
import { useDbStore } from '../store/dbStore'
import { flushNoteViewProps, useNoteViewStore, type FolderView } from '../store/noteViewStore'
import { usePageStore } from '../store/pageStore'
import { createBlockLayer } from './blockLayer'
import { CARD_W } from './canvas'
import * as canvasPrefs from './canvasPrefs'
import { createEmbedLayer } from './embedLayer'
import { flushUnifiedPath } from './lifecycle'
import { treeRefBlocks } from './treeRefDrop'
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
  const mdRef: { current: ((md: string) => boolean) | null } = { current: null }
  // 侧栏引用冒泡到笔记面板时，面板会调用该实例的正文插入口。
  host.addEventListener('drop', e => {
    const blocks = treeRefBlocks(e.dataTransfer)
    if (blocks.length) mdRef.current!(blocks.join('\n\n'))
  })
  await act(async () => {
    root.render(createElement(UnifiedPage, { path, initial, compact: true, probe, mdRef }))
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

const find = (selector: string) => editor.view.dom.querySelector<HTMLElement>(selector)!
async function drag(target: Element, type: string, dataTransfer: DataTransfer, clientY = 0, clientX = 75) {
  const event = new DragEvent(type, { bubbles: true, cancelable: true, clientX, clientY, dataTransfer })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

function box(el: Element) {
  const rect = new DOMRect(0, 0, 100, 20)
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect)
}

it.each(['caret', 'paragraphs'])('moves only the embedded card and does not write the note (%s)', async selection => {
  const { view, stage, initial, text } = await openPage('doc')
  const before = view.state.doc
  const card = view.dom.querySelector<HTMLElement>('.amx-db-card')!
  const lane = view.dom.querySelector<HTMLElement>('.amx-db-lane:nth-child(2)')!
  box(view.dom.querySelector('.unified-embed-host')!)
  const end = selection === 'caret' ? 1 : before.child(0).nodeSize + 2
  view.dispatch(view.state.tr.setSelection(TextSelection.create(before, 1, end)))
  const outerDrop = vi.fn()
  stage.addEventListener('drop', e => outerDrop(e.dataTransfer?.getData('text/plain')))
  const data = new DataTransfer()
  const received = vi.fn()
  lane.addEventListener('drop', e => received(e.dataTransfer?.getData('text/plain')))
  await drag(card, 'dragstart', data)
  expect.soft(view.dragging).toBeNull()
  await drag(lane, 'dragover', data)
  expect(view.state.selection.$from.sameParent(view.state.selection.$to)).toBe(selection === 'caret')
  await drag(lane, 'drop', data)
  await drag(card, 'dragend', data)
  await act(async () => {
    await useDbStore.getState().flushAll(true)
    await flushUnifiedPath('Notes.md', true)
  })
  expect(received).toHaveBeenCalledExactlyOnceWith('r1')
  expect(lane.querySelector('.amx-db-card-title')?.textContent).toBe('First')
  expect(view.dom.querySelector('.amx-db-lane:first-child .amx-db-card')).toBeNull()
  const expected = table()
  expected.rows[0].cells.status = 'Done'
  expect(disk.writeDatabase).toHaveBeenCalledExactlyOnceWith('Work.db', expected)
  expect(disk.setPageFrontmatter).not.toHaveBeenCalled()
  expect(view.state.doc.eq(before)).toBe(true)
  expect(text()).toBe(initial)
  expect(disk.writeTextFile).not.toHaveBeenCalled()
  expect(outerDrop).not.toHaveBeenCalled()
})

it.each(['table', 'note view'])('rejects a reused card after a same-path reload into a %s', async replacement => {
  const path = 'Tasks/Plan.md'
  const source = table()
  source.rows[0].id = path
  usePageStore.setState({ vaultRoot: 'Work' })
  useNoteViewStore.setState({ folders: {
    Tasks: { status: 'ok', props: [{ path, title: 'Plan', fm: { status: 'Open' } }] },
  } })
  const view = await open('Work.db', { 'Work.db': source })
  const before = view.state.doc
  const entry = () => useDbStore.getState().entries['Work.db']
  const original = entry()
  const card = find('.amx-db-lane:first-child .amx-db-card')
  expect(find('.amx-db-lane:first-child .amx-db-chip').textContent).toBe('Open')
  const data = new DataTransfer()
  await drag(card, 'dragstart', data)
  const next = replacement === 'table' ? structuredClone(source) : noteTable('Tasks')
  disk.readDatabase.mockResolvedValue({ status: 'ok', path: 'Work.db', data: next })
  await act(async () => { await useDbStore.getState().reloadByPath('Work.db') })
  expect(original.identity).toBeTruthy()
  expect(entry().identity).toBe(original.identity)
  expect(entry().data).toBe(next)
  expect(find('.amx-db-lane:first-child .amx-db-card')).toBe(card)
  expect(card.querySelector('.amx-db-card-title')?.textContent).toBe(replacement === 'table' ? 'First' : 'Plan')
  const lane = find('.amx-db-lane:nth-child(2)')
  expect(lane.querySelector('.amx-db-chip')?.textContent).toBe('Done')
  const received = vi.fn()
  lane.addEventListener('drop', e => received(e.dataTransfer?.getData('text/plain')))
  await drag(lane, 'dragover', data)
  await drag(lane, 'drop', data)
  await useDbStore.getState().flushAll(true)
  await flushNoteViewProps()
  expect.soft(received).not.toHaveBeenCalled()
  expect.soft(disk.writeDatabase).not.toHaveBeenCalled()
  expect.soft(disk.setPageFrontmatter).not.toHaveBeenCalled()
  expect.soft(useNoteViewStore.getState().folders.Tasks.props[0].fm.status).toBe('Open')
  expect(find('.amx-db-lane:first-child .amx-db-card')).toBe(card)
  expect(view.state.doc.eq(before)).toBe(true)
})

it('drops the next sidebar note at the canvas pointer when the dragged card disappears without dragend', async () => {
  const { view, stage } = await openPage('canvas')
  const before = view.state.doc
  vi.spyOn(canvasPrefs, 'canvasDoubleClickFocusEnabled').mockReturnValue(false)
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(view.dom.querySelector('p'))
  vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 2, inside: 0 })
  await act(async () => { stage.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
  expect(view.hasFocus()).toBe(true)
  expect(view.state.selection.from).toBe(2)
  const card = view.dom.querySelector('.amx-db-card')!
  const data = new DataTransfer()
  const start = vi.fn()
  stage.addEventListener('dragstart', () => start())
  await drag(card, 'dragstart', data)
  const next = table()
  next.rows.shift()
  disk.readDatabase.mockResolvedValue({ status: 'ok', path: 'Work.db', data: next })
  await act(async () => { await useDbStore.getState().reloadByPath('Work.db') })
  expect(card.isConnected).toBe(false)
  const lane = view.dom.querySelector('.amx-db-lane:nth-child(2)')!
  await drag(lane, 'dragover', data)
  await drag(lane, 'drop', data)
  expect(view.state.doc.eq(before)).toBe(true)
  expect.soft(start).not.toHaveBeenCalled()

  const sidebar = new DataTransfer()
  setChatRefDrag(sidebar, [{ kind: 'note', path: 'Work/Item.md' }])
  await drag(document.body, 'dragstart', sidebar)
  await drag(stage, 'dragover', sidebar, 600, 900)
  await drag(stage, 'drop', sidebar, 600, 900)
  const doc = view.state.doc
  expect.soft(doc.child(1).textContent).toBe('Before')
  expect.soft(doc.content.cut(0, before.content.size).eq(before.content)).toBe(true)
  expect(doc.childCount).toBe(before.childCount + 1)
  const added = doc.lastChild!
  expect(added.type.name).toBe('amadeusCanvasCard')
  expect(added.attrs).toMatchObject({ x: 900 - CARD_W / 2, y: 600 - 24 })
  expect(added.textContent).toBe('![[Work/Item]]')
})

it.each(['active', 'blur', 'dragend'])('does not move selected paragraphs on a card drop (%s)', async (state) => {
  const view = await open()
  const before = view.state.doc
  const card = find('.amx-db-card')
  const lane = find('.amx-db-lane:nth-child(2)')
  box(find('.unified-embed-host'))
  view.dispatch(view.state.tr.setSelection(TextSelection.create(before, 1, before.child(0).nodeSize + 2)))
  expect(view.state.selection.$from.sameParent(view.state.selection.$to)).toBe(false)
  const data = new DataTransfer()
  await drag(card, 'dragstart', data)
  await drag(lane, 'dragover', data, 15)
  if (state === 'blur') window.dispatchEvent(new Event('blur'))
  if (state === 'dragend') await drag(card, 'dragend', data)
  await drag(lane, 'drop', data, 15)
  expect(view.state.doc.eq(before)).toBe(true)
  expect(lane.querySelectorAll('.amx-db-card')).toHaveLength(state === 'active' ? 2 : 1)
})

it('opens the clicked card without starting an outer mouse gesture', async () => {
  const view = await open()
  const coords = vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
  const title = find('.amx-db-card-title')
  title.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  expect(coords).not.toHaveBeenCalled()
  await act(async () => { title.click() })
  expect(document.querySelector('.amx-db-peek')?.getAttribute('aria-label')).toBe('First')
})

it.each(['same ID', 'file ID', 'note path'])('rejects a drop on another board (%s)', async (kind) => {
  const source = kind === 'note path' ? noteTable('Tasks') : table()
  const other = kind === 'same ID' ? table() : noteTable('Archive')
  if (kind === 'file ID') source.rows[0].id = 'Other.db'
  if (kind === 'same ID') other.rows[0].cells.title = 'Different'
  const original = JSON.stringify(other)
  let text = original
  disk.setPageFrontmatter.mockImplementation(async (path, patch) => {
    if (path === 'Other.db') text = setFmExtraOnSource(text, patch)
  })
  usePageStore.setState({ vaultRoot: 'Work' })
  const folders: Record<string, FolderView> = {
    Tasks: { status: 'ok', props: [{ path: 'Tasks/Plan.md', title: 'Plan', fm: { status: 'Open' } }] },
    Archive: { status: 'ok', props: [{ path: 'Archive/Item.md', title: 'Item', fm: { status: 'Done' } }] },
  }
  useNoteViewStore.setState({ folders: structuredClone(folders) })
  const view = await open(['Work.db', 'Other.db'], { 'Work.db': source, 'Other.db': other })
  const [left, right] = view.dom.querySelectorAll('.amx-db-kanban')
  const card = left.querySelector('.amx-db-card')!
  const lane = right.querySelector('.amx-db-lane:nth-child(2)')!
  const drop = vi.fn()
  lane.addEventListener('drop', drop)
  const data = new DataTransfer()
  await drag(card, 'dragstart', data)
  await drag(lane, 'dragover', data)
  await drag(lane, 'drop', data)
  await useDbStore.getState().flushAll(true)
  await flushNoteViewProps()
  expect.soft(text).toBe(original)
  expect.soft(disk.setPageFrontmatter).not.toHaveBeenCalled()
  expect.soft(disk.writeDatabase).not.toHaveBeenCalled()
  expect(drop).not.toHaveBeenCalled()
  expect(useNoteViewStore.getState().folders).toEqual(folders)
  expect(left.querySelectorAll('.amx-db-lane:first-child .amx-db-card')).toHaveLength(1)
  expect(lane.querySelectorAll('.amx-db-card')).toHaveLength(1)
})

it('keeps a note path local to its board and saves the new property there', async () => {
  usePageStore.setState({ vaultRoot: 'Work' })
  const path = 'Tasks/Plan.md'
  useNoteViewStore.setState({ folders: {
    Tasks: { status: 'ok', props: [{ path, title: 'Plan', fm: { status: 'Open' } }] },
  } })
  const view = await open('Work.db', { 'Work.db': noteTable('Tasks') })
  const before = view.state.doc
  const outerDrop = vi.fn()
  view.dom.addEventListener('drop', e => outerDrop(e.dataTransfer?.getData('text/plain')))
  const data = new DataTransfer()
  await drag(find('.amx-db-card'), 'dragstart', data)
  expect(data.types).not.toHaveLength(0)
  expect.soft(data.getData('text/plain')).toBe('')
  for (const type of data.types) expect.soft(data.getData(type)).not.toContain(path)
  await drag(find('.amx-db-lane:nth-child(2)'), 'drop', data)
  await flushNoteViewProps()
  await useDbStore.getState().flushAll(true)
  expect(disk.setPageFrontmatter).toHaveBeenCalledExactlyOnceWith(path, { status: 'Done' }, true)
  expect(disk.writeDatabase).not.toHaveBeenCalled()
  expect(view.state.doc.eq(before)).toBe(true)
  expect(outerDrop).not.toHaveBeenCalled()
})

it.each([
  ['row', 'Table', '.amx-db-rowdrag', 'r1'],
  ['column', 'Table', '.amx-db-thbtn[draggable="true"]', 'status'],
  ['group', 'Groups', '.amx-db-group-option', 'value:"Open"'],
])('reorders the embedded %s without dragging the outer selection', async (kind, tab, selector, id) => {
  const view = await open(`Work.db|${tab}`)
  const before = view.state.doc
  if (tab === 'Groups') {
    await act(async () => find('[aria-label="view settings"]').click())
    await act(async () => find('.amx-db-groupbtn').click())
  }
  const data = new DataTransfer()
  const [source, target] = view.dom.querySelectorAll<HTMLElement>(selector)
  const received = vi.fn()
  target.addEventListener('drop', e => received(e.dataTransfer?.getData('text/plain')))
  await drag(source, 'dragstart', data)
  expect(view.dragging).toBeNull()
  await drag(target, 'dragover', data, 15)
  await drag(target, 'drop', data, 15)
  expect(received).toHaveBeenCalledWith(id)
  await drag(source, 'dragend', data)
  await useDbStore.getState().flushAll(true)
  expect(disk.writeDatabase).toHaveBeenCalledOnce()
  const saved: DbFile = disk.writeDatabase.mock.calls[0][1]
  if (kind === 'row') expect(saved.rows.map(row => row.id)).toEqual(['r2', 'r1'])
  if (kind === 'column') expect(saved.columns.map(col => col.id)).toEqual(['title', 'details', 'status'])
  if (kind === 'group') expect(saved.views?.[2].groupOrder).toEqual(['value:"Done"', 'value:"Open"', 'empty:'])
  expect(view.state.doc.eq(before)).toBe(true)
})

it('does not insert a card ID when released over the surrounding text', async () => {
  const view = await open()
  const before = view.state.doc
  const data = new DataTransfer()
  const coords = vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
  await drag(find('.amx-db-card'), 'dragstart', data)
  expect((await drag(find('p'), 'drop', data)).defaultPrevented).toBe(true)
  expect(coords).not.toHaveBeenCalled()
  expect(view.state.doc.eq(before)).toBe(true)
})

it('passes external file events to the editor even after a cancelled card drag', async () => {
  const view = await open()
  const card = find('.amx-db-card')
  const data = new DataTransfer()
  await drag(card, 'dragstart', data)
  await drag(card, 'dragend', data)
  const files = new DataTransfer()
  files.items.add(new File(['test'], 'Work.txt'))
  Object.defineProperty(files, 'types', { value: ['Files'] })
  const outer = vi.fn(() => true)
  view.setProps({ handleDOMEvents: { dragenter: outer, dragover: outer, drop: outer } })
  for (const type of ['dragenter', 'dragover', 'drop']) await drag(find('.amx-db'), type, files)
  expect(outer).toHaveBeenCalledTimes(3)
})

it('does not insert a card ID into a second pane of the same note', async () => {
  const view = await open()
  let other!: Booted
  await act(async () => {
    other = await bootEditor(editor.md(), { extra: [clipboard, ...createEmbedLayer({ path: 'Notes.md' })] })
  })
  try {
    const before = other.view.state.doc
    const original = view.state.doc
    vi.spyOn(other.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
    const data = new DataTransfer()
    await drag(find('.amx-db-card'), 'dragstart', data)
    await drag(other.view.dom.querySelector('p')!, 'drop', data)
    expect(other.view.state.doc.eq(before)).toBe(true)
    expect(view.state.doc.eq(original)).toBe(true)
    const local = new DataTransfer()
    const lane = other.view.dom.querySelector('.amx-db-lane:nth-child(2)')!
    await drag(other.view.dom.querySelector('.amx-db-card')!, 'dragstart', local)
    await drag(lane, 'drop', local)
    expect(lane.querySelectorAll('.amx-db-card')).toHaveLength(2)
  } finally {
    await act(async () => { await other.destroy() })
  }
})

it('removes the drop listener when the editor closes during a drag', async () => {
  await open()
  const data = new DataTransfer()
  await drag(find('.amx-db-card'), 'dragstart', data)
  await act(async () => { await editor.destroy() })
  expect((await drag(document.body, 'drop', data)).defaultPrevented).toBe(false)
})

it.each(['dragend', 'blur'])('lets identical external text through after %s', async (end) => {
  const view = await open()
  const drop = vi.fn(() => true)
  view.setProps({ handleDOMEvents: { drop } })
  const data = new DataTransfer()
  await drag(find('.amx-db-card'), 'dragstart', data)
  if (end === 'blur') window.dispatchEvent(new Event('blur'))
  else await drag(find('.amx-db-card'), 'dragend', data)
  const external = new DataTransfer()
  external.setData('text/plain', 'r1')
  await drag(find('p'), 'drop', external)
  expect(drop).toHaveBeenCalledOnce()
})

it('moves the embed itself to the end with its block handle', async () => {
  const view = await open()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const embed = find('.unified-embed')
  const tail = find('p:last-child')
  box(tail)
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(embed)
  embed.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
  const handle = view.dom.parentElement!.querySelector<HTMLElement>('.unified-gutter .drag-handle')!
  handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  const data = new DataTransfer()
  data.setDragImage = vi.fn()
  await drag(handle, 'dragstart', data)
  expect(data.getData('text/plain')).toContain('Work.db')
  await drag(tail, 'dragover', data, 30)
  await drag(tail, 'drop', data, 30)
  await drag(handle, 'dragend', data)
  expect(view.state.doc.lastChild?.textContent).toBe('![[Work.db]]')
  expect(view.state.doc.childCount).toBe(5)
})

it('passes the selected text from a read-only nested editor to the outer drag handler', async () => {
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
    // 只读笔记沿用外层编辑器的选区序列化，不进入多维表拖放。
    expect(view.dragging).not.toBeNull()
    expect(data.getData('text/plain')).toBe(outerText)
  } finally {
    await inner.destroy()
  }
})
