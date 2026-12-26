// @vitest-environment happy-dom
/** ctx.media:没有开拍的口,单子里没有钱;每个请求带本包引擎插件的 id;插件撤下后挂着的单子和订阅都收掉;挂在插件里的「开拍」照样只认真人。 */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { VideoModel, VideoQuote, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'

const api = vi.hoisted(() => ({
  listVideoTickets: vi.fn(), listVideoModels: vi.fn(), createVideoTicket: vi.fn(), quoteVideoTicket: vi.fn(), shootVideoTicket: vi.fn(), actOnVideoTicket: vi.fn(), videoTicketFile: vi.fn(),
  listSessionPictures: vi.fn(), sessionPictureFile: vi.fn(), changeStoryboard: vi.fn(), settleStoryboard: vi.fn(),
}))
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), ...api }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '' }) }))
const { createMediaApi, forPlugin, modelForPlugin } = await import('./mediaApi')
const { claimHostMount } = await import('@lcl/components')
const V = await import('../../views/chat2/videoTickets')
const { setLocaleGlobal } = await import('../../i18n')
const { mountPluginVideo, mountStoryboardBar } = await import('../../views/chat2/videoSurface')
const { mountPluginPicture } = await import('../../views/chat2/PictureForm')
const { useApp } = await import('../../stores/appStore')

const ID = 'vt_0123456789abcdef0123'
const ticket = (over: Partial<VideoTicket> = {}): VideoTicket => ({
  id: ID, sessionId: 's1', anchorId: ID, rev: 1, state: 'draft', prompt: 'A cat.', modelName: 'Wan 3.0',
  params: { model: 'wan', duration: 5, ratio: '16:9', resolution: '720p', count: 1, audio: true, firstFrame: false, lastFrame: false },
  frames: {}, clips: [], openedAt: Date.now(), createdAt: 1, ...over,
})
const model = (over: Partial<VideoModel> = {}): VideoModel => ({ id: 'wan', name: 'Wan 3.0', provider: 'wan', capabilities: { duration: { min: 2, max: 30, default: 5 }, ratios: ['16:9'], defaultRatio: '16:9', resolutions: ['480p', '720p', '1080p'], defaultResolution: '480p', maxCount: 4, firstFrame: true, lastFrame: true, audio: true }, priced: ['720p', '1080p'], ...over })
const quote: VideoQuote = { params: ticket().params, adjusted: [], estimate: { source: 'points', points: 12 }, quote: { id: 'q1', expiresAt: '' }, options: { model: [], duration: [], resolution: [], count: [] } }

let live: boolean, offs: Array<() => void>, el: HTMLDivElement
const make = (engines = ['studio-engine']) => createMediaApi({ cards: async () => ({ ...V, mount: mountPluginVideo, mountPicture: mountPluginPicture, mountBar: mountStoryboardBar }), alive: () => live, engines: () => engines, target: async () => ({ key: 'home', base: '' }) as never, own: (_k, off) => { offs.push(off); return off }, claim: claimHostMount })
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
  expect(Object.keys(make()).sort()).toEqual(['changeStoryboard', 'createVideo', 'dismissVideo', 'listPictures', 'listVideos', 'mountPicture', 'mountStoryboardBar', 'mountVideo', 'pictureFile', 'settleStoryboard', 'subscribeVideos', 'updateVideo', 'videoFile', 'videoModels'])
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
  m.update({ sessionId: 's1', id: 'vt_ffffffffffffffffffff' }); await settle()
  expect(el.querySelector('[data-video-placed]'), '换成的那张还没读到:不留着旧的,免得在旧的上面开拍').toBeNull()
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket({ id: 'vt_ffffffffffffffffffff' })], models: [model()], canShoot: true })
  await settle(1100); await settle()
  expect(el.querySelector('[data-video-placed="vt_ffffffffffffffffffff"]'), '自己再读').not.toBeNull()
  api.listVideoTickets.mockRejectedValue(Object.assign(new Error('x'), { code: 'not_your_mode' }))
  m.update({ sessionId: 'task', id: ID }); await settle()
  expect(el.querySelector('[data-video-placed]')).toBeNull()
})

const PNG = 'data:image/png;base64,iVBORw0KGgo='
it('画过的图:带本包引擎插件的 id,只抄列出来的字段', async () => {
  api.listSessionPictures.mockResolvedValue({ batches: [{ id: 'c1', createdAt: 5, prompt: '海', edited: false, ratio: '16:9', secret: 1, pictures: [{ id: 'm~0', name: 'a.png', mime: 'image/png', path: '/w/a.png', sha256: 'x' }] }] })
  expect(await make().listPictures('s1')).toEqual([{ id: 'c1', createdAt: 5, prompt: '海', edited: false, ratio: '16:9', pictures: [{ id: 'm~0', name: 'a.png', mime: 'image/png', path: '/w/a.png' }] }])
  expect(api.listSessionPictures.mock.calls[0].slice(1)).toEqual(['s1', ['studio-engine']])
  api.sessionPictureFile.mockResolvedValue(new Blob(['x']))
  await make().pictureFile('s1', 'm~0')
  expect(api.sessionPictureFile.mock.calls[0].slice(1)).toEqual(['s1', 'm~0', ['studio-engine']])
})
it('图片单子:脚本点「画」不算;真人点了才往这条对话发一条,写的是单子上的,参考图跟着发', async () => {
  const send = vi.fn(async (..._a: unknown[]) => true), onSent = vi.fn()
  useApp.setState({ send, modelsResp: { models: [{ id: 'draw-1', name: 'Draw One', modelType: 'image_gen' }, { id: 'draw-2', name: 'Draw Two', modelType: 'image_gen' }], imageModelId: 'draw-2' }, configBySession: {} } as never)
  const handle = make().mountPicture(el, { sessionId: 's1', onSent })
  await settle()
  const button = () => el.querySelector<HTMLButtonElement>('[data-picture-draw]')!, area = el.querySelector('textarea')!
  expect([button().disabled, button().textContent, el.querySelector('[data-video-param="picture-model"]')?.textContent]).toEqual([true, '画 1 张', 'Draw Two'])
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '潮水退下去'); area.dispatchEvent(new Event('input', { bubbles: true })) })
  handle.update({ sessionId: 's1', references: [{ data: PNG, name: 'sea.png' }], onSent }); await settle()
  expect(area.value, '换参考图不丢写的字').toBe('潮水退下去')
  await act(async () => { button().click(); button().dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(send).not.toHaveBeenCalled()
  await act(async () => { button().dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) }); await settle()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toBe('照附件里的图画 1 张，画幅 16:9：\n潮水退下去')
  expect(send.mock.calls[0][1]).toEqual([{ name: 'sea.png', mimeType: 'image/png', data: 'iVBORw0KGgo=', size: 8 }])
  expect(send.mock.calls[0][5]).toBe('s1')
  expect([onSent.mock.calls, area.value]).toEqual([[[{ prompt: '潮水退下去', ratio: '16:9', count: 1 }]], ''])
})
it('图片单子:没发出去时字还在;不是自己的会话不画;坏的参考图当场拒', async () => {
  useApp.setState({ send: vi.fn(async () => false), modelsResp: { models: [{ id: 'draw-1', modelType: 'image_gen' }] }, configBySession: {} } as never)
  const media = make(), h = media.mountPicture(el, { sessionId: 's2' })
  await settle()
  const area = el.querySelector('textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '海'); area.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => { el.querySelector('[data-picture-draw]')!.dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) }); await settle()
  expect([area.value, el.querySelector('[role="alert"]')?.textContent]).toEqual(['海', '没有发出去，再点一次。'])
  for (const references of [[{ data: 'https://example.com/a.png' }], [{ data: 'data:image/svg+xml;base64,AA==' }], Array(5).fill({ data: PNG })]) expect(() => h.update({ sessionId: 's2', references })).toThrow()
  api.listVideoTickets.mockRejectedValue(Object.assign(new Error('no'), { code: 'not_your_mode' }))
  h.update({ sessionId: 'task' }); await settle()
  expect(el.querySelector('textarea')).toBeNull()
})
it('form 样式的单子挂着时,这条对话算「正摆在插件视图里」;撤下就不算', async () => {
  vi.stubGlobal('IntersectionObserver', undefined) // 没有它就当看得见;真的看不看得见在真窗口里测
  const seen: boolean[] = []
  const { createRoot } = await import('react-dom/client'), React = await import('react')
  const probe = createRoot(document.createElement('div'))
  const Probe = () => { seen.push(V.useInView('s1')); return null }
  await act(async () => probe.render(React.createElement(Probe)))
  const h = make().mountVideo(el, { sessionId: 's1', id: ID }, { look: 'form' })
  await settle()
  expect([seen.at(-1), !!el.querySelector('[data-video-form]'), !!el.querySelector('[data-video-card]')]).toEqual([true, true, false])
  await act(async () => h.dispose())
  expect(seen.at(-1)).toBe(false)
  await act(async () => probe.unmount())
})
it('订阅:第一次没读到就再读,读到了照常叫', async () => {
  api.listVideoTickets.mockRejectedValueOnce(new Error('offline'))
  const cb = vi.fn(), off = make().subscribeVideos('s1', cb)
  await settle(10)
  expect(cb).not.toHaveBeenCalled()
  await settle(1100)
  expect(cb).toHaveBeenCalledTimes(1)
  off()
})
it('图片单子:发到一半换到别的会话,结果记在按下去的那条上;回来还是「正在发」,不能再点一次', async () => {
  let go = (_ok: boolean): void => {}
  const send = vi.fn(() => new Promise<boolean>((r) => { go = r })), first = vi.fn(), second = vi.fn()
  useApp.setState({ send, modelsResp: { models: [{ id: 'draw-1', modelType: 'image_gen' }] }, configBySession: {} } as never)
  const h = make().mountPicture(el, { sessionId: 'a', onSent: first })
  await settle()
  const area = () => el.querySelector('textarea')!, draw = () => el.querySelector<HTMLButtonElement>('[data-picture-draw]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area(), '海'); area().dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => { draw().dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) })
  h.update({ sessionId: 'b', onSent: second }); await settle()
  expect(area().value).toBe('')
  h.update({ sessionId: 'a', onSent: first }); await settle()
  expect([area().value, draw().disabled]).toEqual(['海', true])
  h.update({ sessionId: 'b', onSent: second }); await settle()
  await act(async () => go(true)); await settle()
  expect([send.mock.calls.length, first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1, 0])
  h.update({ sessionId: 'a', onSent: first }); await settle()
  expect(area().value, '发出去了就清空').toBe('')
})

const SHOT = { id: 'sh_0123456789ab', name: '海面', cards: [ID], pick: `video:${ID}/0` }
const board = (over = {}) => ({ rev: 3, film: { model: 'wan', ratio: '16:9', resolution: '720p' as const }, shots: [SHOT], ...over })
it('分镜跟着订阅一起来,只抄列出来的字段;改一步带本包引擎插件的 id,结果马上到订阅里;一条都不拍', async () => {
  const cb = vi.fn(), m = make()
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket()], models: [model()], canShoot: true, storyboard: { ...board(), secret: 1, shots: [{ ...SHOT, price: 9 }] } })
  m.subscribeVideos('s1', cb); await settle(10)
  expect(cb.mock.calls.at(-1)![1]).toEqual(board())
  api.changeStoryboard.mockResolvedValue({ storyboard: board({ rev: 4, shots: [{ ...SHOT, name: '日出' }] }) })
  const change = { do: 'rename', shot: SHOT.id, name: '日出', was: '海面' } as const
  expect((await m.changeStoryboard('s1', change)).shots[0].name).toBe('日出')
  expect(api.changeStoryboard.mock.calls[0].slice(1)).toEqual(['s1', ['studio-engine'], change])
  expect(cb.mock.calls.at(-1)![1].shots[0].name).toBe('日出')
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket()], models: [model()], canShoot: true, storyboard: { trouble: 'damaged' } })
  await settle(13_000)
  expect(cb.mock.calls.at(-1)![1], '读不到照实给,不当成没有').toEqual({ trouble: 'damaged' })
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})
it('分镜对不上:拒,错误上带最新的一份,订阅也换上;加镜头时新单子和分镜一起到', async () => {
  const cb = vi.fn(), m = make()
  m.subscribeVideos('s1', cb); await settle(10)
  expect(cb.mock.calls.at(-1)![1]).toBeNull()
  const latest = board({ rev: 7 })
  api.changeStoryboard.mockRejectedValueOnce(Object.assign(new Error('changed'), { code: 'changed', storyboard: latest }))
  await expect(m.changeStoryboard('s1', { do: 'move', shot: SHOT.id, after: null })).rejects.toMatchObject({ code: 'changed', storyboard: latest })
  expect(cb.mock.calls.at(-1)![1]).toEqual(latest)
  const NEW = 'vt_aaaaaaaaaaaaaaaaaaaa', next = board({ rev: 8, shots: [SHOT, { id: 'sh_aaaaaaaaaaaa', name: '', cards: [NEW] }] })
  api.changeStoryboard.mockResolvedValue({ storyboard: next })
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket(), ticket({ id: NEW, prompt: '' })], models: [model()], canShoot: true, storyboard: next })
  await m.changeStoryboard('s1', { do: 'add' })
  for (const [videos, b] of cb.mock.calls) if (b?.shots?.length === 2) expect(videos).toHaveLength(2)
  expect(cb.mock.calls.at(-1)![1]).toEqual(next)
})
it('镜头卡和主按钮那一行由宿主画:主按钮认得镜头卡摆在页面上;脚本点不拍,真人点才拍;插件撤下就收掉', async () => {
  api.listVideoTickets.mockResolvedValue({ tickets: [ticket()], models: [model()], canShoot: true, storyboard: board({ shots: [{ ...SHOT, pick: undefined }] }) })
  api.shootVideoTicket.mockImplementation(async () => ({ ticket: ticket({ rev: 2, state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) }))
  const bar = document.createElement('div'), m = make(); el.after(bar)
  m.mountStoryboardBar(bar, { sessionId: 's1' })
  await settle(500)
  const main = () => bar.querySelector<HTMLButtonElement>('[data-video-shoot-board]')!
  expect([main().textContent, main().disabled], '镜头卡还没摆上').toEqual(['先拍第 1 个', true])
  const shot = m.mountVideo(el, { sessionId: 's1', id: ID }, { look: 'shot' })
  await settle(50); await settle(500)
  expect([...el.querySelectorAll('[data-part]')].map((x) => (x as HTMLElement).dataset.part)).toEqual(['text', 'foot'])
  expect([bar.querySelector('[data-video-board-estimate]')?.textContent, main().disabled]).toEqual(['预计 12 积分', false])
  shot.update({ sessionId: 's1', id: ID, open: true }); await settle(10)
  expect(el.querySelector('textarea')).not.toBeNull()
  shot.update({ sessionId: 's1', id: ID, hold: true }); await settle(10)
  expect(main().disabled, '首帧还在上传').toBe(true)
  shot.update({ sessionId: 's1', id: ID }); await settle(500)
  await act(async () => { main().click() }); await settle()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  await act(async () => { main().dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) }); await settle(100)
  expect(api.shootVideoTicket.mock.calls.map((c) => c[1])).toEqual([ID])
  api.changeStoryboard.mockResolvedValue({ storyboard: board({ rev: 4 }) })
  await act(async () => { offs.forEach((f) => f()) }); await settle()
  expect([el.textContent, bar.textContent]).toEqual(['', ''])
  bar.remove()
})
