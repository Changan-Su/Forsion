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

  it('undo keeps both sides of a binding the user still relies on: the agent connects two boxes, the user recolours the arrow', async () => {
    const arrowRef = [{ id: 'r', type: 'arrow' }]
    const boxes = scene([el('a', 1, { x: 0 }), el('b', 1, { x: 300 })])
    const connected = scene([
      el('a', 2, { x: 0, boundElements: arrowRef }), el('b', 2, { x: 300, boundElements: arrowRef }),
      el('r', 1, { type: 'arrow', startBinding: { elementId: 'a', fixedPoint: [0.5, 0.5], mode: 'orbit' }, endBinding: { elementId: 'b', fixedPoint: [0.5, 0.5], mode: 'orbit' } }),
    ])
    journal.recordAgentWrite('run-1', PATH, boxes, connected, 'rAAA')
    // The user recolours the arrow: its unit is skipped, the boxes are still the agent's.
    disk = blankDrawing(JSON.stringify(scene(connected.elements!.map((e) => (e.id === 'r' ? { ...e, version: 2, versionNonce: 222, strokeColor: '#e03131' } : e)))))
    const r = await journal.undoAgentRun('run-1', PATH)
    expect(r).toEqual({ ok: true, outcome: { restored: 2, skipped: 1, tombstoned: 0 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.r).toMatchObject({ version: 2, strokeColor: '#e03131', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } })
    expect(byId.r.isDeleted).toBeFalsy()
    expect(byId.a).toMatchObject({ version: 3, boundElements: arrowRef })
    expect(byId.b).toMatchObject({ version: 3, boundElements: arrowRef })
  })

  it('undo of a deleted arrow re-links it on an endpoint the user recoloured since (both sides agree), keeping the user\'s edit', async () => {
    const arrowRef = [{ id: 'r', type: 'arrow' }]
    const bound = scene([
      el('a', 1, { x: 0, boundElements: arrowRef }), el('b', 1, { x: 300, boundElements: arrowRef }),
      el('r', 1, { type: 'arrow', startBinding: { elementId: 'a', fixedPoint: [0.5, 0.5], mode: 'orbit' }, endBinding: { elementId: 'b', fixedPoint: [0.5, 0.5], mode: 'orbit' } }),
    ])
    // The agent deletes the arrow: both boxes drop it from boundElements.
    const deleted = scene([el('a', 2, { x: 0, boundElements: [] }), el('b', 2, { x: 300, boundElements: [] }), el('r', 2, { ...bound.elements![2], version: 2, versionNonce: 20, isDeleted: true })])
    journal.recordAgentWrite('run-1', PATH, bound, deleted, 'rAAA')
    // The user recolours box a: its unit is skipped.
    disk = blankDrawing(JSON.stringify(scene(deleted.elements!.map((e) => (e.id === 'a' ? { ...e, version: 3, versionNonce: 333, strokeColor: '#e03131' } : e)))))
    const r = await journal.undoAgentRun('run-1', PATH)
    expect(r).toEqual({ ok: true, outcome: { restored: 2, skipped: 1, tombstoned: 0 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.r.isDeleted).toBeFalsy()
    expect(byId.r).toMatchObject({ startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } })
    expect(byId.b).toMatchObject({ version: 3, boundElements: arrowRef })
    expect(byId.a).toMatchObject({ version: 4, strokeColor: '#e03131', x: 0, boundElements: arrowRef })
    expect(byId.a.versionNonce).not.toBe(333)
  })

  it('undo of a deleted arrow drops its binding to an endpoint the user deleted since', async () => {
    const arrowRef = [{ id: 'r', type: 'arrow' }]
    const bound = scene([
      el('a', 1, { boundElements: arrowRef }), el('b', 1, { x: 300, boundElements: arrowRef }),
      el('r', 1, { type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } }),
    ])
    const deleted = scene([el('a', 2, { boundElements: [] }), el('b', 2, { x: 300, boundElements: [] }), el('r', 2, { ...bound.elements![2], version: 2, versionNonce: 20, isDeleted: true })])
    journal.recordAgentWrite('run-1', PATH, bound, deleted, 'rAAA')
    // The user deletes box b for good (no tombstone left either).
    disk = blankDrawing(JSON.stringify(scene(deleted.elements!.filter((e) => e.id !== 'b'))))
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: true, outcome: { restored: 2, skipped: 1, tombstoned: 0 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.b).toBeUndefined()
    expect(byId.r).toMatchObject({ startBinding: { elementId: 'a' }, endBinding: null })
    expect(byId.a).toMatchObject({ boundElements: arrowRef })
  })

  it('undo brings back the bytes of an image the agent deleted, even after autosave dropped them from the board', async () => {
    const png = { mimeType: 'image/png', id: 'f1', dataURL: 'data:image/png;base64,iVBORw0KGgo=', created: 1 }
    const img = el('img', 1, { type: 'image', fileId: 'f1', status: 'saved' })
    const before = { ...scene([img, el('c', 1)]), files: { f1: png } }
    const after = { ...scene([{ ...img, version: 2, versionNonce: 20, isDeleted: true }, el('c', 1)]), files: { f1: png } }
    journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')
    await fresh() // the bytes survive a reload too
    // The open board autosaved: the tombstoned image's file is gone from the scene.
    disk = blankDrawing(JSON.stringify({ ...scene(after.elements!), files: {} }))
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: true, outcome: { restored: 1, skipped: 0, tombstoned: 0 } })
    const saved = JSON.parse(parseDrawing(disk)!.sceneJson)
    expect(saved.elements.find((e: SceneElement) => e.id === 'img')).toMatchObject({ fileId: 'f1', version: 3 })
    expect(saved.elements.find((e: SceneElement) => e.id === 'img').isDeleted).toBeFalsy()
    expect(saved.files).toEqual({ f1: png })
  })

  it('image bytes that would push a run over the memory cap are not journaled; the run itself is kept', () => {
    const huge = { mimeType: 'image/png', id: 'f1', dataURL: `data:image/png;base64,${'A'.repeat(journal.JOURNAL_MEMORY_BUDGET)}` }
    const img = el('img', 1, { type: 'image', fileId: 'f1' })
    journal.recordAgentWrite('run-1', PATH, { ...scene([img]), files: { f1: huge } }, scene([{ ...img, version: 2, isDeleted: true }]), 'rAAA')
    const j = journal.getBoardJournal('run-1', PATH)!
    expect(Object.keys(j.items)).toEqual(['img'])
    expect(j.files?.f1).toBeUndefined()
  })

  it('image bytes too big for localStorage stay in memory only; other runs still survive a reload', async () => {
    journal.recordAgentWrite('run-0', PATH, before, after, 'r0')
    const big = { mimeType: 'image/png', id: 'f1', dataURL: `data:image/png;base64,${'A'.repeat(2_000_000)}` }
    const img = el('img', 1, { type: 'image', fileId: 'f1' })
    journal.recordAgentWrite('run-1', PATH, { ...scene([img]), files: { f1: big } }, scene([{ ...img, version: 2, isDeleted: true }]), 'r1')
    expect(journal.getBoardJournal('run-1', PATH)!.files?.f1).toEqual(big)
    await fresh()
    expect(journal.findBoardJournal(PATH, ['r0'])?.runId).toBe('run-0')
    const j = journal.findBoardJournal(PATH, ['r1'])!
    expect(Object.keys(j.items)).toEqual(['img'])
    expect(j.files).toBeUndefined()
  })

  it('undo unbinds a kept arrow from a box it tombstones', async () => {
    // The agent adds box n and connects the user's box a to it; the user recolours the arrow; undo removes n.
    const arrowRef = [{ id: 'r', type: 'arrow' }]
    const pre = scene([el('a', 1)])
    const post = scene([
      el('a', 2, { boundElements: arrowRef }), el('n', 1, { x: 300, boundElements: arrowRef }),
      el('r', 1, { type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'n' } }),
    ])
    journal.recordAgentWrite('run-1', PATH, pre, post, 'rAAA')
    disk = blankDrawing(JSON.stringify(scene(post.elements!.map((e) => (e.id === 'r' ? { ...e, version: 2, versionNonce: 222 } : e)))))
    const r = await journal.undoAgentRun('run-1', PATH)
    expect(r).toEqual({ ok: true, outcome: { restored: 1, skipped: 1, tombstoned: 1 } })
    const byId = Object.fromEntries(elementsOf(disk).map((e) => [e.id, e]))
    expect(byId.n.isDeleted).toBe(true)
    expect(byId.r).toMatchObject({ version: 3, startBinding: { elementId: 'a' }, endBinding: null })
    expect(byId.r.versionNonce).not.toBe(222)
    expect(byId.a).toMatchObject({ version: 3, boundElements: arrowRef })
  })

  it('an id the user removed for good and the agent re-adds is journaled as added (undo never resurrects the old one)', async () => {
    journal.recordAgentWrite('run-1', PATH, scene([el('x', 1, { x: 0 })]), scene([el('x', 2, { x: 50 })]), 'r1')
    // The user removed x and its tombstone; the same run then adds a new element under the preferred id x.
    journal.recordAgentWrite('run-1', PATH, scene([]), scene([el('x', 1, { x: 900, versionNonce: 5 })]), 'r2')
    expect(journal.getBoardJournal('run-1', PATH)!.items.x).toMatchObject({ pre: null, version: 1, nonce: 5 })
    disk = blankDrawing(JSON.stringify(scene([el('x', 1, { x: 900, versionNonce: 5 })])))
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: true, outcome: { restored: 0, skipped: 0, tombstoned: 1 } })
    expect(elementsOf(disk)[0]).toMatchObject({ id: 'x', isDeleted: true, x: 900 })
  })

  it('ids named like Object.prototype members are journaled, survive a reload and undo', async () => {
    const pre = scene([el('constructor', 1, { x: 0 })])
    const post = scene([el('constructor', 2, { x: 50 }), el('__proto__', 1), el('toString', 1)])
    journal.recordAgentWrite('run-1', PATH, pre, post, 'rAAA')
    expect(Object.keys(journal.getBoardJournal('run-1', PATH)!.items).sort()).toEqual(['__proto__', 'constructor', 'toString'])
    await fresh() // through localStorage
    const items = journal.getBoardJournal('run-1', PATH)!.items
    expect(Object.keys(items).sort()).toEqual(['__proto__', 'constructor', 'toString'])
    expect(Object.getPrototypeOf(items)).toBeNull()
    expect(items.constructor).toMatchObject({ pre: { id: 'constructor', version: 1 } })
    disk = blankDrawing(JSON.stringify(post))
    expect(await journal.undoAgentRun('run-1', PATH)).toEqual({ ok: true, outcome: { restored: 1, skipped: 0, tombstoned: 2 } })
    const find = (id: string) => elementsOf(disk).find((e) => e.id === id)!
    expect(find('constructor')).toMatchObject({ x: 0, version: 3 })
    expect(find('__proto__').isDeleted).toBe(true)
    expect(find('toString').isDeleted).toBe(true)
  })

  it('memory is capped too: oldest runs go first, a run too big on its own is not kept (nor journaled again later)', () => {
    const big = (id: string, chars: number) => scene([el(id, 1, { note: 'x'.repeat(chars) })])
    const third = Math.floor(journal.JOURNAL_MEMORY_BUDGET / 3)
    // Three runs whose pre-images together exceed the budget: the oldest is dropped.
    for (const run of ['run-1', 'run-2', 'run-3']) journal.recordAgentWrite(run, PATH, big('a', third), scene([el('a', 2)]), `r-${run}`)
    expect(journal.getBoardJournal('run-1', PATH)).toBeNull()
    expect(journal.getBoardJournal('run-2', PATH)).not.toBeNull()
    expect(journal.getBoardJournal('run-3', PATH)).not.toBeNull()
    // One run alone over the budget: only it goes; its later (small) writes are not journaled as a partial run.
    journal.recordAgentWrite('run-huge', PATH, big('h', journal.JOURNAL_MEMORY_BUDGET), scene([el('h', 2)]), 'r-h1')
    expect(journal.getBoardJournal('run-huge', PATH)).toBeNull()
    expect(journal.getBoardJournal('run-3', PATH)).not.toBeNull()
    journal.recordAgentWrite('run-huge', PATH, scene([el('h', 2)]), scene([el('h', 3)]), 'r-h2')
    expect(journal.getBoardJournal('run-huge', PATH)).toBeNull()
    expect(journal.findBoardJournal(PATH, ['r-h2'])).toBeNull()
  })

  it('an unwritable localStorage never breaks recording', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } })
    expect(() => journal.recordAgentWrite('run-1', PATH, before, after, 'rAAA')).not.toThrow()
    expect(journal.getBoardJournal('run-1', PATH)).not.toBeNull()
  })
})
