// @vitest-environment happy-dom
/** 收件箱的拓展提议卡:画什么、按钮打什么(请求体)、开关关着时降级成普通消息(不挂卡、没有按钮)。 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ serverOn: true, me: 'author-1' as string | null }))
vi.mock('../../services/marketAddons', () => ({ marketAddonsSupported: async () => env.serverOn }))
const openSettings = vi.hoisted(() => vi.fn())
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => ({ openSettings }) } }))

const { AddonProposalCard } = await import('./AddonProposalCard')
const { setAddonsEnabledForTest } = await import('../../amadeus/plugins/addons/flag')
const { usePluginStore } = await import('../../amadeus/plugins/pluginStore')
type Msg = Parameters<typeof AddonProposalCard>[0]['msg']

const PID = '22222222-2222-4222-8222-222222222222'
const thread = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'addon-proposal', event: 'created', proposalId: PID, itemId: 'item-1',
  parent: { id: 'item-1', name: '闪卡' },
  addon: { name: 'Anki 同步', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' },
  hooks: { declared: { extends: [{ id: 'flashcards' }], overlay: { commands: { export: {} } } }, reported: { selfReported: true, items: [{ kind: 'command', id: 'export' }] } },
  message: '导出到 Anki。', proposer: { id: 'user-9', name: 'lin' },
  reviewed: false, publish: false, publishedItemId: null, status: 'open', note: null,
  ...over,
})
const msg = (t: unknown, sender: Msg['sender_kind'] = 'server'): Msg => ({
  id: 'm1', title: 't', body: 'b', sender_kind: sender, sender_id: 'forsion', origin_broadcast_id: 'b1', thread: t as Msg['thread'],
  read_at: null, archived_at: null, created_at: '2026-12-11 10:00:00',
})

/** 鉴权后的详情(服务端 GET /market/proposals/:id、respond 回的那份)。 */
const detail = (st: string, note: string | null = null, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: PID, status: st, statusNote: note, decidedAt: null, parentId: 'item-1', parent: { id: 'item-1', name: '闪卡', installSlug: 'market-item-1', packageId: 'flashcards' }, baseId: 'flashcards',
  addon: { name: 'Anki 同步', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' },
  message: '导出到 Anki。', hooks: thread().hooks, proposer: { id: 'user-9', name: 'lin' },
  reviewed: false, publish: false, published: null, package: { available: true, bytes: 10, sha256: null, digest: null, purgeAfter: null, purgedAt: null },
  createdAt: '2026-12-11', updatedAt: '2026-12-11', ...over,
})

let calls: { path: string; method?: string; body?: unknown }[] = []
let status = 'open'
let reply: (req: { path: string; method?: string; body?: unknown }) => { status: number; json?: unknown } = () => ({ status: 200, json: detail(status) })
let host: HTMLDivElement
let root: Root
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve() }) }
async function show(m: Msg): Promise<void> {
  await act(async () => { root.render(h(AddonProposalCard, { msg: m })) })
  await flush()
}
const card = () => host.querySelector('[data-addon-proposal]') as HTMLElement | null
const btn = (a: string) => host.querySelector(`[data-proposal-action="${a}"]`) as HTMLButtonElement | null
const click = async (el: Element | null) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await flush() }

beforeEach(() => {
  calls = []; status = 'open'; env.serverOn = true
  reply = (req) => {
    if (req.path.endsWith('/respond')) { const a = (req.body as { action: string }).action; status = { recommend: 'recommended', plan: 'planned', decline: 'declined' }[a]!; return { status: 200, json: detail(status, (req.body as { note?: string }).note ?? null) } }
    if (req.path.includes('/proposal-blocks/')) return { status: 200, json: { blocked: req.method === 'PUT' } }
    return { status: 200, json: detail(status) }
  }
  env.me = 'author-1'
  ;(window as unknown as { tangu: unknown }).tangu = {
    cloudFetch: vi.fn(async (req: { path: string; method?: string; body?: unknown }) => { calls.push(req); return reply(req) }),
    openAccountCenter: vi.fn(async () => ({ ok: true })),
    // accountId 的样子照 forsionAccountId:`<云端>::<用户 id>`(12-12 真宿主上踩过:拿它直接和用户 id 比,提议人被当成了作者)
    authStatus: vi.fn(async () => ({ loggedIn: !!env.me, accountId: env.me ? `https://cloud.test::${env.me}` : null, cloudUrl: 'https://cloud.test/', username: env.me, tokenSource: null })),
  }
  setAddonsEnabledForTest(true)
  openSettings.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  setAddonsEnabledForTest(undefined)
  delete (window as unknown as { tangu?: unknown }).tangu
  usePluginStore.setState({ activeIds: [], settingsViews: [] })
})

describe('作者那封', () => {
  it('画出谁提的、给哪个插件、拓展名、挂在哪几处、提议人的话、醒目的「未经平台审核」;状态按服务端此刻的', async () => {
    status = 'planned'
    await show(msg(thread()))
    const c = card()!
    expect(c.dataset.proposalRole).toBe('author')
    expect(c.dataset.proposalStatus).toBe('planned')
    expect(c.querySelector('[data-proposal-unreviewed]')!.textContent).toBe('未经平台审核')
    expect(c.textContent).toContain('「lin」给「闪卡」提了一个拓展')
    expect(c.textContent).toContain('拓展：Anki 同步')
    expect(c.querySelector('[data-proposal-hooks]')!.textContent).toContain('叠在 flashcards 上')
    expect(c.textContent).toContain('改写命令 export')
    expect(c.textContent).toContain('提议人自述 1 处（未核实）')
    expect(c.textContent).toContain('导出到 Anki。')
    expect(calls[0]).toMatchObject({ path: `/market/proposals/${PID}` })
    expect(btn('plan')!.disabled).toBe(true) // 已经是「做进下一版」
  })

  it('推荐 / 做进下一版直接打 respond;婉拒要写一句话才发得出去', async () => {
    await show(msg(thread()))
    await click(btn('recommend'))
    expect(calls.at(-1)).toEqual({ expectAccountId: 'https://cloud.test::author-1', path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'recommend' } })
    expect(card()!.dataset.proposalStatus).toBe('recommended')
    await click(btn('plan'))
    expect(calls.at(-1)!.body).toEqual({ action: 'plan' })
    await click(btn('decline'))
    expect(btn('decline-send')!.disabled).toBe(true)
    const input = host.querySelector('[data-proposal-note]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, '这次先不做。')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(btn('decline-send'))
    expect(calls.at(-1)).toEqual({ expectAccountId: 'https://cloud.test::author-1', path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'decline', note: '这次先不做。' } })
    expect(card()!.dataset.proposalStatus).toBe('declined')
    expect(card()!.textContent).toContain('作者的话：这次先不做。')
  })

  it('「不再收此人的提议」打 proposal-blocks(PUT),可以撤销(DELETE)', async () => {
    await show(msg(thread()))
    await click(btn('block'))
    expect(calls.at(-1)).toMatchObject({ path: '/market/mine/item-1/proposal-blocks/user-9', method: 'PUT' })
    expect(host.querySelector('[data-proposal-blocked]')!.textContent).toContain('已不再收「lin」给这个插件的提议。')
    await click(btn('unblock'))
    expect(calls.at(-1)).toMatchObject({ path: '/market/mine/item-1/proposal-blocks/user-9', method: 'DELETE' })
    expect(btn('block')).toBeTruthy()
  })

  it('409(提议人刚撤回):报服务端的原话,按钮跟着收', async () => {
    await show(msg(thread()))
    reply = (req) => req.path.endsWith('/respond')
      ? { status: 409, json: { detail: '这条提议现在是「withdrawn」,不能再这样操作', error: 'market_proposal_state', detailEn: 'This proposal is withdrawn' } }
      : { status: 200, json: detail('withdrawn') }
    await click(btn('recommend'))
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('这条提议现在是「withdrawn」')
    expect(card()!.dataset.proposalStatus).toBe('withdrawn')
    expect(btn('recommend')).toBeNull()
    expect(card()!.textContent).toContain('提议人已撤回，不用再回复。')
  })

  it('「在商店里看」:有 Extend 的投稿页就开它,否则开网页账户中心的投稿分区;从不取包', async () => {
    await show(msg(thread()))
    await click(btn('store'))
    expect((window.tangu as unknown as { openAccountCenter: ReturnType<typeof vi.fn> }).openAccountCenter).toHaveBeenCalledWith('submission')
    usePluginStore.setState({ activeIds: ['forsion-extend'], settingsViews: [{ pluginId: 'forsion-extend', item: { id: 'submission', title: 'x', mount: () => {} } }] as never })
    await click(btn('store'))
    expect(openSettings).toHaveBeenCalledWith('forsion/fx:forsion-extend:submission')
    expect(calls.some((c) => c.path.includes('/package'))).toBe(false)
  })
})

describe('提议人那几封', () => {
  it('只读:说作者怎么回的 + 作者的话 + 在商店里看,没有推荐 / 婉拒 / 屏蔽', async () => {
    status = 'declined'
    env.me = 'user-9'
    reply = () => ({ status: 200, json: detail('declined', '这次先不做。') })
    await show(msg(thread({ event: 'declined', status: 'declined', note: '这次先不做。' })))
    expect(card()!.dataset.proposalRole).toBe('proposer')
    expect(host.querySelector('[data-proposal-decision]')!.textContent).toBe('作者婉拒了。')
    expect(card()!.textContent).toContain('作者的话：这次先不做。')
    for (const a of ['recommend', 'plan', 'decline', 'block']) expect(btn(a)).toBeNull()
    expect(btn('store')).toBeTruthy()
  })
  it('并入:写明做进了哪一版', async () => {
    env.me = 'user-9'
    reply = () => ({ status: 200, json: detail('absorbed') })
    await show(msg(thread({ event: 'absorbed', status: 'absorbed', version: '2.0.0' })))
    expect(host.querySelector('[data-proposal-decision]')!.textContent).toBe('已经做进了「闪卡」2.0.0 版。')
  })
})

describe('操作只认鉴权后的详情(Codex 12-12 P0-1)', () => {
  const ACTIONS = ['recommend', 'plan', 'decline', 'block', 'unblock']
  const noActions = () => { for (const a of ACTIONS) expect(btn(a), a).toBeNull() }
  it('详情还没回来:只读,一个操作按钮都没有(「在商店里看」照旧)', async () => {
    reply = () => new Promise(() => {}) as never
    await show(msg(thread()))
    expect(card()).toBeTruthy()
    noActions()
    expect(btn('store')).toBeTruthy()
  })
  it('详情拿不到(500):只读,说状态没取到', async () => {
    reply = () => ({ status: 500, json: { detail: 'boom' } })
    await show(msg(thread()))
    expect(card()).toBeTruthy()
    noActions()
    expect(card()!.textContent).toContain('没取到这条提议此刻的状态')
  })
  it('推荐 / 屏蔽打的是详情里的提议、父条目、提议人,不是信里 thread 写的;卡上的人名、插件名也按详情', async () => {
    const d = detail('open', null, { parentId: 'item-2', parent: { id: 'item-2', name: '记忆闪卡', installSlug: 'x', packageId: 'flashcards' }, proposer: { id: 'user-7', name: 'kai' } })
    reply = (req) => req.path.includes('/proposal-blocks/') ? { status: 200, json: { blocked: req.method === 'PUT' } }
      : req.path.endsWith('/respond') ? { status: 200, json: { ...d, status: 'recommended' } } : { status: 200, json: d }
    await show(msg(thread()))
    expect(card()!.textContent).toContain('「kai」给「记忆闪卡」提了一个拓展')
    // 推荐:请求打的是详情里的那条提议(C5 复核补的:原来这一条只点了屏蔽)
    await click(btn('recommend'))
    expect(calls.at(-1)).toEqual({ expectAccountId: 'https://cloud.test::author-1', path: `/market/proposals/${d.id}/respond`, method: 'POST', body: { action: 'recommend' } })
    expect(card()!.dataset.proposalStatus).toBe('recommended')
    await click(btn('block'))
    expect(calls.at(-1)).toMatchObject({ path: '/market/mine/item-2/proposal-blocks/user-7', method: 'PUT' })
    expect(host.querySelector('[data-proposal-blocked]')!.textContent).toContain('「kai」')
  })
  it('角色按详情和本账号:信是「created」(作者那封),详情里的提议人就是我 → 只读的提议人卡', async () => {
    env.me = 'user-9'
    await show(msg(thread()))
    expect(card()!.dataset.proposalRole).toBe('proposer')
    noActions()
  })
  it('读不到本账号 / 详情的 id 和信里的对不上:只读', async () => {
    env.me = null
    await show(msg(thread()))
    noActions()
    env.me = 'author-1'
    reply = () => ({ status: 200, json: detail('open', null, { id: '33333333-3333-4333-8333-333333333333' }) })
    // 换一封信(新的 key):卡重新挂上、真的再 GET 一次,这一次才走到 id 校验(C5 复核:原来沿用同一个 key,第二次没重新拉)
    const gets = calls.filter((c) => c.path === `/market/proposals/${PID}`).length
    await show({ ...msg({ ...thread(), message: '换一封' }), id: 'm2' })
    expect(calls.filter((c) => c.path === `/market/proposals/${PID}`).length).toBe(gets + 1)
    expect(card()).toBeTruthy()
    noActions()
  })
})

describe('切号(C5 复核):详情记下拉它时的账号,点的时候再核一次', () => {
  const gets = () => calls.filter((c) => c.path === `/market/proposals/${PID}` && (c.method ?? 'GET') === 'GET').length
  it('拉详情的当中换了号(A 的登录发出 GET,回来时已是 B):这份不认,按 B 再拉一次,角色按 B 判', async () => {
    env.me = 'user-9' // 提议人 A 打开自己的回信
    let switched = false
    reply = (req) => {
      if (!switched && req.path === `/market/proposals/${PID}`) { switched = true; env.me = 'author-1' } // GET 发出去之后切到了作者 B
      return { status: 200, json: detail('open') }
    }
    await show(msg(thread({ event: 'recommended', status: 'recommended' })))
    expect(gets()).toBe(2) // 负对照:只拉一次,拿 A 拉的详情配 B 的身份
    expect(card()!.dataset.proposalRole).toBe('author')
  })
  it('点的那一刻已经换了号:不发请求,卡回到只读、重新拉详情;拉回来按新账号判', async () => {
    await show(msg(thread()))
    expect(card()!.dataset.proposalRole).toBe('author')
    const before = gets()
    env.me = 'user-9' // 切到了提议人
    await click(btn('recommend'))
    expect(calls.some((c) => c.path.endsWith('/respond'))).toBe(false) // 负对照:照样以新账号发出 respond
    expect(gets()).toBe(before + 1)
    expect(card()!.dataset.proposalRole).toBe('proposer')
    for (const a of ['recommend', 'plan', 'decline', 'block']) expect(btn(a), a).toBeNull()
    // 屏蔽同理
    env.me = 'author-1'
    await show({ ...msg(thread()), id: 'm3' })
    expect(card()!.dataset.proposalRole).toBe('author')
    env.me = 'author-2'
    await click(btn('block'))
    expect(calls.some((c) => c.path.includes('/proposal-blocks/'))).toBe(false)
    expect(card()!.dataset.proposalRole).toBe('author') // 作者 2 也不是提议人:按新拉的详情 + 新账号判
  })
})

describe('降级:不挂卡、没有按钮(信照普通消息显示)', () => {
  it('「插件拓展」开关关着', async () => {
    setAddonsEnabledForTest(false)
    await show(msg(thread()))
    expect(card()).toBeNull()
    expect(calls).toEqual([])
  })
  it('服务端的拓展开关关着(/features 不报 market_addons)', async () => {
    env.serverOn = false
    await show(msg(thread()))
    expect(card()).toBeNull()
    expect(calls).toEqual([])
  })
  it('服务端的接口回 404 market_addon_disabled', async () => {
    reply = () => ({ status: 404, json: { detail: '关', error: 'market_addon_disabled' } })
    await show(msg(thread()))
    expect(card()).toBeNull()
  })
  it('没有云端接缝(网页 / 手机)', async () => {
    delete (window as unknown as { tangu?: unknown }).tangu
    await show(msg(thread()))
    expect(card()).toBeNull()
  })
  it('不是服务端发的 / 形状不对 / 别的线程', async () => {
    for (const m of [msg(thread(), 'agent'), msg(thread({ proposalId: 'nope' })), msg({ kind: 'feedback', ticketId: PID }), msg(null)]) {
      await show(m)
      expect(card()).toBeNull()
    }
  })
})

it.each(['recommend', 'block'])('G2 B13 %s rejected at dispatch resets the card and reloads as proposer', async (action) => {
  await show(msg(thread()))
  const success = reply
  reply = (r) => {
    if (r.method === 'GET') return success(r)
    env.me = 'user-9'
    return { status: 0, error: 'account_changed' }
  }
  await click(btn(action))
  expect(calls.filter((r) => r.method !== 'GET')).toEqual([expect.objectContaining({ expectAccountId: 'https://cloud.test::author-1' })])
  expect(calls.filter((r) => r.method === 'GET')).toHaveLength(2)
  expect(btn('recommend')).toBeNull()
  expect(btn('block')).toBeNull()
})

it.each(['cloudWeb', 'mobile'])('G2 B13 %s session hosts omit the account field', async (key) => {
  ;(window.tangu as any)[key] = true
  await show(msg(thread()))
  await click(btn('recommend'))
  expect(calls.at(-1)).toEqual({ path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'recommend' } })
})
