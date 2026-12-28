/** `ctx.app.mutateDb` 一次只修改一张表。桌面、手机本机库和云端库都支持按版本写入。
 *  宿主缺少 CAS 写口或版本票据时返回 `{ ok:false, error }`，不覆盖原文件。 */
import type { DbFile } from '@amadeus-shared/db/schema'
import { HUMAN_CAL, readHumanCal, writeHumanCalCas, type HumanCalMissingReason } from '../store/humanCalendarIo'

export interface MutateDbResult {
  ok: boolean
  /** 已用完重试次数，宿主仍拒绝写入。 */
  conflict?: boolean
  /** 宿主无法解析本次读取的文件，不把它传给回调。 */
  corrupt?: boolean
  error?: string
}

export interface MutateDbApi {
  readDatabase(pagePath: string, ref: string): Promise<{ status: 'ok'; path: string; data: DbFile; version?: string } | { status: 'corrupt' } | { status: 'missing'; reason?: HumanCalMissingReason }>
  writeDatabaseCas?(path: string, data: DbFile, version: string): Promise<{ ok: boolean; version: string }>
}

export const MUTATE_DB_RETRIES = 3

const revoked = (): MutateDbResult => ({ ok: false, error: 'plugin disabled mid-flight' })
const vaultChanged = (): MutateDbResult => ({ ok: false, error: 'active vault changed' })

/** 冲突后重读并重放纯函数 fn，返回 null 可跳过写入。
 *  插件停用或切库后不再发起写入，已提交的写入不回滚。 */
export async function mutateDbCas(
  api: MutateDbApi | undefined,
  path: string,
  fn: (db: DbFile) => DbFile | null,
  retries = MUTATE_DB_RETRIES,
  isLive: () => boolean = () => true,
  sameVault: () => boolean = () => true,
): Promise<MutateDbResult> {
  if (!api?.readDatabase) return { ok: false, error: 'host has no database bridge' }
  if (!api.writeDatabaseCas) return { ok: false, error: 'host has no CAS write (writeDatabaseCas)' }
  if (!/\.db$/i.test(path)) return { ok: false, error: 'mutateDb only accepts a vault-relative .db path' }
  let lastVersion = ''
  let initialTableId: string | undefined
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && !sameVault()) return vaultChanged()
    let r: Awaited<ReturnType<MutateDbApi['readDatabase']>>
    try {
      r = await api.readDatabase(path, path)
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message || e) }
    }
    if (!sameVault()) return vaultChanged()
    if (r.status === 'corrupt') return { ok: false, corrupt: true, error: 'host rejected the file (schema)' }
    if (r.status === 'missing' && r.reason === 'unknown') return { ok: false, error: 'could not read database file' }
    if (r.status !== 'ok') return { ok: false, error: 'file missing or no vault is open' }
    if (!r.version) return { ok: false, error: 'host gave no version ticket' }
    if (!isLive()) return revoked()
    // 首次读取没有标识的旧表仍按路径重试。默认日历由引擎定位。
    if (attempt === 0 && path !== HUMAN_CAL) initialTableId = r.data.tableId
    if (initialTableId !== undefined && r.data.tableId !== initialTableId) {
      return { ok: false, error: 'database table identity changed' }
    }
    let next: DbFile | null
    try {
      next = fn(structuredClone(r.data))
    } catch (e) {
      return { ok: false, error: `fn threw: ${String((e as Error)?.message || e)}` }
    }
    if (next === null) return { ok: true }
    if (!isLive()) return revoked()
    // 卡片的待办目标绑定宿主管理的 tableId，插件不能改写它。
    const { tableId: _pluginTableId, ...rest } = next
    next = r.data.tableId !== undefined ? { ...rest, tableId: r.data.tableId } : rest
    if (!sameVault()) return vaultChanged()
    try {
      const w = await api.writeDatabaseCas(r.path, next, r.version)
      if (w.ok) return { ok: true }
      lastVersion = w.version
    } catch (e) {
      if (path === HUMAN_CAL) throw e
      // 写入可能已落盘，重放会重复追加。
      return { ok: false, error: String((e as Error)?.message || e) }
    }
  }
  return { ok: false, conflict: true, error: `version conflict after ${retries} retries (latest ${lastVersion})` }
}

/** Same mutation contract for the host-owned calendar, including a missing-file CAS ticket. */
export const mutateHumanCalendar = (fn: (db: DbFile) => DbFile | null, isLive: () => boolean): Promise<MutateDbResult> => mutateDbCas({
  readDatabase: async () => {
    const r = await readHumanCal()
    return r.status === 'ok' ? { ...r, version: r.version || 'human:new' } : r
  },
  writeDatabaseCas: async (_path, data, version) => {
    const r = await writeHumanCalCas(data, version === 'human:new' ? '' : version)
    return r.ok ? r : { ok: false, version: '' }
  },
}, HUMAN_CAL, fn, MUTATE_DB_RETRIES, isLive)
