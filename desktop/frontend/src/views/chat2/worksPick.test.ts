import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { StudioImage } from '../imageStudio/model'

vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
const m = vi.hoisted(() => ({ encode: vi.fn(), change: vi.fn(), quote: vi.fn(), board: null as any, fresh: vi.fn(async () => {}) }))
vi.mock('../../components/InlineFiles', () => ({ creationTools: { imageAttachment: m.encode } }))
vi.mock('./MakeRow', () => ({ useMakeKind: () => ({}) }))
vi.mock('./VideoCards', () => ({ say: String }))
vi.mock('./useModeRender', () => ({ useModeRender: () => ({}) }))
vi.mock('../../services/engine/targets', () => ({ targetForSession: () => ({ base: '', via: 'local' }) }))
vi.mock('../../services/backendService', () => ({ changeStoryboard: m.change, uploadWorkspaceFiles: vi.fn(), deleteWorkspaceFile: vi.fn() }))
vi.mock('./videoTickets', () => ({ videosOf: () => ({ board: m.board, tickets: [] }), takeBoard: (_: string, b: unknown) => { m.board = b }, quoteTicket: m.quote, freshVideoTickets: m.fresh }))
const { addToStoryboard, followImage, makeVideoOf, placeImage, takeBack } = await import('./worksPick')
const { kindOf, placedImage } = await import('./composerMake')
const { addDraftFile, removeDraftFile } = await import('./composerUploads')
const { clearDraft, setDraftField, useComposerDrafts } = await import('./composerDrafts')

const image = (id: string, over: Partial<StudioImage> = {}): StudioImage => ({ id, name: id, blob: new Blob([id]), brightness: 100, contrast: 100, saturation: 100, ...over } as StudioImage)
const file = (name: string): Attachment => ({ name, mimeType: 'image/png', data: name, size: 1 })
const S = 's'
const inBox = (): string[] => (useComposerDrafts.getState()[S]?.attachments ?? []).map((a) => a.name)
const mine = (name: string): Attachment => { const a = file(name); addDraftFile(S, 'attachments', a, null); return a }

beforeEach(() => {
  takeBack(S); useComposerDrafts.setState({}, true); kindOf.set(S, undefined); m.board = null
  m.encode.mockReset().mockImplementation(async (i: StudioImage) => file(i.crop ? `${i.id}-cropped` : i.id))
  m.change.mockReset(); m.quote.mockReset().mockResolvedValue({})
})

describe('an image clicked on the works goes into the composer', () => {
  it('comes in, is replaced where it stood, and leaves; the images of the user stay', async () => {
    mine('own-1')
    await placeImage(S, image('a'), false)
    mine('own-2')
    expect(inBox()).toEqual(['own-1', 'a', 'own-2'])
    await placeImage(S, image('b'), false)
    expect(inBox()).toEqual(['own-1', 'b', 'own-2'])
    expect(placedImage.get(S)?.name).toBe('b')
    takeBack(S)
    expect(inBox()).toEqual(['own-1', 'own-2'])
    takeBack(S)
    expect(inBox()).toEqual(['own-1', 'own-2'])
  })
  it('is the first frame in video, before the images of the user', async () => {
    mine('own')
    await placeImage(S, image('a'), true)
    expect(inBox()).toEqual(['a', 'own'])
    await placeImage(S, image('b'), true)
    expect(inBox()).toEqual(['b', 'own'])
  })
  it('clicking the same image again changes nothing and reads nothing', async () => {
    const a = image('a')
    await placeImage(S, a, false); await placeImage(S, { ...a, x: 99 }, false)
    expect(inBox()).toEqual(['a'])
    expect(m.encode).toHaveBeenCalledTimes(1)
  })
  it('stops managing it once the user took it out, and never touches what the user adds afterwards', async () => {
    await placeImage(S, image('a'), false)
    removeDraftFile(S, 'attachments', placedImage.get(S)!)
    mine('a')
    takeBack(S)
    expect(inBox()).toEqual(['a'])
    await placeImage(S, image('b'), false)
    expect(inBox()).toEqual(['a', 'b'])
  })
  it('stops managing it once it was sent', async () => {
    await placeImage(S, image('a'), false)
    clearDraft(S)
    mine('own')
    await placeImage(S, image('b'), false)
    expect(inBox()).toEqual(['own', 'b'])
    takeBack(S)
    expect(inBox()).toEqual(['own'])
  })
  it('keeps the last click when reading an earlier image takes longer', async () => {
    let slow!: (a: Attachment) => void
    m.encode.mockImplementationOnce(() => new Promise((ok) => { slow = ok }))
    const first = placeImage(S, image('a'), false)
    await placeImage(S, image('b'), false)
    slow(file('a'))
    expect(await first).toBe(false)
    expect(inBox()).toEqual(['b'])
    m.encode.mockImplementationOnce(() => new Promise((ok) => { slow = ok }))
    const late = placeImage(S, image('c'), false)
    takeBack(S); slow(file('c')); await late
    expect(inBox()).toEqual([])
  })
  it('an image that cannot be read changes nothing', async () => {
    await placeImage(S, image('a'), false)
    m.encode.mockRejectedValueOnce(new Error('no'))
    await expect(placeImage(S, image('b'), false)).rejects.toThrow('no')
    expect(inBox()).toEqual(['a'])
  })
  it('follows a crop made on the canvas, in the same place, but not after it was taken out', async () => {
    await placeImage(S, image('a'), false); mine('own')
    const cropped = image('a', { crop: { x: 0, y: 0, w: 1, h: 1 } })
    await followImage(S, [cropped])
    expect(inBox()).toEqual(['a-cropped', 'own'])
    setDraftField(S, 'attachments', [])
    await followImage(S, [image('a')])
    expect(inBox()).toEqual([])
  })
  it('a crop that could not be read is taken in the next time', async () => {
    const cropped = image('a', { crop: { x: 0, y: 0, w: 1, h: 1 } } as Partial<StudioImage>)
    await placeImage(S, image('a'), false)
    m.encode.mockRejectedValueOnce(new Error('unreadable'))
    await expect(followImage(S, [cropped])).rejects.toThrow('unreadable')
    expect(inBox()).toEqual(['a'])
    await followImage(S, [cropped])
    expect(inBox()).toEqual(['a-cropped'])
  })
})

describe('make video', () => {
  it('switches to video with the image first, once, and is still the placed one', async () => {
    mine('own')
    const a = image('a')
    await placeImage(S, a, false)
    await makeVideoOf(S, a); await makeVideoOf(S, a)
    expect(inBox()).toEqual(['a', 'own'])
    expect(kindOf.get(S)).toBe('video')
    takeBack(S)
    expect(inBox()).toEqual(['own'])
  })
})

describe('add to the storyboard', () => {
  let n = 0
  const engine = (): void => { m.change.mockImplementation(async (_t, _s, _p, c) => {
    const shots = [...(m.board?.shots ?? [])]
    if (c.do === 'add') { n++; shots.push({ id: `s${n}`, name: '', cards: [`vt${n}`] }) } else shots.splice(shots.findIndex((s) => s.id === c.shot), 1)
    return { storyboard: { rev: n, film: {}, shots } }
  }) }
  it('adds an empty shot and puts the image on it as the first frame; nothing is filmed', async () => {
    engine()
    expect(await addToStoryboard(S, ['studio'], image('one'))).toBe('added')
    expect(m.change.mock.calls.map((c) => [c[2], c[3]])).toEqual([[['studio'], { do: 'add' }]])
    expect(m.quote.mock.calls).toEqual([[S, m.board.shots[0].cards[0], { first_frame: { data: 'data:image/png;base64,one', name: 'one' } }]])
  })
  it('repeated clicks add one shot; it can be added again after that shot was removed', async () => {
    engine()
    const a = image('two')
    expect(await Promise.all([addToStoryboard(S, ['studio'], a), addToStoryboard(S, ['studio'], a)])).toEqual(['added', 'adding'])
    expect(await addToStoryboard(S, ['studio'], a)).toBe('already')
    expect(m.board.shots).toHaveLength(1)
    m.board = { rev: 99, film: {}, shots: [] }
    expect(await addToStoryboard(S, ['studio'], a)).toBe('added')
  })
  it('leaves no empty shot behind when the frame cannot be put on it', async () => {
    engine(); m.quote.mockRejectedValueOnce(new Error('offline'))
    await expect(addToStoryboard(S, ['studio'], image('three'))).rejects.toThrow('offline')
    expect(m.board.shots).toEqual([])
    expect(await addToStoryboard(S, ['studio'], image('three'))).toBe('added')
  })
  it('keeps that shot when the user named it meanwhile', async () => {
    engine(); m.board = null
    m.quote.mockImplementationOnce(async () => { m.board = { ...m.board, shots: m.board.shots.map((x: object) => ({ ...x, name: 'Opening' })) }; throw new Error('offline') })
    await expect(addToStoryboard(S, ['studio'], image('four'))).rejects.toThrow('offline')
    expect(m.board.shots.map((x: { name: string }) => x.name)).toEqual(['Opening'])
  })
})
