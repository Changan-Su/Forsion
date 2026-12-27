import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { BacklinkRef } from '@amadeus-shared/ipc'
import { beforeEach, expect, it, vi } from 'vitest'
import { planTurnIntoPage, runTurnIntoPage, type TurnDeps } from './turnIntoPage'
import { retargetBacklinks } from './turnPageLinks'

const api = vi.hoisted(() => ({
  backlinks: vi.fn<(path: string) => Promise<BacklinkRef[]>>(),
  readTextFile: vi.fn(async () => '[[A#研究]]'),
  writeTextFile: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../api', () => ({ amadeus: api }))
vi.mock('../store/pageStore', () => ({
  usePageStore: { getState: () => ({ vaultRoot: 'Notes' }) },
  flushNoteForReplace: async () => {},
  holdLegacyForReplace: async () => ({ dirty: () => false, release: async () => {} }),
}))

const schema = new Schema({ nodes: {
  doc: { content: 'block+' },
  heading: { group: 'block', content: 'text*', attrs: { level: { default: 1 } } },
  paragraph: { group: 'block', content: 'text*' },
  text: { group: 'inline' },
} })

function conversion(heading = true) {
  const doc = schema.node('doc', null, heading ? [
    schema.node('heading', null, schema.text('研究')),
    schema.node('paragraph', null, schema.text('Body')),
  ] : [schema.node('paragraph', null, schema.text('Body ^b1'))])
  let state = EditorState.create({ doc })
  const view = {
    get state() { return state },
    dispatch: (tr: Transaction) => { state = state.apply(tr) },
  } as EditorView
  const pages = ['A.md', 'B.md']
  const deps: TurnDeps = {
    view, plan: planTurnIntoPage(state, null)!, pages, parent: 'A.md', childDir: 'A.fd',
    serialize: () => 'Body', createChild: vi.fn(async () => 'A.fd/Child.md'),
    readText: async () => null, flush: async () => {}, dirty: () => false, trash: async () => {},
    rebirth: async () => false, notify: vi.fn(), open: vi.fn(), changed: vi.fn(), alive: () => true,
    backlinks: () => api.backlinks('A.md'),
    retarget: (child, moved, refs) => retargetBacklinks('A.md', child, moved, [...pages, child], 'Notes', refs),
    restore: async () => ({ rewritten: [], failed: [] }),
  }
  return deps
}

beforeEach(() => { vi.clearAllMocks() })

it.each([true, false])('keeps the source and reports a failed backlink lookup (heading: %s)', async heading => {
  const d = conversion(heading)
  const before = d.view.state.doc
  api.backlinks.mockRejectedValueOnce(Error('vault-index-incomplete'))
  expect(await runTurnIntoPage(d)).toBe(false)
  expect(d.view.state.doc.eq(before)).toBe(true)
  expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('反链'))
  expect(d.createChild).not.toHaveBeenCalled()
  expect(d.changed).not.toHaveBeenCalled()
  expect(api.writeTextFile).not.toHaveBeenCalled()
})

it('does not create a child in a vault opened during the backlink lookup', async () => {
  const d = conversion()
  const before = d.view.state.doc
  let active = true
  d.alive = () => active
  api.backlinks.mockImplementationOnce(async () => { active = false; return [] })
  expect(await runTurnIntoPage(d)).toBe(false)
  expect(d.view.state.doc.eq(before)).toBe(true)
  expect(d.createChild).not.toHaveBeenCalled()
})

it.each([true, false])('checks references once before creating the child (has backlinks: %s)', async linked => {
  const d = conversion()
  api.backlinks.mockResolvedValueOnce(linked ? [{ path: 'B.md', title: 'B', snippet: '[[A#研究]]' }] : [])
  expect(await runTurnIntoPage(d)).toBe(true)
  expect(api.backlinks).toHaveBeenCalledBefore(vi.mocked(d.createChild))
  expect(d.view.state.doc.textContent).toBe('[[Child]]')
  if (linked) {
    await vi.waitFor(() => expect(api.writeTextFile).toHaveBeenCalledWith('B.md', '[[Child]]', expect.objectContaining({ strictExisting: true })))
  } else expect(api.writeTextFile).not.toHaveBeenCalled()
  expect(api.backlinks).toHaveBeenCalledOnce()
})
