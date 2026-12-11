/** "Undo this change" for Tangu's board writes: pre-images per (run, board), undo restores / tombstones / skips what the
 *  user changed since, through the confirmed write path; survives a reload via localStorage, scoped by vault root. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import type { SceneElement, SceneLike } from '@amadeus-shared/excalidraw/reconcile'

const vault = vi.hoisted(() => ({ root: '/vault-a' }))
vi.mock('../store/pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: vault.root }), subscribe: () => () => {} } }))

const PATH = 'Weekly.excalidraw.md'
const el = (id: string, version: number, extra: Record<string, unknown> = {}): SceneElement => ({ id, type: 'rectangle', version, versionNonce: version * 10, x: 0, ...extra })
const scene = (elements: SceneElement[]): SceneLike => ({ type: 'excalidraw', version: 2, elements, appState: {} })
const elementsOf = (source: string): SceneElement[] => JSON.parse(parseDrawing(source)!.sceneJson).elements

let disk: string
let ls: Map<string, string>
let journal: typeof import('./journal')
let store: typeof import('../store/drawingStore')

async function fresh(): Promise<void> {
  vi.resetModules()
  vi.stubGlobal('window', {
    addEventListener: () => {},
    amadeus: {
      onExternalChange: () => () => {},
      readDrawing: async () => ({ status: 'ok', path: PATH, source: disk }),
      writeDrawing: async (_p: string, next: string, base: string) => {
        if (base !== textFingerprint(disk)) return { ok: false, current: disk }
        disk = next
        return { ok: true }
      },
    },
  })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, v) },
    removeItem: (k: string) => { ls.delete(k) },
  })
  store = await import('../store/drawingStore')
  journal = await import('./journal')
}

beforeEach(async () => {
  vault.root = '/vault-a'
  ls = new Map()
  await fresh()
})
afterEach(() => vi.unstubAllGlobals())

// Before the agent: a (v1), b (v1), c (v1). The agent updates a → v2, deletes b → v2 tombstone, adds n (+ bound text t).
const before = scene([el('a', 1), el('b', 1), el('c', 1)])
const after = scene([
  el('a', 2, { x: 50 }), el('b', 2, { isDeleted: true }), el('c', 1),
  el('n', 1, { boundElements: [{ id: 't', type: 'text' }] }), el('t', 1, { type: 'text', containerId: 'n' }),
])

describe('board undo journal', () => {
  it('journals exactly the touched elements (bound text included) and finds the run by a written revision', () => {
    journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')
    const j = journal.getBoardJournal('run-1', PATH)!
    expect(Object.keys(j.items).sort()).toEqual(['a', 'b', 'n', 't'])
    expect(j.items.a.pre).toMatchObject({ id: 'a', version: 1, x: 0 })
    expect(j.items.n.pre).toBeNull()
    expect(journal.findBoardJournal(PATH, ['rZZZ', 'rAAA'])?.runId).toBe('run-1')
    expect(journal.findBoardJournal(PATH, ['rZZZ'])).toBeNull()
    expect(journal.findBoardJournal('Other.excalidraw.md', ['rAAA'])).toBeNull()
  })

  it('undo restores what the agent changed, tombstones what it added and skips what the user changed since', async () => {
    journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')
    // After the agent: the user moved c (never touched by the agent) and edited the agent's new box n.
    disk = blankDrawing(JSON.stringify(scene([
      el('a', 2, { x: 50 }), el('b', 2, { isDeleted: true }), el('c', 2, { x: 9 }),
      el('n', 2, { boundElements: [{ id: 't', type: 'text' }] }), el('t', 1, { type: 'text', containerId: 'n' }),
    ])))
    const seen: unknown[] = []
    await store.useDrawStore.getState().load(PATH, PATH)
    store.registerDrawingApplier(PATH, (_remote, hint) => seen.push(hint))
    const r = await journal.undoAgentRun('run-1', PATH)
    // a restored, b restored (un-deleted), n + its label t skipped as one unit (the user edited the box)
    expect(r).toEqual({ ok: true, outcome: { restored: 2, skipped: 1, tombstoned: 0 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.a).toMatchObject({ x: 0, version: 3 })
    expect(byId.a.versionNonce).not.toBe(20)
    expect(byId.b).toMatchObject({ version: 3 })
    expect(byId.b.isDeleted).toBeFalsy()
    expect(byId.c).toMatchObject({ version: 2, x: 9 }) // never the agent's: untouched
    expect(byId.n).toMatchObject({ version: 2 }) // the user's edit stays
    expect(byId.t).toMatchObject({ version: 1 }) // never a box without its label
    expect(byId.t.isDeleted).toBeFalsy()
    expect(seen).toEqual([{ agentTurn: 'run-1:undo' }])
    expect(journal.getBoardJournal('run-1', PATH)?.undone).toMatchObject({ restored: 2, skipped: 1, tombstoned: 0 })
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: false, reason: 'nothing' })
    // A later write in the same run starts a fresh journal (the undone items are not revived as "changed since").
    journal.recordAgentWrite('run-1', PATH, scene([el('c', 2)]), scene([el('c', 3)]), 'rBBB')
    expect(Object.keys(journal.getBoardJournal('run-1', PATH)!.items)).toEqual(['c'])
  })

  it('tombstones what the agent added when the user left it alone', async () => {
    journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')
    disk = blankDrawing(JSON.stringify(after))
    const r = await journal.undoAgentRun('run-1', PATH)
    expect(r).toEqual({ ok: true, outcome: { restored: 2, skipped: 0, tombstoned: 1 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.n).toMatchObject({ isDeleted: true, version: 2 })
    expect(byId.t).toMatchObject({ isDeleted: true, version: 2 })
  })

  it('a second touch in the same run keeps the first pre-image, unless the user changed the element in between', () => {
    journal.recordAgentWrite('run-1', PATH, before, after, 'r1')
    // Second agent write in the run: a touched again (from the agent's own v2 → v3), c touched after the user moved it (v1 → user v2 → agent v3)
    const before2 = scene([el('a', 2, { x: 50 }), el('c', 2, { x: 9 })])
    const after2 = scene([el('a', 3, { x: 70 }), el('c', 3, { x: 100 })])
    journal.recordAgentWrite('run-1', PATH, before2, after2, 'r2')
    const j = journal.getBoardJournal('run-1', PATH)!
    expect(j.items.a).toMatchObject({ pre: { version: 1, x: 0 }, version: 3, nonce: 30 })
    expect(j.items.c).toMatchObject({ pre: { version: 2, x: 9 }, version: 3 })
    expect(j.revisions).toEqual(['r1', 'r2'])
    // c's pre-image is the agent's first touch here (c was not touched in write 1): user's v2
    const again = scene([el('a', 4, { x: 1 }), el('c', 4, { x: 2 })])
    journal.recordAgentWrite('run-1', PATH, scene([el('a', 3, { x: 70 }), el('c', 3, { x: 100, versionNonce: 77 })]), again, 'r3')
    // c's on-disk nonce (77) is not the one the agent wrote (30) → the user changed it in between → re-based
    expect(journal.getBoardJournal('run-1', PATH)!.items.c.pre).toMatchObject({ version: 3, versionNonce: 77 })
  })

  it('survives a reload on this device and is scoped by vault root', async () => {
    journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')
    await fresh() // same localStorage, new module instances
    expect(journal.findBoardJournal(PATH, ['rAAA'])?.runId).toBe('run-1')
    vault.root = '/vault-b'
    expect(journal.findBoardJournal(PATH, ['rAAA'])).toBeNull()
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: false, reason: 'nothing' })
  })

  it('keeps only the newest runs', () => {
    for (let i = 0; i < journal.JOURNAL_RUNS + 5; i++) journal.recordAgentWrite(`run-${i}`, PATH, before, after, `r${i}`)
    expect(journal.getBoardJournal('run-0', PATH)).toBeNull()
    expect(journal.getBoardJournal(`run-${journal.JOURNAL_RUNS + 4}`, PATH)).not.toBeNull()
    expect(JSON.parse(ls.get('forsion.boardAgent.journal.v1')!)).toHaveLength(journal.JOURNAL_RUNS)
  })

  it('an unwritable localStorage never breaks recording', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } })
    expect(() => journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')).not.toThrow()
    expect(journal.getBoardJournal('run-1', PATH)).not.toBeNull()
  })
})
