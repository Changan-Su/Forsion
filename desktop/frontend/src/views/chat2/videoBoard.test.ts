// @vitest-environment happy-dom
/**
 * 分镜页里宿主画的两样:一个镜头(look: 'shot')和主按钮那一行。花钱的几条在这里钉:
 *  ① 只认真人冲着按钮按的那一下,回车和脚本不算,从别处转过来的真点击也不算;有镜头宿主没画出来、改动没存好、预计没算齐、预计刚变,都按不动。
 *  ② 拍哪几张:一条没拍过时只拍一个;在拍时等着;之后是剩下的;拍过的、没写的不算。
 *  ③ 按下去那一刻定死:之后变了的那张跳过,其余照拍;一张没拍成不影响别的;放不下的留着,不自动接着拍;没回音就停手,不重发;换了对话就停手。
 *  ④ 总预计:同一种扣法才加成一个数,不同的分开写,自带 Key 不写。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import type { Storyboard } from '../../../../../tangu-agent/src/contracts/storyboard'
import type { VideoEstimate, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'

const api = vi.hoisted(() => ({
  listVideoTickets: vi.fn(), quoteVideoTicket: vi.fn(), shootVideoTicket: vi.fn(), actOnVideoTicket: vi.fn(), deriveVideoTicket: vi.fn(), videoTicketFile: vi.fn(),
}))
/** 单子在哪台电脑上;宿主钥匙签的凭证。 */
const at = vi.hoisted(() => ({ via: 'local' }))
const signShoot = vi.fn(async (id: string, rev: number, quoteId: string | null) => `permit:${id}:${rev}:${quoteId}`)
Object.assign(window, { takePluginHost: () => ({ signShoot, watch: () => {} }) })
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), ...api }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '', via: at.via }) }))
const { VideoShot, VideoBoardBar, totalText } = await import('./VideoCards')
const V = await import('./videoTickets')
V.installShootPress({ takeShootPress: (await import('../../amadeus/plugins/hostRuntime')).claimShootPress() } as never) // 真的那份:没按着按钮就抛
const B = await import('./videoBoard')
const { setLocaleGlobal, translate } = await import('../../i18n')

const S = 's1', idOf = (n: number) => `vt_${String(n).padStart(20, '0')}`
const weekly = (percent: number, underOne = false): VideoEstimate => ({ source: 'quota', period: 'weekly', percent, underOne })
const film = { model: 'wan', ratio: '16:9', resolution: '720p' as const }
const caps = { duration: { min: 2, max: 30, default: 5 }, ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['720p' as const, '1080p' as const], defaultResolution: '720p' as const, maxCount: 4, firstFrame: true, lastFrame: true, audio: true }
const models = [{ id: 'wan', name: 'Wan 3.0', provider: 'wan', capabilities: caps, priced: ['720p', '1080p'] }]
const card = (n: number, over: Partial<VideoTicket> = {}): VideoTicket => ({
  id: idOf(n), sessionId: S, anchorId: idOf(n), rev: 1, state: 'draft', prompt: `Shot ${n}.`, modelName: 'Wan 3.0',
  params: { ...film, duration: 5, count: 1, audio: true, firstFrame: false, lastFrame: false }, frames: {}, clips: [], openedAt: 1, createdAt: n, ...over,
})
const boardOf = (...cards: number[][]): Storyboard => ({ rev: 1, film, shots: cards.map((c, i) => ({ id: `sh_${i}`, name: '', cards: c.map(idOf) })) })

/** 假引擎:照真的那套改 rev、开拍、退回。deny[n] = 第 n 张交上去的结果。 */
let tickets: VideoTicket[], board: Storyboard, price: (t: VideoTicket) => VideoEstimate, deny: Record<string, string | (() => Promise<never>)>, canShoot: boolean
const patch = (id: string, over: Partial<VideoTicket>): VideoTicket => { tickets = tickets.map((t) => (t.id === id ? { ...t, ...over, rev: t.rev + 1 } : t)); return tickets.find((t) => t.id === id)! }
let host: HTMLDivElement, root: Root, shown: number[], open: number | null, hold: number | null
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  setLocaleGlobal('zh'); V.resetVideoTickets(); B.batchOf.clear()
  for (const f of Object.values(api)) f.mockReset()
  tickets = [1, 2, 3].map((n) => card(n)); board = boardOf([1], [2], [3]); price = () => weekly(15); deny = {}; canShoot = true
  api.listVideoTickets.mockImplementation(async () => ({ tickets, models, canShoot, storyboard: board }))
  api.quoteVideoTicket.mockImplementation(async (_t: unknown, id: string, p: { look?: true; prompt?: string; params?: object }) => {
    const ticket = p.look ? tickets.find((t) => t.id === id)! : patch(id, { ...(p.prompt === undefined ? {} : { prompt: p.prompt }), params: { ...tickets.find((t) => t.id === id)!.params, ...p.params } })
    const estimate = price(ticket)
    return { ticket, quote: { params: ticket.params, adjusted: [], estimate, quote: ['insufficient', 'own_key', 'unpriced'].includes(estimate.source) ? null : { id: `q-${id}-${ticket.rev}`, expiresAt: '' }, options: { model: [], duration: [], resolution: [], count: [] } } }
  })
  api.shootVideoTicket.mockImplementation(async (_t: unknown, id: string, rev: number) => {
    const no = deny[id], now = tickets.find((t) => t.id === id)!
    if (typeof no === 'function') return no()
    if (now.rev !== rev) throw Object.assign(new Error('changed'), { code: 'changed', status: 409 })
    if (no) return { ticket: patch(id, { notice: { code: no, message: no } }) }
    return { ticket: patch(id, { state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) }
  })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  shown = [1, 2, 3]; open = hold = null
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers() })

function Shot({ n }: { n: number }) {
  const ticket = V.useSessionVideos(S).tickets.find((t) => t.id === idOf(n))
  const el = React.useRef<HTMLDivElement>(null), draft = ticket?.state === 'draft'
  React.useEffect(() => (draft ? V.showsShot(idOf(n), el.current!, hold === n) : undefined), [draft, n, hold === n])
  return React.createElement('div', { ref: el, 'data-n': n }, ticket && React.createElement(VideoShot, { ticket, sessionId: S, open: open === n, hold: hold === n }))
}
const changeFilm = vi.fn(async () => {})
const Page = () => { React.useEffect(() => V.watchVideos(S), []); return React.createElement('div', null, React.createElement(VideoBoardBar, { sessionId: S, changeFilm }), ...shown.map((n) => React.createElement(Shot, { key: n, n }))) }
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const draw = async (ms = 500) => { await act(async () => root.render(React.createElement(Page))); await settle(ms) }
const q = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel)
const main = () => q<HTMLButtonElement>('[data-video-shoot-board]')!
const total = () => q('[data-video-board-estimate]')?.textContent
const note = () => q('[data-video-board-note]')?.textContent
const only = (n: number) => q<HTMLButtonElement>(`[data-n="${n}"] [data-video-shoot]`)!
const press = (el: Element | null) => act(async () => { el!.dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })) })
const shot = () => api.shootVideoTicket.mock.calls.map((c) => [c[1], c[2], c[3]])
const filmed = (n: number) => { tickets = tickets.map((t) => (t.id === idOf(n) ? card(n, { rev: 9, state: 'done', clips: [{ index: 0, state: 'ready', file: { name: 'a.mp4', path: '/a.mp4', bytes: 1 } }] }) : t)) }

it('② 一条没拍过:只拍第 1 个;它在拍时等着;拍好以后是剩下的,总预计加起来;都拍过就没有按钮', async () => {
  await draw()
  expect([main().textContent, total(), main().disabled]).toEqual(['先拍第 1 个', '预计用本周额度的 15%', false])
  await press(main()); await settle(500)
  expect(shot()).toEqual([[idOf(1), 1, `q-${idOf(1)}-1`]])
  expect([total(), main().disabled], '第一个还在拍').toEqual(['第一个拍好再拍剩下的', true])
  await press(main()); await settle(500)
  expect(shot()).toHaveLength(1)
  filmed(1); await settle(4000)
  expect([main().textContent, total(), main().disabled]).toEqual(['拍剩下的 2 个', '预计用本周额度的 30%', false])
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([1, 2, 3].map(idOf))
  expect(api.shootVideoTicket.mock.calls.map((c) => c[4]), '每张各有各的凭证').toEqual([1, 2, 3].map((n) => `permit:${idOf(n)}:1:q-${idOf(n)}-1`))
  expect([q('[data-video-shoot-board]'), note()], '全交上了,什么都不用说').toEqual([null, undefined])
})
it('② 没写描述的不算;第 1 个没写就先拍写了的那个;拍过的镜头里等着的另一条不算进剩下的', async () => {
  tickets = [card(1, { prompt: '' }), card(2), card(3)]
  await draw(); expect(main().textContent).toBe('先拍第 2 个')
  const plan = (t: VideoTicket[], ...c: number[][]) => { const p = B.planBoard(boardOf(...c), t); return p && [p.kind, p.shots.map((s) => [s.n, s.ticket.id])] }
  const done = card(1, { state: 'done', clips: [{ index: 0, state: 'ready' }] })
  expect(plan([done, card(2), card(3)], [1, 2], [3])).toEqual(['rest', [[2, idOf(3)]]])
  expect(plan([card(1, { state: 'failed', clips: [{ index: 0, state: 'failed' }] }), card(2)], [1], [2]), '没拍成的要先点再试一次').toEqual(['first', [[2, idOf(2)]]])
  expect(plan([done], [1])).toBeNull()
  expect([B.planBoard({ trouble: 'missing' }, tickets), B.planBoard(null, tickets)]).toEqual([null, null])
})
it('① 脚本点的不算,回车不算;预计刚变也按不动', async () => {
  await draw()
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  await act(async () => { main().click(); main().dispatchEvent(new MouseEvent('click', { bubbles: true })); main().dispatchEvent(enter); only(2).click() }); await settle(100)
  const props = Object.entries(main()).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick?: unknown }
  expect([enter.defaultPrevented, props.onClick]).toEqual([true, undefined])
  expect(shot()).toEqual([])
  price = () => weekly(40); patch(idOf(1), {}); await settle(10_000)
  // 新预计刚写上去的那一下
  await act(async () => { price = () => weekly(41); await V.quoteTicket(S, idOf(1), {}) })
  expect([total(), main().disabled]).toEqual(['预计用本周额度的 41%', true])
  await press(main()); expect(shot()).toEqual([])
  await settle(400); expect(main().disabled).toBe(false)
})
it('① 有镜头宿主没画出来、只能看的设备、没算出预计、描述没存好:按不动', async () => {
  filmed(1); shown = [1, 2]; await draw()
  expect([main().textContent, main().disabled, total()], '第 3 个没画出来').toEqual(['拍剩下的 2 个', true, '有镜头没显示出来'])
  shown = [1, 2, 3]; await act(async () => root.render(React.createElement(Page, { key: 'b' }))); await settle(500)
  expect(main().disabled).toBe(false)
  V.writeMine(tickets[2], '还在写'); await settle(10)
  expect([main().disabled, total()]).toEqual([true, '有改动还没存好'])
  V.mineOf.set(idOf(3), { text: '我的', seen: 'Agent 的', flying: [], acked: null, theirs: 'Agent 的' }); await settle(10)
  expect([main().disabled, total()]).toEqual([true, '有描述要你选一版'])
  V.mineOf.set(idOf(3), undefined); await settle(500); expect(main().disabled).toBe(false)
  await act(async () => root.render(null))
  V.resetVideoTickets(); api.quoteVideoTicket.mockRejectedValueOnce(new Error('offline')); await draw(500)
  expect([main().disabled, total()]).toEqual([true, '有 1 个镜头没算出预计'])
  await act(async () => root.render(null)); V.resetVideoTickets(); canShoot = false; await draw()
  expect([q('[data-video-shoot-board]'), q('[data-video-shoot]')]).toEqual([null, null])
})
it('③ 按下去以后哪张被改了:那张跳过,其余照拍,写明是第几个', async () => {
  filmed(1); await draw()
  api.shootVideoTicket.mockImplementationOnce(async (_t: unknown, id: string) => { patch(idOf(3), { prompt: 'Agent 改了' }); await V.freshVideoTickets(S); return { ticket: patch(id, { state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) } })
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([idOf(2)])
  expect(note()).toBe('先拍了 1 个，还剩 1 个。第 3 个：刚被改过，看一眼再拍。')
  expect([main().textContent, main().disabled]).toEqual(['拍剩下的 1 个', false])
})
it('③ 满 8 条:放不下的留着,条数更少的照交;先拍了几个、还剩几个写明白;有了空位也不自己接着拍', async () => {
  tickets = [1, 2, 3, 4].map((n) => card(n)); board = boardOf([1], [2], [3], [4]); shown = [1, 2, 3, 4]
  filmed(1); deny[idOf(3)] = 'too_many_active'; await draw()
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0]), '第 4 个也是 1 条,一样放不下,不再问').toEqual([idOf(2), idOf(3)])
  expect(note()).toBe('先拍了 1 个，还剩 2 个。第 3、4 个：同时在拍的太多了，等拍好几条再来。')
  deny = {}; filmed(2); await settle(10 * 60_000)
  expect(shot(), '等多久都不自己接着拍').toHaveLength(2)
  expect([main().textContent, main().disabled]).toEqual(['拍剩下的 2 个', false])
  await press(main()); await settle(500)
  expect(shot().slice(2).map((c) => c[0])).toEqual([idOf(3), idOf(4)])
  expect(note()).toBeUndefined()
})
it('③ 4 条的放不下,后面 1 条的照样交', async () => {
  tickets = [card(1), card(2, { params: { ...card(2).params, count: 4 } }), card(3)]
  filmed(1); deny[idOf(2)] = 'too_many_active'; await draw()
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([idOf(2), idOf(3)])
  expect(note()).toContain('先拍了 1 个，还剩 1 个。第 2 个：')
})
/** 按下去以后,第 2 个交着的工夫里做点别的。 */
const midway = async (what: () => unknown) => {
  filmed(1); await draw()
  let on!: () => void
  api.shootVideoTicket.mockImplementationOnce(async (_t: unknown, id: string) => { await new Promise<void>((r) => { on = r }); return { ticket: patch(id, { state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) } })
  await press(main()); await settle(20)
  await act(async () => { await what() }); await settle(20)
  await act(async () => on()); await settle(500)
}
it('③ 拍着的工夫里用户正在改后面的:字正在存、参数在路上、首帧在放,都不照旧版拍,写的字也还在', async () => {
  const quote = api.quoteVideoTicket.getMockImplementation()!, never = (on: boolean) => api.quoteVideoTicket.mockImplementation(async (...a: unknown[]) => (on && !(a[2] as { look?: true }).look ? new Promise(() => {}) : quote(...a as [unknown, string, object])))
  const kept = (why: string) => { expect(shot().map((c) => c[0]), why).toEqual([idOf(2)]); expect(note(), why).toContain('第 3 个：刚被改过，看一眼再拍。') }
  await midway(() => { never(true); V.writeMine(tickets[2], '我刚写的'); void V.saveMine(S, idOf(3), (prompt) => V.quoteTicket(S, idOf(3), { prompt }).then(() => true)) })
  kept('字正在存'); expect(V.mineOf.get(idOf(3))?.text).toBe('我刚写的')
  for (const [why, what] of [
    ['参数在路上', () => { never(true); void V.quoteTicket(S, idOf(3), { params: { duration: 9 } }) }],
    ['首帧在放', async () => { hold = 3; root.render(React.createElement(Page, {})) }],
  ] as const) {
    await act(async () => root.render(null)); V.resetVideoTickets(); V.mineOf.clear(); B.batchOf.clear(); api.shootVideoTicket.mockClear(); never(false); hold = null
    tickets = [1, 2, 3].map((n) => card(n)); await midway(what); kept(why)
  }
})
it('③ 正在交的那张先不能改;途中单独拍了后面的,不当成没拍', async () => {
  open = 2
  let writable: boolean | undefined
  await midway(async () => { writable = !q<HTMLTextAreaElement>('[data-n="2"] textarea')!.disabled; await V.shootTicket(async () => 'permit', S, idOf(3), 1, `q-${idOf(3)}-1`) })
  expect([writable, note()]).toEqual([false, undefined])
})
it('③ 途中换了对话、关了视图:剩下的不接着交;后来单独拍掉了,那句话也跟着没了', async () => {
  await midway(() => { root.render(null) })
  expect(shot().map((c) => c[0])).toEqual([idOf(2)])
  await draw()
  expect(note()).toBe('先拍了 1 个，还剩 1 个。第 3 个：你离开了这条对话，没有接着拍。')
  board = { ...boardOf([3], [1], [2]), rev: 2 }; await settle(4000)
  expect(note(), '换了次序,说的还是那个镜头').toContain('第 1 个：')
  await press(only(3)); await settle(500)
  expect(note()).toBeUndefined()
})
it('同一个镜头画在两处:关掉一处,另一处照样能拍', async () => {
  filmed(1); await draw()
  const off = V.showsShot(idOf(3), document.createElement('div'), false); off(); await settle(500)
  expect(main().disabled).toBe(false)
})
it('晚到的旧一版分镜不盖新的', () => {
  V.takeBoard(S, { ...boardOf([1]), rev: 5 }); V.takeBoard(S, { ...boardOf([1], [2]), rev: 4 })
  expect((V.videosOf(S).board as Storyboard).rev).toBe(5)
  V.takeBoard(S, { trouble: 'missing' }); V.takeBoard(S, { ...boardOf([1]), rev: 1 })
  expect((V.videosOf(S).board as Storyboard).rev).toBe(1)
})
it('收起的镜头那一档拍不了:只说,不替用户换;展开才换', async () => {
  const quote = api.quoteVideoTicket.getMockImplementation()!
  api.quoteVideoTicket.mockImplementation(async (...a: unknown[]) => { const got = await quote(...a as [unknown, string, object]); return a[1] === idOf(2) && (a[2] as { look?: true }).look && tickets[1].rev === 1 ? { ...got, quote: null } : got })
  await draw()
  expect([tickets[1].rev, q('[data-n="2"] [data-video-note]')?.textContent]).toEqual([1, '这一档现在拍不了，展开这个镜头换一个。'])
  open = 2; await act(async () => root.render(React.createElement(Page, {}))); await settle(500)
  expect([tickets[1].rev, only(2).disabled]).toEqual([2, false])
})
it('整片没定画幅时,镜头自己的画幅写出来', async () => {
  board = { ...board, film: { model: 'wan', resolution: '720p' } }; await draw()
  expect(q('[data-n="1"] .t2v-shot-meta')?.textContent).toBe('5 秒 · 16:9')
})
it('③ 一张没拍成不影响别的;各写各的原因', async () => {
  filmed(1); deny[idOf(2)] = 'quote_changed'; await draw()
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([idOf(2), idOf(3)])
  expect(note()).toContain('先拍了 1 个，还剩 1 个。第 2 个：这一条的扣法变了')
  expect(q('[data-n="2"] [data-video-note]')?.textContent, '那张卡上也写着').toContain('扣法变了')
})
it('③ 交上去没回音:停手,不重发,后面的不交;连着按两下只算一次', async () => {
  tickets = [1, 2, 3, 4].map((n) => card(n)); board = boardOf([1], [2], [3], [4]); shown = [1, 2, 3, 4]
  filmed(1); deny[idOf(3)] = () => { patch(idOf(3), { state: 'shooting', unconfirmed: true, clips: [{ index: 0, state: 'queued' }] }); return Promise.reject(new TypeError('network')) }
  await draw()
  await press(main()); await press(main()); await settle(30_000)
  expect(shot().map((c) => c[0])).toEqual([idOf(2), idOf(3)])
  expect(note()).toContain('第 3 个还没得到回音，正在接着问；后面的先没拍。')
  expect(tickets[3].state).toBe('draft')
})
it('③ 电脑睡了几小时再醒:过了时限就不接着交', async () => {
  tickets = [1, 2, 3, 4].map((n) => card(n)); board = boardOf([1], [2], [3], [4]); shown = [1, 2, 3, 4]
  filmed(1); await draw()
  let wake!: () => void
  api.shootVideoTicket.mockImplementationOnce(async (_t: unknown, id: string) => { await new Promise<void>((r) => { wake = r }); return { ticket: patch(id, { state: 'shooting', clips: [{ index: 0, state: 'queued' }] }) } })
  await press(main()); vi.setSystemTime(Date.now() + 3 * 3600_000); await act(async () => wake()); await settle(500)
  expect(shot()).toHaveLength(1)
  expect(note()).toContain('第 3、4 个：等得太久，没有接着拍。')
})
it('④ 总预计:一种扣法加成一个数;不同的分开写;自带 Key 不写;加不成数的不硬加', () => {
  const says = (...e: VideoEstimate[]) => totalText(e, translate)
  expect(says(weekly(15), weekly(20))).toBe('预计用本周额度的 35%')
  expect(says(weekly(1, true), weekly(1, true)), '不到 1% 的按 1% 算').toBe('预计用本周额度的 2%')
  expect(says({ source: 'points', points: 12 }, { source: 'points', points: 30 })).toBe('预计 42 积分')
  expect(says(weekly(15), { source: 'points', points: 12 })).toBe('预计用本周额度的 15% + 12 积分')
  expect(says(weekly(15), { source: 'quota', period: 'daily', percent: 3, underOne: false })).toBe('预计用本周额度的 15% + 今天额度的 3%')
  expect(says({ source: 'own_key' }, { source: 'own_key' })).toBe('')
  expect(says({ source: 'own_key' }, weekly(5))).toBe('预计用本周额度的 5%')
  expect(says(weekly(60), weekly(60)), '不写出 120%').toBe('预计超过本周额度的 100%，可能拍不完这 2 个')
  expect(says({ source: 'quota_points', points: 8 })).toBe('预计用完剩下的额度，再扣 8 积分')
  expect(says({ source: 'quota_points', points: 8 }, { source: 'points', points: 9 })).toBe('预计写在每个镜头旁边')
})
it('④ 有一个额度不够:只算能拍的,说明另有一个拍不了;都不够就写不够、按不动', async () => {
  filmed(1); price = (t) => (t.id === idOf(3) ? { source: 'insufficient', canEnablePoints: false } : weekly(15)); await draw()
  expect([main().textContent, total(), main().disabled]).toEqual(['拍剩下的 1 个', '预计用本周额度的 15% · 另有 1 个现在拍不了', false])
  await press(main()); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([idOf(2)])
  expect([total(), main().disabled]).toEqual(['额度不够拍这一条', true])
})
it('镜头卡:收起时写时长、首帧、和整片不一样的;「只拍这个」只拍这一张', async () => {
  tickets = [card(1, { frames: { first: { name: 'a.png', version: 'v' } } }), card(2, { params: { ...card(2).params, resolution: '1080p', count: 2 } }), card(3)]
  await draw()
  const foot = (n: number) => q(`[data-n="${n}"] .t2v-shot-meta`)?.textContent
  expect([foot(1), foot(2), foot(3)]).toEqual(['5 秒 · 首帧', '5 秒 · 2 条 · 1080p', '5 秒'])
  expect(q('[data-n="2"] [data-video-estimate]')?.textContent).toBe('预计 15%')
  expect(only(2).textContent).toBe('只拍这个')
  await press(only(2)); await settle(500)
  expect(shot().map((c) => c[0])).toEqual([idOf(2)])
  expect(q('[data-n="2"] [role="status"]')?.textContent).toContain('排队中')
})
it('镜头卡:展开能写,收起时存下,收起后写的就是要拍的那版;拍过的「再来一条」只出一张新单子', async () => {
  open = 2; await draw()
  const area = q<HTMLTextAreaElement>('[data-n="2"] textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '新的描述'); area.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(main().disabled, '先拍第 1 个和它无关').toBe(false)
  open = null; await act(async () => root.render(React.createElement(Page, {}))); await settle(500)
  expect(q('[data-n="2"] .t2v-shot-prompt')?.textContent).toBe('新的描述')
  expect(tickets[1].prompt).toBe('新的描述')
  filmed(1); await settle(13_000)
  api.deriveVideoTicket.mockImplementation(async () => { const t = card(4); tickets = [...tickets, t]; board = { ...boardOf([1, 4], [2], [3]), rev: 2 }; return { ticket: t } })
  await act(async () => q<HTMLButtonElement>('[data-n="1"] [data-video-shot-act="again"]')!.click()); await settle(100)
  expect([V.videosOf(S).tickets.length, (V.videosOf(S).board as Storyboard).shots[0].cards.length, shot()]).toEqual([4, 2, []])
})
// 放在最后:「最近一次输入」是整个页面共用的,这里造的那几下在假时钟下会被后面的用例当成刚发生
it('① 从别处转过来的真点击不算:指着按钮的标签、脚本挪过来的焦点;用户自己 Tab 过来按空格算', async () => {
  await draw()
  const real = <E extends Event>(e: E): E => Object.defineProperty(e, 'isTrusted', { value: true })
  const key = (el: Element, k: string) => { el.dispatchEvent(real(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }))) }
  const at = (el: Element, type: string) => { el.dispatchEvent(real(new Event(type, { bubbles: true, composed: true }))) }
  const other = document.createElement('label'); document.body.append(other)
  await act(async () => { at(other, 'pointerdown'); at(other, 'pointerup') }); await press(main())
  await act(async () => { main().dispatchEvent(new Event('focus')); key(main(), ' ') }); await press(main())
  expect(shot()).toEqual([])
  await settle(2000); other.remove()
  await act(async () => { key(document.body, 'Tab'); main().dispatchEvent(new Event('focus')); key(main(), ' ') }); await press(main()); await settle(100)
  expect(shot()).toHaveLength(1)
})
