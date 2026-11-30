import type { CloudTransport } from '../../../../web/src/amadeus/cloudTransport'
import { isSafeVaultPath } from '../deepLinkPlan'
import type { AmadeusSharedItem } from '../types'

/** The desktop relay supplies the vault-moves capability, so these are the server's current paths. */
export async function readDesktopReceivedShares(transport: CloudTransport): Promise<AmadeusSharedItem[]> {
  const result = await transport.fetch('GET', '/amadeus/shared-with-me', {})
  const items = (result.json as { items?: unknown } | null)?.items
  if (result.status !== 200 || !Array.isArray(items) || !items.every(isShare)) throw new Error('shared_list_unreadable')
  return items
}

function isShare(value: unknown): value is AmadeusSharedItem {
  const item = value as Partial<AmadeusSharedItem> | null
  return !!item && typeof item.vaultId === 'string' && !!item.vaultId
    && typeof item.path === 'string' && isSafeVaultPath(item.path)
    && typeof item.title === 'string' && typeof item.role === 'string'
    && (item.ownerName === null || typeof item.ownerName === 'string')
    && (item.shareId === undefined || typeof item.shareId === 'string')
    && (item.items === undefined || (Array.isArray(item.items) && item.items.every((p) => typeof p === 'string')))
}
