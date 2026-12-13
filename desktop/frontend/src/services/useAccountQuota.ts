/**
 * 账号额度视图的 React 读法:宿主 IPC 读一次 + 订阅广播(转入 / 切账号后别处刷新)。
 * 首拉回来之前已经收到过广播 → 首拉那份是旧快照,丢掉。
 * null = 还没读到 / 宿主没这个接口 / 没登录 / 读失败 —— 一律当「不知道」,别当「没有后台额度」去下结论(仓规「读失败 ≠ 空」)。
 * 换号(resetAccountQuotaScope)→ 清成 null 并按新账号重读;旧账号的回包晚到丢掉(倍率上限别把 A 的带给 B)。
 */
import { useEffect, useState } from 'react'
import { weeklyResetTime, accountQuotaEpoch, subscribeAccountQuota, subscribeAccountQuotaScope, type AccountQuotaView } from './accountQuota'

export function useAccountQuota(enabled = true, weekly?: { settingsOpen: boolean }): AccountQuotaView | null {
  const [quota, setQuota] = useState<AccountQuotaView | null>(null)
  const watchWeek = !!weekly
  const paused = !!weekly?.settingsOpen
  const [scope, setScope] = useState(accountQuotaEpoch)
  useEffect(() => subscribeAccountQuotaScope(() => setScope(accountQuotaEpoch())), [])
  useEffect(() => {
    setQuota(null)
    if (!enabled || paused) return // 内嵌设置页关闭后重读，独立设置窗靠 focus。
    const epoch = accountQuotaEpoch()
    let revision = 0
    let timer: number | undefined
    const accept = (q: AccountQuotaView | null): void => {
      const reset = watchWeek ? weeklyResetTime(q?.weeklyResetAt)?.getTime() : undefined
      const wait = reset == null ? null : reset - Date.now()
      // 上周广播晚到，不能清掉本周数据或作废正等着的新读数。
      if (wait != null && wait <= 0) return
      ++revision
      window.clearTimeout(timer)
      setQuota(q)
      if (wait != null && wait < 2147483000) {
        timer = window.setTimeout(() => { setQuota(null); read() }, wait + 500)
      }
    }
    function read(): void {
      const request = ++revision
      void window.tangu?.accountQuota?.().then((r) => {
        if (request !== revision || epoch !== accountQuotaEpoch()) return
        if (r?.status === 200 && r.json) accept(r.json)
        else if (watchWeek) accept(null)
      }).catch(() => {
        if (watchWeek && request === revision && epoch === accountQuotaEpoch()) accept(null)
      })
    }
    const off = subscribeAccountQuota(accept)
    read()
    if (watchWeek) {
      window.addEventListener('focus', read)
      window.addEventListener('online', read)
    }
    return () => {
      ++revision
      off()
      window.clearTimeout(timer)
      window.removeEventListener('focus', read)
      window.removeEventListener('online', read)
    }
  }, [enabled, scope, watchWeek, paused])
  if (watchWeek && (!enabled || paused)) return null
  return quota
}

/** 后台额度实际计入的那个模型(服务端扣费同一口径:muse / automation 标签 × 这个模型);不知道 / 服务端没配 = ''。 */
export function backgroundQuotaModel(quota: AccountQuotaView | null): string {
  return quota?.background?.modelId || ''
}
