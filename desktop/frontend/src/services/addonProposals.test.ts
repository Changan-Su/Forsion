// @vitest-environment happy-dom
/** 提议线程的核对(和引擎 routes/inbox.ts 同一套)与卡上按钮打的接口(请求体)。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addonProposalOf, currentAccount, fetchProposal, isSignedInAs, parseAddonProposalThread, parseProposalDetail, proposalRole, respondProposal, setProposalBlock } from './addonProposals'

const PID = '22222222-2222-4222-8222-222222222222'
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'addon-proposal', event: 'created', proposalId: PID, itemId: 'item-1',
  parent: { id: 'item-1', name: 'Flashcards' },
  addon: { name: 'Anki sync', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' },
  hooks: {
    declared: { extends: [{ id: 'flashcards', minVersion: '1.0.0' }], overlay: { commands: { export: { title: 'Export' } } } },
    reported: { selfReported: true, items: [{ kind: 'command', id: 'export' }] },
  },
  message: 'Adds an Anki export.', proposer: { id: 'user-9', name: 'lin' },
  reviewed: false, publish: false, publishedItemId: null, status: 'open', note: null,
  ...over,
})

describe('线程', () => {
  it('服务端原文(云端那份是 JSON 串)和引擎重建的那份读出来一样;只认 sender_kind = server', () => {
    const fromCloud = addonProposalOf({ sender_kind: 'server', thread: JSON.stringify(raw()) })
    expect(fromCloud).toMatchObject({ proposalId: PID, hooks: { declared: { extends: [{ id: 'flashcards' }], overlay: { commands: { export: {} } } } } })
    expect(addonProposalOf({ sender_kind: 'server', thread: fromCloud as never })).toEqual(fromCloud)
    expect(addonProposalOf({ sender_kind: 'agent', thread: JSON.stringify(raw()) })).toBeNull()
    expect(addonProposalOf({ sender_kind: 'system', thread: raw() as never })).toBeNull()
    expect(addonProposalOf({ sender_kind: 'server', thread: '{oops' })).toBeNull()
    expect(addonProposalOf({ sender_kind: 'server', thread: JSON.stringify({ kind: 'feedback', ticketId: PID }) })).toBeNull()
  })
  it('哪一项不对 → 不是提议卡', () => {
    for (const over of [
      { proposalId: 'x' }, { event: 'merged' }, { status: 'x' }, { reviewed: true }, { message: 'x'.repeat(4001) }, { note: 'x'.repeat(1001) },
      { parent: { id: 'other', name: null } }, { addon: { name: 'a\nb', packageId: null, version: null, kind: 'feature' } },
      { proposer: { id: 'a b', name: 'x' } }, { hooks: { declared: { extends: [{ id: 'A' }], overlay: null }, reported: null } },
      { hooks: { declared: null, reported: { selfReported: true, items: [{ x: { y: 1 } }] } } },
    ]) expect(parseAddonProposalThread(raw(over)), JSON.stringify(over)).toBeNull()
  })
  it('谁在看:created 给作者,其余给提议人', () => {
    expect(proposalRole({ event: 'created' })).toBe('author')
    for (const e of ['recommended', 'planned', 'declined', 'absorbed'] as const) expect(proposalRole({ event: e })).toBe('proposer')
  })
})

const DETAIL = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: PID, status: 'open', statusNote: null, parentId: 'item-1', parent: { id: 'item-1', name: '闪卡', installSlug: 'x', packageId: 'flashcards' },
  addon: { name: 'Anki 同步', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' }, message: 'hi',
  hooks: { declared: { extends: [{ id: 'flashcards' }], overlay: null }, reported: null }, proposer: { id: 'user-9', name: 'lin' }, reviewed: false, ...over,
})

describe('鉴权后的详情(Codex 12-12 P0-1)', () => {
  it('形状对才收;id / 父条目 / 提议人 / 状态 / 挂接哪一项不对 = null', () => {
    expect(parseProposalDetail(DETAIL())).toMatchObject({ id: PID, parentId: 'item-1', parentName: '闪卡', proposer: { id: 'user-9' }, status: 'open' })
    expect(parseProposalDetail(DETAIL({ parent: null }))).toMatchObject({ parentName: null })
    for (const bad of [{ id: 'x' }, { parentId: 'a b' }, { parent: { id: 'other', name: 'x' } }, { proposer: { id: '', name: 'x' } }, { status: 'weird' }, { hooks: { declared: { extends: 'x' } } }, { addon: { name: '', kind: 'feature' } }]) {
      expect(parseProposalDetail(DETAIL(bad)), JSON.stringify(bad)).toBeNull()
    }
  })
  it('本机登录的账号:读得到才给,没登录 / 没有 authStatus / 抛错 = null;是不是这个用户按 forsionAccountId 的契约比', async () => {
    ;(window as unknown as { tangu: unknown }).tangu = { authStatus: async () => ({ loggedIn: true, accountId: 'http://127.0.0.1:3293::u1', cloudUrl: 'http://127.0.0.1:3293/' }) }
    const acct = (await currentAccount())!
    expect(acct).toEqual({ accountId: 'http://127.0.0.1:3293::u1', cloudUrl: 'http://127.0.0.1:3293/' })
    expect(isSignedInAs(acct, 'u1')).toBe(true)
    expect(isSignedInAs(acct, 'u2')).toBe(false)
    expect(isSignedInAs({ accountId: 'u1', cloudUrl: 'http://127.0.0.1:3293' }, 'u1')).toBe(false) // 不是契约的样子 = 不认
    ;(window as unknown as { tangu: unknown }).tangu = { authStatus: async () => ({ loggedIn: false, accountId: 'x::u1', cloudUrl: 'https://c' }) }
    expect(await currentAccount()).toBeNull()
    ;(window as unknown as { tangu: unknown }).tangu = { authStatus: async () => { throw new Error('x') } }
    expect(await currentAccount()).toBeNull()
    ;(window as unknown as { tangu: unknown }).tangu = {}
    expect(await currentAccount()).toBeNull()
    delete (window as unknown as { tangu?: unknown }).tangu
  })
})

describe('接口', () => {
  const calls: { path: string; method?: string; body?: unknown }[] = []
  const install = (reply: (req: { path: string; method?: string; body?: unknown }) => { status: number; json?: unknown }) => {
    calls.length = 0
    ;(window as unknown as { tangu: unknown }).tangu = { cloudFetch: vi.fn(async (req: { path: string; method?: string; body?: unknown }) => { calls.push(req); return reply(req) }) }
  }
  afterEach(() => { delete (window as unknown as { tangu?: unknown }).tangu })

  it('respond:action + 婉拒的那句话;推荐 / 计划不带 note;回来的详情照用(操作要用的 id 都从详情里取)', async () => {
    install(() => ({ status: 200, json: DETAIL({ status: 'declined', statusNote: 'Not now.' }) }))
    expect(await respondProposal(PID, 'decline', '  Not now. ')).toMatchObject({ ok: true, value: { id: PID, parentId: 'item-1', proposer: { id: 'user-9', name: 'lin' }, status: 'declined', statusNote: 'Not now.' } })
    expect(calls[0]).toEqual({ path: `/market/proposals/${PID}/respond`, method: 'POST', body: { action: 'decline', note: 'Not now.' } })
    install(() => ({ status: 200, json: DETAIL({ status: 'recommended' }) }))
    await respondProposal(PID, 'recommend')
    await respondProposal(PID, 'plan', '   ')
    expect(calls.map((c) => c.body)).toEqual([{ action: 'recommend' }, { action: 'plan' }])
  })
  it('proposal-blocks:PUT 屏蔽 / DELETE 恢复,路径里的 id 编码', async () => {
    install((req) => ({ status: 200, json: { parentId: 'item-1', proposerId: 'u/9', blocked: req.method === 'PUT' } }))
    expect(await setProposalBlock('item-1', 'u/9', true)).toEqual({ ok: true, value: { blocked: true } })
    expect(await setProposalBlock('item-1', 'u/9', false)).toEqual({ ok: true, value: { blocked: false } })
    expect(calls.map((c) => [c.method, c.path])).toEqual([['PUT', '/market/mine/item-1/proposal-blocks/u%2F9'], ['DELETE', '/market/mine/item-1/proposal-blocks/u%2F9']])
  })
  it('服务端开关关着(404 market_addon_disabled)= off;别的错误照实带回错误码和双语原文;没有云端接缝 = off', async () => {
    install(() => ({ status: 404, json: { detail: '关', error: 'market_addon_disabled', detailEn: 'Off' } }))
    expect(await fetchProposal(PID)).toMatchObject({ ok: false, off: true })
    install(() => ({ status: 409, json: { detail: '这条提议现在是「withdrawn」', error: 'market_proposal_state', detailEn: 'This proposal is withdrawn', values: { status: 'withdrawn' } } }))
    expect(await respondProposal(PID, 'plan')).toEqual({ ok: false, off: false, status: 409, code: 'market_proposal_state', detail: '这条提议现在是「withdrawn」', detailEn: 'This proposal is withdrawn' })
    install(() => ({ status: 404, json: { detail: 'Proposal not found', error: 'market_not_found' } }))
    expect(await fetchProposal(PID)).toMatchObject({ ok: false, off: false, code: 'market_not_found' })
    delete (window as unknown as { tangu?: unknown }).tangu
    expect(await fetchProposal(PID)).toMatchObject({ ok: false, off: true })
  })
})
