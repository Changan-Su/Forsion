/**
 * 「让 Tangu 适配」(插件拓展第 2 期第 6 步)渲染层里谁都能读的那一半:作业列表、换上过的拓展、按钮该不该出、把动作交给主窗。
 *
 * 作业的事实在主进程(electron/addonRebase.ts,`<home>/addon-rebase/<作业>/job.json`);这里只是镜像(list + onChanged)。
 * 编排(开会话、盯会话、发信、换上 / 换回)只在主窗(rebase.ts);设置窗点的按钮经 `requestMainAction('addon-rebase')` 交过去。
 * 开关关着:不读、不订阅、不出按钮。
 */
import { create } from 'zustand'
import type { AmadeusPlugin } from '../types'
import { isAdapterAddon } from './adapter'
import { addonsEnabled } from './flag'
import { restoreAddonRebaseRecords, type AddonStatus } from './control'
import type { AddonRebasePendingRecords, AddonRebaseStuck } from '../../../../../shared/addonRebaseIpc'
import type { AddonRebaseChanges, AddonRebaseHook } from '../../../../../../tangu-agent/src/contracts/addonRebase'

export type RebasePhase =
  | 'running' | 'waiting-approval' | 'verifying' | 'ready' | 'failed' | 'interrupted' | 'void' | 'expired' | 'swapped' | 'restored' | 'dismissed'
export type RebaseReason = 'mismatch' | 'data-changed' | 'sample-failed' | 'partial' | 'confirm'

/** 主进程作业(electron/addonRebase.ts RebaseJob)的镜像;只用到的几项。 */
export interface RebaseJobView {
  id: string
  addon: { id: string; packageId: string; name: string; version: string }
  source: { kind: 'dev' | 'plain' | 'market'; dir: string; folder?: string }
  copyDir: string
  installedDigest?: string
  bases: { id: string; version: string; dir: string; changelog?: string; entryHash?: string }[]
  reason: RebaseReason
  createdAt: number
  updatedAt: number
  phase: RebasePhase
  origin?: 'store-reinstall'
  stuck?: AddonRebaseStuck
  sessionId?: string
  failure?: { code: string; detail?: string; tangu?: string }
  verify?: {
    copyDigest?: string
    at: number
    pass: boolean
    problems: { key: string; detail: string }[]
    samples: { source: 'installed' | 'copy' | 'none'; result: 'passed' | 'failed' | 'unrunnable' | 'none'; detail?: string; cases?: number }
    changes: AddonRebaseChanges
    check: { hooks: (AddonRebaseHook & { status: string })[] } | null
  }
  swap?: { at: number; storeOrigin?: { version: string; digest: string }; backupPruned?: boolean }
  inbox: string[]
  noticed?: string
  reverify?: boolean
}

export interface RebaseSwappedInfo {
  jobId: string
  kind: 'dev' | 'plain' | 'market'
  at: number
  /** 当前文件夹就是换上的那份(摘要相同;算不出来也算)。 */
  adapted: boolean
  canRestore: boolean
  storeOrigin?: { version: string; digest: string }
  /** 商店重装时留的底(不是适配):canRestore = 能「退回重装前」。 */
  reinstalled?: boolean
}

export const REBASE_ACTIVE: readonly RebasePhase[] = ['running', 'waiting-approval', 'verifying']

export const useAddonRebase = create<{ jobs: RebaseJobView[]; swapped: Record<string, RebaseSwappedInfo> }>(() => ({ jobs: [], swapped: {} }))

type Bridge = NonNullable<NonNullable<Window['tangu']>['addonsRebase']>
export function rebaseBridge(): Bridge | undefined {
  try { return typeof window !== 'undefined' ? window.tangu?.addonsRebase : undefined } catch { return undefined }
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** 主进程来的列表:形状不像的条目丢掉(不当空列表写回任何地方,只是不显示)。 */
export function normalizeRebaseJobs(raw: unknown): RebaseJobView[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((j): j is RebaseJobView => isObj(j) && typeof j.id === 'string' && isObj(j.addon) && typeof (j.addon as { id?: unknown }).id === 'string'
    && typeof j.phase === 'string' && Array.isArray(j.inbox) && isObj(j.source) && typeof j.copyDir === 'string')
}

function normalizeSwapped(raw: unknown): Record<string, RebaseSwappedInfo> {
  if (!isObj(raw)) return {}
  const out: Record<string, RebaseSwappedInfo> = {}
  for (const [k, v] of Object.entries(raw)) if (isObj(v) && typeof v.jobId === 'string' && typeof v.adapted === 'boolean') out[k] = v as unknown as RebaseSwappedInfo
  return out
}

let synced = false
let swappedSeq = 0

export async function refreshAddonRebaseSwapped(): Promise<void> {
  const b = rebaseBridge()
  if (!b) return
  const seq = ++swappedSeq
  const next = normalizeSwapped(await b.swapped().catch(() => null))
  if (seq === swappedSeq) useAddonRebase.setState({ swapped: next })
}

/** 每个窗口:开关开着、有这座桥时镜像一份作业列表。重复调用无事。 */
export function startAddonRebaseSync(): void {
  if (synced || !addonsEnabled()) return
  const b = rebaseBridge()
  if (!b) return
  synced = true
  void b.list().then((raw) => useAddonRebase.setState({ jobs: normalizeRebaseJobs(raw) })).catch(() => {})
  b.onChanged((raw) => { useAddonRebase.setState({ jobs: normalizeRebaseJobs(raw) }); void refreshAddonRebaseSwapped() })
  void refreshAddonRebaseSwapped()
  // 磁盘上的插件变了(商店更新换掉了换上的那份、手动重装):「本机适配过」重算
  window.tangu?.onMainAction?.((action) => { if (action === 'extensions-changed') void refreshAddonRebaseSwapped() })
}

/** 这个拓展最近的那个作业(不含「不要」了的)。 */
export function addonRebaseJob(addonId: string, jobs = useAddonRebase.getState().jobs): RebaseJobView | undefined {
  return jobs.filter((j) => j.addon.id === addonId && j.phase !== 'dismissed').sort((a, b) => b.createdAt - a.createdAt)[0]
}

/** 这个拓展正在适配的作业(同一时刻最多一个)。 */
export function addonRebaseActive(addonId: string, jobs = useAddonRebase.getState().jobs): RebaseJobView | undefined {
  return jobs.find((j) => j.addon.id === addonId && REBASE_ACTIVE.includes(j.phase))
}

/** 换上过、此刻还是换上的那份(「本机适配过」那枚标记;回到原样 / 被商店新版换掉了就没有)。 */
export function addonRebaseSwapped(addonId: string): RebaseSwappedInfo | undefined {
  const s = useAddonRebase.getState().swapped[addonId]
  return s?.adapted ? s : undefined
}

/** 商店来源的拓展换上本机适配的那份之前,原来的商店版本和包摘要(C5 要的出口;记在宿主侧、不在包目录)。
 *  没换上过 / 读不出来 → undefined。adapted = 此刻文件夹还是本机适配的那份。 */
export function addonStoreOrigin(addonId: string): { version: string; digest: string; adapted: boolean } | undefined {
  const s = useAddonRebase.getState().swapped[addonId]
  return s?.storeOrigin ? { ...s.storeOrigin, adapted: s.adapted } : undefined
}

/** 「让 Tangu 适配」该不该出、出的话按哪种原因:「已暂停 · 没对上」「数据格式变了 · 等你确认」「已暂停 · 样例没过」,
 *  适配拓展「少一处」里有一边必需的没对上;setup 里读数据被停而整个加载失败的也算数据格式变了。
 *  宿主自己的拓展(内置)、没有安装目录的不给。 */
export function addonRebaseReason(a: AmadeusPlugin, s: Pick<AddonStatus, 'state' | 'mismatched' | 'dataChanges'>): RebaseReason | null {
  if (!a.extends?.length || a.builtin || (!a.dev && !a.dir)) return null
  switch (s.state) {
    case 'confirm': return a.deep ? 'confirm' : null
    case 'mismatch': return 'mismatch'
    case 'data-changed': return 'data-changed'
    case 'sample-failed': return 'sample-failed'
    case 'partial': return isAdapterAddon(a) && s.mismatched.required.length > 0 ? 'partial' : null
    case 'failed': return s.dataChanges?.length ? 'data-changed' : null
    default: return null
  }
}

export type AddonRebaseRequest =
  | { op: 'start'; addonId: string }
  | { op: 'cancel'; jobId: string }
  | { op: 'open'; jobId: string }
  | { op: 'restore' | 'release'; jobId: string }

/** 设置窗 / 主窗的按钮都走这里:主窗自己做,别的窗口交给主窗。 */
export function requestAddonRebase(req: AddonRebaseRequest): void {
  if (!addonsEnabled() || !rebaseBridge()) return
  void import('../../../windowKind').then(({ windowKind }) => {
    if (windowKind() === 'main' && !window.tangu?.sandbox) {
      void import('./rebase').then((m) => m.handleAddonRebaseRequest(req)).catch((e) => console.error('[amadeus] add-on rebase request failed', e))
    } else {
      window.tangu?.requestMainAction?.('addon-rebase', JSON.stringify(req))
    }
  })
}

/** 主窗收到的 `addon-rebase` 载荷 → 请求(不像就丢)。 */
export function parseAddonRebaseRequest(payload: string | undefined): AddonRebaseRequest | null {
  let v: unknown
  try { v = JSON.parse(payload || '') } catch { return null }
  if (!isObj(v)) return null
  const id = (x: unknown): string | null => (typeof x === 'string' && x.length > 0 && x.length <= 200 ? x : null)
  if (v.op === 'start' && id(v.addonId)) return { op: 'start', addonId: v.addonId as string }
  if ((v.op === 'cancel' || v.op === 'open' || v.op === 'restore' || v.op === 'release') && typeof v.jobId === 'string' && /^[a-f0-9]{16}$/.test(v.jobId)) return { op: v.op, jobId: v.jobId }
  return null
}

/** Store completion and startup share one synchronous restore + receipt. If the ack is lost, never replay over later choices. */
export async function applyReinstallRecords(plugin: AmadeusPlugin | undefined, row: AddonRebasePendingRecords): Promise<void> {
  const bridge = rebaseBridge()
  const key = `forsion.pluginAddons.reinstalled.v1.${row.jobId}`
  try {
    if (plugin && localStorage.getItem(key) !== row.jobId) {
      if (!restoreAddonRebaseRecords(plugin, row.records, { reinstall: true, since: row.since ?? undefined })) return
      localStorage.setItem(key, row.jobId)
    }
    const ack = await bridge?.ackPendingRecords?.(row.jobId)
    if (ack?.ok || ack?.reason === 'not-pending') localStorage.removeItem(key)
  } catch (e) { console.warn('[amadeus] add-on reinstall records still pending', e) }
}

/** An incomplete scan cannot confirm removal. Undo may also cancel a job while an earlier ACK is in flight. */
export async function recoverPendingAddonRecords(plugins: () => readonly AmadeusPlugin[], inventoryComplete: () => boolean): Promise<void> {
  const bridge = rebaseBridge()
  const rows = await bridge?.pendingRecords?.().catch(() => undefined)
  for (const { jobId } of rows ?? []) {
    const pending = await bridge?.pendingRecords?.().catch(() => undefined)
    const row = pending?.find((r) => r.jobId === jobId)
    if (!row) continue
    const plugin = plugins().find((p) => p.id === row.addonId)
    if (!plugin && !inventoryComplete()) continue
    await applyReinstallRecords(plugin, row)
  }
}
