import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideInboxChannel, type InboxChannel } from './inboxChannel'
import { listInbox, getInboxUnreadCount, patchInboxMessage, claimInboxAttachment } from './backendService'

const h = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('./http', () => ({ authFetch: h.fetch }))
const target = { key: 'home', base: 'http://engine.test', headers: async () => ({ Authorization: 'Bearer fixture' }) } as any
const message = (id: string, cloud = false): any => ({ id, title: id, body: '', sender_kind: cloud ? 'server' : 'agent', sender_id: 'test',
  origin_broadcast_id: cloud ? id : null, created_at: '2026-11-12 10:00:00', read_at: null, archived_at: null })
const channel = (): InboxChannel => ({ list: vi.fn(async () => [message('cloud:official', true)]),
  unreadCount: vi.fn(async () => ({ count: 1, latestId: 'cloud:official', revision: 'r1', latestCreatedAt: '2026-11-11 10:00:00' })),
  patch: vi.fn(async () => ({})), readAll: vi.fn(async () => ({})), remove: vi.fn(async () => ({})),
  claim: vi.fn(async () => ({ ok: true, alreadyClaimed: false })), importLegacy: vi.fn(async () => ({})) })
afterEach(() => { provideInboxChannel('test', null); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('official/native inbox transport', () => {
  it('Web uses the Extend channel without requesting engine inbox endpoints', async () => {
    vi.stubGlobal('window', { tangu: { cloudWeb: true, unitPage: true, unitPublicEntry: true } })
    const cloud = channel(); provideInboxChannel('test', cloud)
    expect((await listInbox(target)).map((m) => m.id)).toEqual(['cloud:official'])
    await patchInboxMessage(target, 'cloud:official', { read: true })
    await claimInboxAttachment(target, 'cloud:official', 'web/test')
    expect(cloud.patch).toHaveBeenCalledWith('cloud:official', { read: true })
    expect(cloud.claim).toHaveBeenCalledWith('cloud:official', 'web/test')
    expect(h.fetch).not.toHaveBeenCalled()
  })
  it('desktop merges native letters, removes duplicate broadcasts and counts beyond the first engine page', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel(); provideInboxChannel('test', cloud)
    const legacy = Array.from({ length: 200 }, (_, i) => ({ ...message(`old-${i}`, true), read_at: '2026-11-01 00:00:00' }))
    h.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify({ messages: url.includes('offset=200') ? [message('native')] : legacy })))
    expect((await listInbox(target)).map((m) => m.id)).toEqual(['native', 'cloud:official'])
    expect(cloud.importLegacy).toHaveBeenCalledTimes(1)
    const unread = await getInboxUnreadCount(target)
    expect(unread).toMatchObject({ count: 2, latestId: 'native' })
    expect(cloud.importLegacy).toHaveBeenCalledTimes(1)
    h.fetch.mockRejectedValue(new Error('engine offline'))
    expect((await listInbox(target)).map((m) => m.id)).toEqual(['native', 'cloud:official'])
  })
  it('cloud outage does not hide native messages or prevent native read-all', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel()
    vi.mocked(cloud.list).mockRejectedValue(new Error('cloud offline'))
    vi.mocked(cloud.unreadCount).mockRejectedValue(new Error('cloud offline'))
    provideInboxChannel('test', cloud)
    h.fetch.mockResolvedValue(new Response(JSON.stringify({ messages: [message('native')] })))
    expect((await listInbox(target)).map((m) => m.id)).toEqual(['native'])
    expect(await getInboxUnreadCount(target)).toMatchObject({ count: 1, latestId: 'native' })
  })

})

/** 12-06:Extend 接管收件箱后,用户读的是云端那份,引擎里同一封永远未读,卜算子就一遍遍提。拉列表时把云端的已读 / 归档抄给引擎。 */
describe('cloud read state mirrors onto the engine copy', () => {
  const native = (id: string, bid: string, read = false): any => ({ ...message(id), sender_kind: 'server', origin_broadcast_id: bid, read_at: read ? '2026-12-01 00:00:00' : null })
  const cloudRow = (bid: string, m: Record<string, unknown> = {}): any => ({ ...message(`cloud:${bid}`, true), origin_broadcast_id: bid, ...m })
  const mirrorCalls = () => h.fetch.mock.calls.filter(([url]) => String(url).includes('/agent/inbox/mirror'))
  it('cloud read / archived and engine still unread → one POST per mail and flag; already-mirrored ones are not resent', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel()
    vi.mocked(cloud.list).mockResolvedValue([cloudRow('b1', { read_at: '2026-12-06 09:00:00' }), cloudRow('b2'), cloudRow('b3', { read_at: '2026-12-06 09:00:00', archived_at: '2026-12-06 09:00:00' })])
    provideInboxChannel('test', cloud)
    h.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(String(url).includes('/mirror') ? { ok: true } : { messages: [native('l1', 'b1'), native('l2', 'b2'), native('l3', 'b3'), native('l4', 'b4')] })))
    await listInbox(target)
    expect(mirrorCalls()).toHaveLength(1)
    const [, init] = mirrorCalls()[0]
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ items: [{ broadcastId: 'b1', read: true }, { broadcastId: 'b3', read: true, archived: true }] })
    await listInbox(target)
    expect(mirrorCalls()).toHaveLength(1)
  })
  it('an old engine without the route (404) is not asked again this session', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel()
    vi.mocked(cloud.list).mockResolvedValue([cloudRow('c1', { read_at: '2026-12-06 09:00:00' }), cloudRow('c2', { read_at: '2026-12-06 09:00:00' })])
    provideInboxChannel('test', cloud)
    let rows = [native('n1', 'c1')]
    h.fetch.mockImplementation(async (url: string) => String(url).includes('/mirror')
      ? new Response(JSON.stringify({ detail: 'not found' }), { status: 404 })
      : new Response(JSON.stringify({ messages: rows })))
    await listInbox(target)
    await vi.waitFor(() => expect(mirrorCalls()).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 0))
    rows = [native('n1', 'c1'), native('n2', 'c2')]
    await listInbox(target)
    expect(mirrorCalls()).toHaveLength(1)
  })
})
