// @vitest-environment happy-dom
/** 收件箱的拓展提议卡:画什么、按钮打什么(请求体)、开关关着时降级成普通消息(不挂卡、没有按钮)。 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ serverOn: true }))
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

let calls: { path: string; method?: string; body?: unknown }[] = []
let status = 'open'
let reply: (req: { path: string; method?: string; body?: unknown }) => { status: number; json?: unknown } = () => ({ status: 200, json: { status, statusNote: null } })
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
    if (req.path.endsWith('/respond')) { const a = (req.body as { action: string }).action; status = { recommend: 'recommended', plan: 'planned', decline: 'declined' }[a]!; return { status: 200, json: { status, statusNote: (req.body as { note?: string }).note ?? null } } }
    if (req.path.includes('/proposal-blocks/')) return { status: 200, json: { blocked: req.method === 'PUT' } }
    return { status: 200, json: { status, statusNote: null } }
  }
  ;(window as unknown as { tangu: unknown }).tangu = {
    cloudFetch: vi.fn(async (req: { path: string; method?: string; body?: unknown }) => { calls.push(req); return reply(req) }),
    openAccountCenter: vi.fn(async () => ({ ok: true })),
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
    expect(calls.at(-1)).toEqual({ path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'recommend' } })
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
    expect(calls.at(-1)).toEqual({ path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'decline', note: '这次先不做。' } })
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
      : { status: 200, json: { status: 'withdrawn', statusNote: null } }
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
    reply = () => ({ status: 200, json: { status: 'declined', statusNote: '这次先不做。' } })
    await show(msg(thread({ event: 'declined', status: 'declined', note: '这次先不做。' })))
    expect(card()!.dataset.proposalRole).toBe('proposer')
    expect(host.querySelector('[data-proposal-decision]')!.textContent).toBe('作者婉拒了。')
    expect(card()!.textContent).toContain('作者的话：这次先不做。')
    for (const a of ['recommend', 'plan', 'decline', 'block']) expect(btn(a)).toBeNull()
    expect(btn('store')).toBeTruthy()
  })
  it('并入:写明做进了哪一版', async () => {
    reply = () => ({ status: 200, json: { status: 'absorbed', statusNote: null } })
    await show(msg(thread({ event: 'absorbed', status: 'absorbed', version: '2.0.0' })))
    expect(host.querySelector('[data-proposal-decision]')!.textContent).toBe('已经做进了「闪卡」2.0.0 版。')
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
