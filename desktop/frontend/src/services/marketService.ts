/**
 * Forsion Market 渲染端服务:全部转发到主进程 IPC（浏览公开、安装走本地 fs，token 留主进程）。
 */
import { pluginKeepFailed } from '../amadeus/plugins/addons/failureText'
import { registerMessages, translate } from '../i18n'
import type { MarketCard, MarketDetail, MarketInstallProgress } from '../types'

registerMessages({
  'marketsvc.desktopOnly': { zh: '商店仅在桌面端可用', en: 'The store is only available on desktop' },
  'marketsvc.detailUnavailable': { zh: '这里看不了插件详情，请在 Forsion 桌面端的商店里打开', en: 'Plugin details aren’t available here. Open them in the store in Forsion for desktop.' },
  'marketsvc.resolveFailed': { zh: '没能从 Forsion 服务器拿到下载地址（{detail}）', en: 'Couldn’t get the download link from the Forsion server ({detail})' },
})

/** 商店的保留标签:这个包要用到电脑上才有的东西(本机程序、本机引擎、桌面浮窗…),手机上装了也用不了。
 *  走标签而不是新字段:线上条目有锁版本的、跟着仓库最新提交的、直接上传的三种,服务端并不是每种都读得到包里的
 *  manifest;标签是投稿时就能写、后台随时能改的现成元数据,老客户端把它当普通标签显示也说得通。
 *  包自己的 manifest `isDesktopOnly` 仍是手机端安装时的硬闸(mobileMarket),这枚标签只是让人在下载之前就知道。 */
export const DESKTOP_ONLY_TAG = 'desktop-only'
export const isDesktopOnlyItem = (item: Pick<MarketCard, 'tags'>): boolean => !!item.tags?.includes(DESKTOP_ONLY_TAG)
/** 保留标签 `entitlement:<name>`:用这个包要账号有对应权益。走标签的理由同上。只是一枚标记,不挡安装:闸在服务端,
 *  包的 manifest `requires.entitlement` 决定插件自己怎么引导。 */
const ENTITLEMENT_TAG = /^entitlement:([a-z0-9][a-z0-9-]{0,63})$/
export const itemEntitlement = (item: Pick<MarketCard, 'tags'>): string | null => {
  for (const tag of item.tags ?? []) {
    const hit = ENTITLEMENT_TAG.exec(tag)
    if (hit) return hit[1]
  }
  return null
}
export const isReservedMarketTag = (tag: string): boolean => tag === DESKTOP_ONLY_TAG || ENTITLEMENT_TAG.test(tag)

function bridge(): NonNullable<typeof window.tangu> {
  const t = window.tangu
  if (!t?.marketList) throw new Error(translate('marketsvc.desktopOnly'))
  return t
}

export const listMarket = (type?: string): Promise<MarketCard[]> =>
  bridge().marketList!(type).then((r) => r.items || [])

// 网页版的商店只有插件页与投稿(unitShim 不给 marketDetail):从对话里的商店卡片深链过来时说清楚,别抛 TypeError。
export const getMarketDetail = async (id: string): Promise<MarketDetail> => {
  const t = bridge()
  if (!t.marketDetail) throw new Error(translate('marketsvc.detailUnavailable'))
  return t.marketDetail(id)
}

// ipcRenderer.invoke 的拒绝会被 Electron 包成 "Error invoking remote method 'market:install': Error: …",原样上屏全是噪音。
// 主进程只给语言中立的原因码(`resolve: HTTP 502`、`github.com: timeout · …`),这里套上中英文案。
const unwrapIpcError = (e: unknown): never => {
  const msg = ((e as Error)?.message || String(e)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
  if (pluginKeepFailed(e)) throw Object.assign(new Error(translate('addonFail.pluginKeepFailed')), { raw: msg })
  const resolve = /^resolve: (.+)$/.exec(msg)
  // stage='resolve' = 卡在 Forsion 服务器这一步,界面据此不附「开代理 / 开镜像」那条 GitHub 网络指引(那会自相矛盾)。
  // raw = 主进程的原因码原文:遥测只拿它归类成枚举(telemetryInstall.ts),不往外发
  throw resolve ? Object.assign(new Error(translate('marketsvc.resolveFailed', { detail: resolve[1] })), { stage: 'resolve' as const, raw: msg }) : Object.assign(new Error(msg), { raw: msg })
}

/** `expect`: for store-source items, what the user saw and confirmed (main refuses if the catalog changed it since).
 *  `ack` = the scripts / audit warning the user confirmed for a source skill; main counts the package and refuses more
 *  (`install: confirm-needed scripts=N audit=0|1`, see confirmNeededOf in marketCollected.ts). */
export const installMarket = (id: string, version?: string, expect?: { type: string; commit?: string; ack?: { scripts: number; audit: boolean } }, extra?: { reviewSlot?: string; codeNotice?: boolean; createOnlySlug?: string; addonRecords?: Record<string, string | null> }): Promise<{ ok: boolean; path: string; type: string; slug: string; id?: string; addonKept?: { jobId: string; records: Record<string, string | null> | null; adapted: boolean } }> =>
  (extra ? bridge().marketInstall!(id, version, expect, extra) : expect ? bridge().marketInstall!(id, version, expect) : bridge().marketInstall!(id, version)).catch(unwrapIpcError)

/** 订阅安装进度(旧主进程没有这个事件 → 空退订,按钮退化成只转圈)。 */
export const onInstallProgress = (cb: (p: MarketInstallProgress) => void): (() => void) =>
  window.tangu?.onMarketInstallProgress?.(cb) ?? (() => {})

/** `id` = 插件的装载 id(目录名 slug 可以与它不同);只有插件两类给,老宿主不给。 */
export type InstalledItem = { slug: string; version: string | null; id?: string }
export const listInstalled = (): Promise<Record<string, InstalledItem[]>> =>
  window.tangu?.marketInstalled?.() ?? Promise.resolve({})

export function installedMarketItem(item: Pick<MarketCard, 'type' | 'installSlug'>, installed: Record<string, InstalledItem[]>): InstalledItem | undefined {
  const types = item.type === 'plugin' || item.type === 'amadeus-plugin' ? ['plugin', 'amadeus-plugin'] : [item.type]
  return types.flatMap(type => installed[type] || []).find(entry => entry.slug === item.installSlug)
}
