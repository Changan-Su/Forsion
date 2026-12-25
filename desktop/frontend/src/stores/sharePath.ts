/** 分享和发布作用在云端那份文件上,这里把当前库里的路径翻成云端路径。没有云端那份的返回 ''。
 *
 *  完整同步模式下本机库一律返回 '':它的云端身份是库绑定,旧注册表里可能还留着接手前的前缀,
 *  拿那个前缀去建链接,会对着另一份同路径的内容。桌面的在线智库也是 '':分享接口对着的是同步选中的那个库,不一定是它。 */
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { cloudPathFor, useEntrySync } from './entrySyncStore'
import { useSyncMode } from '../sync/v2/mode'

export function useSharePath(localPath: string): string {
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const kind = usePageStore(vaultKindOf)
  const vaults = useEntrySync((s) => s.vaults)
  const full = useSyncMode((s) => s.mode === 'full')
  const online = usePageStore((s) => !!s.onlineVault)
  return online || (kind === 'local' && full) ? '' : cloudPathFor(vaults, vaultRoot, kind, localPath) ?? ''
}
