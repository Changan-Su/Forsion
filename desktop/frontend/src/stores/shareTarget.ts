/**
 * 眼前这一篇能不能共享 / 发布,对着云端的哪一份。分享卡、标题栏状态、多维表发布页、问卷编辑页都用它。
 *
 *  - 桌面在线打开的库:位置由在线库的桥给(cloudBridge.ts activeCloudFileLocation)。
 *  - 桌面完整同步的本机库:位置由 Extend 从同步账里查(vaultsync:shareTarget)。旧注册表里可能还留着接手前的路径,不读它。
 *  - 其余(网页、手机、桌面上旧的条目同步和整库镜像):按旧注册表翻路径,动作用 window.amadeusCollab。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { activeCloudFileLocation } from '../../../../web/src/amadeus/cloudBridge'
import type { ShareActions } from '../../../../web/src/amadeus/shareActions'
import { localShare, locateLocal, onlineShare, shareStopOf, type LocalShareTarget, type ShareStop } from '../services/desktopShare'
import { useSyncMode } from '../sync/v2/mode'
import type { VaultSyncStatus } from '../sync/v2/types'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import { cloudPathFor, useEntrySync } from './entrySyncStore'
import { useSharedVault } from './sharedVaultStore'

/** 分享界面要的动作。旧 Extend / 旧服务端缺按视图发布的那几个。 */
export type ShareApi = Omit<ShareActions, 'viewPublishes' | 'publishView' | 'revokeViewPublish' | 'updateViewPublish' | 'relatedItems'>
  & Partial<Pick<ShareActions, 'viewPublishes' | 'publishView' | 'revokeViewPublish' | 'updateViewPublish' | 'relatedItems'>>
export type ShareTarget =
  | { kind: 'checking' }
  /** path 是服务端路径(旧路线上是翻出来的云端路径)。verify 只有本机库有,见 DesktopShare。 */
  | { kind: 'ready'; vaultId?: string; path: string; api: ShareApi; verify?: () => Promise<void> }
  /** legacy = 旧路线上没有云端那份。 */
  | { kind: 'stopped'; why: ShareStop | 'legacy' }

const RECHECK_MS = 4000
const CHECKING: ShareTarget = { kind: 'checking' }

/** 这里给不给分享入口:有云服务组件,眼前又不是别人共享来的在线库(只有库的主人能共享和发布)。 */
export function useCanShare(): boolean {
  const online = usePageStore((s) => s.onlineVault)
  const received = useSharedVault((s) => s.onlineReceived)
  return !!window.amadeusCollab && !(online && received?.ref === online)
}

/** 绑定的状态变了、或又跑完一轮,就值得重查一次。 */
const signatureOf = (st: VaultSyncStatus | null): string => JSON.stringify((st?.bindings ?? []).map((b) =>
  [b.id, b.enabled, b.paused, b.state, b.firstRound, b.status?.held, b.status?.reason, b.status?.errorScope, b.lastRound?.endedAt]))

/** localPath 给空串 = 不查(没有打开文件)。recheck 立即重查一次。 */
export function useShareTarget(localPath: string): { target: ShareTarget; recheck: () => void } {
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const vault = usePageStore(vaultKindOf)
  const online = usePageStore((s) => s.onlineVault ?? null)
  const vaults = useEntrySync((s) => s.vaults)
  const mode = useSyncMode((s) => s.mode)
  const modeError = useSyncMode((s) => s.error)
  // 桌面启动头几秒还没问出同步模式:这时按旧注册表翻路径,可能翻出接手前的位置
  const asking = vault === 'local' && !online && (mode === 'unknown' || mode === 'unreadable') && typeof window.tangu?.cloudInvoke === 'function'
  const via = online ? 'online' : vault === 'local' && mode === 'full' ? 'local' : null
  const signature = useVaultSyncRaw((s) => (via === 'local' ? signatureOf(s.v2) : ''))
  const key = JSON.stringify([via, online ? [online.account, online.libraryId] : vaultRoot, localPath])
  const [found, setFound] = useState<{ key: string; target: ShareTarget; fileId?: string | null }>({ key, target: CHECKING })
  const [round, setRound] = useState(0)
  const recheck = useCallback(() => setRound((n) => n + 1), [])
  const reset = useRef(false)

  useEffect(() => {
    if (!via || !localPath) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const accountChanged = (): void => { reset.current = true; recheck() }
    const settle = (target: ShareTarget, fileId?: string | null): void => {
      if (!live) return
      const fresh = reset.current
      reset.current = false
      setFound((prev) => {
        const kept = !fresh && prev.key === key && prev.target.kind === 'ready' ? prev.target : null
        // 位置没变就留着原来那份(换一份会让分享卡重读);一轮同步正在跑时查不准,先前查到的照用 —— 建链接前还会再查一次
        if (kept && (target.kind === 'ready' ? target.vaultId === kept.vaultId && target.path === kept.path && fileId === prev.fileId : target.kind === 'stopped' && target.why === 'syncing')) return prev
        return { key, target, fileId }
      })
      if (target.kind === 'stopped' && target.why === 'syncing') timer = setTimeout(recheck, RECHECK_MS)
    }
    const find = via === 'online'
      ? activeCloudFileLocation(localPath).then((at) => settle({ kind: 'ready', ...at, api: onlineShare(() => activeCloudFileLocation(localPath), accountChanged).actions }))
      : locateLocal(vaultRoot!, localPath).then((at: LocalShareTarget) => {
        const share = localShare(vaultRoot!, localPath, { vaultId: at.vaultId, path: at.path }, accountChanged)
        settle({ kind: 'ready', vaultId: at.vaultId, path: at.path, api: share.actions, verify: share.verify }, at.fileId)
      })
    find.catch((e) => settle({ kind: 'stopped', why: shareStopOf(e) ?? 'failed' }))
    return () => { live = false; if (timer) clearTimeout(timer) }
  }, [key, signature, round]) // eslint-disable-line react-hooks/exhaustive-deps -- key 含 via、库和路径

  if (via) return { target: !localPath || found.key !== key ? CHECKING : found.target, recheck }
  if (asking) return { target: mode === 'unreadable' ? { kind: 'stopped', why: 'stopped' } : modeError ? { kind: 'stopped', why: 'failed' } : CHECKING, recheck }
  const path = localPath ? cloudPathFor(vaults, vaultRoot, vault, localPath) : null
  const api = window.amadeusCollab
  return { target: path && api ? { kind: 'ready', path, api } : { kind: 'stopped', why: 'legacy' }, recheck }
}
