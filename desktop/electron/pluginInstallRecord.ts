/**
 * 插件安装记录(2026-12-19):宿主按安装目录记下「这个目录装的是哪个包 id、从哪来(随包 / 商店 / 手动)」,
 * 列插件时拿目录里 manifest 的 id 跟它比 —— 补 #1508 的残留:商店 `market-<UUID>` 目录的运行 id 是目录名,
 * 包 id 只写在目录里的 manifest,宿主原本没有自己的一份。把官方签名包的 id 改成一个没声明签名的 id、再删掉 SIGNATURE,
 * 入口验签那道闸就认不出它是官方包,这份会按「别的包」照常加载,还沿用原安装的启用状态和插件数据身份。
 *
 * 口径:
 *  · 记录放在 <forsionHome>/.plugin-installs/<目录名>.json,不放插件目录里(否则包的 zip 能自带一份);一个目录一个小文件,
 *    一份读坏只影响那一个插件,重装只重写那一份。
 *  · 写记录的入口:商店首装 / 重装(id 取下载包里的 manifest)、随包播种 / npm 更新、本地 zip 手动安装;商店卸载清掉。
 *    更新器换版、回退前核验包身份，撤销旧的深改凭据。适配换上或换回都保留安装记录，摘要和商店包不符时不能启用深改。
 *  · 加载时(identityVerdict):商店目录 —— 记录对得上才放行;没有记录 / 记录读不出 / 对不上 = 不知道,拒载(读失败 ≠ 空)。
 *    随包目录 —— 有记录就要对得上;没记录照旧(随包目录已按物理目录名绑签名,#1508)。手动目录不核:改它的 id 等同
 *    「往插件目录里放一个新插件」,今天本来就能做,运行 id 也跟着换,继承不到原插件的数据身份。
 *  · 旧安装(没有记录的商店目录):第一次列插件时补记一次(backfillStoreRecords),按目录里的 manifest 推断,
 *    `.plugin-versions` 里留底的旧版 manifest 若写着别的 id 就不补(推断不了 = 不知道,之后拒载,重装即恢复);
 *    补完写完成标记,之后再冒出来的没记录商店目录一律不补,删掉记录也换不回放行。
 *  · 威胁面:能改整个 <forsionHome> 的人照样能改记录 —— 这道闸防的是「插件目录里的东西被改」,不防本机任意写。
 */
import { link, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readStoreDeep, type StoreDeepReceipt } from './marketDeepApproval'
import { MARKET_INSTALL_DIR } from '../shared/pluginAliases'

export type PluginInstallSource = 'store' | 'builtin' | 'manual'
export interface PluginInstallRecord {
  /** 安装目录名(<forsionHome>/plugins/<dir>)。 */
  dir: string
  /** 装进来的包 id(包里 manifest.json 的 id,原样);包里没写字符串 id = null(商店不强制 id,运行 id 用目录名)。 */
  id: string | null
  source: PluginInstallSource
  at: number
  /** 新装、重装、换版和回退各生成一次。深改确认绑定原插件与拓展两次安装。 */
  instance?: string
  deep?: StoreDeepReceipt
  /** 旧安装按目录里的 manifest 补记的(没有安装时的包字节可比)。 */
  inferred?: true
}
export type PluginInstallRecordRead =
  | { state: 'ok'; record: PluginInstallRecord }
  | { state: 'none' }
  /** transient = 读错(EIO 等),不是文件坏了:重装也不覆盖它。 */
  | { state: 'unknown'; reason: string; transient?: true }

const SAFE_DIR = /^[a-z0-9][a-z0-9-]{0,127}$/
const SOURCES = new Set<PluginInstallSource>(['store', 'builtin', 'manual'])
const BACKFILL_MARK = '.backfill-done'

export const pluginInstallRecordsDir = (home: string): string => join(home, '.plugin-installs')
const recordFile = (home: string, dir: string): string | null => (SAFE_DIR.test(dir) ? join(pluginInstallRecordsDir(home), `${dir}.json`) : null)
const notThere = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export async function readPluginInstallRecord(home: string, dir: string): Promise<PluginInstallRecordRead> {
  const file = recordFile(home, dir)
  if (!file) return { state: 'unknown', reason: 'folder name cannot carry an install record' }
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (e) {
    return notThere(e) ? { state: 'none' } : { state: 'unknown', reason: `install record could not be read (${errText(e)})`, transient: true }
  }
  try {
    const r = JSON.parse(text) as Partial<PluginInstallRecord>
    if (r && r.dir === dir && (typeof r.id === 'string' || r.id === null) && SOURCES.has(r.source as PluginInstallSource)) {
      const instance = typeof r.instance === 'string' && MARKET_INSTALL_DIR.test('market-' + r.instance) ? r.instance : undefined
      const deep = r.source === 'store' && r.inferred === undefined ? readStoreDeep(r.deep, dir, r.id) : undefined
      return { state: 'ok', record: { ...(instance && { instance }), ...(deep && { deep }), dir, id: r.id, source: r.source as PluginInstallSource, at: typeof r.at === 'number' ? r.at : 0, ...(r.inferred === true ? { inferred: true as const } : {}) } }
    }
  } catch { /* 下面按读不出算 */ }
  return { state: 'unknown', reason: 'install record is damaged' }
}

/** 原子写(独占创建的临时文件 + rename):不会留下半份记录。onlyIfAbsent = 只在没有记录时创建(补记用,
 *  用 link 做「不存在才落位」:并发的正式安装先写了,补记就不覆盖它)。返回是否写了。 */
export async function writePluginInstallRecord(home: string, rec: Omit<PluginInstallRecord, 'at'>, opts: { onlyIfAbsent?: boolean } = {}): Promise<boolean> {
  const file = recordFile(home, rec.dir)
  if (!file) throw new Error(`install record: invalid folder name "${rec.dir}"`)
  await mkdir(pluginInstallRecordsDir(home), { recursive: true })
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`
  const deep = rec.source === 'store' && !rec.inferred ? readStoreDeep(rec.deep, rec.dir, rec.id) : undefined
  const instance = rec.source === 'store' && !rec.inferred && MARKET_INSTALL_DIR.test(rec.dir) ? randomUUID() : undefined
  const body: PluginInstallRecord = { ...(instance && { instance }), ...(deep && { deep }), dir: rec.dir, id: rec.id, source: rec.source, at: Date.now(), ...(rec.inferred ? { inferred: true as const } : {}) }
  try {
    await writeFile(tmp, JSON.stringify(body), { flag: 'wx' })
    if (opts.onlyIfAbsent) {
      try {
        await link(tmp, file)
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') return false
        throw e
      }
      return true
    }
    await rename(tmp, file)
    return true
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}

// Clear the old receipt before touching the live folder, even for a same-version reinstall.
export async function invalidateStoreDeep(home: string, dir: string) {
  if (!MARKET_INSTALL_DIR.test(dir)) return
  const read = await readPluginInstallRecord(home, dir)
  if (read.state === 'unknown' && read.transient) throw new Error('install: ' + read.reason)
  if (read.state !== 'ok' || read.record.source !== 'store') return
  if (!read.record.inferred) await writePluginInstallRecord(home, { ...read.record, deep: undefined })
  return read.record
}

export async function removePluginInstallRecord(home: string, dir: string): Promise<void> {
  const file = recordFile(home, dir)
  if (file) await rm(file, { force: true })
}

export type IdentityVerdict = { ok: true } | { ok: false; reason: string }

/**
 * 加载时核身份。manifestId = 这一轮读到、要交出去的那份 manifest 里的 id(原样,不归一)。
 * 只有商店目录在没有可用记录时拒载;随包 / 手动目录没记录照旧(理由见文件头)。
 */
export function identityVerdict(dir: string, read: PluginInstallRecordRead, manifestId: unknown): IdentityVerdict {
  const store = MARKET_INSTALL_DIR.test(dir)
  // 普通目录的运行 id 取 manifest id:写成 market-<UUID> 就顶上了某个商店安装的运行 id(启用状态、插件数据都按它),不许
  if (!store && typeof manifestId === 'string' && MARKET_INSTALL_DIR.test(manifestId)) return { ok: false, reason: 'a folder outside the Store cannot use a Store install id' }
  if (read.state === 'unknown') return store ? { ok: false, reason: read.reason } : { ok: true }
  if (read.state === 'none') return store ? { ok: false, reason: 'no install record for this Store copy' } : { ok: true }
  const rec = read.record
  if (rec.source === 'manual' && !store) return { ok: true }
  if (manifestId === rec.id || (rec.id === null && typeof manifestId !== 'string')) return { ok: true }
  const shown = (v: unknown) => (typeof v === 'string' ? `"${v.slice(0, 80)}"` : 'none')
  return { ok: false, reason: `manifest id ${shown(manifestId)} does not match the installed package id ${shown(rec.id)}` }
}

/**
 * 商店安装 / 重装之前:这个目录记着别的包 → 不装(和更新器「换了包 id 不换」同一个错误码)。
 * 记录读不出(坏了 / 读错)不拦:用户从商店重装正是恢复的路,装完用包里的 id 重写记录。dest = 要装进去的目录。
 */
export async function assertStoreInstallIdentity(home: string, dir: string, incomingId: string | null, dest: string): Promise<void> {
  // 目录已经不在(卸载进了回收站等):这是一次新装,记录照新包重写
  if (!(await lstat(dest).then(() => true, (e) => !notThere(e)))) return
  const read = await readPluginInstallRecord(home, dir)
  if (read.state === 'ok' && read.record.source !== 'manual' && read.record.id !== incomingId) throw new Error('install: plugin identity changed')
  // 读错(不是文件坏了)= 不知道记着什么,不拿新包覆盖
  if (read.state === 'unknown' && read.transient) throw new Error(`install: ${read.reason}`)
}

/** 更新器换版 / 回退用的「这个目录装的包 id」:有商店 / 随包记录用记录;手动记录、没有、读不出 = undefined
 *  (调用方回落到装着的 manifest;手动目录加载时也不核记录,两边同一口径)。 */
export async function recordedPackageId(home: string, dir: string): Promise<{ id: string | null } | undefined> {
  const read = await readPluginInstallRecord(home, dir)
  return read.state === 'ok' && read.record.source !== 'manual' ? { id: read.record.id } : undefined
}

/**
 * 旧安装补记(整个 home 只做一次,做完写标记)。只补商店目录:按目录里的 manifest 推断包 id;
 * `.plugin-versions/amadeus-plugin/<目录>/<版本>/manifest.json` 留底的旧版 id 跟它不一致 → 不补(之后按「不知道」拒载)。
 * 读到临时性错误(EIO 等)的这一轮不写标记,下次列插件再补。
 */
const backfillRuns = new Map<string, Promise<void>>()
export function backfillStoreRecords(home: string, log: (line: string) => void = () => {}): Promise<void> {
  // 同一进程里两轮列插件并发:共用一次补记(补记本身也只在没有记录时创建,不覆盖正式安装写的)
  const running = backfillRuns.get(home)
  if (running) return running
  const run = backfillOnce(home, log).finally(() => backfillRuns.delete(home))
  backfillRuns.set(home, run)
  return run
}
async function backfillOnce(home: string, log: (line: string) => void): Promise<void> {
  const marker = join(pluginInstallRecordsDir(home), BACKFILL_MARK)
  const markState = await lstat(marker).then(() => 'there' as const, (e) => (notThere(e) ? 'absent' as const : 'unknown' as const))
  if (markState === 'there') return
  if (markState === 'unknown') return // 标记读不出:这一轮不补(补了可能把之后才冒出来的目录当旧安装认下)
  const pluginsDir = join(home, 'plugins')
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(pluginsDir, { withFileTypes: true })
  } catch (e) {
    if (!notThere(e)) return // 读不出插件目录:这一轮不补也不标记
    entries = []
  }
  let incomplete = false
  for (const e of entries) {
    if (!e.isDirectory() || !MARKET_INSTALL_DIR.test(e.name)) continue
    const have = await readPluginInstallRecord(home, e.name)
    if (have.state === 'ok') continue
    if (have.state === 'unknown') { log(`[plugin-installs] ${e.name}: ${have.reason}; not backfilled`); continue }
    let id: unknown
    try {
      id = (JSON.parse(await readFile(join(pluginsDir, e.name, 'manifest.json'), 'utf8')) as { id?: unknown })?.id
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code && !notThere(err)) incomplete = true
      log(`[plugin-installs] ${e.name}: manifest unreadable, not backfilled (${errText(err)})`)
      continue
    }
    const pkg = typeof id === 'string' ? id : null
    const kept = await keptIds(home, e.name)
    if (kept === null) { incomplete = true; continue }
    if (kept.some((k) => k !== pkg)) { log(`[plugin-installs] ${e.name}: manifest id "${pkg}" differs from a kept earlier version (${kept.join(', ')}), not backfilled`); continue }
    try {
      await writePluginInstallRecord(home, { dir: e.name, id: pkg, source: 'store', inferred: true }, { onlyIfAbsent: true })
    } catch (err) {
      incomplete = true
      log(`[plugin-installs] ${e.name}: could not write the install record (${errText(err)})`)
    }
  }
  if (incomplete) return
  await mkdir(pluginInstallRecordsDir(home), { recursive: true })
  await writeFile(marker, JSON.stringify({ at: Date.now() }))
}

/** 版本库里留底的这个目录的旧版 manifest id;读不出(临时性错误)= null。没有留底 = []。 */
async function keptIds(home: string, dir: string): Promise<Array<string | null> | null> {
  const base = join(home, '.plugin-versions', 'amadeus-plugin', dir)
  let versions: import('node:fs').Dirent[]
  try {
    versions = await readdir(base, { withFileTypes: true })
  } catch (e) {
    return notThere(e) ? [] : null
  }
  const out: Array<string | null> = []
  for (const v of versions) {
    if (!v.isDirectory() || v.name.startsWith('.')) continue
    try {
      const id = (JSON.parse(await readFile(join(base, v.name, 'manifest.json'), 'utf8')) as { id?: unknown })?.id
      out.push(typeof id === 'string' ? id : null)
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code && !notThere(e)) return null
    }
  }
  return out
}
