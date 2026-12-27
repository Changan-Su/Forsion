/**
 * 共享和发布的动作(分享卡、状态标记、多维表发布页用的那几个)。网页版和桌面共用:
 * 网页版直接带令牌请求(cloudCollab.ts),桌面经主进程代发(desktop/frontend/src/services/desktopShare.ts)。
 * 每个请求都写明库编号;建链接的三个动作各自定位一次,读状态和建链接可以用不同的定位。
 */
import type { AmadeusFormSettings, AmadeusPageShare, AmadeusViewPublish } from '@/types'

export type Collab = NonNullable<Window['amadeusCollab']>
export type ShareActions = Required<Pick<Collab,
  'pageShare' | 'createPageShare' | 'updatePageShare' | 'revokePageShare' | 'revokePageShareIn' | 'setParticipantRole' | 'removeParticipant' | 'relatedItems' | 'setShareItem' |
  'publishes' | 'createPublish' | 'revokePublish' | 'revokePublishIn' | 'viewPublishes' | 'publishView' | 'revokeViewPublish' | 'updateViewPublish'>>
export interface ShareLocation { vaultId: string; path: string }

export interface ShareActionDeps {
  /** path 以 `/vaults/…` 开头,可以带查询串;非 2xx 要抛 shareApiError。 */
  call<T>(method: string, path: string, body?: unknown): Promise<T>
  locate(path: string): Promise<ShareLocation>
  /** 建链接用的定位;不给就用 locate。 */
  locateForCreate?(path: string): Promise<ShareLocation>
  /** 调用方没给库编号时用哪个库。 */
  vault(): Promise<string>
  /** 服务端路径 → 界面显示的路径。 */
  viewPath(path: string, vaultId: string): string
  publishUrl(token: string): string
}

/** 服务端的错误:界面按 status(404 = 云端没有)和 code(QUOTA、STALE…)分支。 */
export function shareApiError(status: number, body: unknown): Error & { status?: number; code?: string } {
  const b = body as { detail?: unknown; code?: string } | null
  const err = new Error(typeof b?.detail === 'string' && b.detail ? b.detail : `http ${status}`) as Error & { status?: number; code?: string }
  err.status = status
  err.code = b?.code
  return err
}

const seg = encodeURIComponent

export function createShareActions(deps: ShareActionDeps): ShareActions {
  const { call, locate, vault } = deps
  const locateForCreate = deps.locateForCreate ?? locate
  return {
    pageShare: async (path) => {
      const target = await locate(path)
      const result = await call<{ share: AmadeusPageShare | null; quota: { collab: number; publish: number } }>('GET', `/vaults/${seg(target.vaultId)}/page-shares?path=${seg(target.path)}`)
      return { ...result, share: result.share && { ...result.share, vaultId: target.vaultId } }
    },
    createPageShare: async (path, opts) => {
      const target = await locateForCreate(path)
      const share = await call<AmadeusPageShare>('POST', `/vaults/${seg(target.vaultId)}/page-shares`, { path: target.path, ...opts })
      return { ...share, vaultId: target.vaultId }
    },
    updatePageShare: async (id, patch, vaultId) => call('PATCH', `/vaults/${seg(vaultId ?? await vault())}/page-shares/${seg(id)}`, patch),
    revokePageShare: async (id) => { await call('DELETE', `/vaults/${seg(await vault())}/page-shares/${seg(id)}`) },
    setParticipantRole: async (id, userId, role, vaultId) => {
      await call('PATCH', `/vaults/${seg(vaultId ?? await vault())}/page-shares/${seg(id)}/members/${seg(userId)}`, { role })
    },
    removeParticipant: async (id, userId, vaultId) => {
      await call('DELETE', `/vaults/${seg(vaultId ?? await vault())}/page-shares/${seg(id)}/members/${seg(userId)}`)
    },
    relatedItems: async (id, vaultId) => {
      const v = vaultId ?? await vault()
      const r = await call<{ items: Array<{ path: string; title: string; kind: 'page' | 'file'; included: boolean }>; subpages: number }>('GET', `/vaults/${seg(v)}/page-shares/${seg(id)}/related`)
      return { ...r, items: (r.items || []).map((it) => ({ ...it, vaultId: v, displayPath: deps.viewPath(it.path, v) })) }
    },
    setShareItem: async (id, path, included, vaultId) => {
      await call('POST', `/vaults/${seg(vaultId ?? await vault())}/page-shares/${seg(id)}/items`, { path, included })
    },
    // ── 发布(公开链接)──
    publishes: async (path) => {
      const target = path ? await locate(path) : undefined
      const vaultId = target?.vaultId ?? await vault()
      const r = await call<{ shares: Array<{ token: string; mode: string; path: string; createdAt: string }>; quota: { collab: number; publish: number } }>('GET', `/vaults/${seg(vaultId)}/shares`)
      return { ...r, shares: r.shares.map((share) => ({ ...share, vaultId })), target }
    },
    createPublish: async (mode, path) => {
      const target = await locateForCreate(path)
      const r = await call<{ token: string; mode: string; path: string }>('POST', `/vaults/${seg(target.vaultId)}/shares`, { mode, path: target.path })
      return { ...r, url: deps.publishUrl(r.token) }
    },
    revokePublish: async (token) => { await call('DELETE', `/vaults/${seg(await vault())}/shares/${seg(token)}`) },
    // ── 多维表按视图发布 ──
    viewPublishes: async (path) => {
      const target = await locate(path)
      const r = await call<{ publishes: AmadeusViewPublish[]; quota: { collab: number; publish: number }; used: number }>('GET', `/vaults/${seg(target.vaultId)}/view-publishes?path=${seg(target.path)}`)
      return { ...r, publishes: r.publishes.map((p) => ({ ...p, vaultId: target.vaultId })) }
    },
    publishView: async (path, viewId, guard) => {
      const target = await locateForCreate(path)
      return { ...await call<AmadeusViewPublish>('POST', `/vaults/${seg(target.vaultId)}/view-publishes`, { path: target.path, viewId, guard }), vaultId: target.vaultId }
    },
    revokeViewPublish: async (token, vaultId) => {
      await call('DELETE', `/vaults/${seg(vaultId ?? await vault())}/view-publishes/${seg(token)}`)
    },
    updateViewPublish: async (token, patch: Partial<AmadeusFormSettings>, vaultId) => {
      const v = vaultId ?? await vault()
      return { ...await call<AmadeusViewPublish>('PATCH', `/vaults/${seg(v)}/view-publishes/${seg(token)}`, patch), vaultId: v }
    },
    // Public View 跨库撤销:必须显式带 vaultId —— 上面两个默认变体只作用于当前 vault,
    // 拿别的库的 token 去撤会零行更新还假成功(desktop ipc.ts 同款注释)。
    revokePublishIn: async (vaultId, token) => { await call('DELETE', `/vaults/${seg(vaultId)}/shares/${seg(token)}`) },
    revokePageShareIn: async (vaultId, id) => { await call('DELETE', `/vaults/${seg(vaultId)}/page-shares/${seg(id)}`) },
  }
}
