// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import type { DbFile } from '@amadeus-shared/db/schema'
import { bootEditor, type Booted } from '../blocks/markdown/parseFidelity.testkit'
import { registerBlockType } from '../blocks/registry'
import { useDbStore } from '../store/dbStore'
import { createEmbedLayer } from './embedLayer'

const disk = vi.hoisted(() => ({ readDatabase: vi.fn(), writeDatabase: vi.fn(), resolveEmbed: vi.fn() }))
vi.mock('../api', () => ({ amadeus: disk }))

let editor: Booted
async function open(ref = 'Work.db') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const db: DbFile = {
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
  disk.readDatabase.mockResolvedValue({ status: 'ok', path: 'Work.db', data: db })
  await act(async () => {
    editor = await bootEditor(`Before\n\n![[${ref}]]\n\nAfter\n`, { extra: [clipboard, ...createEmbedLayer({ path: 'Notes.md' })] })
  })
  return editor.view
}

afterEach(async () => {
  await act(async () => {
    await editor?.destroy()
    await useDbStore.getState().flushAll(true)
  })
  useDbStore.setState({ entries: {} })
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const find = (selector: string) => editor.view.dom.querySelector<HTMLElement>(selector)!
async function drag(target: Element, type: string, dataTransfer: DataTransfer) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

it('moves a card between embedded lanes, persists its status and leaves the note intact', async () => {
  const view = await open()
  const before = view.state.doc
  const card = find('.amx-db-card')
  const lane = find('.amx-db-lane:nth-child(2)')
  const data = new DataTransfer()
  await drag(card, 'dragstart', data)
  expect.soft(data.getData('text/plain')).toBe('r1')
  expect.soft(Array.from(data.types)).toEqual(['text/plain'])
  expect.soft(view.dragging).toBeNull()
  await drag(lane, 'dragover', data)
  await drag(lane, 'drop', data)
  await drag(card, 'dragend', data)
  await useDbStore.getState().flushAll(true)
  expect(lane.querySelector('.amx-db-card-title')?.textContent).toBe('First')
  expect(find('.amx-db-lane').querySelector('.amx-db-card')).toBeNull()
  expect(disk.writeDatabase).toHaveBeenCalledWith('Work.db', expect.objectContaining({
    rows: [
      { id: 'r1', cells: { title: 'First', status: 'Done' } },
      { id: 'r2', cells: { title: 'Second', status: 'Done' } },
    ],
  }))
  expect(view.state.doc.eq(before)).toBe(true)
})

it.each([
  ['row', 'Table', '.amx-db-rowdrag', 'r1'],
  ['column', 'Table', '.amx-db-thbtn[draggable="true"]', 'status'],
  ['group', 'Groups', '.amx-db-group-option', 'value:"Open"'],
])('keeps the embedded %s drag identifier out of the outer selection', async (_, tab, selector, id) => {
  const view = await open(`Work.db|${tab}`)
  if (tab === 'Groups') {
    await act(async () => find('[aria-label="view settings"]').click())
    await act(async () => find('.amx-db-groupbtn').click())
  }
  const data = new DataTransfer()
  const source = find(selector)
  await drag(source, 'dragstart', data)
  expect(data.getData('text/plain')).toBe(id)
  expect(view.dragging).toBeNull()
  await drag(source, 'dragend', data)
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

it('leaves a block drag from outside the widget to the editor', async () => {
  const view = await open()
  const drop = vi.fn(() => true)
  view.setProps({ handleDOMEvents: { drop } })
  const data = new DataTransfer()
  await drag(find('.amx-db-card'), 'dragstart', data)
  await drag(find('.amx-db-card'), 'dragend', data)
  const block = new DataTransfer()
  block.setData('text/html', '<p>![[Work.db]]</p>')
  block.setData('text/plain', '![[Work.db]]')
  await drag(find('.amx-db'), 'drop', block)
  expect(drop).toHaveBeenCalledOnce()
})

it('still passes text drags from a read-only note through the widget', async () => {
  disk.resolveEmbed.mockResolvedValue({ owner: 'Source.md', content: 'Text', type: 'text-source' })
  registerBlockType({
    id: 'text-source', fileExtensions: [],
    Editor: ({ readOnly, content }) => createElement('span', { className: readOnly ? 'readonly' : '' }, content),
  })
  const view = await open('Source.md')
  const start = vi.fn(() => true)
  view.setProps({ handleDOMEvents: { dragstart: start } })
  const data = new DataTransfer()
  data.setData('text/plain', 'Text')
  await drag(find('.readonly'), 'dragstart', data)
  expect(start).toHaveBeenCalledOnce()
})
