/**
 * 「读取原插件另存的数据」的用户选择 —— 主进程这一份(插件拓展 第 3 期 C3,2026-12-11)。形状与封存名单在 shared/addonDataAccess.ts。
 *
 *  - 存在 <forsionHome>/addon-data-access.json:`{ v: 1, choices: { "<拓展运行身份>": { "<原插件包名>": true | false } } }`。
 *    没有这一项 = 没表态。写是「读 → 改 → 整份原子写(临时文件 + rename)」,一个接一个排队;读不出来(不是「没有这个文件」)= 不知道:
 *    读的一方当谁都不给,写的一方拒写(绝不拿「不知道」写回去盖掉原来那份)。封存的原插件不收 true。
 *  - 闸(`addonReadAllowed`):主进程代拓展读原插件那份 JSON(pluginDataPeek)/ 数据文件夹(pluginStorage 带 addon)时调,
 *    自己读这份文件,不信渲染层带来的结论;只能收窄:
 *      · 封存的原插件一律不给;
 *      · 样例 / 适配核对的沙箱实例(启动参数里带 samples):只给被测的那个拓展,照启动参数里的结论(baseDataBy 按原插件包名;没有就看 baseData);
 *      · 商店来的拓展(market-<条目 id>):它的文件夹在 plugins/ 下、清单 extends 写着这个原插件、用户在这份选择里点过「给」才给;
 *      · 别的拓展(本机做的开发副本、手放进插件文件夹的):这份选择不管它们,照以前(渲染层按「本机做的」判)。
 */
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { extendsEntries } from '../../tangu-agent/src/contracts/addonRebase'
import { effectivePluginId, MARKET_ITEM_ID } from '../shared/products'
import { SEALED_BASES, parseAddonDataChoices, validAddonId, validBasePackage, type AddonDataChoices } from '../shared/addonDataAccess'

export const ADDON_DATA_ACCESS_FILE = 'addon-data-access.json'
/** ok:false = 读不出来(不知道)。 */
export type AddonDataChoicesRead = { ok: true; choices: AddonDataChoices } | { ok: false }
/** 一次改动:原插件包名 → true / false / null(null = 删掉这一项,回到没表态)。整个 patch 为 null = 这个拓展的选择全删。 */
export type AddonDataPatch = Record<string, boolean | null> | null

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const blank = (): AddonDataChoices => Object.create(null) as AddonDataChoices

export function createAddonDataAccess(o: { home(): string; broadcast?(r: AddonDataChoicesRead): void }) {
  const file = (): string => join(o.home(), ADDON_DATA_ACCESS_FILE)
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p }

  async function read(): Promise<AddonDataChoicesRead> {
    let text: string
    try { text = await readFile(file(), 'utf8') } catch (e) { return isMissing(e) ? { ok: true, choices: blank() } : { ok: false } }
    try { return { ok: true, choices: parseAddonDataChoices(text) } } catch { return { ok: false } }
  }

  /** 改一个拓展的选择(拓展 × 原插件包名)。读不出原来那份 → 拒写(抛)。返回改后的整份。 */
  function update(addonId: string, patch: AddonDataPatch): Promise<AddonDataChoicesRead> {
    return serial(async () => {
      if (!validAddonId(addonId)) throw new Error('addon data access: bad add-on id')
      const entries = patch === null ? [] : Object.entries(patch)
      for (const [base, value] of entries) {
        if (!validBasePackage(base) || (value !== null && typeof value !== 'boolean')) throw new Error('addon data access: bad choice')
        if (value === true && SEALED_BASES.has(base)) throw new Error(`addon data access: "${base}" keeps credentials in its data; add-ons can't read it`)
      }
      const now = await read()
      if (!now.ok) throw new Error('addon data access: the saved choices could not be read; not overwriting them')
      const choices = now.choices
      if (patch === null) delete choices[addonId]
      else {
        const row = Object.assign(Object.create(null) as Record<string, boolean>, choices[addonId] ?? {})
        for (const [base, value] of entries) { if (value === null) delete row[base]; else row[base] = value }
        if (Object.keys(row).length) choices[addonId] = row
        else delete choices[addonId]
      }
      await mkdir(o.home(), { recursive: true })
      const tmp = `${file()}.${randomBytes(4).toString('hex')}.tmp`
      try {
        await writeFile(tmp, JSON.stringify({ v: 1, choices }, null, 2))
        await rename(tmp, file())
      } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e }
      const out: AddonDataChoicesRead = { ok: true, choices }
      o.broadcast?.(out)
      return out
    })
  }

  /** 拓展 × 原插件包名此刻的选择:true / false / undefined(没表态,或读不出来)。 */
  async function grant(addonId: string, basePackage: string): Promise<boolean | undefined> {
    const r = await read()
    if (!r.ok) return undefined
    const v = r.choices[addonId]?.[basePackage]
    return typeof v === 'boolean' ? v : undefined
  }

  return { read, update, grant, file }
}
export type AddonDataAccess = ReturnType<typeof createAddonDataAccess>

async function manifestOf(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const st = await lstat(dir)
    if (!st.isDirectory()) return null
    const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as unknown
    return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : null
  } catch { return null }
}

/** 装在 <home>/plugins 下、运行身份是 runtimeId 的那份插件的包名(清单 id;没写合法 id 的回落目录名)。找不到 / 读不出 = null。 */
export async function installedPackageOf(home: string, runtimeId: string): Promise<string | null> {
  const plugins = join(home, 'plugins')
  const pkgOf = (dir: string, m: Record<string, unknown>): string | null => (validBasePackage(m.id) ? m.id : validBasePackage(dir) ? dir : null)
  if (MARKET_ITEM_ID.test(runtimeId)) {
    const m = await manifestOf(join(plugins, runtimeId))
    return m ? pkgOf(runtimeId, m) : null
  }
  for (const name of await readdir(plugins).catch(() => [] as string[])) {
    if (name.startsWith('.') || MARKET_ITEM_ID.test(name)) continue
    const m = await manifestOf(join(plugins, name))
    if (m && effectivePluginId(name, m.id) === runtimeId) return pkgOf(name, m)
  }
  return null
}

export interface AddonReadGateInput {
  home: string
  /** 代哪个拓展读(它的运行身份)。没有 = 不是拓展的读,不给。 */
  addonId: unknown
  /** 要读哪个原插件(它的运行身份,和 pluginDataFile / pluginStorage 的 id 同一个)。 */
  baseRuntimeId: string
  /** 这是样例 / 适配核对的沙箱实例时:被测的拓展和启动参数里的结论(main.ts 的 SANDBOX)。用户那份 = null。 */
  sandbox: { pluginId: string; samples?: { baseData: boolean; baseDataBy?: Record<string, boolean> } } | null
  grant(addonId: string, basePackage: string): Promise<boolean | undefined>
}
export type AddonReadGate = { ok: true } | { ok: false; reason: 'no-addon' | 'sealed' | 'sandbox' | 'not-extended' | 'not-allowed' }

const hasOwn = Object.prototype.hasOwnProperty

/** 主进程代拓展读原插件数据的闸(见文件头)。 */
export async function addonReadAllowed(o: AddonReadGateInput): Promise<AddonReadGate> {
  if (!validAddonId(o.addonId)) return { ok: false, reason: 'no-addon' }
  const addonId = o.addonId
  const basePkg = await installedPackageOf(o.home, o.baseRuntimeId)
  if (SEALED_BASES.has(o.baseRuntimeId) || (basePkg && SEALED_BASES.has(basePkg))) return { ok: false, reason: 'sealed' }
  const samples = o.sandbox?.samples
  if (o.sandbox && samples) {
    if (addonId !== o.sandbox.pluginId) return { ok: false, reason: 'sandbox' }
    const by = samples.baseDataBy
    if (by && typeof by === 'object') return basePkg && hasOwn.call(by, basePkg) && by[basePkg] === true ? { ok: true } : { ok: false, reason: 'sandbox' }
    return samples.baseData === true ? { ok: true } : { ok: false, reason: 'sandbox' }
  }
  if (!MARKET_ITEM_ID.test(addonId)) return { ok: true } // 不是商店来的:这份选择不管,照以前(渲染层按「本机做的」判)
  if (!basePkg) return { ok: false, reason: 'not-extended' }
  const m = await manifestOf(join(o.home, 'plugins', addonId))
  if (!m || !extendsEntries(m).some((x) => x.id === basePkg)) return { ok: false, reason: 'not-extended' }
  return (await o.grant(addonId, basePkg)) === true ? { ok: true } : { ok: false, reason: 'not-allowed' }
}
