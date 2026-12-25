// @vitest-environment happy-dom
/** ctx.media:没有开拍的口,单子里没有钱;每个请求带本包引擎插件的 id;插件撤下后挂着的单子和订阅都收掉;挂在插件里的「开拍」照样只认真人。 */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { VideoModel, VideoQuote, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'

const api = vi.hoisted(() => ({
  listVideoTickets: vi.fn(), listVideoModels: vi.fn(), createVideoTicket: vi.fn(), quoteVideoTicket: vi.fn(), shootVideoTicket: vi.fn(), actOnVideoTicket: vi.fn(), videoTicketFile: vi.fn(),
}))
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), ...api }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '' }) }))
const { createMediaApi, forPlugin, modelForPlugin } = await import('./mediaApi')
const { claimHostMount } = await import('@lcl/components')
const V = await import('../../views/chat2/videoTickets')
const { setLocaleGlobal } = await import('../../i18n')
const { mountPluginVideo } = await import('../../views/chat2/videoSurface')

const ID = 'vt_0123456789abcdef0123'
const ticket = (over: Partial<VideoTicket> = {}): VideoTicket => ({
  id: ID, sessionId: 's1', anchorId: ID, rev: 1, state: 'draft', prompt: 'A cat.', modelName: 'Wan 3.0',
  params: { model: 'wan', duration: 5, ratio: '16:9', resolution: '720p', count: 1, audio: true, firstFrame: false, lastFrame: false },
  frames: {}, clips: [], openedAt: Date.now(), createdAt: 1, ...over,
})
const model = (over: Partial<VideoModel> = {}): VideoModel => ({ id: 'wan', name: 'Wan 3.0', provider: 'wan', capabilities: { duration: { min: 2, max: 30, default: 5 }, ratios: ['16:9'], defaultRatio: '16:9', resolutions: ['480p', '720p', '1080p'], defaultResolution: '480p', maxCount: 4, firstFrame: true, lastFrame: true, audio: true }, priced: ['720p', '1080p'], ...over })
const quote: VideoQuote = { params: ticket().params, adjusted: [], estimate: { source: 'points', points: 12 }, quote: { id: 'q1', expiresAt: '' }, options: { model: [], duration: [], resolution: [], count: [] } }

let live: boolean, offs: Array<() => void>, el: HTMLDivElement
const make = (engines = ['studio-engine']) => createMediaApi({ cards: async () => ({ ...V, mount: mountPluginVideo }), alive: () => live, engines: () => engines, target: async () => ({ key: 'home', base: '' }) as never, own: (_k, off) => { offs.push(off); return off }, claim: claimHostMount })
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  setLocaleGlobal('zh'); V.resetVideoTickets()
  for (const f of Object.values(api)) f.mockReset()
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket()], models: [model()], canShoot: true })
  api.quoteVideoTicket.mockImplementation(async () => ({ ticket: ticket(), quote }))
  live = true; offs = []
  el = document.createElement('div'); document.body.append(el)
})
afterEach(async () => { await act(async () => { offs.forEach((f) => f()) }); el.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('没有开拍、报价、恢复这类口', () => {
  expect(Object.keys(make()).sort()).toEqual(['createVideo', 'dismissVideo', 'listVideos', 'mountVideo', 'subscribeVideos', 'updateVideo', 'videoFile', 'videoModels'])
})
it('单子里没有钱:扣费来源、报价、被拒的原因、重试原因、改动记号、版本号都不给', () => {
  const got = forPlugin(ticket({ state: 'draft', notice: { code: 'insufficient', message: 'no quota' }, trouble: 'x', revised: ['duration'], notWaiting: true, quote, estimate: quote.estimate } as never))
  expect(Object.keys(got).sort()).toEqual(['clips', 'createdAt', 'frames', 'groupId', 'id', 'modelName', 'params', 'prompt', 'sessionId', 'state'])
  expect(JSON.stringify(got)).not.toMatch(/quota|points|insufficient|quote|estimate/i)
})
it('模型:没定价的清晰度不列,一档都没有的模型不列;看不出是不是自带 Key', async () => {
  const got = modelForPlugin(model())!
  expect([got.resolutions, got.defaultResolution]).toEqual([['720p', '1080p'], '720p'])
  expect(Object.keys(got)).toEqual(Object.keys(modelForPlugin(model({ priced: undefined }))!))
  api.listVideoModels.mockResolvedValue({ models: [model({ priced: [] }), model({ id: 'seed' })], defaultModelId: 'wan' })
  const all = await make().videoModels()
  expect([all.models.map((m) => m.id), all.defaultModelId]).toEqual([['seed'], null])
})
it('建单、改单、收单、取文件都带本包引擎插件的 id;认不得的参数不转发', async () => {
  api.createVideoTicket.mockResolvedValue({ ticket: ticket() })
  api.actOnVideoTicket.mockResolvedValue({ ticket: ticket({ state: 'dismissed', rev: 3 }) })
  const m = make()
  const made = await m.createVideo('s1', { prompt: 'A cat.', params: { duration: 5, quote_id: 'q', estimate: 1 } as never, firstFrame: { data: 'data:image/png;base64,AA', name: 'a.png' } })
  expect(api.createVideoTicket.mock.calls[0].slice(1)).toEqual(['s1', ['studio-engine'], { prompt: 'A cat.', params: { duration: 5 }, first_frame: { data: 'data:image/png;base64,AA', name: 'a.png' }, last_frame: undefined }])
  expect(made).not.toHaveProperty('quote')
  await m.updateVideo('s1', ID, { params: { count: 2 }, firstFrame: null })
  expect(api.quoteVideoTicket.mock.calls[0].slice(1)).toEqual([ID, { params: { count: 2 }, first_frame: null, last_frame: undefined, plugins: ['studio-engine'] }])
  await m.dismissVideo('s1', ID)
  expect(api.actOnVideoTicket.mock.calls[0].slice(1)).toEqual([ID, 'dismiss', ['studio-engine']])
  await m.videoFile(ID, { clip: 1 }); await m.videoFile(ID, { frame: 'last' })
  expect(api.videoTicketFile.mock.calls.map((c) => c.slice(1))).toEqual([[ID, 'clips/1', ['studio-engine']], [ID, 'frames/last', ['studio-engine']]])
  await m.listVideos('s1')
  expect(api.listVideoTickets.mock.calls.at(-1)!.slice(1)).toEqual(['s1', ['studio-engine']])
  await expect(m.createVideo('s1', { firstFrame: 'a.png' as never })).rejects.toMatchObject({ code: 'bad_frame' })
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})
it('没有引擎半身、插件停了:拒', async () => {
  await expect(make([]).listVideos('s1')).rejects.toMatchObject({ code: 'no_mode' })
  live = false
  await expect(make().listVideos('s1')).rejects.toMatchObject({ code: 'closed' })
  expect(api.listVideoTickets).not.toHaveBeenCalled()
})
it('订阅:先给一次,变了再给;撤下后不再叫,也不再问引擎', async () => {
  const cb = vi.fn()
  make().subscribeVideos('s1', cb)
  await settle(10)
  expect(cb).toHaveBeenCalledTimes(1)
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket({ rev: 2, prompt: 'A dog.' })], models: [model()], canShoot: true })
  await settle(13_000)
  expect(cb.mock.calls.at(-1)![0][0].prompt).toBe('A dog.')
  live = false; offs.forEach((f) => f())
  const [asked, told] = [api.listVideoTickets.mock.calls.length, cb.mock.calls.length]
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket({ rev: 3 })], models: [model()], canShoot: true })
  await settle(30_000)
  expect([api.listVideoTickets.mock.calls.length, cb.mock.calls.length]).toEqual([asked, told])
})
it('不是自己的会话:订阅不叫,单子不画', async () => {
  api.listVideoTickets.mockRejectedValue(Object.assign(new Error('no'), { code: 'not_your_mode' }))
  const cb = vi.fn(), m = make()
  m.subscribeVideos('task', cb); m.mountVideo(el, { sessionId: 'task', id: ID })
  await settle(500)
  expect(cb).not.toHaveBeenCalled()
  expect(el.querySelector('[data-video-card]')).toBeNull()
})
it('挂进插件界面的单子由宿主画:写着预计,脚本点「开拍」不算、真人点才算;插件撤下就收掉', async () => {
  api.shootVideoTicket.mockImplementation(async () => ({ ticket: ticket({ rev: 2, state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) }))
  make().mountVideo(el, { sessionId: 's1', id: ID })
  await settle(50); await settle(500)
  const film = () => el.querySelector<HTMLButtonElement>('[data-video-shoot]')!
  expect(el.querySelector('[data-video-estimate]')?.textContent).toBe('预计 12 积分')
  expect(film().disabled).toBe(false)
  await act(async () => { film().click() }); await settle()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  await act(async () => { film().dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) }); await settle()
  expect(api.shootVideoTicket).toHaveBeenCalledTimes(1)
  expect(el.querySelector('[data-video-state="shooting"]')).not.toBeNull()
  await act(async () => { offs.forEach((f) => f()) }); await settle()
  expect(el.childElementCount === 0 || el.textContent === '').toBe(true)
})
it('还没装好就撤下:什么都不留', async () => {
  make().mountVideo(el, { sessionId: 's1', id: ID })
  live = false; offs.forEach((f) => f())
  await settle(500)
  expect(el.querySelector('.t2v-placed')).toBeNull()
})

it('读不到单子(引擎一时没应)不当成没有:已经画着的留着', async () => {
  const m = make().mountVideo(el, { sessionId: 's1', id: ID })
  await settle(); await settle()
  expect(el.querySelector('[data-video-placed]')).not.toBeNull()
  api.listVideoTickets.mockRejectedValue(new Error('offline'))
  m.update({ sessionId: 's1', id: ID }); await settle()
  expect(el.querySelector('[data-video-placed]')).not.toBeNull()
  api.listVideoTickets.mockRejectedValue(Object.assign(new Error('x'), { code: 'not_your_mode' }))
  m.update({ sessionId: 's1', id: ID }); await settle()
  expect(el.querySelector('[data-video-placed]')).toBeNull()
})
