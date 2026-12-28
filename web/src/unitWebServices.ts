import type { MarketCard } from '../../desktop/frontend/src/types'
import type { PluginAccount } from '../../desktop/frontend/src/amadeus/plugins/types'

/** Optional public Unit capabilities. The account transport owns identity and authorization. */
export interface UnitWebServices {
  accountOrigin?: string | null
  market?: boolean
  quota?: boolean
}

export function unitJsonReader(account: PluginAccount) {
  return async (path: string, init?: RequestInit) => {
    const response = await account.request(path, { ...init, signal: AbortSignal.timeout(15000) })
    return { status: response.status, json: await response.json().catch(() => null) }
  }
}

export const unitAccountQuota = (read: ReturnType<typeof unitJsonReader>) => () => read('/token-quota/my')

export function unitWebServices(read: ReturnType<typeof unitJsonReader>, services: UnitWebServices) {
  let center: string | null = null
  if (services.accountOrigin) {
    try {
      const url = new URL(services.accountOrigin)
      if (url.protocol === 'https:' && url.origin === services.accountOrigin) center = url.origin
    } catch { /* Invalid or incomplete origin: omit navigation. */ }
  }
  // A single request serves all category filters. Don't retain failed lookups or stale data across refreshes.
  type Catalog = { items: MarketCard[] }
  let pending: Promise<Catalog> | undefined
  const list = (): Promise<Catalog> => pending ??= read('/market/items?include=storefront&kinds=automation').then(({ status, json }) => {
    if (status !== 200 || !Array.isArray(json?.items)) throw Error('Market catalog unavailable')
    return json
  }).finally(() => { pending = undefined })
  return {
    ...(services.quota ? { accountQuota: unitAccountQuota(read) } : {}),
    ...(center ? {
      openAccountCenter: async (section?: string) => {
        const hash = section && /^[a-z0-9-]+$/i.test(section) ? '#' + section : ''
        window.open(center + '/account/' + hash, '_blank', 'noopener,noreferrer')
        return { ok: true }
      },
    } : {}),
    ...(services.market ? {
      marketBrowseOnly: true,
      marketList: async (type?: string) => {
        const { items } = await list()
        return { items: type ? items.filter(item => item.type === type) : items }
      },
      marketDetail: async (id: string) => {
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('Invalid market item')
        const { status, json } = await read('/market/items/' + id + '?kinds=automation')
        if (status !== 200 || !json || json.id !== id) throw Error('Market item unavailable')
        return json
      },
    } : {}),
  }
}
