// @vitest-environment happy-dom
/**
 * 视频确认卡:只有点「开拍」才会发开拍请求,而且发的是屏幕上那份报价。
 *  ① 没报价、刚换上来、预计刚变、额度不够、没写描述、只能看的设备:按不动;回车不算点。
 *  ② 改参数 → 立刻按不动,新预计回来才行;写完描述直接点,等它存上再发,用存上之后的版本。
 *  ③ 等的工夫预计变了,这一下不算点过。
 *  ④ 预计按来源写;不限额度、自带 Key 不写。
 *  ⑤ 在拍 / 没拍成 / 过期各画成什么;「再来一条」只多一张卡。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { VideoEstimate, VideoQuote, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import type { StoryboardView } from '../../../../../tangu-agent/src/contracts/storyboard'

const api = vi.hoisted(() => ({
  listVideoTickets: vi.fn(), quoteVideoTicket: vi.fn(), shootVideoTicket: vi.fn(), actOnVideoTicket: vi.fn(), deriveVideoTicket: vi.fn(), videoTicketFile: vi.fn(),
}))
/** 单子在哪台电脑上;宿主钥匙签的凭证。 */
const at = vi.hoisted(() => ({ via: 'local' }))
const signShoot = vi.fn(async (id: string, rev: number, quoteId: string | null) => `permit:${id}:${rev}:${quoteId}`)
Object.assign(window, { takePluginHost: () => ({ signShoot, watch: () => {} }) })
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), ...api }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '', via: at.via }) }))

const { ApprovalTray } = await import('./ApprovalTray')
const { VideoTicketCard, VideoTickets, VideoStrip, estimateText, estimateShort } = await import('./VideoCards')
const V = await import('./videoTickets')
V.installShootPress({ takeShootPress: (await import('../../amadeus/plugins/hostRuntime')).claimShootPress() } as never) // 真的那份:没按着按钮就抛
const { setLocaleGlobal, translate } = await import('../../i18n')

const S = 's1', ID = 'vt_0123456789abcdef0123'
const weekly = (percent: number): VideoEstimate => ({ source: 'quota', period: 'weekly', percent, underOne: false })
const caps = { duration: { min: 2, max: 30, default: 5 }, ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['720p' as const, '1080p' as const], defaultResolution: '720p' as const, maxCount: 4, firstFrame: true, lastFrame: true, audio: true }
const models = [{ id: 'wan', name: 'Wan 3.0', provider: 'wan', capabilities: caps, priced: ['720p', '1080p'] }]
const ticket = (over: Partial<VideoTicket> = {}): VideoTicket => ({
  id: ID, sessionId: S, anchorId: ID, rev: 1, state: 'draft', prompt: 'A person walks past the window.', modelName: 'Wan 3.0',
  params: { model: 'wan', duration: 5, ratio: '16:9', resolution: '720p', count: 1, audio: true, firstFrame: false, lastFrame: false },
  frames: {}, clips: [], openedAt: Date.now(), createdAt: 1, ...over,
})
const quoteFor = (t: VideoTicket, estimate = weekly(t.params.duration * 3)): VideoQuote => ({
  params: t.params, adjusted: [], estimate, quote: ['insufficient', 'own_key', 'unpriced'].includes(estimate.source) ? null : { id: `q-${t.rev}-${Math.random()}`, expiresAt: '' },
  options: { model: [{ value: 'wan', estimate }], duration: [5, 10].map((value) => ({ value, estimate: weekly(value * 3) })), resolution: [{ value: '720p', estimate }], count: [{ value: 1, estimate }] },
})

/** 假引擎:一张单子,照真的那套改 rev。 */
let now: VideoTicket, estimate: ((t: VideoTicket) => VideoEstimate) | undefined, lastQuote: VideoQuote
function engine(t: VideoTicket, canShoot = true): void {
  now = t
  api.listVideoTickets.mockImplementation(async () => ({ tickets: [now], models, canShoot }))
  api.quoteVideoTicket.mockImplementation(async (_t: unknown, _id: string, patch: { prompt?: string; params?: object }) => {
    if (patch.prompt !== undefined || patch.params) now = { ...now, rev: now.rev + 1, prompt: patch.prompt ?? now.prompt, params: { ...now.params, ...patch.params } }
    lastQuote = quoteFor(now, estimate?.(now))
    return { ticket: now, quote: lastQuote }
  })
  api.shootVideoTicket.mockImplementation(async () => { now = { ...now, rev: now.rev + 1, state: 'shooting', clips: [{ index: 0, state: 'queued' }] }; return { ticket: now } })
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  setLocaleGlobal('zh')
  V.resetVideoTickets(); at.via = 'local'; signShoot.mockClear()
  estimate = undefined
  for (const f of Object.values(api)) f.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers() })

const rows: UiMessage[] = [{ id: 'm1', role: 'assistant', content: '', status: 'done', timestamp: 1, toolEvents: [{ id: 'c1', name: 'generate_video', done: true, result: `Video card ${ID} is ready.` }] } as UiMessage]
const noKids = (): string[] => []
function Chat({ messages = rows, running = false }: { messages?: UiMessage[]; running?: boolean }) {
  const v = V.useVideoTicketDriver(S, messages, running, noKids)
  const items = V.pendingVideoCardsOf(v)
  return React.createElement('div', { className: 't2-chat-view' },
    React.createElement(VideoTickets, { messageId: 'm1', sessionId: S, onJump: () => {} }),
    items.length ? React.createElement(ApprovalTray, { items, sessionId: S, onAnswer: vi.fn(), onDecide: vi.fn() }) : null,
    React.createElement(VideoStrip, { sessionId: S }))
}
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
let nth = 0
const open = async (t: VideoTicket, canShoot = true) => { engine(t, canShoot); await act(async () => root.render(React.createElement(Chat, { key: ++nth }))); await settle() }
const q = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel)
const film = () => q<HTMLButtonElement>('[data-video-shoot]')!
const est = () => q('[data-video-estimate]')?.textContent
const click = (el: Element | null) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
/** 真人按的。浏览器里 isTrusted 改不了,只有这里的假 DOM 能。 */
const press = (el: Element | null) => act(async () => { el!.dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) })
const type = (el: HTMLTextAreaElement, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

it('① 出卡后自己报价;报价回来、过了冷却才能点;点了带着这份报价开拍,卡收走,原处变成在拍', async () => {
  let give!: () => void
  engine(ticket())
  const answer = api.quoteVideoTicket.getMockImplementation()!
  api.quoteVideoTicket.mockImplementation(async (...a: unknown[]) => { await new Promise<void>((r) => { give = r }); return answer(...a) })
  await act(async () => root.render(React.createElement(Chat)))
  await settle(1000)
  expect(film().disabled, '报价没回来').toBe(true)
  expect(est()).toBe('正在算预计…')
  await act(async () => give()); await settle()
  expect(est()).toBe('预计用本周额度的 15%')
  expect(film().disabled, '预计刚出来,先让人看见').toBe(true)
  await press(film())
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  await settle(400)
  expect(film().disabled).toBe(false)
  expect(film().textContent, '花费不写在按钮上').toBe('开拍')
  await press(film()); await settle()
  expect(api.shootVideoTicket.mock.calls.map((c) => c.slice(1))).toEqual([[ID, 1, lastQuote.quote!.id, `permit:${ID}:1:${lastQuote.quote!.id}`]])
  expect(q('[data-video-card]')).toBeNull()
  expect(q('[data-video-state]')?.dataset.videoState).toBe('shooting')
  expect(q('[data-video-strip]')?.textContent).toBe('1 段视频在拍')
})

it('① 卡头:刚出的写「你点开拍才开始」,Agent 改过的写改了哪几项', async () => {
  const head = () => q('.t2c-apv-top')?.textContent
  await open(ticket()); expect(head()).toContain('你点开拍才开始')
  for (const [revised, says] of [[['duration'], '按你说的改了时长'], [['model', 'duration', 'prompt'], '按你说的改了模型、时长和描述']] as const) {
    V.resetVideoTickets(); await open(ticket({ revised: [...revised] })); expect(head()).toContain(says)
  }
})

it('① 开拍凭证:按下才领得到;单子在别的电脑上不带凭证;引擎没认这一下,卡留着并写明没拍', async () => {
  await open(ticket()); await settle(400)
  await act(async () => { film().click() })
  expect(() => V.takePress()).toThrow()
  expect((await import('../../amadeus/plugins/hostRuntime')).claimShootPress(), '领取口一页只给一次').toBeUndefined()
  expect(signShoot).not.toHaveBeenCalled()
  api.shootVideoTicket.mockRejectedValueOnce(Object.assign(new Error('no'), { code: 'press_required', status: 403 }))
  await press(film()); await settle(500)
  expect(q('[data-video-card]')?.textContent).toContain('没收到你按的这一下，没有拍，也没有扣。再按一次')
  expect(signShoot).toHaveBeenCalledTimes(1)
  at.via = 'unit' // 账号下另一台电脑:这边登记按过,凭证不带过去
  api.shootVideoTicket.mockRejectedValueOnce(new Error('offline'))
  await press(film()); await settle(500)
  expect([api.shootVideoTicket.mock.calls[1][4], signShoot.mock.calls.length]).toEqual([null, 2])
  at.via = 'local'; signShoot.mockRejectedValueOnce(new Error('Host only')) // 签不成:不带凭证去问,由引擎答
  await press(film()); await settle()
  expect(api.shootVideoTicket.mock.calls[2][4]).toBeNull()
})

it('① 回车不开拍', async () => {
  await open(ticket()); await settle(400)
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  await act(async () => { film().dispatchEvent(enter) })
  expect(enter.defaultPrevented, '浏览器会把按钮上的回车当成点击').toBe(true)
})

it('① 脚本点的「开拍」不算:button.click()、自己造的事件、从节点上取出 React 的 onClick 直接调', async () => {
  await open(ticket()); await settle(400)
  expect(film().disabled, '真人这时能点').toBe(false)
  await act(async () => { film().click() })
  await click(film())
  const props = Object.entries(film()).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick?: (e: unknown) => void }
  await act(async () => { props.onClick?.({ isTrusted: true, nativeEvent: { isTrusted: true }, preventDefault() {}, stopPropagation() {} }) })
  await settle()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  await press(film()); await settle()
  expect(api.shootVideoTicket, '真人点一下照样拍').toHaveBeenCalledTimes(1)
})

it('① 额度不够、没定价、描述空着、只能看:都点不了', async () => {
  estimate = () => ({ source: 'insufficient', canEnablePoints: false })
  await open(ticket()); await settle(400)
  expect([est(), film().disabled]).toEqual(['额度不够拍这一条', true])
  estimate = () => ({ source: 'unpriced' })
  V.resetVideoTickets(); await open(ticket({ rev: 5 })); await settle(400)
  expect(film().disabled).toBe(true)
  estimate = undefined
  V.resetVideoTickets(); await open(ticket({ rev: 9, prompt: '' })); await settle(400)
  expect([est(), film().disabled]).toEqual(['预计用本周额度的 15%', true])
  api.quoteVideoTicket.mockClear()
  V.resetVideoTickets(); await open(ticket({ rev: 12 }), false); await settle(400)
  expect(film(), '局域网设备没有按钮').toBeNull()
  expect(api.quoteVideoTicket, '也不替它改单、报价').not.toHaveBeenCalled()
})

it('① 额度不够但能用积分:没登录的设备不给按钮;点两下才打开,打开后重新报价,不会顺带开拍', async () => {
  estimate = () => ({ source: 'insufficient', canEnablePoints: true })
  const points = () => q<HTMLButtonElement>('[data-video-points]')
  await open(ticket()); await settle(400)
  expect(points(), '没登录').toBeNull()
  const quota = { dailyLimit: 100, dailyRemaining: 0, weeklyLimit: 100, weeklyRemaining: 0, pointsBalance: 50, modelMultiplierCap: 3 }
  const cloudInvoke = vi.fn(async () => ({ status: 200, json: { success: true, pointsAutoDeduct: true, quota } }))
  vi.stubGlobal('tangu', { accountQuota: async () => ({ status: 200, json: quota }), cloudInvoke })
  V.resetVideoTickets(); await open(ticket({ rev: 5 })); await settle(400)
  expect([points()?.textContent, film().disabled]).toEqual(['用积分继续', true])
  await click(points()); await settle()
  expect(points()?.textContent, '脚本点的不算').toBe('用积分继续')
  await press(points()); await settle()
  expect(points()?.textContent).toBe('确认用积分继续')
  await click(points()); await settle()
  expect(cloudInvoke, '第二下也只认真人').not.toHaveBeenCalled()
  expect(cloudInvoke, '第一下只是问').not.toHaveBeenCalled()
  estimate = () => ({ source: 'points', points: 12 })
  await press(points()); await settle(400)
  expect(cloudInvoke).toHaveBeenCalledTimes(1)
  expect([est(), points(), film().disabled]).toEqual(['预计 12 积分', null, false])
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})

it('② 换时长:先按不动,新预计回来才行;发的是新版本', async () => {
  await open(ticket()); await settle(400)
  await click(q('[data-video-param="duration"]')); await settle()
  const ten = [...document.querySelectorAll<HTMLButtonElement>('.ctx-video-param button')].find((b) => b.textContent!.startsWith('10 秒'))!
  expect(ten.textContent, '每一档写着要用多少').toBe('10 秒30%')
  await click(ten)
  await settle()
  expect(q('[data-video-param="duration"]')!.textContent).toBe('10 秒')
  expect(film().disabled, '预计刚变').toBe(true)
  await settle(400)
  expect(est()).toBe('预计用本周额度的 30%')
  await press(film()); await settle()
  expect(api.shootVideoTicket.mock.calls[0].slice(1)).toEqual([ID, 2, lastQuote.quote!.id, `permit:${ID}:2:${lastQuote.quote!.id}`])
})

it('② 写完描述直接点开拍:等它存上,用存上之后的版本', async () => {
  await open(ticket()); await settle(400)
  await click(q('[data-video-prompt]'))
  const area = q<HTMLTextAreaElement>('textarea[data-video-prompt]')!
  await type(area, 'He stops to look at the sea.')
  await act(async () => { area.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  await press(film()); await settle()
  expect(now.prompt).toBe('He stops to look at the sea.')
  expect(api.shootVideoTicket.mock.calls[0].slice(1, 3)).toEqual([ID, 2])
})

it('② 描述没存上:写的字留在编辑框里', async () => {
  await open(ticket()); await settle(400)
  await click(q('[data-video-prompt]'))
  const area = q<HTMLTextAreaElement>('textarea[data-video-prompt]')!
  await type(area, 'Do not lose me')
  api.quoteVideoTicket.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unreachable' }))
  await act(async () => { area.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) }); await settle()
  expect(q<HTMLTextAreaElement>('textarea[data-video-prompt]')?.value).toBe('Do not lose me')
  expect(q('[data-video-note]')?.textContent).toContain('连不上视频服务')
})

it('③ 点下去等保存的工夫,预计变了:不开拍,把新的摆出来', async () => {
  await open(ticket()); await settle(400)
  await click(q('[data-video-prompt]'))
  const area = q<HTMLTextAreaElement>('textarea[data-video-prompt]')!
  await type(area, 'Changed')
  estimate = () => ({ source: 'points', points: 30 })
  await act(async () => { area.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  await press(film()); await settle(400)
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  expect([est(), film().disabled]).toEqual(['预计 30 积分', false])
})

it('③ 云端退回来(扣法变了):卡还在,写原因,带着新报价', async () => {
  await open(ticket()); await settle(400)
  api.shootVideoTicket.mockImplementation(async () => {
    now = { ...now, rev: now.rev + 2, notice: { code: 'quote_changed', message: 'raw' } }
    return { ticket: now, quote: quoteFor(now, { source: 'points', points: 30 }) }
  })
  await press(film()); await settle()
  expect(q('[data-video-note]')?.textContent).toContain('扣法变了')
  expect([est(), film().disabled]).toEqual(['预计 30 积分', true])
})

it('④ 预计按来源写', () => {
  const both = (e: VideoEstimate) => [estimateText(e, translate), estimateShort(e, translate)]
  expect(both(weekly(15))).toEqual(['预计用本周额度的 15%', '15%'])
  expect(both({ source: 'quota', period: 'daily', percent: 1, underOne: true })).toEqual(['预计占今天额度不到 1%', '不到 1%'])
  expect(both({ source: 'points', points: 30 })).toEqual(['预计 30 积分', '30 积分'])
  expect(both({ source: 'quota_points', points: 12 })).toEqual(['预计用完剩下的额度，再扣 12 积分', '额度 + 12 积分'])
  expect(both({ source: 'own_key' })).toEqual(['', ''])
  expect(both({ source: 'unlimited' })).toEqual(['', ''])
})

it('④ 自带 Key:不写预计,没有报价 id 也能开拍', async () => {
  estimate = () => ({ source: 'own_key' })
  await open(ticket()); await settle(400)
  expect(est()).toBe('')
  await press(film()); await settle()
  expect(api.shootVideoTicket.mock.calls[0].slice(1)).toEqual([ID, 1, null, `permit:${ID}:1:null`])
})

it('刚在这里等过的:接着等待的画面(还是那张首帧),第一帧到了才显影;直接打开拍好的那张没有这一下', async () => {
  vi.stubGlobal('IntersectionObserver', undefined) // 没有它就当看得见,直接取字节
  api.videoTicketFile.mockResolvedValue(new Blob(['x'], { type: 'video/mp4' }))
  vi.stubGlobal('Image', function () { // happy-dom 不解码图片
    const img = Object.defineProperties(document.createElement('img'), { naturalWidth: { value: 90 }, naturalHeight: { value: 160 } })
    setTimeout(() => img.onload?.(new Event('load')), 0)
    return img
  })
  const ready = { state: 'done', clips: [{ index: 0, state: 'ready', file: { name: 'v.mp4', path: '/x/v.mp4', bytes: 1 } }] } as Partial<VideoTicket>
  const shooting = (rev: number) => ticket({ rev, state: 'shooting', frames: { first: { name: 'f.png', version: 'f1' } }, clips: [{ index: 0, state: 'running', startedAt: new Date().toISOString() }] })
  const player = () => q('[data-video-player]'), phase = () => player()?.getAttribute('data-reveal')
  const finish = async (rev: number) => { now = { ...shooting(rev), ...ready }; await act(async () => { await V.refreshVideoTickets(S) }); await settle() }
  await open(ticket(ready)); await settle()
  expect([phase(), q('.t2v-filming')]).toEqual([null, null])

  V.resetVideoTickets(); await open(shooting(4)); await settle()
  const frame = q('.t2v-frame > img')
  expect(frame?.getAttribute('src')).toMatch(/^blob:/)
  expect(q('.t2v-wait')?.style.aspectRatio).toContain(String(90 / 160))
  await finish(5)
  expect([phase(), q('.t2v-filming')?.getAttribute('data-stage'), q('[data-video-play]')]).toEqual(['wait', 'saving', null])
  expect(q('.t2v-frame > img'), '挪的是同一个元素').toBe(frame)
  expect(q('.t2v-wait')?.style.aspectRatio).toContain(String(90 / 160))
  await act(async () => { player()!.dispatchEvent(new Event('loadeddata')) })
  expect([phase(), q('[data-video-play]')]).toEqual(['play', null])
  await act(async () => { player()!.dispatchEvent(new Event('animationend', { bubbles: true })) })
  expect([phase(), q('.t2v-filming'), !!q('[data-video-play]')]).toEqual([null, null, true])

  // 第一帧的事件一直没来:过一会儿也露出来
  V.resetVideoTickets(); await open(shooting(6)); await settle(); await finish(7)
  expect([phase(), q('[data-video-play]')]).toEqual(['wait', null])
  await settle(4100)
  expect([phase(), q('.t2v-filming'), !!q('[data-video-play]')]).toEqual([null, null, true])
}, 10_000)

it('⑤ 没拍成写原因和「没有扣」;排队中能取消;放了 7 天的不进卡片堆,点一下放回来', async () => {
  await open(ticket({ state: 'failed', clips: [{ index: 0, state: 'failed', error: { code: 'content_rejected', message: 'DataInspectionFailed' } }] }))
  expect(q('.t2v-fail')?.textContent).toBe('没拍成：内容没有通过模型厂商的审核。（DataInspectionFailed）没有扣。')
  V.resetVideoTickets(); await open(ticket({ rev: 4, state: 'shooting', clips: [{ index: 0, state: 'queued' }] }))
  expect(q('.t2v-wait')?.textContent).toBe('排队中')
  expect(q('.t2v-filming')?.getAttribute('data-stage')).toBe('queued')
  expect(q('[data-video-cancel]')?.textContent).toBe('取消')
  V.resetVideoTickets(); await open(ticket({ rev: 6, state: 'shooting', clips: [{ index: 0, state: 'running', startedAt: new Date(Date.now() - 80_000).toISOString() }] }))
  expect([q('.t2v-ring time')?.textContent, q('.t2v-filming [role="status"]')?.textContent]).toEqual(['1:20', '正在拍'])
  expect(q('[data-video-cancel]')?.textContent).toBe('不等了')
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString()
  V.resetVideoTickets(); await open(ticket({ rev: 7, state: 'shooting', clips: [{ index: 0, state: 'failed', startedAt: ago(130) }, { index: 1, state: 'running', startedAt: ago(60) }] }))
  expect(q('.t2v-ring time')?.textContent, '先开始的那条完了,时间不往回跳').toBe('2:10')
  V.resetVideoTickets(); await open(ticket({ rev: 8, openedAt: Date.now() - 8 * 86_400_000 }))
  expect(q('[data-video-card]')).toBeNull()
  expect(q('[data-video-state="expired"]')?.textContent).toBe('这张视频卡放了 7 天 · A person walks past the window.重新报价')
  api.actOnVideoTicket.mockImplementation(async () => { now = { ...now, rev: now.rev + 1, openedAt: Date.now() }; return { ticket: now } })
  await click(q('[data-video-reopen]')); await settle(400)
  expect(q('[data-video-card]')).toBeTruthy()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})

it('⑤ 拍好后「再来一条」:多一张没点的卡,不开拍;原来那条还在', async () => {
  api.videoTicketFile.mockResolvedValue(new Blob(['x'], { type: 'video/mp4' }))
  await open(ticket({ state: 'done', clips: [{ index: 0, state: 'ready', file: { name: 'video-1.mp4', path: '/x/video-1.mp4', bytes: 1 } }] }))
  const NEW = 'vt_ffffffffffffffffffff'
  api.deriveVideoTicket.mockImplementation(async () => ({ ticket: ticket({ id: NEW, createdAt: 2 }) }))
  await click(q('[data-video-derive="again"]')); await settle(400)
  expect(api.deriveVideoTicket.mock.calls[0].slice(1)).toEqual([ID, 'again', undefined])
  expect(q('[data-video-card]')?.dataset.videoCard).toBe(NEW)
  expect(q(`[data-video-ticket="${ID}"]`)?.dataset.videoState).toBe('done')
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})

it('晚到的旧列表盖不掉刚点出来的结果;后来又改过的单子跟着最近那条消息走', () => {
  const old = ticket({ rev: 3 }), fresh = ticket({ rev: 5, state: 'shooting' })
  expect(V.mergeTickets([fresh], [old])[0]).toBe(fresh)
  const twice = [...rows, { ...rows[0], id: 'm2' }, { id: 'm3', role: 'assistant', toolEvents: [{ id: 'k', name: 'start_session', done: true, result: 'kid' }] } as unknown as UiMessage]
  const kid = ticket({ id: 'vt_aaaaaaaaaaaaaaaaaaaa', anchorId: 'vt_aaaaaaaaaaaaaaaaaaaa', from: { sessionId: 'kid', title: 'Shots' } })
  const at = V.placeTickets(twice, [ticket(), kid], (e) => (e || []).filter((x) => x.name === 'start_session').map(() => 'kid'))
  expect([...at]).toEqual([[ID, 'm2'], [kid.id, 'm3']])
})

it('插件建的单子:没拍、没过期的不进对话;拍过就画在建它之前最近的那条回答下面,那之前没有回答就画在对话最前面', () => {
  const said = (id: string, role: string, timestamp: number) => ({ id, role, timestamp } as unknown as UiMessage)
  const list = [said('u1', 'user', 1), said('a1', 'assistant', 2), said('u2', 'user', 5), said('a2', 'assistant', 6)]
  const made = (over: Partial<VideoTicket>) => [...V.placeTickets(list, [ticket({ createdAt: 4, clips: [], ...over })], () => [])]
  const clips = [{ index: 0, state: 'ready' }] as VideoTicket['clips']
  expect(made({})).toEqual([])
  expect(made({ state: 'done', clips })).toEqual([[ID, 'a1']])
  expect(made({ state: 'done', clips, createdAt: 1 }), '第一条回答之前建的,后来有了回答也一样').toEqual([[ID, V.CHAT_TOP]])
  expect([...V.placeTickets([], [ticket({ state: 'done', clips })], () => [])], '一句话都没有的对话').toEqual([[ID, V.CHAT_TOP]])
  expect(made({ state: 'done', clips, from: { sessionId: 'kid', title: 'Shots' } }), '子会话的照旧只认派出它的那条').toEqual([])
})

it('插件建的、没拍的单子放过了 7 天:从卡片堆里出去,同时画进对话;空的不画', () => {
  const list = [{ id: 'a1', role: 'assistant', timestamp: 2 } as unknown as UiMessage], day = 86_400_000
  const seen = (over: Partial<VideoTicket>, board: StoryboardView | null = null) => {
    const tickets = [ticket({ createdAt: 4, ...over })], places = V.placeTickets(list, tickets, () => [], board)
    return { chat: [...places.values()], deck: V.pendingVideoCardsOf({ tickets, models: [], canShoot: true, places, board: null }).length }
  }
  expect(seen({ openedAt: Date.now() - 6 * day })).toEqual({ chat: [], deck: 1 })
  expect(seen({ openedAt: Date.now() - 8 * day })).toEqual({ chat: ['a1'], deck: 0 })
  expect(seen({ openedAt: Date.now() - 8 * day, prompt: '' })).toEqual({ chat: [], deck: 0 })
  expect(seen({ openedAt: Date.now() - 8 * day, state: 'dismissed' }), '用户自己点了不拍的').toEqual({ chat: [], deck: 0 })
  const board = { shots: [{ id: 's1', name: '', cards: [ID] }] } as unknown as StoryboardView
  expect(seen({ openedAt: Date.now() - 8 * day }, board), '在分镜里的,分镜上看得到').toEqual({ chat: [], deck: 0 })
})

// ── form 样式(插件视图里的输入区) ──
const Form = ({ t: x }: { t: VideoTicket }) => { const all = V.useSessionVideos(S).tickets; return React.createElement(VideoTicketCard, { ticket: all.find((y) => y.id === x.id) ?? x, sessionId: S, look: 'form' as const }) }
const openForm = async (t: VideoTicket) => { engine(t); await act(async () => { await V.refreshVideoTickets(S); root.render(React.createElement(Form, { key: ++nth, t })) }); await settle(400) }
const write = () => q<HTMLTextAreaElement>('textarea')!
/** Agent 改了同一张。 */
const agentEdits = async (over: Partial<VideoTicket>) => { now = { ...now, rev: now.rev + 1, ...over }; await act(async () => { await V.refreshVideoTickets(S) }); await settle(400) }

it('form:空单子一直可写,没写不能拍;边写边存;没有「不拍了」和首帧缩略图', async () => {
  await openForm(ticket({ prompt: '', frames: { first: { name: 'a.png', version: '1' } } }))
  expect([write().value, film().disabled, q('[data-video-dismiss]'), q('.t2v-thumb')]).toEqual(['', true, null, null])
  await type(write(), '潮水退下去'); await settle(200)
  expect(api.quoteVideoTicket.mock.calls.some((c) => (c[2] as { prompt?: string }).prompt), '停笔前不存').toBe(false)
  await settle(1000)
  expect(now.prompt).toBe('潮水退下去')
  expect(film().disabled).toBe(false)
  await click(film()); await settle()
  expect(api.shootVideoTicket, '脚本点的不算').not.toHaveBeenCalled()
})
it('form:写完直接点开拍,先把这一版存上再拍;没存上就不拍,写的字还在', async () => {
  await openForm(ticket({ prompt: '旧的' }))
  await type(write(), '新的'); await press(film()); await settle()
  expect(now.prompt).toBe('新的')
  expect(api.shootVideoTicket.mock.calls.map((c) => c[2]), '拍的是存上之后的版本').toEqual([2])
  V.resetVideoTickets(); await openForm(ticket({ prompt: '旧的' })); api.shootVideoTicket.mockClear()
  await type(write(), '更新的')
  api.quoteVideoTicket.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unreachable' }))
  await press(film()); await settle()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  expect(write().value).toBe('更新的')
})
it('form:没在写时 Agent 改了就跟着换;正写着就先放在旁边,选了才换,没选之前不能拍', async () => {
  await openForm(ticket({ prompt: '一开始' }))
  await agentEdits({ prompt: 'Agent 第一版', revised: ['prompt'] })
  expect([write().value, q('[data-video-theirs]')]).toEqual(['Agent 第一版', null])
  await type(write(), '我正在写'); await agentEdits({ prompt: 'Agent 第二版', revised: ['prompt'] })
  expect(write().value).toBe('我正在写')
  expect(q('[data-video-theirs]')?.textContent).toContain('Agent 第二版')
  expect(film().disabled).toBe(true)
  await settle(2000)
  expect(now.prompt, '没选之前不拿我的盖掉它的').toBe('Agent 第二版')
  await click(q('[data-video-theirs-keep]')); await settle(1000)
  expect([now.prompt, q('[data-video-theirs]')]).toEqual(['我正在写', null])
  await type(write(), '又改了几个字'); await agentEdits({ prompt: 'Agent 第三版' })
  await click(q('[data-video-theirs-use]')); await settle(1000)
  expect([write().value, now.prompt]).toEqual(['Agent 第三版', 'Agent 第三版'])
})
const leave = async () => { await act(async () => { root.render(null) }); await settle() }
const back = async () => { await act(async () => { root.render(React.createElement(Form, { key: ++nth, t: now })) }); await settle(400) }
it('form:写到一半换走(换会话、关视图、放大),写的字照存', async () => {
  await openForm(ticket({ prompt: '一开始' }))
  await type(write(), '刚写了半句'); await leave()
  expect(now.prompt).toBe('刚写了半句')
})
it('form:Agent 那版还没选就换走:两版都在,回来接着选,不替用户定', async () => {
  await openForm(ticket({ prompt: '一开始' }))
  await type(write(), '我正在写'); await agentEdits({ prompt: 'Agent 的一版', revised: ['prompt'] })
  await leave()
  expect(now.prompt).toBe('Agent 的一版')
  await back()
  expect([write().value, q('[data-video-theirs]')?.textContent?.includes('Agent 的一版')]).toEqual(['我正在写', true])
})
it('form:存不上(断网)时换走再回来,字还在;换走的工夫 Agent 改了,回来先问', async () => {
  await openForm(ticket({ prompt: '一开始' }))
  const answer = api.quoteVideoTicket.getMockImplementation()!
  api.quoteVideoTicket.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unreachable' }))
  await type(write(), '断网时写的'); await settle(1000); await leave(); await back()
  expect(write().value).toBe('断网时写的')
  await leave(); await agentEdits({ prompt: 'Agent 改的' })
  api.quoteVideoTicket.mockImplementation(answer); await back()
  expect([write().value, q('[data-video-theirs]')?.textContent?.includes('Agent 改的'), now.prompt]).toEqual(['断网时写的', true, 'Agent 改的'])
})
it('form:停笔很久、早存上了,Agent 再改也先放在旁边;改回用户存过的旧版一样要问', async () => {
  await openForm(ticket({ prompt: '' }))
  await type(write(), '第一版'); await settle(1000)
  await type(write(), '第二版'); await settle(5000)
  await agentEdits({ prompt: '第一版' })
  expect([write().value, q('[data-video-theirs]')?.textContent?.includes('第一版')]).toEqual(['第二版', true])
  await click(q('[data-video-theirs-use]')); await settle(1000)
  expect([write().value, now.prompt, film().disabled]).toEqual(['第一版', '第一版', false])
  await agentEdits({ prompt: '第三版' })
  expect([write().value, q('[data-video-theirs]')], '换成它那版以后,它再改就跟着换').toEqual(['第三版', null])
})
it('form:正在开拍时不能再写(写了也没处存);插件还在往上放首帧时不能拍', async () => {
  await openForm(ticket())
  let go = (): void => {}
  const film0 = api.shootVideoTicket.getMockImplementation()!
  api.shootVideoTicket.mockImplementation(async (...a: unknown[]) => { await new Promise<void>((r) => { go = r }); return film0(...a) })
  await press(film()); await settle()
  expect(write().disabled).toBe(true)
  await act(async () => go()); await settle()
  V.resetVideoTickets(); engine(ticket())
  const held = (hold: boolean) => act(async () => { await V.refreshVideoTickets(S); root.render(React.createElement(VideoTicketCard, { key: 'held', ticket: V.videosOf(S).tickets[0], sessionId: S, look: 'form' as const, hold })) })
  await held(true); await settle(1000)
  expect(film().disabled).toBe(true)
  await held(false); await settle(1000)
  expect(film().disabled).toBe(false)
})
it('工具已经建好视频卡，开头读到的空列表才回来，仍能看到新卡', async () => {
  engine(ticket())
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  api.listVideoTickets.mockImplementationOnce(async () => {
    await held
    return { tickets: [], models, canShoot: true }
  })
  const show = (messages: UiMessage[], running: boolean) =>
    act(async () => root.render(React.createElement(Chat, { messages, running })))
  await show([], true)
  await show(rows, true)
  await show(rows, false)
  expect(api.listVideoTickets).toHaveBeenCalledTimes(1)
  await act(async () => { release() })
  await settle()
  expect(q('[data-video-card]')?.getAttribute('data-video-card')).toBe(ID)
  await show([...rows], false)
  expect(api.listVideoTickets).toHaveBeenCalledTimes(2)
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
})
it('离开对话后，旧列表回来时不再补读', async () => {
  let release!: () => void
  api.listVideoTickets.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { release = resolve })
    return { tickets: [], models, canShoot: true }
  })
  await act(async () => root.render(React.createElement(Chat, { messages: [], running: true })))
  await act(async () => root.render(React.createElement(Chat)))
  await act(async () => root.render(null))
  await act(async () => { release() })
  expect(api.listVideoTickets).toHaveBeenCalledTimes(1)
})
it('问列表的工夫刚建的单子不当成删掉了', async () => {
  engine(ticket())
  let go = (): void => {}
  api.listVideoTickets.mockImplementationOnce(async () => { await new Promise<void>((r) => { go = r }); return { tickets: [now], models, canShoot: true } })
  const asked = V.refreshVideoTickets(S)
  await settle()
  V.takeTicket(ticket({ id: 'vt_ffffffffffffffffffff' }))
  go(); await asked
  expect(V.videosOf(S).tickets.map((x) => x.id)).toEqual([ID, 'vt_ffffffffffffffffffff'])
  engine(ticket()); await V.refreshVideoTickets(S)
  expect(V.videosOf(S).tickets, '再问一次还没有,就是真没有').toHaveLength(1)
})
it('新对话第一张单子:引擎只在有单子时才给模型,单子一进来就去要,不等下一次定时读', async () => {
  api.listVideoTickets.mockImplementation(async () => ({ tickets: [], models: [], canShoot: true }))
  await V.refreshVideoTickets(S)
  expect(V.videosOf(S).models).toEqual([])
  engine(ticket())
  V.takeTicket(ticket()); await settle()
  expect(V.videosOf(S).models).toEqual(models)
  const asked = api.listVideoTickets.mock.calls.length
  V.takeTicket(ticket({ rev: 9 })); await settle()
  expect(api.listVideoTickets.mock.calls.length, '手上有模型了,改单子不再多问').toBe(asked)
})
it('form:连着存两次时,前一次的回包不当成 Agent 改的', async () => {
  await openForm(ticket({ prompt: '' }))
  const answer = api.quoteVideoTicket.getMockImplementation()!
  const gates: Array<() => void> = []
  api.quoteVideoTicket.mockImplementation(async (...a: unknown[]) => { await new Promise<void>((r) => gates.push(r)); return answer(...a) })
  await type(write(), '第一'); await settle(700)
  await type(write(), '第一第二'); await settle(700)
  await act(async () => gates.shift()!()); await settle()
  expect([write().value, q('[data-video-theirs]')]).toEqual(['第一第二', null])
  await act(async () => gates.shift()!()); await settle()
  expect([now.prompt, q('[data-video-theirs]')]).toEqual(['第一第二', null])
})
it('等着存的工夫参数被别处改了、预计没变:不拍,说一声', async () => {
  estimate = () => weekly(15)
  await openForm(ticket({ prompt: '旧的' }))
  await type(write(), '新的')
  const answer = api.quoteVideoTicket.getMockImplementation()!
  api.quoteVideoTicket.mockImplementationOnce(async (...a: unknown[]) => { now = { ...now, params: { ...now.params, ratio: '9:16' } }; return answer(...a) })
  await press(film()); await settle()
  expect(api.shootVideoTicket).not.toHaveBeenCalled()
  expect(q('[data-video-note]')?.textContent).toContain('刚被改过')
})
it('空白单子哪儿都不出卡;写了字或放了首帧才算', () => {
  const at = (over: Partial<VideoTicket>) => V.pendingVideoCardsOf({ tickets: [ticket({ prompt: '', ...over })], models: [], canShoot: true, places: new Map(), board: null }).length
  expect([at({}), at({ prompt: 'x' }), at({ frames: { first: { name: 'a.png', version: '1' } } })]).toEqual([0, 1, 1])
})
