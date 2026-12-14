/**
 * 「已并入原版」的判定(插件拓展第 3 期 C5,2026-12-11):原插件装着的这一版在 manifest 里写了
 * `"absorbs": [{ "addon": "<拓展包名>", "digest": "ft1:…" }]`,本机装着的那个拓展没改过(文件夹摘要和声明的相同)→ 宿主停用它。
 * 跨仓契约:方案目录 `contract-addon-digest.md`(摘要)与 server `microserver/market/services/absorbs.ts`(absorbs 的形状)。
 *
 * 只在主进程算:渲染层只交两个安装目录名(`plugins/<dir>/`),这里现读原插件的 manifest(不信渲染层手里的那份)、现读拓展的
 * manifest 认它的包名,文件夹摘要复用 addonDigest.ts(第 2 期第 6 步写的那一份,不另写)。
 *
 * 结论只有四种,**认不准一律 unknown**,调用方绝不能把 unknown 当成「不同」或「没有」:
 *   none       原插件这一版没写 absorbs,或写了但没有这个拓展的包名(形状对)
 *   same       写了这个拓展,而且本机这份的摘要和声明的某一条相同(= 没改过)
 *   different  写了这个拓展,声明的摘要都是认得的 ft1,本机这份的摘要和它们都不同(= 本机改过 / 适配过)
 *   unknown    读不到 / 解析不了任何一份 manifest、absorbs 形状不对、这个拓展的条目里有认不得的摘要前缀、本机摘要算不出来
 *
 * absorbs 的形状照 server 的 parseAbsorbs:数组、最多 32 项、每项只有 addon / digest 两个键、addon 是包名、digest 是不超过 200 字的文字;
 * 不对 = unknown(服务端开关开着时会拒收这样的版本,本机装着的多半是开发副本或别处来的包,宿主不替它猜)。
 * 这个拓展的条目里只要有一条摘要不是 `ft1:` + 64 位小写十六进制 → unknown(前缀不认识 = 不知道;哪怕另一条能比出「不同」)。
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addonFolderDigest } from './addonDigest'
import { pluginFolderKey, type FolderLock } from './addonRebase'

export const ABSORBS_MAX = 32
export const ABSORBS_DIGEST_MAX = 200
const PACKAGE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const FT1 = /^ft1:[0-9a-f]{64}$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f]/

export interface AbsorbEntry { addon: string; digest: string }

/** manifest 的 absorbs:null = 没写 / 写了 null / 空数组;'invalid' = 形状不对;否则条目(去掉完全相同的重复项)。 */
export function parseManifestAbsorbs(manifest: unknown): AbsorbEntry[] | 'invalid' | null {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !Object.prototype.hasOwnProperty.call(manifest, 'absorbs')) return null
  const raw = (manifest as { absorbs?: unknown }).absorbs
  if (raw === null) return null
  if (!Array.isArray(raw) || raw.length > ABSORBS_MAX) return 'invalid'
  const out: AbsorbEntry[] = []
  const seen = new Set<string>()
  for (const e of raw) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return 'invalid'
    if (Object.keys(e).some((k) => k !== 'addon' && k !== 'digest')) return 'invalid'
    const { addon, digest } = e as { addon?: unknown; digest?: unknown }
    if (typeof addon !== 'string' || !PACKAGE_ID.test(addon)) return 'invalid'
    if (typeof digest !== 'string' || !digest.trim() || digest.length > ABSORBS_DIGEST_MAX || CONTROL.test(digest)) return 'invalid'
    const key = `${addon}\u0000${digest}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ addon, digest })
  }
  return out.length ? out : null
}

export type AbsorbVerdict =
  | { kind: 'none' }
  | { kind: 'unknown'; reason: string }
  | { kind: 'same' | 'different'; declared: string; local: string }

/** 声明 × 本机摘要 → 结论(纯函数;`local` undefined = 本机摘要算不出来)。 */
export function judgeAbsorbs(entries: AbsorbEntry[] | 'invalid' | null, packageId: string, local: string | undefined): AbsorbVerdict {
  if (entries === 'invalid') return { kind: 'unknown', reason: 'absorbs is malformed' }
  const hits = (entries ?? []).filter((x) => x.addon === packageId)
  if (!hits.length) return { kind: 'none' }
  if (hits.some((x) => !FT1.test(x.digest))) return { kind: 'unknown', reason: 'unknown digest prefix' }
  if (!local || !FT1.test(local)) return { kind: 'unknown', reason: 'local digest unavailable' }
  const same = hits.find((x) => x.digest === local)
  return same ? { kind: 'same', declared: same.digest, local } : { kind: 'different', declared: hits[0].digest, local }
}

export interface AbsorbCheck {
  /** 这次读到的原插件 / 拓展的版本(manifest 现读;渲染层核对它们和此刻装载的一致才用这个结论)。读不到 = ''。 */
  baseVersion: string
  addonVersion: string
  /** 拓展的包名(manifest id)。 */
  addonPackage: string
  verdict: AbsorbVerdict
}

/** 安装目录名的消毒:一段、不是 . / ..、不带分隔符和 NUL、不超长。不对 = null。 */
export function safeFolder(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.length > 200 || v === '.' || v === '..' || /[/\\\u0000]/.test(v)) return null
  return v
}

async function readManifest(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const v = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch { return null }
}

/** 拓展 manifest 的 extends 写了哪些原插件(包名或运行身份;一项的对象或数组)。 */
function extendsIds(manifest: Record<string, unknown>): string[] {
  const raw = manifest.extends
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  return list.flatMap((e) => (typeof e === 'string' ? [e] : e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string' ? [(e as { id: string }).id] : []))
}

/** 读清单、算摘要时和改这个文件夹的那些路排同一把锁(main.ts 给 pluginFolderLock):不给 = 不排(单测、老调用方)。
 *  waitMs = 等锁最多等多久,等不到 = 不知道('folder busy'),不当「不同」。 */
export interface AbsorbCheckOptions { lock?: FolderLock; waitMs?: number }
/** 等锁的缺省上限:换上 / 换回 / 商店重装真动文件的那一段(拷一棵树、算摘要)通常几秒。 */
export const ABSORBS_LOCK_WAIT_MS = 20_000
const BUSY = Symbol('busy')

/** 在这个文件夹的锁里跑 fn;等了 waitMs 还没轮到 → BUSY(排着的那一份轮到时什么都不读,直接退出)。 */
function underFolderLock<T>(opts: AbsorbCheckOptions, folder: string, fn: () => Promise<T>): Promise<T | typeof BUSY> {
  const lock = opts.lock
  if (!lock) return fn()
  let gaveUp = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = lock(pluginFolderKey(folder), async (): Promise<T | typeof BUSY> => (gaveUp ? BUSY : fn()))
  const timeout = new Promise<typeof BUSY>((resolve) => { timer = setTimeout(() => { gaveUp = true; resolve(BUSY) }, opts.waitMs ?? ABSORBS_LOCK_WAIT_MS) })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** `plugins/<baseFolder>` 这一版并入了 `plugins/<addonFolder>` 没有。只读,不写任何东西。
 *  拓展的 extends 里没有这个原插件(包名或安装目录名都对不上)= none:不替不相干的一对算摘要。
 *  给了锁(opts.lock)就和换上 / 换回 / 商店重装 / 原地解压排同一把文件夹锁(12-12 返修 E,C5 复核 P1-3):先在原插件那把里读它的清单,
 *  放开,再在拓展那把里读它的清单、算摘要 —— 两把不同时拿;读不到换到一半的目录,拓展的清单和摘要出自同一份。 */
export async function checkAddonAbsorbed(pluginsDir: string, baseFolder: string, addonFolder: string, opts: AbsorbCheckOptions = {}): Promise<AbsorbCheck> {
  const unknown = (reason: string, partial: Partial<AbsorbCheck> = {}): AbsorbCheck => ({ baseVersion: '', addonVersion: '', addonPackage: '', ...partial, verdict: { kind: 'unknown', reason } })
  const b = safeFolder(baseFolder), a = safeFolder(addonFolder)
  if (!b || !a || b === a) return unknown('bad folder')
  const bm = await underFolderLock(opts, b, () => readManifest(join(pluginsDir, b)))
  if (bm === BUSY) return unknown('folder busy')
  if (!bm) return unknown('base manifest unreadable')
  const out = await underFolderLock(opts, a, async (): Promise<AbsorbCheck> => {
    const am = await readManifest(join(pluginsDir, a))
    if (!am) return unknown('add-on manifest unreadable')
    const baseVersion = typeof bm.version === 'string' ? bm.version.slice(0, 40) : ''
    const addonVersion = typeof am.version === 'string' ? am.version.slice(0, 40) : ''
    const addonPackage = typeof am.id === 'string' && PACKAGE_ID.test(am.id) ? am.id : ''
    const partial = { baseVersion, addonVersion, addonPackage }
    if (!addonPackage) return unknown('add-on package id unreadable', partial)
    const ext = extendsIds(am)
    if (!ext.includes(b) && !(typeof bm.id === 'string' && ext.includes(bm.id))) return { ...partial, verdict: { kind: 'none' } }
    const entries = parseManifestAbsorbs(bm)
    // 没写这个拓展:不用算摘要(省一次读整棵树)
    if (entries === null || (entries !== 'invalid' && !entries.some((x) => x.addon === addonPackage))) return { ...partial, verdict: { kind: 'none' } }
    const local = entries === 'invalid' ? undefined : await addonFolderDigest(join(pluginsDir, a))
    return { ...partial, verdict: judgeAbsorbs(entries, addonPackage, local) }
  })
  return out === BUSY ? unknown('folder busy') : out
}

const running = new Map<string, Promise<AbsorbCheck>>()
/** 同一对正在算的不另算一遍(IPC 入口用:渲染层反复问也只读一次整棵树)。 */
export function checkAddonAbsorbedShared(pluginsDir: string, baseFolder: string, addonFolder: string, opts: AbsorbCheckOptions = {}): Promise<AbsorbCheck> {
  const k = `${pluginsDir}\u0000${baseFolder}\u0000${addonFolder}`
  const cur = running.get(k)
  if (cur) return cur
  const p = checkAddonAbsorbed(pluginsDir, baseFolder, addonFolder, opts).finally(() => running.delete(k))
  running.set(k, p)
  return p
}
