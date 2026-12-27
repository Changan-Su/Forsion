import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoModel } from '../../../../../tangu-agent/src/contracts/videoTickets'

const kv = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => { kv.set(k, v) }, removeItem: (k: string) => { kv.delete(k) } })
vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
const { MAKE_MEMORY_KEY, frameRoom, kindOf, kindsGiven, putComposerImage, putFirstFrame, remember, remembered, videoParams, videoSettings } = await import('./composerMake')
const { useComposerDrafts, setDraftField } = await import('./composerDrafts')

const model = (id: string, over: Partial<VideoModel['capabilities']> = {}, priced?: string[]): VideoModel => ({
  id, name: id, provider: 'p', ...(priced ? { priced } : {}),
  capabilities: { duration: { min: 4, max: 10, default: 5 }, ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['480p', '720p', '1080p'], defaultResolution: '720p', maxCount: 2, firstFrame: true, lastFrame: true, audio: true, ...over },
})
beforeEach(() => kv.clear())

describe('remembered choices', () => {
  it('keeps pictures and videos apart and only what the user picked', () => {
    remember('picture', { ratio: '9:16' })
    remember('video', { seconds: 8 })
    remember('video', { resolution: '1080p' })
    expect(remembered()).toEqual({ picture: { ratio: '9:16' }, video: { seconds: 8, resolution: '1080p' } })
  })
  it('leaves values it does not know in place, and sets unreadable content aside before writing', () => {
    kv.set(MAKE_MEMORY_KEY, JSON.stringify({ later: 1, video: { seconds: 8, lens: 'wide' } }))
    remember('video', { count: 2 })
    expect(JSON.parse(kv.get(MAKE_MEMORY_KEY)!)).toEqual({ later: 1, video: { seconds: 8, lens: 'wide', count: 2 } })
    kv.set(MAKE_MEMORY_KEY, '{"video":')
    expect(remembered()).toEqual({ picture: {}, video: {} })
    expect(kv.get(MAKE_MEMORY_KEY)).toBe('{"video":')
    remember('picture', { count: 2 })
    expect(kv.get(`${MAKE_MEMORY_KEY}.unreadable`)).toBe('{"video":')
  })
})

describe('what a video would use now', () => {
  const catalog = { models: [model('a'), model('b', { duration: { min: 4, max: 6, default: 5 }, resolutions: ['480p', '720p'], ratios: ['16:9'], maxCount: 1 })], defaultModelId: 'a' }
  it('takes the choices, then the storyboard film, then the model defaults', () => {
    expect(videoSettings(catalog, {})).toEqual({ model: 'a', seconds: 5, ratio: '16:9', resolution: '720p', count: 1 })
    expect(videoSettings(catalog, { seconds: 8 }, { ratio: '9:16', resolution: '1080p' })).toEqual({ model: 'a', seconds: 8, ratio: '9:16', resolution: '1080p', count: 1 })
  })
  it('moves to the nearest step a model takes and leaves the choice alone', () => {
    remember('video', { model: 'b', seconds: 10, ratio: '9:16', resolution: '1080p', count: 2 })
    expect(videoSettings(catalog, remembered().video)).toEqual({ model: 'b', seconds: 6, ratio: '16:9', resolution: '720p', count: 1 })
    expect(remembered().video).toEqual({ model: 'b', seconds: 10, ratio: '9:16', resolution: '1080p', count: 2 })
  })
  it('uses the default while the chosen model is gone from the catalog, and skips models without a price', () => {
    expect(videoSettings(catalog, { model: 'gone' })?.model).toBe('a')
    expect(videoSettings({ models: [model('free', {}, []), model('paid', {}, ['480p'])], defaultModelId: 'free' }, {})).toMatchObject({ model: 'paid', resolution: '480p' })
    expect(videoSettings({ models: [], defaultModelId: null }, {})).toBeNull()
  })
  it('draws only the frames a model takes; with a first frame the shape follows it', () => {
    expect([frameRoom(undefined), frameRoom(model('a')), frameRoom(model('a', { lastFrame: false })), frameRoom(model('a', { firstFrame: false, lastFrame: false }))]).toEqual([2, 2, 1, 0])
    const s = videoSettings(catalog, {})!
    expect(videoParams(s, 0).ratio).toBe('16:9')
    expect(videoParams(s, 1).ratio).toBe('adaptive')
  })
})

describe('putting pictures into the composer from elsewhere', () => {
  const image = (name: string) => ({ name, mimeType: 'image/png', data: 'AAAA', size: 3 })
  const names = () => useComposerDrafts.getState().s.attachments.map((a) => a.name)
  it('adds at the end, or as the first frame with video turned on; the text stays', () => {
    setDraftField('s', 'text', 'slow pan')
    putComposerImage('s', image('one'))
    putComposerImage('s', image('two'))
    expect(names()).toEqual(['one', 'two'])
    expect(kindOf.get('s')).toBeUndefined()
    putFirstFrame('s', image('open'))
    expect(names()).toEqual(['open', 'one', 'two'])
    expect(kindOf.get('s')).toBe('video')
    expect(useComposerDrafts.getState().s.text).toBe('slow pan')
  })
})

it('a kind shows only when the chat was given its tool', () => {
  expect(kindsGiven(['picture', 'video'], ['read_file', 'edit_image'])).toEqual(['picture'])
  expect(kindsGiven(['video'], ['generate_image'])).toEqual([])
  expect(kindsGiven(['picture', 'video'], undefined)).toEqual(['picture', 'video'])
  expect(kindsGiven(undefined, ['generate_video'])).toBeUndefined()
})
