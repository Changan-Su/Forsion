/**
 * 「让 Tangu 适配」主进程 ↔ 渲染层的几条新口的形状(后续小包 G-main,12-12)。实现在 electron/addonRebase.ts,桥在 preload.ts。
 *
 *  - stuck:作业的换上 / 换回记号(txn)因为摘要算不出而一直留着时,`addonsRebase.list()` 和 `onChanged` 的条目带
 *    `stuck: 'digest-unreadable'`(只在主进程内存里,不写进 job.json;下次启动重新判)。
 *  - releaseStuck(jobId):在这个文件夹的锁里再算一次摘要。算得出 → 照常收尾('resolved');仍算不出 → 清掉记号、作业标 dismissed
 *    ('released'),留底这一刻不删,按结束作业的清扫期限(REBASE_RELEASED_KEEP_DAYS 天)走。锁等不到 = 'busy'(排着的那一份轮到时什么都不做);
 *    作业没有记号 / 已不是因为摘要算不出而留着 = 'not-stuck';没有这个作业 / 出错 = 'unknown'。只收主窗。
 *  - pendingRecords / ackPendingRecords:商店同版本重装(重装前装着的正是本机适配过的那份)时,要写回渲染层的本机记录和重装作业
 *    同一份 job.json 落盘(与换目录的记号同一次写);渲染层写回后 ack 才清。见 AddonRebasePendingRecords。
 */

/** txn 一直留着的原因(只有这一种会给出路)。 */
export type AddonRebaseStuck = 'digest-unreadable'

export type AddonRebaseReleaseResult =
  | { ok: true; outcome: 'resolved' | 'released' }
  | { ok: false; reason: 'not-stuck' | 'busy' | 'unknown' }

/** released 之后留底还留几天(结束的作业的清扫期限,electron/addonRebase.ts REBASE_KEEP_DONE_MS;插件拓展开着时启动 / 换上后清扫)。 */
export const REBASE_RELEASED_KEEP_DAYS = 7

/**
 * 一条待写回的记录(商店同版本重装留底作业)。
 *  - records:要写回的本机记录原文(适配那次换上前的,key → 原文;null = 删掉这条);
 *  - since:重装开始那一刻渲染层拍的原文(installMarket 的 extra.addonRecords;拍不了 = null)。
 * 写法同 MarketModal 重装返回后那一步:`restoreAddonRebaseRecords(plugin, records, { reinstall: true, since: since ?? undefined })`,
 * 返回 true 再 `ackPendingRecords(jobId)`;false(有没写进去的)不 ack,下次启动再写。只在这条作业还是 swapped(没「退回重装前」)时给。
 */
export interface AddonRebasePendingRecords {
  jobId: string
  /** 拓展的运行身份(商店来的 = market-<条目 id>)。 */
  addonId: string
  records: Record<string, string | null>
  since: Record<string, string | null> | null
}

export type AddonRebaseAckResult = { ok: true } | { ok: false; reason: 'not-pending' | 'unknown' }
