// Two windows on one storage. The storage compares versions exactly as the IndexedDB one does (views/imageStudio/storage.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boardForSession, chatBoardId, type CollectedImage, type ImageBoard, type StudioImage } from '../views/imageStudio/model'

const disk = vi.hoisted(() => ({ boards: new Map<string, unknown>(), broken: false, saves: 0 }))
vi.mock('../views/imageStudio/storage', () => {
  const later = () => new Promise(resolve => setTimeout(resolve, 0))
  const io = {
    loadBoards: async () => { await later(); if (disk.broken) throw new Error('unreadable'); return [...disk.boards.values()].map(b => structuredClone(b)) },
    saveBoard: async (board: ImageBoard, expected: number | undefined) => {
      await later()
      if (disk.broken) throw new Error('unreadable')
      if ((disk.boards.get(board.id) as ImageBoard | undefined)?.updatedAt !== expected) throw new Error('IMAGE_BOARD_CONFLICT')
      disk.saves++
      disk.boards.set(board.id, structuredClone(board))
    },
  }
  return { ...io, boardStorage: () => io }
})

type Store = typeof import('./imageStudioStore').useImageStudio
const openWindow = async (): Promise<Store> => {
  vi.resetModules()
  const store = (await import('./imageStudioStore')).useImageStudio
  await store.getState().hydrate()
  return store
}
const image = (key: string): CollectedImage => ({ key, image: { id: `${key}-${Math.random()}`, name: key, blob: new Blob([key]), width: 100, height: 50, x: 0, y: 0, w: 100, h: 50, brightness: 100, contrast: 100, saturation: 100, source: 'generated' } as unknown as StudioImage })
const saved = (sid = 's1') => boardForSession([...disk.boards.values()] as ImageBoard[], sid)!
const keys = (board: ImageBoard) => board.images.map(i => i.sourceKey).sort()

beforeEach(() => {
  disk.boards.clear(); disk.broken = false; disk.saves = 0
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

describe('collecting a chat\'s images', () => {
  it('two windows collecting at once make one project with each image once', async () => {
    const a = await openWindow(), b = await openWindow()
    const ids = await Promise.all([
      a.getState().collect('s1', 'Poster', [image('one'), image('two')]),
      b.getState().collect('s1', 'Poster', [image('one'), image('three')]),
    ])
    expect(ids).toEqual([chatBoardId('s1'), chatBoardId('s1')])
    expect(disk.boards.size).toBe(1)
    expect(keys(saved())).toEqual(['one', 'three', 'two'])
    expect([...saved().collected].sort()).toEqual(['one', 'three', 'two'])
    // one column, nothing on top of anything else
    const ys = saved().images.map(i => i.y).sort((x, y) => x - y)
    expect(new Set(ys).size).toBe(3)
    expect(saved().images.every(i => i.x === 0)).toBe(true)
  })
  it('keeps what the other window changed, and an edit still waiting to be saved here', async () => {
    const a = await openWindow()
    await a.getState().collect('s1', 'Poster', [image('one')])
    const b = await openWindow(), id = chatBoardId('s1')
    a.getState().update(id, board => ({ ...board, name: 'Renamed' }))
    await a.getState().flush()
    await b.getState().collect('s1', 'Poster', [image('two')])
    expect(saved()).toMatchObject({ name: 'Renamed', collected: ['one', 'two'] })
    // b moved an image while a collected another: both survive b's save
    b.getState().update(id, board => ({ ...board, images: board.images.map(i => i.sourceKey === 'one' ? { ...i, x: 400 } : i) }))
    await a.getState().collect('s1', 'Poster', [image('three')])
    await b.getState().flush()
    expect(b.getState().error).toBe('')
    expect(keys(saved())).toEqual(['one', 'three', 'two'])
    expect(saved().images.find(i => i.sourceKey === 'one')!.x).toBe(400)
    // undo takes back the move and leaves the collected image
    b.getState().undo(id)
    await b.getState().flush()
    expect(keys(saved())).toEqual(['one', 'three', 'two'])
    expect(saved().images.find(i => i.sourceKey === 'one')!.x).toBe(0)
  })
  it('taking in what the other window collected keeps the undo steps here, and undo keeps the images', async () => {
    const a = await openWindow()
    await a.getState().collect('s1', 'Poster', [image('one')])
    const b = await openWindow(), id = chatBoardId('s1')
    a.getState().update(id, board => ({ ...board, images: board.images.map(i => ({ ...i, x: 500 })) }))
    await a.getState().flush()
    await b.getState().refresh()
    await b.getState().collect('s1', 'Poster', [image('two')])
    await a.getState().refresh()
    expect(keys(a.getState().boards[id])).toEqual(['one', 'two'])
    a.getState().undo(id)
    expect(keys(a.getState().boards[id])).toEqual(['one', 'two'])
    expect(a.getState().boards[id].images.find(i => i.sourceKey === 'one')!.x).toBe(0)
  })
  it('collecting after another window did keeps the undo steps, whether or not anything is left to add', async () => {
    for (const mine of ['two', 'three']) {
      disk.boards.clear()
      const a = await openWindow(), id = chatBoardId('s1')
      await a.getState().collect('s1', 'Poster', [image('one')])
      a.getState().update(id, board => ({ ...board, images: board.images.map(i => ({ ...i, x: 500 })) }))
      await a.getState().flush()
      const b = await openWindow()
      await b.getState().collect('s1', 'Poster', [image('two')])
      await a.getState().collect('s1', 'Poster', [image(mine)])
      const all = [...new Set(['one', 'two', mine])].sort()
      expect(keys(a.getState().boards[id])).toEqual(all)
      a.getState().undo(id)
      expect(keys(a.getState().boards[id])).toEqual(all)
      expect(a.getState().boards[id].images.find(i => i.sourceKey === 'one')!.x).toBe(0)
    }
  })
  it('still reports a real conflict instead of writing over the other window', async () => {
    const a = await openWindow()
    await a.getState().collect('s1', 'Poster', [image('one')])
    const b = await openWindow(), id = chatBoardId('s1')
    b.getState().update(id, board => ({ ...board, name: 'B' }))
    a.getState().update(id, board => ({ ...board, name: 'A' }))
    await a.getState().flush()
    await b.getState().flush()
    expect(b.getState().error).toContain('IMAGE_BOARD_CONFLICT')
    expect(saved().name).toBe('A')
    expect(await b.getState().collect('s1', 'Poster', [image('two')])).toBe('')
    expect(saved().collected).toEqual(['one'])
  })
  it('never puts back an image the user removed', async () => {
    const a = await openWindow(), id = chatBoardId('s1')
    await a.getState().collect('s1', 'Poster', [image('one'), image('two')])
    a.getState().update(id, board => ({ ...board, images: board.images.filter(i => i.sourceKey !== 'one') }))
    await a.getState().collect('s1', 'Poster', [image('one')])
    expect(keys(saved())).toEqual(['two'])
    const b = await openWindow()
    await b.getState().collect('s1', 'Poster', [image('one'), image('two')])
    expect(keys(saved())).toEqual(['two'])
  })
  it('creates and writes nothing when the saved projects cannot be read, or when there is nothing to put in', async () => {
    const a = await openWindow()
    expect(await a.getState().collect('s1', 'Poster', [])).toBe('')
    expect(await a.getState().collect('s1', null, [image('one')])).toBe('')
    disk.broken = true
    expect(await a.getState().collect('s1', 'Poster', [image('one')])).toBe('')
    expect(a.getState().boards).toEqual({})
    const b = await openWindow()
    expect(b.getState().ready).toBe(false)
    expect(await b.getState().collect('s1', 'Poster', [image('one')])).toBe('')
    disk.broken = false
    expect(disk.saves).toBe(0)
    expect(disk.boards.size).toBe(0)
  })
  it('leaves the project open in Image Studio and its selection alone', async () => {
    const a = await openWindow()
    const other = a.getState().create('Mine')
    a.getState().select(other, ['x'])
    const id = await a.getState().collect('s1', 'Poster', [image('one')])
    a.getState().select(id, [saved().images[0].id])
    expect(a.getState().activeId).toBe(other)
    expect(a.getState().selections[other]).toEqual(['x'])
  })
})
