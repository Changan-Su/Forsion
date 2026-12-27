import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { validTaskRequest } from '../../../../tangu-agent/src/contracts/accountRoutes'
import { provideInboxChannel, type InboxChannel } from './inboxChannel'
import { readInboxHeaders, listInbox, getInboxUnreadCount, patchInboxMessage, claimInboxAttachment, type InboxMessage } from './backendService'

const h = vi.hoisted(() => ({ fetch: vi.fn(), notify: vi.fn() }))
vi.mock('./http', () => ({ authFetch: h.fetch }))
vi.mock('../stores/notificationStore', () => ({ notifyApp: h.notify }))
const target = { key: 'home', base: 'http://engine.test', headers: async () => ({ Authorization: 'Bearer fixture' }) } as any
const message = (id: string, cloud = false): any => ({ id, title: id, body: '', sender_kind: cloud ? 'server' : 'agent', sender_id: 'test',
  origin_broadcast_id: cloud ? id : null, created_at: '2026-11-12 10:00:00', read_at: null, archived_at: null })
const channel = (): InboxChannel => ({ list: vi.fn(async () => [message('cloud:official', true)]),
  unreadCount: vi.fn(async () => ({ count: 1, latestId: 'cloud:official', revision: 'r1', latestCreatedAt: '2026-11-11 10:00:00' })),
  patch: vi.fn(async () => ({})), readAll: vi.fn(async () => ({})), remove: vi.fn(async () => ({})),
  claim: vi.fn(async () => ({ ok: true, alreadyClaimed: false })), importLegacy: vi.fn(async () => ({})) })
afterEach(() => { provideInboxChannel('test', null); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('archived broadcasts on engines without filtered counts', () => {
  function mailbox() {
    vi.stubGlobal('window', { tangu: {} })
    const cloud = channel()
    const archived = { ...message('official', true), archived_at: '2026-11-12 11:00:00' }
    const page = vi.fn(async (_offset: number) => [archived])
    let imported = false
    vi.mocked(cloud.importLegacy!).mockImplementation(async rows => {
      await Promise.resolve()
      imported = rows.some(m => m.origin_broadcast_id === 'official' && m.archived_at === archived.archived_at)
    })
    vi.mocked(cloud.list).mockImplementation(async filter => imported || filter === 'archived' ? [] : [message('cloud:official', true)])
    vi.mocked(cloud.unreadCount).mockImplementation(async () => imported
      ? { count: 0, latestId: null } : { count: 1, latestId: 'cloud:official' })
    provideInboxChannel('test', cloud)
    h.fetch.mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname.endsWith('/unread-count')) return Response.json({ count: 0, latestId: null })
      const messages = searchParams.get('filter') === 'archived' ? await page(Number(searchParams.get('offset'))) : []
      return Response.json({ messages })
    })
    return { cloud, page, archived }
  }

  it('rechecks the archive before listing cloud mail after a first archive read failed without a snapshot', async () => {
    const { page, cloud, archived } = mailbox()
    page.mockRejectedValueOnce(Error('offline'))
    await listInbox(target, 'archived')
    expect(cloud.importLegacy).not.toHaveBeenCalled()
    expect(await listInbox(target)).toEqual([])
    expect(page).toHaveBeenCalledTimes(2)
    expect(cloud.importLegacy).toHaveBeenCalledWith([archived])
    await listInbox(target)
    expect(page).toHaveBeenCalledTimes(2)
  })

  it('restarts an incomplete archive at the first page on the next poll', async () => {
    const { page, cloud } = mailbox()
    const first = Array.from({ length: 200 }, (_, i) => message('row-' + i))
    page.mockResolvedValueOnce(first).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(first)
    await listInbox(target, 'archived')
    expect(cloud.importLegacy).not.toHaveBeenCalled()
    await getInboxUnreadCount(target)
    await getInboxUnreadCount(target)
    expect(page.mock.calls.map(([offset]) => offset)).toEqual([0, 200, 0, 200])
    expect(cloud.importLegacy).toHaveBeenCalledTimes(1)
  })

  it('does not use a stale archive to finish a failed import', async () => {
    const { page, cloud } = mailbox()
    vi.mocked(cloud.importLegacy!).mockRejectedValueOnce(Error('import failed'))
    await listInbox(target, 'archived')
    page.mockRejectedValueOnce(Error('offline'))
    await listInbox(target, 'archived')
    expect(cloud.importLegacy).toHaveBeenCalledTimes(1)
    expect(await listInbox(target)).toEqual([])
    await listInbox(target)
    expect(page).toHaveBeenCalledTimes(3)
    expect(cloud.importLegacy).toHaveBeenCalledTimes(2)
  })

  it('waits for the archive import before counting cloud mail in the same poll', async () => {
    const { cloud } = mailbox()
    expect(await getInboxUnreadCount(target)).toMatchObject({ count: 0, latestId: null })
    expect(h.fetch.mock.calls.map(([url]) => new URL(url).searchParams.get('filter'))).toEqual([null, 'all', 'archived'])
    expect(cloud.importLegacy).toHaveBeenCalledBefore(vi.mocked(cloud.unreadCount))
  })
})

describe('polling with an inbox channel', () => {
  async function inbox(cloud: InboxChannel) {
    vi.resetModules()
    const { useInbox } = await import('../stores/inboxStore')
    const { useApp } = await import('../stores/appStore')
    useApp.setState({ agentDefs: [] })
    const provider = await import('./inboxChannel')
    provider.provideInboxChannel('test', cloud)
    onTestFinished(() => { provider.provideInboxChannel('test', null) })
    return useInbox
  }

  it('uses only allowed list requests for a public Unit with visitor account tasks and notifies once', async () => {
    const cloud = channel()
    const store = await inbox(cloud)
    vi.stubGlobal('window', { tangu: { cloudWeb: true, unitPage: true, unitPublicEntry: true, engineInbox: true } })
    const rows = [message('A'), message('official', true)]
    h.fetch.mockImplementation(async (url: string) => {
      const { pathname, search, searchParams } = new URL(url, target.base)
      if (!validTaskRequest(pathname + search)) return new Response(null, { status: 403 })
      return Response.json({ messages: searchParams.get('filter') === 'archived' ? [] : rows })
    })
    await store.getState().refreshUnread()
    expect(store.getState().unreadCount).toBe(2)
    expect(h.notify).not.toHaveBeenCalled()
    rows.unshift({ ...message('B'), sender_id: 'automation:reminder', created_at: '2026-11-13 10:00:00' })
    await store.getState().refreshUnread()
    await store.getState().refreshUnread()
    expect(store.getState().unreadCount).toBe(3)
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'inbox.message', text: 'B' }))
    for (const [url] of h.fetch.mock.calls) {
      expect(url).toContain('/agent/inbox?filter=')
      expect(url).not.toContain('excludeCloudOrigin')
    }
  })

  async function desktop() {
    const cloud = channel()
    vi.mocked(cloud.unreadCount).mockResolvedValue({ count: 0, latestId: null })
    vi.mocked(cloud.list).mockResolvedValue([])
    const store = await inbox(cloud)
    const badge = vi.fn()
    vi.stubGlobal('window', { tangu: { setInboxBadge: badge } })
    const a = { ...message('A'), read_at: '2026-11-12 11:00:00' }
    const summary = { supportsExcludeCloudOrigin: true, count: 0, latestId: 'A', revision: 'r1', legacy: [] }
    const all = vi.fn(async (): Promise<InboxMessage[]> => [a])
    const archived = vi.fn(async (): Promise<InboxMessage[]> => [])
    h.fetch.mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url, target.base)
      if (pathname.endsWith('/unread-count')) return Response.json(summary)
      return Response.json({ messages: await (searchParams.get('filter') === 'archived' ? archived() : all()) })
    })
    await store.getState().refreshUnread()
    return { store, badge, a, summary, all, archived, poll: store.getState().refreshUnread }
  }

  it.each([false, true])('retries the same approval after the list fails (cached list: %s)', async cached => {
    const { store, badge, a, summary, all, poll } = await desktop()
    if (cached) await store.getState().refreshList()
    else store.setState({ messages: [a], listLoaded: true })
    const held = store.getState().messages
    const b = { ...message('B'), body: '```forsion-approval\n{}\n```' }
    Object.assign(summary, { count: 1, latestId: 'B', revision: 'r2' })
    all.mockClear().mockRejectedValueOnce(Error('offline')).mockResolvedValue([b, a])
    await poll()
    expect(store.getState().messages).toEqual(held)
    expect(store.getState().unreadCount).toBe(0)
    expect(badge).toHaveBeenLastCalledWith(0)
    expect(h.notify).not.toHaveBeenCalled()
    await poll()
    expect(store.getState().messages).toEqual([b, a])
    expect(store.getState().unreadCount).toBe(1)
    expect(badge).toHaveBeenLastCalledWith(1)
    await poll()
    expect(all).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'inbox.message', text: 'B' }))
  })

  it('retries a count-only change without consuming it on a failed read', async () => {
    const { store, a, summary, all, poll } = await desktop()
    summary.count = 1
    all.mockRejectedValueOnce(Error('offline')).mockResolvedValue([{ ...a, read_at: null }])
    await poll()
    expect(store.getState().unreadCount).toBe(0)
    await poll()
    expect(store.getState().unreadCount).toBe(1)
    expect(all).toHaveBeenCalledTimes(2)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it.each(['all', 'archived'])('retries a revision-only change after the %s list fails', async failed => {
    const { store, a, summary, all, archived, poll } = await desktop()
    await store.getState().refreshList()
    await store.getState().refreshArchived()
    const held = store.getState()
    summary.revision = 'r2'
    all.mockClear().mockResolvedValue([{ ...a, title: 'Updated' }])
    archived.mockClear().mockResolvedValue([{ ...message('older'), archived_at: a.read_at }])
    const list = failed === 'all' ? all : archived
    list.mockRejectedValueOnce(Error('offline'))
    await poll()
    expect(store.getState().messages).toEqual(held.messages)
    expect(store.getState().archived).toEqual(held.archived)
    await poll()
    await poll()
    expect(all).toHaveBeenCalledTimes(2)
    expect(archived).toHaveBeenCalledTimes(failed === 'archived' ? 2 : 1)
    expect(store.getState().messages[0].title).toBe('Updated')
    expect(store.getState().archived[0].id).toBe('older')
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('polls a stable snapshot once, announces the next automation once and preserves the badge on count failure', async () => {
    const { store, a, summary, all, poll, badge } = await desktop()
    h.fetch.mockClear()
    await poll()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(all).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    Object.assign(summary, { count: 1, latestId: 'B', revision: 'r2' })
    all.mockResolvedValue([{ ...message('B'), sender_id: 'automation:reminder' }, a])
    await poll()
    await poll()
    expect(all).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'inbox.message', text: 'B' }))
    expect(badge).toHaveBeenLastCalledWith(1)
    badge.mockClear()
    h.fetch.mockRejectedValueOnce(Error('offline'))
    await poll()
    expect(store.getState().unreadCount).toBe(1)
    expect(badge).not.toHaveBeenCalled()
  })
})

describe('official/native inbox transport', () => {
  it('uses the engine unread count with cloud mirrors excluded and makes one body-free request', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel()
    provideInboxChannel('test', cloud)
    h.fetch.mockImplementation(async (url: string) => {
      if (!String(url).includes('/agent/inbox/unread-count')) throw new Error(`unexpected request: ${url}`)
      return new Response(JSON.stringify({ count: 2, latestId: 'native', latestAt: '2026-11-12 10:00:00', revision: 'e1', supportsExcludeCloudOrigin: true,
        legacy: [{ id: 'legacy', title: 'Legacy', sender_kind: 'server', sender_id: 'fixture', origin_broadcast_id: 'broadcast-legacy', read_at: '2026-11-11 10:00:00', read_by: null, archived_at: null, created_at: '2026-11-10 10:00:00' }] }))
    })
    const unread = await getInboxUnreadCount(target)
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.fetch.mock.calls[0][0]).toContain('/agent/inbox/unread-count?excludeCloudOrigin=1')
    expect(unread).toMatchObject({ count: 3, latestId: 'native', revision: 'r1:e1' })
    expect(unread).not.toHaveProperty('body')
    expect(cloud.importLegacy).toHaveBeenCalledWith([expect.objectContaining({ id: 'legacy', body: '', origin_broadcast_id: 'broadcast-legacy' })])
  })

  it('falls back to the full-list path when the engine does not return the capability marker', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    provideInboxChannel('test', channel())
    const rows = [message('local-unread'), { ...message('cloud-copy', true) }, { ...message('local-read'), read_at: '2026-11-01 00:00:00' }]
    h.fetch.mockImplementation(async (url: string) => String(url).includes('/agent/inbox/unread-count')
      ? new Response(JSON.stringify({ count: 99, latestId: 'wrong' }))
      : new Response(JSON.stringify({ messages: rows })))
    const unread = await getInboxUnreadCount(target)
    expect(unread).toMatchObject({ count: 2, latestId: 'local-unread' })
    expect(h.fetch.mock.calls.some(([url]) => String(url).includes('/agent/inbox?filter=all'))).toBe(true)
  })

  it('propagates an unread endpoint failure instead of manufacturing a zero', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    provideInboxChannel('test', channel())
    h.fetch.mockRejectedValueOnce(new Error('engine offline'))
    await expect(getInboxUnreadCount(target)).rejects.toThrow('engine offline')
    expect(h.fetch).toHaveBeenCalledTimes(1)
  })

  it('reads headers without importing or mirroring flags and rejects late or offline snapshots', async () => {
    vi.stubGlobal('window', { tangu:{backendStatus: async () => ({})} })
    const cloud = channel()
    provideInboxChannel('test',cloud)
    const old = {...message('old',true),read_at:'2026-11-01 00:00:00'}
    h.fetch.mockImplementation(async () => new Response(JSON.stringify({messages:[old,message('local')]})))
    expect((await readInboxHeaders(target,()=>true)).map(m=>m.id)).toEqual(['local','cloud:official'])
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.fetch.mock.calls[0][0]).toContain('projection=headers')
    expect(cloud.importLegacy).not.toHaveBeenCalled()
    expect(cloud.patch).not.toHaveBeenCalled()
    let live=true
    const pending=readInboxHeaders(target,()=>live)
    live=false
    await expect(pending).rejects.toThrow()
    h.fetch.mockRejectedValueOnce(Error('offline'))
    await expect(readInboxHeaders(target,()=>true)).rejects.toThrow()
  })
  it('Web uses the Extend channel without requesting engine inbox endpoints', async () => {
    vi.stubGlobal('window', { tangu: { cloudWeb: true, unitPage: true, unitPublicEntry: true } })
    const cloud = channel(); provideInboxChannel('test', cloud)
    expect((await listInbox(target)).map((m) => m.id)).toEqual(['cloud:official'])
    await patchInboxMessage(target, 'cloud:official', { read: true })
    await claimInboxAttachment(target, 'cloud:official', 'web/test')
    expect(await getInboxUnreadCount(target)).toMatchObject({ count: 1, latestId: 'cloud:official' })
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
    h.fetch.mockImplementation(async () => new Response(JSON.stringify({ messages: [message('native')] })))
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
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ items: [{ broadcastId: 'b1' }, { broadcastId: 'b3' }] })
    await listInbox(target)
    expect(mirrorCalls()).toHaveLength(1)
  })
  it('rows marked read from the cloud (read_by=cloud) are never imported into a cloud account as legacy state', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel(); provideInboxChannel('test', cloud)
    h.fetch.mockImplementation(async () => new Response(JSON.stringify({ messages: [
      { ...native('own', 'o1', true), read_by: null }, { ...native('mirrored', 'm1', true), read_by: 'cloud' },
    ] })))
    await listInbox(target)
    // 夹具对 all / archived 两次拉取回同一批行,own 会出现两次;要钉的是 mirrored 一次都不进
    expect([...new Set(vi.mocked(cloud.importLegacy!).mock.calls.flatMap(([rows]) => (rows as any[]).map((m) => m.id)))]).toEqual(['own'])
  })
  it('more than 500 at once: sends 500, the rest go out on the next refresh', async () => {
    vi.stubGlobal('window', { tangu: { backendStatus: async () => ({}) } })
    const cloud = channel()
    const n = 501
    vi.mocked(cloud.list).mockResolvedValue(Array.from({ length: n }, (_, i) => cloudRow(`x${i}`, { read_at: '2026-12-06 09:00:00' })))
    provideInboxChannel('test', cloud)
    const t2 = { ...target, key: 'home-batch' }
    // 引擎列表按 200 一页往下翻:第一页给全部,后面的页给空(不然翻不完)
    h.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(String(url).includes('/mirror') ? { ok: true }
      : { messages: /offset=[1-9]/.test(String(url)) ? [] : Array.from({ length: n }, (_, i) => native(`l${i}`, `x${i}`)) })))
    await listInbox(t2)
    await listInbox(t2)
    const sent = mirrorCalls().map(([, init]) => JSON.parse(String((init as RequestInit).body)).items.length)
    expect(sent).toEqual([500, 1])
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
