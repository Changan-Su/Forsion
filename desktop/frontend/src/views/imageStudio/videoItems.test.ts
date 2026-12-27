// @vitest-environment happy-dom
// Clips on a canvas: what is stored, what an app that does not know the field does with it, and how finished clips get in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import { chatBoardId, chatClips, cleanVideos, isImageBoard, isVideo, mapItems, newBoard, onlyCollected, readVideo, type ImageBoard, type StudioImage } from './model'

const disk = vi.hoisted(() => ({ boards: new Map<string, unknown>(), broken: false }))
const cover = vi.hoisted(() => ({ of: vi.fn() }))
vi.mock('./storage', () => {
  const io = {
    loadBoards: async () => { await Promise.resolve(); if (disk.broken) throw new Error('unreadable'); return [...disk.boards.values()].map(b => structuredClone(b)) },
    saveBoard: async (board: ImageBoard, expected: number | undefined) => {
      await Promise.resolve()
      if ((disk.boards.get(board.id) as ImageBoard | undefined)?.updatedAt !== expected) throw new Error('IMAGE_BOARD_CONFLICT')
      disk.boards.set(board.id, structuredClone(board))
    },
  }
  return { ...io, boardStorage: () => io }
})
vi.mock('./clip', () => ({ coverOf: cover.of }))

const T = 'vt_0123456789abcdef0123'
const png = () => new Blob(['x'], { type: 'image/png' })
const picture = (id: string, more: object = {}): StudioImage => ({ id, name: id, blob: png(), width: 160, height: 90, x: 0, y: 0, w: 160, h: 90, source: 'generated', brightness: 100, contrast: 100, saturation: 100, ...more })
const boardOf = (...images: StudioImage[]): ImageBoard => ({ ...newBoard('Film'), images, order: images.map(i => i.id) })
const ticket = (clips: object[], more: object = {}) => ({ id: T, prompt: 'Waves', params: { ratio: '16:9' }, frames: {}, clips, ...more }) as unknown as VideoTicket
const ready = (index: number) => ({ index, state: 'ready', file: { name: `waves-${index}.mp4`, path: `/v/waves-${index}.mp4`, bytes: 9 } })

beforeEach(() => {
  disk.boards.clear(); disk.broken = false
  cover.of.mockReset(); cover.of.mockImplementation(async () => ({ blob: png(), blank: false }))
  vi.stubGlobal('createImageBitmap', async () => ({ width: 160, height: 90, close() {} }))
  localStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('the stored reference', () => {
  it('drops a reference that makes no sense and keeps the item and the project', () => {
    const bad = [null, 'x', {}, { ticket: T }, { ticket: '../x', index: 0 }, { ticket: T, index: -1 }, { ticket: T, index: 1.5 }, { ticket: T, index: '0' }]
    const board = boardOf(picture('ok', { video: { ticket: T, index: 1, extra: 1 } }), ...bad.map((video, i) => picture(`bad${i}`, { video })), picture('still'))
    expect(isImageBoard(board)).toBe(true) // loadBoards refuses the whole read when one board fails this check
    const clean = cleanVideos(board)
    expect(clean.images.map(i => i.id)).toEqual(board.images.map(i => i.id))
    expect(clean.images.filter(isVideo).map(i => i.id)).toEqual(['ok'])
    expect(clean.images[0].video).toEqual({ ticket: T, index: 1 })
    expect(clean.images.slice(1).every(i => !('video' in i))).toBe(true)
    const plain = boardOf(picture('a'))
    expect(cleanVideos(plain)).toBe(plain)
  })
  it('stays through edits made by an app that does not know it', () => {
    // `later` stands for any field this app has never heard of
    const board = boardOf(picture('a', { later: { ticket: T } }), picture('b'))
    expect(isImageBoard(board)).toBe(true)
    const saved = { ...mapItems(board, i => ({ ...i, x: i.x + 5 })), name: 'Renamed' }
    expect(saved.images).toHaveLength(2)
    expect(saved.images[0]).toMatchObject({ x: 5, later: { ticket: T } })
  })
  it('survives export and import; a broken one comes back as a picture', async () => {
    const files = await import('./files')
    let out: Blob | undefined
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { out = b; return 'blob:x' }, revokeObjectURL() {} }))
    await files.exportProject(boardOf(picture('a', { video: { ticket: T, index: 2, blank: true } }), picture('b')))
    const text = await out!.text()
    const back = await files.importProject(new File([text], 'p.json'))
    expect(back.images.map(i => i.video)).toEqual([{ ticket: T, index: 2, blank: true }, undefined])
    const broken = await files.importProject(new File([text.replace(T, 'vt_no')], 'p.json'))
    expect(broken.images.map(i => i.id)).toEqual(['a', 'b'])
    expect(broken.images.some(isVideo)).toBe(false)
  })
  it('counts as part of what another window changed', () => {
    const base = boardOf(picture('a', { video: { ticket: T, index: 0 } }))
    expect(onlyCollected(base, structuredClone(base))).toEqual([])
    expect(onlyCollected(base, { ...base, images: [picture('a')] })).toBeNull()
  })
  it('reads a reference as nothing else than a ticket and a clip', () => expect(readVideo({ ticket: T, index: 0, path: '/etc' })).toEqual({ ticket: T, index: 0 }))
})

describe('finished clips', { timeout: 30_000 }, () => { // opening a window loads the app's modules afresh
  const openWindow = async () => {
    vi.resetModules()
    const store = (await import('../../stores/imageStudioStore')).useImageStudio
    const { collectClips } = await import('./collect')
    await store.getState().hydrate()
    return { store, collectClips }
  }
  const saved = () => disk.boards.get(chatBoardId('s1')) as ImageBoard
  const clips = (...list: number[]) => chatClips([ticket(list.map(ready))])

  it('are only the ones that can be played, under the name of the ticket and the clip', () => {
    expect(chatClips([ticket([ready(0), { index: 1, state: 'running' }, { index: 2, state: 'failed' }, ready(3)])]))
      .toMatchObject([{ key: `video:${T}/0`, name: 'waves-0.mp4', prompt: 'Waves', ratio: '16:9' }, { key: `video:${T}/3` }])
  })
  it('two windows put each clip in once', async () => {
    const a = await openWindow(), b = await openWindow()
    await Promise.all([a.collectClips('s1', clips(0, 1), 'Film'), b.collectClips('s1', clips(0, 1), 'Film')])
    expect(disk.boards.size).toBe(1)
    expect(saved().images.map(i => i.video)).toEqual([{ ticket: T, index: 0 }, { ticket: T, index: 1 }])
    expect(saved().collected).toEqual([`video:${T}/0`, `video:${T}/1`])
  })
  it('that the user removed do not come back, and nothing is asked for again', async () => {
    const a = await openWindow()
    await a.collectClips('s1', clips(0), 'Film')
    a.store.getState().update(chatBoardId('s1'), b => ({ ...b, images: [] }))
    await a.store.getState().flush()
    cover.of.mockClear()
    await a.collectClips('s1', clips(0), 'Film')
    const b = await openWindow()
    await b.collectClips('s1', clips(0), 'Film')
    expect(saved().images).toEqual([])
    expect(cover.of).not.toHaveBeenCalled()
  })
  it('that cannot be read now are neither placed nor remembered as placed', async () => {
    const a = await openWindow()
    cover.of.mockRejectedValue(new Error('HTTP 502'))
    expect(await a.collectClips('s1', clips(0), 'Film')).toMatchObject({ boardId: '', errors: [expect.stringContaining('502')] })
    expect(disk.boards.size).toBe(0)
    expect(await a.collectClips('s1', clips(0), 'Film')).toMatchObject({ waiting: true })
    cover.of.mockResolvedValue({ blob: png(), blank: true })
    await a.collectClips('s1', clips(0), 'Film', true)
    expect(saved().images[0].video).toEqual({ ticket: T, index: 0, blank: true })
  })
  it('leave the storage alone when the projects cannot be read', async () => {
    disk.broken = true
    const a = await openWindow()
    expect((await a.collectClips('s1', clips(0), 'Film')).boardId).toBe('')
    expect(disk.boards.size).toBe(0)
  })
  it('do not take the place of an image that is still being made', async () => {
    const a = await openWindow()
    await a.collectClips('s1', clips(0), 'Film')
    const id = chatBoardId('s1')
    a.store.getState().beginGeneration(id, 's1', { kind: 'generate', count: 1, aspect: 1, ratio: '1:1' } as never)
    await a.collectClips('s1', clips(0, 1), 'Film')
    expect(a.store.getState().placeholders[id]).toHaveLength(1)
    const [hole] = a.store.getState().placeholders[id], put = saved().images[1]
    expect(put.y >= hole.y + hole.h || put.y + put.h <= hole.y).toBe(true)
  })
})
