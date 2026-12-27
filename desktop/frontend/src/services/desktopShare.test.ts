// @vitest-environment happy-dom
/** 桌面分享请求:发到哪个库、哪个路径、建链接前核没核对。云端是一份内存清单,默认库里总放着一份同路径的文件。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ShareTargetResult } from '../sync/v2/types'

const { log, flush } = vi.hoisted(() => ({ log: [] as string[], flush: vi.fn() }))
vi.mock('@amadeus/store/pageStore', () => ({ flushAllScopes: flush }))
const { localShare, locateLocal, onlineShare, shareStopOf } = await import('./desktopShare')

type Reply = { status: number; json: unknown; accountGeneration?: string; error?: string }
let answer: ShareTargetResult | 'missing' | 'error'
let ids: Record<string, string>
let respond: (method: string, path: string, init: { query?: Record<string, string>; json?: Record<string, unknown> }) => Reply | undefined
let generation = 'g1'
const legacy = vi.fn(async () => { throw new Error('legacy collab must not be called') })
const accountChanged = vi.fn()
const cloudInvoke = vi.fn(async (channel: string, ...args: unknown[]) => {
  if (channel === 'vaultsync:shareTarget') {
    log.push((args[0] as { sync?: boolean }).sync ? 'sync' : 'peek')
    if (answer === 'missing') throw new Error("not a Forsion Extend channel: vaultsync:shareTarget")
    return answer === 'error' ? { ok: false, error: 'compat_mode' } : { ok: true, value: answer }
  }
  const [method, path, init] = args as [string, string, { query?: Record<string, string>; json?: Record<string, unknown>; accountGeneration?: string }]
  log.push(`${method} ${path}`)
  if (init.accountGeneration !== undefined && init.accountGeneration !== generation) return { status: 409, json: { code: 'ACCOUNT_CHANGED' }, error: 'account_changed', accountGeneration: generation }
  if (method !== 'GET' && init.accountGeneration === undefined) return { status: 0, json: null, error: 'generation_required', accountGeneration: generation }
  const own = respond(method, path, init)
  if (own) return { accountGeneration: generation, ...own }
  if (path.endsWith('/file')) { const id = ids[`${path.split('/')[3]}:${init.query!.path}`]; return id ? { status: 200, json: { id }, accountGeneration: generation } : { status: 404, json: { detail: 'file not found' }, accountGeneration: generation } }
  return { status: 200, json: { token: 'tok', path: init.json?.path, shares: [], publishes: [] }, accountGeneration: generation }
})
beforeEach(() => {
  log.length = 0; generation = 'g1'; respond = () => undefined
  ids = { 'v2:Folder/A.md': 'file-1', 'default:A.md': 'file-default', 'default:Folder/A.md': 'file-default-2' }
  answer = { state: 'ready', vaultId: 'v2', path: 'Folder/A.md', fileId: 'file-1' }
  flush.mockReset().mockImplementation(async () => { log.push('flush') })
  window.tangu = { cloudInvoke } as never
  window.amadeusCollab = new Proxy({ publishUrl: (t: string) => `https://x.test/share/${t}` }, { get: (o, k) => (k in o ? o[k as never] : k === 'linkBase' ? undefined : legacy) }) as never
})
afterEach(() => { delete (window as { tangu?: unknown }).tangu; delete window.amadeusCollab; expect(legacy).not.toHaveBeenCalled() })

const AT = { vaultId: 'v2', path: 'Folder/A.md' }
const local = () => localShare('/lib', 'A.md', AT, accountChanged).actions
const stopOf = (p: Promise<unknown>) => p.then(() => 'made', (e) => shareStopOf(e) ?? e)

it('本机库建链接:先存盘,再同步并查,核对文件编号以后才建,发到查到的那个库', async () => {
  const made = await local().createPublish('page', 'whatever the caller shows')
  expect(log).toEqual(['flush', 'sync', 'GET /amadeus/vaults/v2/file', 'POST /amadeus/vaults/v2/shares'])
  expect(cloudInvoke.mock.lastCall![3]).toMatchObject({ json: { mode: 'page', path: 'Folder/A.md' }, accountGeneration: 'g1' })
  expect(made.url).toBe('https://x.test/share/tok')
})
it('共享和按视图发布走同一套核对', async () => {
  await local().createPageShare('', { role: 'editor' })
  await local().publishView('', 'view-1', 'guard-1')
  expect(log.filter((l) => l.startsWith('POST'))).toEqual(['POST /amadeus/vaults/v2/page-shares', 'POST /amadeus/vaults/v2/view-publishes'])
  expect(cloudInvoke.mock.lastCall![3]).toMatchObject({ json: { path: 'Folder/A.md', viewId: 'view-1', guard: 'guard-1' } })
  expect(log.filter((l) => l === 'sync')).toHaveLength(2)
})
it('云端那个位置是另一个文件、文件不在了、还没有编号:不建', async () => {
  ids['v2:Folder/A.md'] = 'file-other'
  expect(await stopOf(local().createPublish('page', ''))).toBe('mismatch')
  delete ids['v2:Folder/A.md']
  expect(await stopOf(local().createPageShare('', {}))).toBe('mismatch')
  answer = { state: 'ready', ...AT, fileId: null }
  expect(await stopOf(local().publishView('', 'v'))).toBe('stopped')
  expect(log.some((l) => l.startsWith('POST'))).toBe(false)
})
it('回复里没有文件编号或形状不对:不当成不用核对,不建', async () => {
  for (const fileId of [undefined, '', 7]) {
    answer = { state: 'ready', ...AT, fileId } as never
    expect(await stopOf(local().createPublish('page', ''))).toBe('failed')
  }
  expect(log.some((l) => l.startsWith('POST'))).toBe(false)
})
it('每种停手原因都不建;Extend 没有这个查询时提示更新,不退回默认库', async () => {
  for (const state of ['not-synced', 'remote', 'stopped', 'syncing', 'held'] as const) {
    answer = { state }
    expect(await stopOf(local().createPublish('page', ''))).toBe(state)
  }
  answer = 'missing'
  expect(await stopOf(local().createPublish('page', ''))).toBe('outdated')
  answer = 'error'
  expect(await stopOf(local().createPublish('page', ''))).toBe('failed')
  expect(log.filter((l) => l.includes('/amadeus/'))).toEqual([])
})
it('存盘失败就不建', async () => {
  flush.mockRejectedValueOnce(new Error('disk full'))
  expect(await stopOf(local().createPublish('page', ''))).toMatchObject({ message: 'disk full' })
  expect(log).toEqual([])
})
it('读状态不触发同步也不存盘;停用、改权限用记录里的库编号', async () => {
  const s = local()
  await s.pageShare('A.md'); await s.publishes('A.md'); await s.viewPublishes('A.md')
  await s.updatePageShare('id', { role: 'viewer' }, 'made-in'); await s.setParticipantRole('id', 'u', 'viewer', 'made-in'); await s.removeParticipant('id', 'u', 'made-in')
  await s.setShareItem('id', 'x.md', true, 'made-in'); await s.revokePageShareIn('made-in', 'id'); await s.revokePublishIn('made-in', 'tok'); await s.revokeViewPublish('tok', 'made-in')
  expect(log).toEqual(['GET /amadeus/vaults/v2/page-shares', 'GET /amadeus/vaults/v2/shares', 'GET /amadeus/vaults/v2/view-publishes',
    'PATCH /amadeus/vaults/made-in/page-shares/id', 'PATCH /amadeus/vaults/made-in/page-shares/id/members/u', 'DELETE /amadeus/vaults/made-in/page-shares/id/members/u',
    'POST /amadeus/vaults/made-in/page-shares/id/items', 'DELETE /amadeus/vaults/made-in/page-shares/id', 'DELETE /amadeus/vaults/made-in/shares/tok', 'DELETE /amadeus/vaults/made-in/view-publishes/tok'])
})
it('没给库编号的改动直接拒绝,一个请求都不发', async () => {
  const s = local()
  for (const p of [s.revokePublish('tok'), s.revokePageShare('id'), s.updatePageShare('id', {}), s.revokeViewPublish('tok')]) await expect(p).rejects.toThrow('vault id is required')
  expect(log).toEqual([])
})
it('第一个请求就是改动时先读一次拿到账号代次', async () => {
  await local().revokePublishIn('v2', 'tok')
  expect(log).toEqual(['GET /amadeus/vaults/v2/shares', 'DELETE /amadeus/vaults/v2/shares/tok'])
})
it('卡片开着时换了账号:之后的请求都被拒,通知重建', async () => {
  const s = local()
  await s.pageShare('')
  generation = 'g2'
  await expect(s.revokePublishIn('v2', 'tok')).rejects.toMatchObject({ status: 409, code: 'ACCOUNT_CHANGED' })
  await expect(s.createPublish('page', '')).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(accountChanged).toHaveBeenCalled()
  expect(log.some((l) => l.startsWith('POST'))).toBe(false)
})
it('服务端的错误带着 status、code 和说明,和网页版一样', async () => {
  respond = (method) => (method === 'POST' ? { status: 402, json: { code: 'QUOTA', detail: '已达上限' } } : undefined)
  await expect(local().createPublish('page', '')).rejects.toMatchObject({ status: 402, code: 'QUOTA', message: '已达上限' })
})
it('在线库:按桥给的位置发,每次重新定位;不核编号、不碰本机同步', async () => {
  let at = { vaultId: 'v2', path: 'Folder/A.md' }
  const s = onlineShare(async () => at, accountChanged).actions
  await s.pageShare('')
  at = { vaultId: 'split', path: 'A.md' }
  await s.createPublish('page', '')
  expect(log).toEqual(['GET /amadeus/vaults/v2/page-shares', 'POST /amadeus/vaults/split/shares'])
  expect(cloudInvoke.mock.lastCall![3]).toMatchObject({ json: { path: 'A.md' } })
  expect(flush).not.toHaveBeenCalled()
})
it('只看状态的查询不带 sync', async () => {
  expect(await locateLocal('/lib', 'A.md')).toEqual({ ...AT, fileId: 'file-1' })
  expect(log).toEqual(['peek'])
})
