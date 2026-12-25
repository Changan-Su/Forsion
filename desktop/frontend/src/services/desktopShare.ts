/**
 * 桌面的共享 / 发布请求:经主进程代发(cloudvault:fetch),库编号写在每个请求的地址里。
 *
 * window.amadeusCollab 的同名动作在桌面上固定指向名下的默认库(Extend 的 collabCall 不收库编号),只有旧的整库镜像和
 * 条目同步能用。在线打开的库和完整同步的本机库一律走这里;代发通道不在就报错,不退回那条路 —— 会把默认库里同路径的另一份公开出去。
 */
import { flushAllScopes } from '@amadeus/store/pageStore'
import { HttpError } from '../../../../web/src/amadeus/cloudHttp'
import { createShareActions, shareApiError, type ShareActions, type ShareLocation } from '../../../../web/src/amadeus/shareActions'
import { createDesktopCloudTransport } from '../amadeus/desktopCloudTransport'
import { CHANNEL_MISSING, EXTEND_UNAVAILABLE, vaultSync } from '../sync/v2/client'
import type { ShareTargetStop } from '../sync/v2/types'

/** 不能建链接的原因。Extend 回的几种之外:mismatch = 云端那个位置已经是另一个文件;outdated = Extend 没有这个查询;failed = 没查成。 */
export type ShareStop = ShareTargetStop | 'mismatch' | 'outdated' | 'failed'
export class ShareStopError extends Error {
  readonly code = 'SHARE_STOP'
  constructor(readonly stop: ShareStop) { super(`share stopped: ${stop}`) }
}
export const shareStopOf = (e: unknown): ShareStop | null => (e instanceof ShareStopError ? e.stop : null)

export interface LocalShareTarget extends ShareLocation { fileId: string | null }

/** 本机库里这一篇在云端的位置。sync = 先在主进程里跑完一轮同步再查(建链接前)。查不准就抛 ShareStopError。 */
export async function locateLocal(root: string, path: string, sync = false): Promise<LocalShareTarget> {
  const r = await vaultSync.shareTarget({ root, path, ...(sync ? { sync } : {}) })
  if (!r.ok) throw new ShareStopError(r.error === CHANNEL_MISSING || r.error === EXTEND_UNAVAILABLE ? 'outdated' : 'failed')
  const v = r.value
  if (v?.state !== 'ready') throw new ShareStopError(v?.state ?? 'failed')
  // 缺编号不能当成「不用核对」
  if (!v.vaultId || !v.path || (v.fileId !== null && (typeof v.fileId !== 'string' || !v.fileId))) throw new ShareStopError('failed')
  return { vaultId: v.vaultId, path: v.path, fileId: v.fileId }
}

export interface DesktopShare {
  actions: ShareActions
  /** 建链接前那几步单独做一遍:存盘、同步、核对文件编号。对不上抛 ShareStopError。 */
  verify(): Promise<void>
}

/** locate = 读状态用的位置;create = 建链接用的位置,带 fileId 时先和云端那一行核对。
 *  账号代次钉在这一个实例上:换了账号以后它的请求都会被拒,onAccountChanged 通知调用方重建。 */
function desktopShare(locate: () => Promise<ShareLocation>, create: () => Promise<ShareLocation & { fileId?: string | null }>, onAccountChanged: () => void): DesktopShare {
  const port = window.tangu
  const transport = port?.cloudInvoke
    ? createDesktopCloudTransport({ cloudInvoke: port.cloudInvoke, onCloudVaultEvent: port.onCloudVaultEvent ?? (() => () => {}) }, new AbortController().signal, onAccountChanged)
    : null
  /** 链接的网址前缀先备好:界面拼地址是同步的。 */
  let based: Promise<string> | undefined
  const send = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    if (!transport) throw new ShareStopError('outdated')
    await (based ??= window.amadeusCollab?.linkBase?.().catch(() => '') ?? Promise.resolve(''))
    const [pathname, search = ''] = path.split('?')
    try {
      const reply = await transport.fetch(method, `/amadeus${pathname}`, { ...(search ? { query: Object.fromEntries(new URLSearchParams(search)) } : {}), ...(body === undefined ? {} : { json: body }) })
      if (reply.status < 200 || reply.status >= 300) throw shareApiError(reply.status, reply.json)
      return reply.json as T
    } catch (e) {
      throw e instanceof HttpError ? shareApiError(e.status, e.body) : e
    }
  }
  // 会改东西的请求要带账号代次,代次从第一个 GET 拿到。每次都从同一个库读一下:卡片开着时一般已经读过,代发那边不多请求。
  let pinned = false
  const call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    if (method !== 'GET' && !pinned) await send('GET', `${/^\/vaults\/[^/?]+/.exec(path)![0]}/shares`)
    const r = await send<T>(method, path, body)
    pinned = true
    return r
  }
  const locateForCreate = async (): Promise<ShareLocation> => {
    const at = await create()
    if (at.fileId === undefined) return at
    if (!at.fileId) throw new ShareStopError('stopped')
    let row: { id?: string }
    try { row = await call('GET', `/vaults/${encodeURIComponent(at.vaultId)}/file?path=${encodeURIComponent(at.path)}`) } catch (e) {
      if ((e as { status?: number }).status === 404) throw new ShareStopError('mismatch')
      throw e
    }
    if (row?.id !== at.fileId) throw new ShareStopError('mismatch')
    return at
  }
  return {
    actions: createShareActions({
      call, locate, locateForCreate,
      vault: () => Promise.reject(new Error('share: vault id is required')),
      viewPath: (path) => path,
      publishUrl: (token) => window.amadeusCollab?.publishUrl(token) ?? '',
    }),
    verify: async () => { await locateForCreate() },
  }
}

/** 在线打开的库:位置由在线库的桥给,和网页版同一套,不核文件编号。 */
export const onlineShare = (locate: () => Promise<ShareLocation>, onAccountChanged: () => void): DesktopShare => desktopShare(locate, locate, onAccountChanged)

/** 完整同步的本机库:读状态用查到的位置;建链接前先存盘、同步一轮,再查一次。 */
export const localShare = (root: string, path: string, at: ShareLocation, onAccountChanged: () => void): DesktopShare => desktopShare(
  async () => at,
  async () => { await flushAllScopes(true); return locateLocal(root, path, true) },
  onAccountChanged,
)
