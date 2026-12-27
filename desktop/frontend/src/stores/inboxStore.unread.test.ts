/** 未读轮询单飞(Codex 09-11 P2):并发的 refreshUnread 只跑一个 + 一次尾随重跑;同一条新消息只通知一次。 */
import { beforeAll, describe, it, expect, vi } from 'vitest'

const h = vi.hoisted(() => ({ count: vi.fn(), list: vi.fn(), notify: vi.fn(), patch: vi.fn(() => Promise.resolve()), pull: vi.fn() }))
vi.mock('../services/backendService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getInboxUnreadCount: h.count,
  listInbox: h.list,
  patchInboxMessage: h.patch,
  pullInbox: h.pull,
}))
vi.mock('./notificationStore', () => ({ notifyApp: h.notify }))

import { inboxLetterPops, useInbox } from './inboxStore'
import { useApp } from './appStore'

// store 更新角标时摸 window.tangu(桌面桥);node 环境下给个空壳即可。
vi.stubGlobal('window', {})

describe('refreshUnread 单飞', () => {
  it('并发两次:只跑一个 + 一次尾随;同一条新消息只通知一次', async () => {
    h.count.mockResolvedValueOnce({ count: 1, latestId: 'a' })
    await useInbox.getState().refreshUnread() // 首拉只记基准,不通知

    let release!: (v: { count: number; latestId: string }) => void
    h.count.mockImplementationOnce(() => new Promise((r) => { release = r }))
    h.count.mockResolvedValue({ count: 2, latestId: 'b' })
    h.list.mockResolvedValue([{ id: 'b', title: 'T', body: '', sender_kind: 'agent', sender_id: 'automation:t1', origin_broadcast_id: null, read_at: null, archived_at: null, created_at: '2026-09-11 09:00:00' }])

    const p1 = useInbox.getState().refreshUnread()
    const p2 = useInbox.getState().refreshUnread()
    release({ count: 2, latestId: 'b' })
    await Promise.all([p1, p2])

    expect(h.notify).toHaveBeenCalledTimes(1) // 判别断言:没有单飞时两个并发体都判成新消息 → 2
    expect(h.count).toHaveBeenCalledTimes(3) // 基准 + 首跑 + 尾随
    expect(useInbox.getState().unreadCount).toBe(2)
    expect(p2).toBe(p1)
  })

  it('未读接口报错时保留上一次的数', async () => {
    useInbox.setState({ unreadCount: 4 })
    h.count.mockRejectedValueOnce(new Error('engine offline'))
    await useInbox.getState().refreshUnread()
    expect(useInbox.getState().unreadCount).toBe(4)
  })
})

/** 用户反馈(10-08):在收件箱里批准一封确认信,回信到了只亮红点、列表不出现,切走再切回来才有。
 *  读掉那封(本地未读 1 → 0)和回信到达(服务端未读又是 1)落在同一个 15 秒轮询间隔里,
 *  旧判据拿的是「上一次轮询的未读数」,1 > 1 不成立 → 只更新红点不刷列表。 */
describe('refreshUnread 刷列表', () => {
  // 自动化提醒:10-18 起只有它和审批信还弹通知(见下面「哪些信弹」)
  const mk = (id: string, read = false) => ({ id, title: id, body: '', sender_kind: 'agent' as const, sender_id: 'automation:t1', origin_broadcast_id: null, read_at: read ? '2026-09-11 09:00:01' : null, archived_at: null, created_at: '2026-09-11 09:00:00' })

  it('读掉一封后同一轮询间隔里来了新的一封(未读数 1 → 1):照样刷列表并通知', async () => {
    h.count.mockResolvedValue({ count: 1, latestId: 'x' })
    h.list.mockResolvedValue([mk('x')])
    await useInbox.getState().refreshList()
    await useInbox.getState().refreshUnread() // 基准:一封未读的确认信
    useInbox.getState().select('x') // 打开即已读 → 本地未读 0
    h.notify.mockClear()

    h.count.mockResolvedValue({ count: 1, latestId: 'y' }) // 批准后回信到了
    h.list.mockResolvedValue([mk('y'), mk('x', true)])
    await useInbox.getState().refreshUnread()

    expect(useInbox.getState().messages.map((m) => m.id)).toContain('y') // 判别断言:旧判据下列表还停在只有 x
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('最新一封没变但未读数变了(定时信到点 / 别的设备读掉了):也刷列表,不通知', async () => {
    h.notify.mockClear(); h.list.mockClear()
    h.count.mockResolvedValue({ count: 2, latestId: 'y' })
    await useInbox.getState().refreshUnread()
    expect(h.list).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()

    h.list.mockClear()
    await useInbox.getState().refreshUnread() // 服务端和手上的一致 → 不多拉
    expect(h.list).not.toHaveBeenCalled()
  })

  it('拉列表期间本地又点开了一封:旧快照不盖回去,重跑一遍(Codex 评审)', async () => {
    useInbox.setState({ messages: [mk('p'), mk('q')], unreadCount: 2 })
    h.notify.mockClear(); h.list.mockReset(); h.count.mockReset()
    let release: ((v: unknown[]) => void) | undefined
    h.count.mockResolvedValueOnce({ count: 3, latestId: 'r' }).mockResolvedValue({ count: 2, latestId: 'r' })
    h.list.mockImplementationOnce(() => new Promise((r) => { release = r })).mockResolvedValue([mk('r'), mk('p', true), mk('q')])

    const run = useInbox.getState().refreshUnread()
    await vi.waitFor(() => expect(release).toBeDefined())
    useInbox.getState().select('p') // 快照在路上时点开 p
    release!([mk('r'), mk('p'), mk('q')]) // 旧快照里 p 还是未读
    await run

    expect(h.list).toHaveBeenCalledTimes(2) // 判别断言:没有守卫时只拉一次,旧快照直接落地
    expect(useInbox.getState().messages.find((m) => m.id === 'p')?.read_at).toBeTruthy()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })
})

/** 10-18 Muse 私聊方案 B:收件箱是慢慢看的,新信只亮角标;等你拍板的审批信、你自己定的自动化提醒还弹。 */
describe('哪些信弹通知', () => {
  it('成品信(调研 / 日报)不弹;审批信、自动化提醒弹', () => {
    expect(inboxLetterPops({ sender_id: 'muse', body: '# 调研\n\n三家方案对比……' })).toBe(false)
    expect(inboxLetterPops({ sender_id: 'xyra', body: 'write_file · x\n\n```forsion-approval\n{"id":"a1"}\n```' })).toBe(true)
    expect(inboxLetterPops({ sender_id: 'automation:t1', body: '' })).toBe(true)
    expect(inboxLetterPops({ sender_id: null, body: '```forsion-approvals\n```' })).toBe(false)
  })
  it('远程设备的审批信(服务端定向信,thread.kind = approval)也算等你拍板;别人伪造的同形 thread 不算', () => {
    const thread = { kind: 'approval', event: 'pending', unitId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222' }
    expect(inboxLetterPops({ sender_id: 'srv', body: '设备上有一步等你批', sender_kind: 'server', thread } as never)).toBe(true)
    expect(inboxLetterPops({ sender_id: 'muse', body: 'x', sender_kind: 'agent', thread } as never)).toBe(false)
  })
})

/** 后台额度用完那封信:停下时弹一次;恢复后引擎改写同一封,有事没补上就重新变成未读、排到最前,再弹一次。 */
describe('额度停摆那封信', () => {
  const thread = { kind: 'quota-pause', pauseId: '33333333-3333-4333-8333-333333333333' }
  const letter = (created_at: string, read_at: string | null, title = 'paused') => ({ id: 'q', title, body: '', sender_kind: 'agent', sender_id: 'muse', origin_broadcast_id: null, thread, read_at, archived_at: null, created_at })
  beforeAll(() => { useApp.setState({ agentDefs: [] } as never) }) // 发件人名字从名册里取
  const T1 = '2026-12-21 13:00:00', T2 = '2026-12-26 14:04:00'
  it('要弹;服务端发来的同形 thread 不算', () => {
    expect(inboxLetterPops(letter(T1, null) as never)).toBe(true)
    expect(inboxLetterPops({ ...letter(T1, null), sender_kind: 'server' } as never)).toBe(false)
  })
  it.each([['没读过(未读数不变)', null, 1], ['已经读过', '2026-12-21 14:00:00', 0]])('改写后重新变成未读:再弹一次 —— %s', async (_n, read, count) => {
    useInbox.setState({ messages: [letter(T1, read)], unreadCount: count } as any)
    h.count.mockReset().mockResolvedValue({ count, latestId: 'q', latestAt: T1, revision: 'r1' })
    h.list.mockReset().mockResolvedValue([letter(T1, read)])
    await useInbox.getState().refreshUnread()
    h.notify.mockClear()
    h.count.mockResolvedValue({ count: 1, latestId: 'q', latestAt: T2, revision: 'r2' })
    h.list.mockResolvedValue([letter(T2, null, 'resumed')])
    await useInbox.getState().refreshUnread()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls[0][0]).toMatchObject({ event: 'inbox.message', text: 'resumed' })
    await useInbox.getState().refreshUnread()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })
  it('全补上了只改内容(时间、已读不动):列表换新,不弹', async () => {
    useInbox.setState({ messages: [letter(T1, null)], unreadCount: 1 } as any)
    h.count.mockResolvedValue({ count: 1, latestId: 'q', latestAt: T1, revision: 'r3' })
    h.list.mockResolvedValue([letter(T1, null)])
    await useInbox.getState().refreshUnread()
    h.notify.mockClear()
    h.count.mockResolvedValue({ count: 1, latestId: 'q', latestAt: T1, revision: 'r4' })
    h.list.mockResolvedValue([letter(T1, null, 'resumed')])
    await useInbox.getState().refreshUnread()
    expect(useInbox.getState().messages[0].title).toBe('resumed')
    expect(h.notify).not.toHaveBeenCalled()
  })
})

describe('点开 Muse 已读的信', () => {
  const mail = { id: 'm1', title: 'T', body: '', sender_kind: 'agent', sender_id: 'muse', origin_broadcast_id: null, read_at: '2026-10-30 01:00:00', read_by: 'muse', archived_at: null } as any
  it('归属清掉并告诉引擎:之后 Muse 撤回已读不会把用户读过的信改回未读', () => {
    h.patch.mockClear()
    useInbox.setState({ messages: [mail] } as any)
    useInbox.getState().select('m1')
    expect(useInbox.getState().messages[0].read_by).toBeNull()
    expect(h.patch).toHaveBeenCalledWith(expect.anything(), 'm1', { read: true })
  })
  it('用户自己读过的信:再点不发请求', () => {
    h.patch.mockClear()
    useInbox.setState({ messages: [{ ...mail, read_by: null }] } as any)
    useInbox.getState().select('m1')
    expect(h.patch).not.toHaveBeenCalled()
  })
})



describe('client inbox automatic delivery', () => {
  it('pulls at token readiness even if chat is disconnected, refreshes on foreground/timer, and stops cleanly', async () => {
    vi.useFakeTimers()
    const previous = useApp.getState()
    const doc = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', { tangu: { cloudWeb: true }, setInterval, clearInterval })
    h.pull.mockResolvedValue({ pulled: true, added: 1 })
    h.count.mockResolvedValue({ count: 1, latestId: 'web' })
    h.list.mockResolvedValue([])
    useApp.setState({ cfg: { ...previous.cfg, token: '' }, connState: 'err' })
    try {
      useInbox.getState().startPolling()
      expect(h.pull).not.toHaveBeenCalled()
      useApp.setState({ cfg: { ...previous.cfg, token: 'cloud-token' } })
      await vi.advanceTimersByTimeAsync(0)
      expect(h.pull).toHaveBeenCalledTimes(1)
      doc.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(h.pull).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(h.pull).toHaveBeenCalledTimes(3)
      useInbox.getState().stopPolling()
      doc.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(h.pull).toHaveBeenCalledTimes(3)
    } finally {
      useInbox.getState().stopPolling()
      useApp.setState(previous)
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})


describe('cloud state revision', () => {
  it('refreshes a claim when latest ID and unread count do not change', async () => {
    vi.stubGlobal('window', {})
    h.count.mockResolvedValue({ count: 1, latestId: 'cloud:one', revision: 'before' })
    h.list.mockResolvedValue([{ id: 'cloud:one', attachments: { claimed: false } }])
    await useInbox.getState().refreshUnread()
    await useInbox.getState().refreshList()
    h.list.mockResolvedValue([{ id: 'cloud:one', attachments: { claimed: true } }])
    h.count.mockResolvedValue({ count: 1, latestId: 'cloud:one', revision: 'after' })
    await useInbox.getState().refreshUnread()
    expect(useInbox.getState().messages[0].attachments?.claimed).toBe(true)
  })
  it('retries a new revision after the corresponding list request fails', async () => {
    vi.stubGlobal('window', {})
    h.count.mockResolvedValue({ count: 1, latestId: 'cloud:retry', revision: 'before' })
    h.list.mockResolvedValue([{ id: 'cloud:retry', attachments: { claimed: false } }])
    await useInbox.getState().refreshUnread()
    await useInbox.getState().refreshList()
    h.count.mockResolvedValue({ count: 1, latestId: 'cloud:retry', revision: 'after' })
    h.list.mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue([{ id: 'cloud:retry', attachments: { claimed: true } }])
    await useInbox.getState().refreshUnread()
    await useInbox.getState().refreshUnread()
    expect(useInbox.getState().messages[0].attachments?.claimed).toBe(true)
  })

})

/** 12-06:从 Muse 私聊的收件箱清单点「打开」时,收件箱这次启动可能还没拉过列表 —— select 找不到这封就什么都不做,
 *  信一直未读,Muse 第二天又提一遍(一封群聊回复点了三次「打开」仍未读)。 */
describe('select 一封还没拉到的信', () => {
  it('照样 PATCH 已读,再刷列表和红点', async () => {
    useInbox.setState({ messages: [], archived: [], selectedId: null })
    h.patch.mockClear(); h.list.mockClear()
    h.list.mockResolvedValue([{ id: 'far', title: 'far', body: '', sender_kind: 'server', sender_id: 'forsion', origin_broadcast_id: null, read_at: '2026-12-06 10:00:00', archived_at: null, created_at: '2026-12-01 09:00:00' }])
    h.count.mockResolvedValue({ count: 0, latestId: 'far' })
    useInbox.getState().select('far')
    expect(useInbox.getState().selectedId).toBe('far')
    expect(h.patch).toHaveBeenCalledWith(expect.anything(), 'far', { read: true })
    await vi.waitFor(() => expect(useInbox.getState().messages.map((m) => m.id)).toEqual(['far']))
    await vi.waitFor(() => expect(useInbox.getState().unreadCount).toBe(0))
  })
  it('手上有、已经读过的不再 PATCH', async () => {
    useInbox.setState({ messages: [{ id: 'r', title: 'r', body: '', sender_kind: 'agent', sender_id: 'muse', origin_broadcast_id: null, read_at: '2026-12-06 10:00:00', archived_at: null, created_at: '2026-12-01 09:00:00' } as any], archived: [] })
    h.patch.mockClear()
    useInbox.getState().select('r')
    expect(h.patch).not.toHaveBeenCalled()
  })
})

describe('refreshList 先后', () => {
  const mk = (id: string, read: boolean) => ({ id, title: id, body: '', sender_kind: 'server' as const, sender_id: 'forsion', origin_broadcast_id: null, read_at: read ? '2026-12-06 10:00:00' : null, archived_at: null, created_at: '2026-12-01 09:00:00' })
  it('reading a letter in Activity preserves the Inbox selection', () => {
    useInbox.setState({ messages: [mk('a', true), mk('b', false)], selectedId: 'a', unreadCount: 1 })
    h.patch.mockClear()
    useInbox.getState().select('b', { preserveSelection: true })
    useInbox.getState().select('b', { preserveSelection: true })
    expect(useInbox.getState().selectedId).toBe('a')
    expect(useInbox.getState().unreadCount).toBe(0)
    expect(h.patch).toHaveBeenCalledTimes(1)
  })
  it('两次并发:先发起的晚回来,不盖掉后发起的那份', async () => {
    useInbox.setState({ messages: [], archived: [] })
    let releaseOld!: (v: unknown) => void
    h.list.mockImplementationOnce(() => new Promise((r) => { releaseOld = r }))
    h.list.mockResolvedValueOnce([mk('a', true)])
    const older = useInbox.getState().refreshList()
    await useInbox.getState().refreshList()
    releaseOld([mk('a', false)])
    await older
    expect(useInbox.getState().messages[0].read_at).toBeTruthy()
    expect(useInbox.getState().loading).toBe(false)
  })
  it('拉的时候本地点开了一封:旧快照不落地,再拉一次', async () => {
    useInbox.setState({ messages: [mk('b', false)], archived: [] })
    h.list.mockReset()
    let release!: (v: unknown) => void
    h.list.mockImplementationOnce(() => new Promise((r) => { release = r }))
    h.list.mockResolvedValueOnce([mk('b', true)])
    const p = useInbox.getState().refreshList()
    useInbox.getState().select('b') // 乐观已读
    release([mk('b', false)]) // 这份是 PATCH 之前拉的
    await p
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(useInbox.getState().messages[0].read_at).toBeTruthy()
  })
})
