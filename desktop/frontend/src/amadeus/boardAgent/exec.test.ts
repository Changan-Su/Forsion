/** Tangu board_edit on the desktop: the confirmed agent write (drawingStore.writeDrawingConfirmed) through the real store,
 *  with a stubbed vault bridge and a fake Xuan agent core. Stale writes are refused, never merged. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { BOARD_REPLY_MAX_IDS, boardRevision, type BoardEditReply } from '../../../../../tangu-agent/src/contracts/board'
import type { XuanAgentCore } from '../blocks/excalidraw/xuanRuntime'

const page = vi.hoisted(() => ({ root: '/vault', subs: [] as Array<(next: unknown, prev: unknown) => void> }))
vi.mock('../store/pageStore', () => ({
  onNotePathGone: () => () => {},
  usePageStore: { getState: () => ({ vaultRoot: page.root }), subscribe: (fn: (next: unknown, prev: unknown) => void) => { page.subs.push(fn); return () => {} } },
}))
/** The window switches to another vault (pageStore → drawingStore's subscriber bumps the root generation). */
const switchVault = (root: string): void => {
  const prev = { vaultRoot: page.root }
  page.root = root
  for (const fn of page.subs) fn({ vaultRoot: root }, prev)
}
vi.mock('../blocks/excalidraw/xuanRuntime', () => ({ loadXuanAgent: async () => null, loadedXuanAgent: () => undefined }))

const PATH = 'Boards/Weekly.excalidraw.md'
const el = (id: string, version = 1, extra: Record<string, unknown> = {}) => ({ id, type: 'rectangle', version, versionNonce: version * 10, ...extra })
const sceneJson = (elements: unknown[]) => JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: { viewBackgroundColor: '#ffffff' } })
const sceneOf = (source: string): SceneLike => JSON.parse(parseDrawing(source)!.sceneJson)

let disk: string
let writes: string[]
let casFailures: number
let onCasFailure: (() => void) | null
const readDrawing = vi.fn(async () => ({ status: 'ok' as const, path: PATH, source: disk }))
const writeDrawing = vi.fn(async (_p: string, next: string, base: string) => {
  if (casFailures > 0) { casFailures--; onCasFailure?.(); return { ok: false as const, current: disk } }
  if (base !== textFingerprint(disk)) return { ok: false as const, current: disk }
  disk = next
  writes.push(next)
  return { ok: true as const }
})

let store: typeof import('../store/drawingStore')
let exec: typeof import('./exec')
let journal: typeof import('./journal')

/** Fake core: appends element `n` (version 1) and bumps `a`; deterministic, never mutates its input. */
function fakeCore(over: Partial<XuanAgentCore> = {}): XuanAgentCore & { edit: ReturnType<typeof vi.fn> } {
  const edit = vi.fn(async (scene: SceneLike) => {
    const elements = (scene.elements ?? []).map((e) => (e.id === 'a' ? { ...e, version: (e.version ?? 0) + 1, versionNonce: 999 } : e))
    return { scene: { ...scene, elements: [...elements, el('n')] }, idMap: { t1: 'n' }, changed: { added: ['n'], updated: ['a'], deleted: [] }, issues: [], errors: [] }
  })
  return { version: 1, edit, check: () => [], render: async () => null, ...over } as XuanAgentCore & { edit: ReturnType<typeof vi.fn> }
}

const parse = (r: { text?: string }): BoardEditReply => JSON.parse(r.text!)
const ctx = { runId: 'run-1', deadline: Date.now() + 60_000 }

beforeEach(async () => {
  vi.resetModules()
  page.root = '/vault'
  page.subs.length = 0
  disk = blankDrawing(sceneJson([el('a'), el('b')]))
  writes = []
  casFailures = 0
  onCasFailure = null
  readDrawing.mockClear()
  writeDrawing.mockClear()
  vi.stubGlobal('window', { amadeus: { readDrawing, writeDrawing, onExternalChange: () => () => {} }, addEventListener: () => {} })
  store = await import('../store/drawingStore')
  exec = await import('./exec')
  journal = await import('./journal')
})
afterEach(() => vi.unstubAllGlobals())

describe('board edit write path', () => {
  it('answers stale on a revision mismatch and writes nothing', async () => {
    const core = fakeCore()
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: 'r0', runId: 'run-1', ops: [{ op: 'delete', ids: ['a'] }] }, ctx, core)
    expect(r.ok).toBe(true)
    expect(parse(r)).toEqual({ status: 'stale', revision: boardRevision(sceneOf(disk).elements) })
    expect(core.edit).not.toHaveBeenCalled()
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('answers invalid on core errors: nothing written, nothing journaled', async () => {
    const core = fakeCore({ edit: vi.fn(async (scene: SceneLike) => ({ scene, idMap: {}, changed: { added: [], updated: [], deleted: [] }, issues: [], errors: ['op 1: no element e9'] })) })
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-1', ops: [{ op: 'delete', ids: ['e9'] }] }, ctx, core)
    expect(parse(r)).toEqual({ status: 'invalid', errors: ['op 1: no element e9'] })
    expect(writeDrawing).not.toHaveBeenCalled()
    expect(journal.getBoardJournal('run-1', PATH)).toBeNull()
  })

  it('CAS failure with an unchanged revision re-reads once and retries', async () => {
    const core = fakeCore()
    casFailures = 1
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, ctx, core)
    const reply = parse(r)
    expect(reply.status).toBe('ok')
    expect(core.edit).toHaveBeenCalledTimes(2)
    expect(writes).toHaveLength(1)
    expect(sceneOf(disk).elements!.map((e) => e.id)).toEqual(['a', 'b', 'n'])
    expect(reply.revision).toBe(boardRevision(sceneOf(disk).elements))
  })

  it('CAS failure because someone else changed the elements answers stale', async () => {
    const core = fakeCore()
    casFailures = 1
    onCasFailure = () => { disk = blankDrawing(sceneJson([el('a'), el('b'), el('user')])) }
    const rev = boardRevision(sceneOf(blankDrawing(sceneJson([el('a'), el('b')]))).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, ctx, core)
    expect(parse(r)).toEqual({ status: 'stale', revision: boardRevision(sceneOf(disk).elements) })
    expect(writes).toHaveLength(0)
    expect(core.edit).toHaveBeenCalledTimes(1)
  })

  it('success updates the store entry and fans out to live canvases with the agent hint; the journal records the run', async () => {
    const api = store.useDrawStore.getState()
    await api.load(PATH, PATH)
    const seen: Array<[SceneLike, unknown]> = []
    const off = store.registerDrawingApplier(PATH, (remote, hint) => seen.push([remote, hint]))
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-7', ops: [{ op: 'add', type: 'rectangle' }] }, { ...ctx, runId: 'other' }, fakeCore())
    const reply = parse(r)
    expect(reply).toMatchObject({ status: 'ok', idMap: { t1: 'n' }, changed: { added: ['n'], updated: ['a'], deleted: [] } })
    const entry = store.useDrawStore.getState().entries[PATH]
    expect(entry.source).toBe(disk)
    expect(entry.scene?.elements?.map((e) => e.id)).toEqual(['a', 'b', 'n'])
    expect(api.seedFor(PATH)?.elements?.map((e) => e.id)).toEqual(['a', 'b', 'n'])
    expect(seen).toHaveLength(1)
    expect(seen[0][1]).toEqual({ agentTurn: 'run-7' }) // args.runId wins over the transport run id
    // The written scene is the dedupe baseline: the canvas echoing it back does not write again.
    api.save(PATH, parseDrawing(disk)!.sceneJson)
    await api.flush(PATH)
    expect(writes).toHaveLength(1)
    const j = journal.getBoardJournal('run-7', PATH)!
    expect(j.revisions).toEqual([reply.revision])
    expect(Object.keys(j.items).sort()).toEqual(['a', 'n'])
    expect(j.items.n.pre).toBeNull()
    expect(j.items.a.pre).toMatchObject({ id: 'a', version: 1 })
    off()
  })

  it('a stroke drawn while the edit is computed makes the answer stale (never merged)', async () => {
    const api = store.useDrawStore.getState()
    await api.load(PATH, PATH)
    const core = fakeCore()
    core.edit.mockImplementationOnce(async (scene: SceneLike) => {
      api.save(PATH, sceneJson([el('a'), el('b'), el('stroke')]))
      return { scene: { ...scene, elements: [...(scene.elements ?? []), el('n')] }, idMap: {}, changed: { added: ['n'], updated: [], deleted: [] }, issues: [], errors: [] }
    })
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, ctx, core)
    expect(parse(r).status).toBe('stale')
    expect(sceneOf(disk).elements!.map((e) => e.id)).toEqual(['a', 'b'])
    // The user's stroke is still pending and lands on its own.
    await api.flush(PATH)
    expect(sceneOf(disk).elements!.map((e) => e.id)).toEqual(['a', 'b', 'stroke'])
  })

  it('does not start the write after the deadline', async () => {
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, { runId: 'run-1', deadline: Date.now() - 1 }, fakeCore())
    expect(r).toMatchObject({ ok: false, code: 'timeout' })
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('answers missing for a board that is not there and refuses paths outside the vault', async () => {
    readDrawing.mockResolvedValueOnce({ status: 'missing' } as never)
    const r = await exec.runBoardEdit({ path: 'Gone.excalidraw.md', expectedRevision: 'r1', runId: 'run-1', ops: [{ op: 'delete', ids: ['a'] }] }, ctx, fakeCore())
    expect(parse(r)).toEqual({ status: 'missing' })
    expect(await exec.runBoardEdit({ path: '../x.excalidraw.md', expectedRevision: 'r1', runId: 'r', ops: [] }, ctx, fakeCore())).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(exec.boardPath('/abs/x.excalidraw.md')).toBeNull()
    expect(exec.boardPath('note.md')).toBeNull()
  })

  it('refuses a command for another vault before reading or writing anything (wrong_vault)', async () => {
    const core = fakeCore()
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, vault: '/elsewhere', expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, ctx, core)
    expect(r).toMatchObject({ ok: false, code: 'wrong_vault' })
    expect(readDrawing).not.toHaveBeenCalled()
    expect(core.edit).not.toHaveBeenCalled()
    // The same root spelled with a trailing separator is the same vault.
    const ok = await exec.runBoardEdit({ path: PATH, vault: '/vault/', expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, ctx, core)
    expect(parse(ok).status).toBe('ok')
  })

  it('a vault switch after the claim fails the command, even when the window is back on the right vault', async () => {
    const rev = boardRevision(sceneOf(disk).elements)
    const pinned = store.drawingGeneration()
    switchVault('/vault-b')
    switchVault('/vault')
    const r = await exec.runBoardEdit({ path: PATH, vault: '/vault', expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, { ...ctx, generation: pinned }, fakeCore())
    expect(r).toMatchObject({ ok: false, code: 'wrong_vault' })
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('a vault switch while the edit is computed: nothing lands in the new vault', async () => {
    const core = fakeCore()
    core.edit.mockImplementationOnce(async (scene: SceneLike) => {
      switchVault('/vault-b')
      return { scene: { ...scene, elements: [...(scene.elements ?? []), el('n')] }, idMap: {}, changed: { added: ['n'], updated: [], deleted: [] }, issues: [], errors: [] }
    })
    const rev = boardRevision(sceneOf(disk).elements)
    const r = await exec.runBoardEdit({ path: PATH, vault: '/vault', expectedRevision: rev, runId: 'run-1', ops: [{ op: 'add', type: 'rectangle' }] }, { ...ctx, generation: store.drawingGeneration() }, core)
    expect(r).toMatchObject({ ok: false, code: 'wrong_vault' })
    expect(writeDrawing).not.toHaveBeenCalled()
    expect(journal.getBoardJournal('run-1', PATH)).toBeNull()
  })

  it('compares vault roots across separators, trailing slashes and Windows case', () => {
    expect(exec.sameVaultRoot('C:\\Users\\Me\\Vault\\', 'c:/users/me/vault')).toBe(true)
    expect(exec.sameVaultRoot('\\\\NAS\\share\\Vault', '//nas/share/vault/')).toBe(true)
    expect(exec.sameVaultRoot('/Users/me/Vault', '/Users/me/Vault//')).toBe(true)
    expect(exec.sameVaultRoot('/Users/me/Vault', '/Users/me/vault')).toBe(false)
    expect(exec.sameVaultRoot('/Users/me/Vault', '/Users/me/Vault2')).toBe(false)
  })

  it('a backslash in a POSIX root is part of the name, not a separator', () => {
    expect(exec.sameVaultRoot('/Users/me/a\\b', '/Users/me/a/b')).toBe(false)
    expect(exec.sameVaultRoot('/Users/me/a/b', '/Users/me/a\\b')).toBe(false)
    expect(exec.sameVaultRoot('/Users/me/Vault\\', '/Users/me/Vault')).toBe(false)
    expect(exec.sameVaultRoot('/Users/me/a\\b', '/Users/me//a\\b/')).toBe(true)
    expect(exec.sameVaultRoot('/Users/me/Caf\u00e9', '/Users/me/Cafe\u0301')).toBe(true) // NFC
    // Windows-style roots still fold separators and case
    expect(exec.sameVaultRoot('D:\\Notes\\Vault', 'd:/notes/vault/')).toBe(true)
    expect(exec.sameVaultRoot('//nas/share/Vault', '\\\\NAS\\Share\\vault')).toBe(true)
  })

  it('answers unsupported when this Xuan has no agent core', async () => {
    const r = await exec.runBoardEdit({ path: PATH, expectedRevision: 'r1', runId: 'run-1', ops: [{ op: 'delete', ids: ['a'] }] }, ctx, null)
    expect(r).toMatchObject({ ok: false, code: 'unsupported' })
  })
})

describe('board look', () => {
  it('renders the board and shrinks until the PNG fits the result cap', async () => {
    const sizes: number[] = []
    const core = fakeCore({
      render: async (_scene, opts) => {
        sizes.push(opts!.maxSize!)
        const big = opts!.maxSize! > 1000
        return { dataUrl: `data:image/png;base64,${'A'.repeat(big ? 3 * 1024 * 1024 : 100)}`, width: opts!.maxSize!, height: 10 }
      },
    })
    const r = await exec.runBoardLook({ path: PATH, maxSize: 1600 }, core)
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.text!)).toEqual({ status: 'ok', width: sizes.at(-1), height: 10 })
    expect(r.image!.startsWith('data:image/png;base64,')).toBe(true)
    expect(sizes[0]).toBe(1600)
    expect(sizes.at(-1)).toBeLessThanOrEqual(1000)
  })

  it('an empty board answers empty', async () => {
    const r = await exec.runBoardLook({ path: PATH }, fakeCore({ render: async () => null }))
    expect(JSON.parse(r.text!)).toEqual({ status: 'empty' })
  })

  it('a look for another vault is refused', async () => {
    const r = await exec.runBoardLook({ path: PATH, vault: '/elsewhere' }, fakeCore())
    expect(r).toMatchObject({ ok: false, code: 'wrong_vault' })
    expect(readDrawing).not.toHaveBeenCalled()
  })
})

describe('reply size', () => {
  const ids = (n: number, p: string): string[] => Array.from({ length: n }, (_, i) => `${p}-${i}-${'x'.repeat(12)}`)

  it('keeps the reply parseable under the engine text cap', () => {
    const idMap = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`temp-${i}-xxxxxxxx`, `real-${i}-yyyyyyyyyyyy`]))
    const issues = Array.from({ length: 500 }, (_, i) => ({ kind: 'overlap' as const, ids: [`a${i}`, `b${i}`], note: 'x'.repeat(80) }))
    const text = exec.fitReply({ status: 'ok', revision: 'r1', idMap, changed: { added: ['n'], updated: [], deleted: [] }, issues })
    expect(text.length).toBeLessThanOrEqual(47_000)
    expect(JSON.parse(text)).toMatchObject({ status: 'ok', revision: 'r1', counts: { added: 1, updated: 0, deleted: 0 }, truncated: true, totals: { idMap: 3000, issues: 500 } })
    expect(Object.keys(JSON.parse(text).idMap).length).toBeGreaterThan(0)
  })

  it('deleting a frame with 3000 children: exact counts, capped lists, still under the cap', () => {
    const text = exec.fitReply({ status: 'ok', revision: 'r1', idMap: {}, changed: { added: [], updated: ids(250, 'u'), deleted: ids(3000, 'd') }, issues: [] })
    expect(text.length).toBeLessThanOrEqual(47_000)
    const r = JSON.parse(text) as BoardEditReply
    expect(r.counts).toEqual({ added: 0, updated: 250, deleted: 3000 })
    expect(r.truncated).toBe(true)
    expect(r.changed!.deleted).toHaveLength(BOARD_REPLY_MAX_IDS)
    expect(r.changed!.updated).toHaveLength(BOARD_REPLY_MAX_IDS)
    expect(r.totals).toBeUndefined() // nothing the model reads was cut
    // Small replies stay as they are.
    expect(JSON.parse(exec.fitReply({ status: 'ok', revision: 'r1', changed: { added: ['n'], updated: [], deleted: [] } }))).toEqual({ status: 'ok', revision: 'r1', changed: { added: ['n'], updated: [], deleted: [] }, counts: { added: 1, updated: 0, deleted: 0 } })
  })

  it('even pathological ids (one id longer than the cap) end in a parseable reply with the counts', () => {
    const huge = 'z'.repeat(60_000)
    const text = exec.fitReply({ status: 'ok', revision: 'r1', idMap: { [huge]: huge }, changed: { added: [huge], updated: [], deleted: [] }, issues: [] })
    expect(text.length).toBeLessThanOrEqual(47_000)
    expect(JSON.parse(text)).toEqual({ status: 'ok', revision: 'r1', counts: { added: 1, updated: 0, deleted: 0 }, truncated: true, totals: { idMap: 1 } })
    const invalid = exec.fitReply({ status: 'invalid', errors: Array.from({ length: 100 }, () => '\u0001'.repeat(20_000)) })
    expect(invalid.length).toBeLessThanOrEqual(47_000)
    expect(JSON.parse(invalid).status).toBe('invalid')
  })
})
