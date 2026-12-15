import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { ImageBoard } from '../views/imageStudio/model'
const io = vi.hoisted(() => ({ loadBoards: vi.fn(), saveBoard: vi.fn(), boardStorage: vi.fn() }))
vi.mock('../views/imageStudio/storage', () => io)
let store: typeof import('./imageStudioStore').useImageStudio
beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  io.loadBoards.mockReset().mockResolvedValue([]); io.saveBoard.mockReset().mockResolvedValue(undefined)
  store = (await import('./imageStudioStore')).useImageStudio
  await store.getState().hydrate()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
describe('Image Studio persistence and ownership', () => {
  it('keeps undo and asynchronous writes within their original project', async () => {
    const a = store.getState().create('A'), b = store.getState().create('B')
    store.getState().update(a, board => ({ ...board, name: 'A revised' }))
    store.getState().undo(a)
    expect(store.getState().boards[a].name).toBe('A')
    expect(store.getState().boards[b].name).toBe('B')
    expect(store.getState().activeId).toBe(b)
    await store.getState().flush()
    expect(io.saveBoard.mock.calls.map(call => (call[0] as ImageBoard).name)).toEqual(['A', 'B'])
  })
  it('never rolls back a session binding or resurrects an acknowledged output through undo', () => {
    const id = store.getState().create('A')
    store.getState().update(id, b => ({ ...b, name: 'Changed' }))
    store.getState().update(id, b => ({ ...b, sessionId: 'session-A', collected: ['generated.png'] }), false)
    store.getState().undo(id)
    expect(store.getState().boards[id]).toMatchObject({ name: 'A', sessionId: 'session-A', collected: ['generated.png'] })
  })
  it('reports save failure and retries the dirty document without discarding it', async () => {
    const id = store.getState().create('A')
    io.saveBoard.mockRejectedValueOnce(new Error('disk quota'))
    await store.getState().flush()
    expect(store.getState().error).toContain('disk quota')
    expect(store.getState().boards[id].name).toBe('A')
    await store.getState().flush()
    expect(store.getState().error).toBe('')
    expect(io.saveBoard).toHaveBeenCalledTimes(2)
  })
  it('serializes a later revision behind an in-flight save', async () => {
    const id = store.getState().create('A')
    let finish!: () => void
    io.saveBoard.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const writing = store.getState().flush()
    store.getState().update(id, b => ({ ...b, name: 'A final' }))
    finish(); await writing
    expect(io.saveBoard.mock.calls.map(call => (call[0] as ImageBoard).name)).toEqual(['A', 'A final'])
  })
  it('goes back to the project list and stays there across a restart', async () => {
    const kv = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => kv.get(key) ?? null, setItem: (key: string, value: string) => { kv.set(key, value) }, removeItem: (key: string) => { kv.delete(key) } })
    const a = store.getState().create('A')
    store.getState().queue('session-a', 'hello')
    expect(kv.get('image-studio.active')).toBe(a)
    store.getState().close()
    expect(store.getState()).toMatchObject({ activeId: null, selection: [], pending: null })
    expect(store.getState().boards[a].name).toBe('A') // closing never discards the project
    expect(kv.has('image-studio.active')).toBe(false)
    const saved = [store.getState().boards[a], { ...store.getState().boards[a], id: 'newer', updatedAt: Date.now() + 1000 }]
    const reopen = async () => {
      vi.resetModules(); io.loadBoards.mockResolvedValue(saved.map(board => ({ ...board })))
      const next = (await import('./imageStudioStore')).useImageStudio
      await next.getState().hydrate()
      return next.getState().activeId
    }
    expect(await reopen()).toBeNull() // no pointer: the list, not the most recent project
    kv.set('image-studio.active', a)
    expect(await reopen()).toBe(a) // closed the app inside a project: back in it
    kv.set('image-studio.active', 'gone')
    expect(await reopen()).toBeNull()
  })
  it('claims a queued prompt once and clears it when switching projects', () => {
    const a = store.getState().create('A'), b = store.getState().create('B')
    store.getState().open(a); store.getState().queue('session-a', 'hello')
    const seq = store.getState().pending!.seq
    expect(store.getState().consume(seq)).toBe(true)
    expect(store.getState().consume(seq)).toBe(false)
    store.getState().queue('session-a', 'next'); store.getState().open(b)
    expect(store.getState().pending).toBeNull()
  })
})

it('refreshes external revisions without replaying undo over them or discarding local edits', async () => {
  const studio = store.getState()
  const id = studio.create('Local')
  studio.update(id, b => ({ ...b, name: 'A' }))
  await studio.flush()
  const external = { ...store.getState().boards[id], updatedAt: Date.now() + 100, name: 'Other window' }
  io.loadBoards.mockResolvedValue([external])
  expect(await studio.refresh()).toBe(true)
  studio.undo(id)
  expect(store.getState().boards[id].name).toBe('Other window')
  studio.update(id, b => ({ ...b, name: 'B' }))
  io.saveBoard.mockRejectedValueOnce(new Error('IMAGE_BOARD_CONFLICT'))
  expect(await studio.refresh()).toBe(false)
  expect(io.saveBoard).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'B' }), external.updatedAt)
  expect(store.getState().boards[id].name).toBe('B')
  expect(store.getState().error).toContain('IMAGE_BOARD_CONFLICT')
})

it('keeps an in-flight mobile write and a failed retry with their original account', async () => {
  const { switchMobileStudio } = await import('./imageStudioStore')
  const a = { loadBoards: vi.fn().mockResolvedValue([]), saveBoard: vi.fn() }
  const b = { loadBoards: vi.fn().mockResolvedValue([]), saveBoard: vi.fn().mockResolvedValue(undefined) }
  io.boardStorage.mockImplementation(id => id === 'A' ? a : b)
  switchMobileStudio('A')
  await store.getState().hydrate()
  let reject!: (e: Error) => void
  a.saveBoard.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const id = store.getState().create('private draft')
  const saving = store.getState().flush()
  switchMobileStudio('B')
  await store.getState().hydrate()
  reject(new Error('disk full'))
  await saving
  expect(store.getState().boards).toEqual({})
  expect(store.getState().error).toBe('')
  expect(store.getState().activeId).toBeNull()
  expect(b.saveBoard).not.toHaveBeenCalled()
  switchMobileStudio('A')
  expect(store.getState().boards[id].name).toBe('private draft')
  await store.getState().flush()
  expect(a.saveBoard).toHaveBeenCalledTimes(2)
  expect(store.getState().error).toBe('')
})

it('discards a project decoded across an account switch and accepts a fresh restore', async () => {
  const { switchMobileStudio, restoreStudioProject } = await import('./imageStudioStore')
  const project = store.getState().boards[store.getState().create('A only')]
  const b = { loadBoards: vi.fn().mockResolvedValue([]), saveBoard: vi.fn().mockResolvedValue(undefined) }
  io.boardStorage.mockReturnValue(b)
  let resolve!: (board: ImageBoard) => void
  const pending = restoreStudioProject(() => new Promise(done => { resolve = done }))
  switchMobileStudio('B')
  await store.getState().hydrate()
  resolve(project)
  await pending
  await store.getState().flush()
  expect(store.getState().boards).toEqual({})
  expect(b.saveBoard).not.toHaveBeenCalled()
  await restoreStudioProject(async () => ({ ...project, name: 'B only' }))
  await store.getState().flush()
  expect(Object.values(store.getState().boards).map(board => board.name)).toEqual(['B only'])
  expect(b.saveBoard).toHaveBeenCalledTimes(1)
})
