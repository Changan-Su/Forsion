// The 'mode' action: what a chat mode may put on Agent Desk, and where.
import { describe, expect, it } from 'vitest'
import { deskReduce, unpackDeskMap, packDeskMap, type DeskCore, type DeskItem } from './deskPlan'

const doc = (name: string, more: Partial<DeskItem> = {}): DeskItem => ({ key: name, path: `/w/${name}.md`, name, at: 1, ...more })
const view = (type: string): DeskItem => ({ key: `mode:${type}`, path: '', name: type, at: 1, view: { type, params: { sessionId: 's' } } })
const works = view('chat-works'), board = view('plugin:film:board')
const names = (core: DeskCore) => core.items.map((x) => x.name)
const put = (core: DeskCore, item = works, opts = {}) => deskReduce(core, { type: 'mode', item, ...opts })

describe('a mode putting things on the Desk', () => {
  it('takes a pinned place of its own and leaves the other cell to the agent', () => {
    const empty = put({ items: [] }, works, { place: true })
    expect(empty.items).toMatchObject([{ name: 'chat-works', pin: true, by: 'mode' }])
    const beside = put({ items: [doc('a')] }, works, { place: true })
    expect(names(beside)).toEqual(['chat-works', 'a'])
    expect(names(put({ items: [doc('mine', { pin: true })] }, works, { place: true }))).toEqual(['mine', 'chat-works'])
  })
  it('swaps works and storyboard in its own cell, and keeps both in the list', () => {
    let core = put({ items: [] }, works, { place: true })
    core = put(core, board)
    expect(names(core)).toEqual(['plugin:film:board'])
    expect(core.recent?.map((x) => x.name)).toContain('chat-works')
    core = put(core, works)
    expect(names(core)).toEqual(['chat-works'])
    expect(core.recent?.map((x) => x.name)).toContain('plugin:film:board')
    expect(names(put(core, board, { keep: true }))).toEqual(['chat-works'])
  })
  it('leaves the cells alone once the user has changed them', () => {
    const placed = put({ items: [] }, works, { place: true })
    const picked = deskReduce(placed, { type: 'pick', slot: 0, item: doc('mine') })
    const after = put(picked, board)
    expect(names(after)).toEqual(['mine'])
    expect(after.recent?.map((x) => x.name)).toContain('plugin:film:board')
    const unpinned = deskReduce(placed, { type: 'unpin', slot: 0 })
    expect(unpinned.items[0].by).toBeUndefined()
    expect(names(put(unpinned, board))).toEqual(['chat-works'])
    // choosing the very same thing is also a choice
    const same = deskReduce(placed, { type: 'pick', slot: 0, item: works })
    expect(names(put(same, board))).toEqual(['chat-works'])
  })
  it('changes nothing when both cells are the user\'s, unless the user asked for it', () => {
    const full: DeskCore = { items: [doc('a', { pin: true }), doc('b', { pin: true })] }
    const kept = put(full, works, { place: true })
    expect(names(kept)).toEqual(['a', 'b'])
    expect(kept.recent?.map((x) => x.name)).toContain('chat-works')
    expect(names(put(full, works, { place: true, show: true }))).toEqual(['chat-works', 'b'])
  })
  it('never takes the cell a file is being written in', () => {
    const live = doc('draft', { live: { msgId: 'm', toolId: 't', tool: 'write_file' } })
    for (const items of [[live], [live, doc('b', { pin: true })], [doc('b', { pin: true }), live], [live, doc('b')]])
      for (const opts of [{ place: true }, { place: true, show: true }]) expect(names(put({ items }, works, opts))).toContain('draft')
  })
  it('brings a hidden cell into sight only for the user', () => {
    const core: DeskCore = { ...put({ items: [doc('a', { pin: true })] }, works, { place: true }), solo: 0 }
    expect(put(core).solo).toBe(0)
    expect(put(core, works, { show: true }).solo).not.toBe(0)
  })
  it('remembers across a restart whose cell it is', () => {
    const core = put({ items: [] }, works, { place: true })
    const back = unpackDeskMap(packDeskMap({ s: { ...core, size: 'half' } }, 1))
    expect(back.s.items[0]).toMatchObject({ pin: true, by: 'mode', view: { type: 'chat-works' } })
  })
})
