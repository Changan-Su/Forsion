/** 分享和发布作用在云端那份文件上,这里把当前库里的路径翻成云端路径。没有云端那份的返回 ''。
 *
 *  完整同步模式下本机库一律返回 '':它的云端身份是库绑定,旧注册表里可能还留着接手前的前缀,
 *  拿那个前缀去建链接,会对着另一份同路径的内容。 */
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { cloudPathFor, localPathFor, useEntrySync } from './entrySyncStore'
import { useSyncMode } from '../sync/v2/mode'

export function useSharePath(localPath: string): string {
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const kind = usePageStore(vaultKindOf)
  const vaults = useEntrySync((s) => s.vaults)
  const full = useSyncMode((s) => s.mode === 'full')
  return kind === 'local' && full ? '' : cloudPathFor(vaults, vaultRoot, kind, localPath) ?? ''
}
/** 反过来:云端路径在当前库里是哪个文件。 */
export function localOfShared(cloudPath: string): string | null {
  const s = usePageStore.getState(), kind = vaultKindOf(s)
  // 模式还没读到时也不认:这一轮跳过,下一轮再来
  return kind === 'local' && ['full', 'unknown', 'unreadable'].includes(useSyncMode.getState().mode) ? null : localPathFor(useEntrySync.getState().vaults, s.vaultRoot, kind, cloudPath)
}
