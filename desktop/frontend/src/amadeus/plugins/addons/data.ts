/**
 * `ctx.base` 的只读数据(方案 4.9,第 1 期第 3 步)。
 *
 * 三样,都只读:
 *  · `files(glob)`:库里的文件(笔记 + 文件树里的其他文件,点开头的文件 / 文件夹不列,同文件树),按 glob 筛库相对路径。
 *    清单本身读不出来(没有打开的库等)reject;库里某个文件夹读不出来时主进程的遍历跳过它(同文件树),清单里就少它。
 *    库里的文件普通插件本来就读得到,这里不设门槛;内容用 `ctx.app.readFile` 读。
 *  · `data.read()`:原插件 `ctx.saveData` 存的那份 JSON。
 *  · `storage.readText / list`:原插件的数据文件夹(`ctx.storage` 跟应用那一层)。
 *
 * ⚠️ 读的是磁盘上那一刻的快照,不走原插件自己的读取路径:开了跨设备同步的那份 JSON 走 `ctx.loadData` 会触发拉取 / 上传,
 *    「只读」就成了写。这里直接走主进程的读口(pluginDataPeek / pluginStorage readText·list / listPages·listFiles),
 *    都不建文件夹、不改文件。JSON 走专门的 pluginDataPeek,不走 pluginDataRead:后者读到坏文件会记账,原插件下一次 saveData
 *    就得先另存原件、另存不成被拒(12-05 Codex 复核 P1:拓展读一下,原插件本来能成的保存可能失败)。
 * ⚠️ 读失败报错(reject),不当成空的往下走;没存过才是 null(数据文件夹里的文件同样:不存在 = null)。不给写。
 * ⚠️ 系统钥匙串(`ctx.secrets`)和宿主拿着的账号通道一律不给(ctx.base 上根本没有这两样)。
 *
 * 谁能读另存的 JSON 和数据文件夹(第 1 期,还没有安装卡上的勾选):
 *  · 只有「本机做的」拓展(addonMadeHere):它此刻是从本机造物里加载的开发副本 —— 「在 Forsion 中加载」的授权只由宿主写
 *    (主进程 dev-plugins.json,钉在产物 id + 目录身份上;复制出来的项目会被重铸 id,授权不跟过去)。商店装的、手放进插件文件夹的、
 *    Agent Space 都不算。本机还装着同一个包的商店版(market-<UUID>,包名相同)时,这份开发副本按商店来的算(把商店的包复制成本地副本)。
 *  · 原插件在封存名单里的(SEALED_BASES,按插件身份封,不按字段名遮):谁都读不到它的 JSON 和数据文件夹。库里的文件照常。
 *
 * 读过哪些字段:`data.read()` 交出去的是一层记录访问的只读视图(Proxy),拓展实际读到的每个字段按「路径 + 类型」记下
 * (数组下标并成 `[]`,不记值),按拓展、按原插件版本存在本机(localStorage)。第 2 期第 2 步起另记两种标记(不是字段):
 * 拓展枚举过的对象 `<路径>{}`(Object.keys / for…in / 展开 / JSON.stringify)、用 `in` / hasOwnProperty 探过的键 `<路径>?` ——
 * 它们说明拓展本来就按「可能没有」写的,比对时这些键没了不判「没了」(dataCheck.ts)。
 * 视图不能直接结构化克隆(postMessage / IndexedDB):要传出去先 `JSON.parse(JSON.stringify(x))`。
 *
 * 「数据格式变了 · 等你确认」(第 2 期第 2 步):`data.read()` 读到 JSON 之后、交出去之前,按 dataCheck.ts 的规矩对着拓展上一次被放行时
 * 读过的字段比一遍;正面看到变了 → reject `addon-data-denied` / reason `data-changed`(不当空),它别的挂接照跑,用户在设置里点「仍然启用」才放行。
 * 只停 JSON 这一处:数据文件夹和库里的文件不在字段记录里,不停。只主窗推基线 / 记判定;别的窗口只判不记。
 *
 * 测试:data.test.ts。
 */
import { authorAllowsAddonData } from '@amadeus-shared/ipc'
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import { dataFor } from '../hostRuntime'
import { amadeus } from '../../api'
import { windowKind } from '../../../windowKind'
import { readLocalPluginData } from '../pluginLocalData'
import type { AmadeusPlugin } from '../types'
import type { PluginStorageEntry } from '@amadeus-shared/pluginStorage'
import { normalizeStoragePath } from '@amadeus-shared/pluginStorage'
import { addonHooks } from './hookTable'
import { ENUMERATED_SUFFIX, PROBED_SUFFIX, addonDataPaused, judgeAddonData, unionTypes } from './dataCheck'
import { globToRegExp, normalizeVaultPath } from './glob'
import type { AddonFacadeEnv, AddonHookRecord, AddonPresence } from './types'
import { addonDataChoice, loadAddonDataChoices } from './dataAccess'
import { SEALED_BASES } from '../../../../../shared/addonDataAccess'
import { MARKET_ITEM_ID } from '../../../../../shared/products'

export interface AddonDataMembers {
  /** 库里的文件:按 glob 列出库相对路径(如 `'**\/*.deck.md'`;笔记 + 文件树里的其他文件,点开头的不列)。内容用 `ctx.app.readFile` 读。 */
  files(glob: string): Promise<string[]>
  /** 原插件 `ctx.saveData` 存的那份 JSON(只读快照)。没存过 → null;读不出来 → reject(不是 null)。 */
  data: { read<T = unknown>(): Promise<T | null> }
  /** 原插件的数据文件夹(`ctx.storage` 跟应用那一层,在智库外面;只读)。 */
  storage: {
    /** 文件不存在 → null;读错误 → reject。 */
    readText(path: string): Promise<string | null>
    /** 文件夹不存在 → []。条目同 `ctx.storage.list`,另带 `isDir`。 */
    list(path?: string): Promise<Array<PluginStorageEntry & { isDir: boolean }>>
  }
}

/** 封存名单(按原插件包名):C3 起和主进程的读口共用 shared/addonDataAccess.ts 那一份(依据写在那里)。 */
export { SEALED_BASES }


/** 读被拒 / 读不到时的错误。`reason`:not-local = 不是本机做的拓展;not-allowed = 商店来的拓展,用户没点「给」(订阅时取消了那一格、
 *  在设置里关了,或还没表态,C3);sealed = 原插件在封存名单上;
 *  base-missing = 原插件没装着;unavailable = 这个宿主没有那座桥(不是「没存过」);paused = 这一条挂接被停了;disposed = 拓展已停用;
 *  data-changed = 原插件换版后这份 JSON 的格式变了,读它停着、等用户在设置里点「仍然启用」(第 2 期第 2 步)。 */
export class AddonDataError extends Error {
  readonly code = 'addon-data-denied'
  constructor(readonly reason: 'not-local' | 'not-allowed' | 'sealed' | 'author-closed' | 'base-missing' | 'unavailable' | 'paused' | 'disposed' | 'data-changed', detail: string) {
    super(detail)
    this.name = 'AddonDataError'
  }
}

/** 「本机做的」:见文件头。纯函数(拿此刻的插件表判),设置页和第 6 步也用它。 */
export function addonMadeHere(self: Pick<AmadeusPlugin, 'id' | 'packageId' | 'dev' | 'shadowsInstalled'> | undefined, plugins: readonly Pick<AmadeusPlugin, 'id' | 'packageId'>[]): boolean {
  // 开发副本遮住了一份装着的(主进程这时把那份从清单里拿掉了,看不出它是不是商店装的):按不是本机做的算(12-05 Codex 终审)
  if (!self || self.dev !== true || self.shadowsInstalled) return false
  const pkg = self.packageId ?? self.id
  return !plugins.some((p) => p.id !== self.id && p.id.startsWith('market-') && p.packageId === pkg)
}

/** 读原插件另存的 JSON / 数据文件夹的闸(读的时候、数据核对的探测都用它;样例请求里的 baseData / baseDataBy 也按它算)。
 *  **按原插件判**(第 2 期第 5 步):`basePackageId` = 要读哪一个原插件(extends 里写的包名)。适配拓展读两边的数据是两件
 *  独立的事,每一边各问一次,从不拿一边的结论放行另一边。今天主窗只看「本机做的」(两边结论相同);
 *  第 3 期安装卡上「读〈原插件〉的数据」那一格(按拓展 × 原插件存下的用户选择)接在 addonDataGrant —— 只能放宽到用户点过头的那一边。
 *  宿主自动跑样例的沙箱(window.tangu.sandbox.self.samples,12-09)里:被测拓展照主窗带来的结论放行或拒绝 —— 有按原插件的
 *  那份(baseDataBy)就只认它对这个原插件的那一项;没有时单原插件的拓展看 baseData,适配拓展一律不给(别拿一边的结论放行另一边)。
 *  这两个字段只认自有属性(沙箱里的插件代码改得了 Object.prototype,继承来的不算)。
 *  不按开发副本算「本机做的」—— 样例的结论要和用户那份里一样;那个沙箱里别的拓展一律不给。 */
export function addonBaseDataAllowed(self: Pick<AmadeusPlugin, 'id' | 'packageId' | 'dev' | 'shadowsInstalled' | 'extends'> | undefined, plugins: readonly Pick<AmadeusPlugin, 'id' | 'packageId' | 'extensible'>[], basePackageId?: string): boolean {
  if (basePackageId && !authorAllowsAddonData(pluginDependencyIndex(plugins).get(basePackageId)?.extensible)) return false
  const sbx = sampleSandboxSelf()
  if (sbx) {
    if (!self || self.id !== sbx.pluginId) return false
    const by = hasOwn.call(sbx.samples, 'baseDataBy') ? sbx.samples.baseDataBy : undefined
    if (by) return !!basePackageId && hasOwn.call(by, basePackageId) && by[basePackageId] === true
    return (self.extends?.length ?? 0) < 2 && sbx.samples.baseData === true
  }
  if (addonMadeHere(self, plugins)) return true
  // 用户的选择只管商店来的拓展(market-<条目 id>);手放进插件文件夹的照旧不给
  return !!self && MARKET_ITEM_ID.test(self.id) && !!basePackageId && grantOf(self.id, basePackageId) === true
}

/** 测试用的接缝(第 2 期第 6 步「换上前后读数据的判定一致」那条要喂三档:给 / 不给 / 没表态);产品里恒为 addonDataGrant。 */
let grantOf: (addonId: string, basePackageId: string) => boolean | undefined = (a, b) => addonDataGrant(a, b)
export function setAddonDataGrantForTest(fn: ((addonId: string, basePackageId: string) => boolean | undefined) | null): void {
  grantOf = fn ?? ((a, b) => addonDataGrant(a, b))
}

/** 用户对「拓展 `addonId` 读原插件 `basePackageId` 的数据」点过的头(true 给 / false 不给 / undefined 没表态)。
 *  第 3 期 C3:订阅确认卡上「读取〈原插件〉另存的数据」那一格 / 设置里原插件页「拓展」一节的开关,按拓展 × 原插件包名存在主进程
 *  (dataAccess.ts 的缓存跟着它);还没读到 / 读不出 = undefined(不给)。 */
export function addonDataGrant(addonId: string, basePackageId: string): boolean | undefined {
  return addonDataChoice(addonId, basePackageId)
}

function authorDenial(pkg: string): AddonDataError {
  return new AddonDataError('author-closed', `The author of "${pkg}" disabled add-on access to its saved data`)
}

/** 只认完整的拒绝消息(含 Electron 的 invoke 包装),不把 I/O 错误中出现的文件名当原因码。 */
function mainDenial(e: unknown, pkg: string): AddonDataError | null {
  const m = /^(?:Error invoking remote method '[^']+': )?(?:Error: )?addon-data-denied: ([a-z-]+)$/.exec(e instanceof Error ? e.message : String(e))
  if (!m) return null
  if (m[1] === 'author-closed') return authorDenial(pkg)
  if (m[1] === 'sealed') return new AddonDataError('sealed', `"${pkg}" keeps credentials in its data (or can't be identified); add-ons can't read it`)
  if (m[1] === 'not-allowed') return new AddonDataError('not-allowed', `This add-on is not allowed to read the saved data of "${pkg}" (Settings › Plugins › ${pkg} › Add-ons)`)
  return new AddonDataError('not-allowed', `The host refused to read the saved data of "${pkg}" for this add-on (${m[1]})`)
}

/** 模块装载时就拿住(插件代码还没跑):沙箱里的插件改写 Object.prototype.hasOwnProperty 也换不掉这一份。 */
const hasOwn = Object.prototype.hasOwnProperty
/** 是不是宿主自动跑样例的沙箱:self 上**有** samples 这一项就算(自有与否都算 —— 宁可当成沙箱拒掉,也不落到「本机做的」那一支);
 *  里面的结论只认自有的、合格的,不合格 = 一律不给(pluginId 对不上)。 */
function sampleSandboxSelf(): { pluginId: string; samples: { baseData: boolean; baseDataBy?: Record<string, boolean> } } | null {
  let s: { pluginId?: unknown; samples?: unknown } | undefined
  try { s = typeof window !== 'undefined' ? window.tangu?.sandbox?.self as typeof s : undefined } catch { s = undefined }
  if (!s || typeof s !== 'object') return null
  let present = false
  try { present = 'samples' in s } catch { present = true }
  if (!present) return null
  const deny = { pluginId: '', samples: { baseData: false } }
  try {
    const samples = hasOwn.call(s, 'samples') ? s.samples as { baseData?: unknown; baseDataBy?: unknown } : undefined
    if (!samples || typeof samples !== 'object' || typeof s.pluginId !== 'string' || !hasOwn.call(s, 'pluginId')) return deny
    const by = hasOwn.call(samples, 'baseDataBy') ? samples.baseDataBy : undefined
    return {
      pluginId: s.pluginId,
      samples: { baseData: hasOwn.call(samples, 'baseData') && samples.baseData === true, ...(by && typeof by === 'object' ? { baseDataBy: by as Record<string, boolean> } : {}) },
    }
  } catch { return deny }
}

/** 原插件封没封(按它的包名,也认运行身份)。 */
export const baseSealed = (base: Pick<AmadeusPlugin, 'id' | 'packageId'>): boolean =>
  SEALED_BASES.has(base.packageId ?? base.id) || SEALED_BASES.has(base.id)

// ── 读过哪些字段 ──────────────────────────────────────────────────────────────────

export type AddonFieldType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array'
/** 一个拓展读过的字段:按原插件版本分开记(路径 → 类型;同一路径见过几种类型就用 `|` 连起来)。 */
export interface AddonFieldRecord {
  /** 原插件的包名。 */
  base: string
  versions: Record<string, Record<string, string>>
}

const FIELD_KEY = (addonId: string): string => `amadeus.addon.dataFields.${addonId}`
const MAX_FIELDS = 500
const MAX_VERSIONS = 3
const fieldRecords = new Map<string, { rec: AddonFieldRecord; writable: boolean }>()
/** 没有原型的字典:版本号、路径是外来的字符串(版本写成 `__proto__` 也只是一个键,不碰 Object.prototype)。 */
const dict = <T>(from?: Record<string, T>): Record<string, T> => {
  const out = Object.create(null) as Record<string, T>
  if (from && typeof from === 'object') for (const k of Object.keys(from)) out[k] = from[k]
  return out
}
const dirty = new Set<string>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

/** 解析本机那份(形状不对就抛)。 */
function parseFieldRecord(raw: string, base: string): AddonFieldRecord {
  const parsed = JSON.parse(raw) as AddonFieldRecord
  if (!parsed || typeof parsed !== 'object' || typeof parsed.versions !== 'object' || !parsed.versions) throw new Error('bad record')
  const versions = dict<Record<string, string>>()
  for (const [v, fields] of Object.entries(parsed.versions)) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.values(fields).some((t) => typeof t !== 'string')) throw new Error('bad record')
    versions[v] = dict(fields as Record<string, string>)
  }
  return { base: typeof parsed.base === 'string' ? parsed.base : base, versions }
}

/** 读本机记下的那份;读不出来(坏 JSON / 存储不可用)→ 不知道:这次运行只记在内存里,不写回去盖掉原来那份。 */
function loadFieldRecord(addonId: string, base: string): { rec: AddonFieldRecord; writable: boolean } {
  const hit = fieldRecords.get(addonId)
  if (hit) return hit
  let entry: { rec: AddonFieldRecord; writable: boolean }
  try {
    const raw = localStorage.getItem(FIELD_KEY(addonId))
    entry = { rec: raw == null ? { base, versions: dict() } : parseFieldRecord(raw, base), writable: true }
  } catch {
    entry = { rec: { base, versions: dict() }, writable: false }
  }
  fieldRecords.set(addonId, entry)
  return entry
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

/** 本机那份 ∪ 这个窗口内存里的(同一路径类型取并集;每版封顶、留最近几版)。几个窗口各记各的,写回前先并上别的窗口写的。 */
function mergeFieldRecords(stored: AddonFieldRecord, mem: AddonFieldRecord): AddonFieldRecord {
  const versions = dict<Record<string, string>>()
  for (const src of [stored.versions, mem.versions]) {
    for (const [v, fields] of Object.entries(src)) {
      const out = own(versions, v) ? versions[v] : dict<string>()
      for (const [p, t] of Object.entries(fields)) {
        if (!own(out, p) && Object.keys(out).length >= MAX_FIELDS) continue
        out[p] = unionTypes(own(out, p) ? out[p] : undefined, t)
      }
      versions[v] = out
    }
  }
  const keys = Object.keys(versions)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_VERSIONS))) delete versions[k]
  return { base: mem.base, versions }
}

function persistFields(): void {
  flushTimer = null
  for (const addonId of dirty) {
    const entry = fieldRecords.get(addonId)
    if (!entry?.writable) continue
    try {
      // 写回前重读:别的窗口(设置浮窗里也跑着这个拓展)记的字段并进来,不整份盖掉;那份这时读不出来 → 不写(不覆盖坏的原文)
      const raw = localStorage.getItem(FIELD_KEY(addonId))
      if (raw != null) {
        let stored: AddonFieldRecord
        try { stored = parseFieldRecord(raw, entry.rec.base) } catch { entry.writable = false; continue }
        entry.rec = mergeFieldRecords(stored, entry.rec)
      }
      localStorage.setItem(FIELD_KEY(addonId), JSON.stringify(entry.rec))
    } catch { /* 存不下:只留在内存里 */ }
  }
  dirty.clear()
}

function noteField(addonId: string, base: string, version: string, path: string, type: AddonFieldType | 'keys' | 'probe'): void {
  const entry = loadFieldRecord(addonId, base)
  const versions = entry.rec.versions
  if (!Object.prototype.hasOwnProperty.call(versions, version)) {
    versions[version] = dict()
    const keys = Object.keys(versions)
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_VERSIONS))) delete versions[k]
  }
  const fields = versions[version]
  const had = Object.prototype.hasOwnProperty.call(fields, path) ? fields[path] : undefined
  if (had === undefined && Object.keys(fields).length >= MAX_FIELDS) return
  const next = had === undefined ? type : had.split('|').includes(type) ? had : [...had.split('|'), type].sort().join('|')
  if (next === had) return
  fields[path] = next
  dirty.add(addonId)
  if (!flushTimer) flushTimer = setTimeout(persistFields, 0)
}

const typeOf = (v: unknown): AddonFieldType =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object'
    : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'

/** 包一层记录访问的视图:读到一个自有字段就记「路径 + 类型」,对象 / 数组接着包。同一个对象回同一个视图(`x.a === x.a`)。
 *  对象被枚举(ownKeys)记 `<路径>{}`、键被探(has / getOwnPropertyDescriptor)记 `<路径>?`(见文件头)。 */
function recordingView<T>(value: T, note: (path: string, type: AddonFieldType | 'keys' | 'probe') => void): T {
  const views = new WeakMap<object, object>()
  const safe = (path: string, type: AddonFieldType | 'keys' | 'probe'): void => { try { note(path, type) } catch { /* 记账出错不挡读 */ } }
  const wrap = (target: object, path: string): object => {
    const hit = views.get(target)
    if (hit) return hit
    const isArr = Array.isArray(target)
    const view = new Proxy(target, {
      get(t, key, receiver) {
        const v = Reflect.get(t, key, receiver)
        if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(t, key) || (isArr && key === 'length')) return v
        const child = isArr ? `${path}[]` : `${path}.${key}`
        safe(child, typeOf(v))
        return v && typeof v === 'object' ? wrap(v, child) : v
      },
      ownKeys(t) {
        if (!isArr) safe(`${path}${ENUMERATED_SUFFIX}`, 'keys')
        return Reflect.ownKeys(t)
      },
      has(t, key) {
        if (!isArr && typeof key === 'string') safe(`${path}.${key}${PROBED_SUFFIX}`, 'probe')
        return Reflect.has(t, key)
      },
      getOwnPropertyDescriptor(t, key) {
        if (!isArr && typeof key === 'string') safe(`${path}.${key}${PROBED_SUFFIX}`, 'probe')
        return Reflect.getOwnPropertyDescriptor(t, key)
      },
    })
    views.set(target, view)
    return view
  }
  try { note('$', typeOf(value)) } catch { /* 同上 */ }
  return value && typeof value === 'object' ? (wrap(value as object, '$') as T) : value
}

/** 拓展在原插件某一版读过的字段(路径 → 类型;含标记):本机那份 ∪ 这个窗口内存里的。本机那份读不出来 → 'unknown'
 *  (不当成「没读过」:dataCheck.ts 据此当「不知道」、不推基线)。 */
export function addonDataFieldsAt(addonId: string, version: string): Record<string, string> | 'unknown' {
  let stored: Record<string, string> = {}
  try {
    const raw = localStorage.getItem(FIELD_KEY(addonId))
    if (raw != null) {
      const rec = parseFieldRecord(raw, '')
      if (own(rec.versions, version)) stored = rec.versions[version]
    }
  } catch { return 'unknown' }
  const mem = fieldRecords.get(addonId)
  const live = mem && own(mem.rec.versions, version) ? mem.rec.versions[version] : {}
  const out: Record<string, string> = { ...stored }
  for (const [p, t] of Object.entries(live)) out[p] = unionTypes(own(out, p) ? out[p] : undefined, t)
  return out
}

/** 一个拓展读过的字段(没读过 → undefined)。 */
export function addonDataFields(addonId: string): AddonFieldRecord | undefined {
  const hit = fieldRecords.get(addonId)
  if (hit) return hit.rec
  try {
    const raw = localStorage.getItem(FIELD_KEY(addonId))
    return raw == null ? undefined : (JSON.parse(raw) as AddonFieldRecord)
  } catch { return undefined }
}

// ── ctx.base 的成员 ───────────────────────────────────────────────────────────────

const pluginCatalog = async (): Promise<readonly AmadeusPlugin[]> => (await import('../pluginStore')).usePluginStore.getState().plugins

const PAUSED: ReadonlySet<string> = new Set(['paused', 'faulted', 'mismatch', 'data-changed'])

function assertPrivateRead(env: AddonFacadeEnv, plugins: readonly AmadeusPlugin[], base: AmadeusPlugin, what: string): void {
  if (!authorAllowsAddonData(base.extensible)) throw authorDenial(base.packageId ?? base.id)
  if (baseSealed(base)) throw new AddonDataError('sealed', `"${base.packageId ?? base.id}" keeps credentials in its ${what}; add-ons can't read it`)
  const self = plugins.find((p) => p.id === env.addonId)
  if (!addonBaseDataAllowed(self, plugins, env.base.packageId)) {
    // 商店来的(market-<条目 id>):看用户在订阅卡 / 设置里给没给这一边
    if (self && MARKET_ITEM_ID.test(self.id)) throw new AddonDataError('not-allowed', `This add-on is not allowed to read the base plugin's ${what} (Settings › Plugins › ${env.base.packageId} › Add-ons)`)
    throw new AddonDataError('not-local', `Only add-ons made on this device can read the base plugin's ${what} for now`)
  }
}

/** A provider runs in the renderer. Check the current owner and grant in the same turn as the call and again before delivery. */
export async function pointReadGuard(env: AddonFacadeEnv): Promise<() => AmadeusPlugin> {
  await loadAddonDataChoices()
  const { usePluginStore } = await import('../pluginStore')
  return () => {
    if (!env.scope.alive()) throw new AddonDataError('disposed', 'The add-on was turned off')
    const { plugins } = usePluginStore.getState()
    const base = pluginDependencyIndex(plugins).get(env.base.packageId)
    if (!base || base.id !== env.base.id || base.blocked) throw new AddonDataError('base-missing', 'The base plugin is unavailable')
    assertPrivateRead(env, plugins, base, 'data')
    return base
  }
}

export function createDataMembers(env: AddonFacadeEnv): AddonDataMembers {
  const alive = (): boolean => env.scope.alive()
  /** 数据格式的基线 / 放行、读过的字段记在哪把 key 上(适配拓展按原插件分开,context.ts 给)。 */
  const rid = env.recordKey ?? env.addonId
  const disposed = (): AddonDataError => new AddonDataError('disposed', 'The add-on was turned off')
  const settled = <T>(v: T): T => { if (!alive()) throw disposed(); return v }
  // 每种读一条挂接(同一处读多少次都只一条;被宿主停了的这一处就不给读)
  const hooks = new Map<string, AddonHookRecord>()
  const touch = (name: string): void => {
    const had = hooks.get(name)
    if (had && addonHooks.get(had.id) === had) {
      if (PAUSED.has(had.status)) throw new AddonDataError('paused', `Reading ${name} is paused for this add-on`)
      return
    }
    const { hook } = addonHooks.register({ addonId: env.addonId, baseId: env.base.id, kind: 'data-read', target: { name } }, env.scope)
    hooks.set(name, hook)
  }

  /** 读另存的 JSON / 数据文件夹之前:拓展还在、原插件装着、没封、拓展是本机做的(或用户在商店 / 设置里给了这一边)。返回此刻的原插件。 */
  const privateRead = async (what: string): Promise<AmadeusPlugin> => {
    if (!alive()) throw disposed()
    await loadAddonDataChoices() // 用户的选择先读到(还没读到 = 没表态,会把刚启动时的第一次读错拒掉)
    if (!alive()) throw disposed()
    const plugins = settled(await pluginCatalog())
    const base = plugins.find((p) => p.id === env.base.id)
    if (!base) throw new AddonDataError('base-missing', `The base plugin "${env.base.packageId}" is not installed`)
    assertPrivateRead(env, plugins, base, what)
    touch(what)
    return base
  }

  const storageCall = async <T>(op: 'readText' | 'list', path: string, allowRoot: boolean): Promise<T> => {
    const rel = normalizeStoragePath(path, { allowRoot, appLayer: true }) // 不合法的路径当场拒(和 ctx.storage 同一条规则)
    const base = settled(await privateRead('storage'))
    const bridge = dataFor(amadeus, env.scope)?.pluginStorage
    if (!bridge) throw new AddonDataError('unavailable', 'Plugin storage is not available on this host')
    let out: T
    try { out = await bridge.call(amadeus, { id: base.id, op, path: rel, addon: env.addonId } as never) as T } catch (e) { throw mainDenial(e, base.packageId ?? base.id) ?? e }
    return settled(out)
  }

  return {
    async files(glob) {
      if (typeof glob !== 'string' || !normalizeVaultPath(glob).trim()) throw new TypeError('ctx.base.files needs a glob such as "**/*.deck.md"')
      const re = globToRegExp(glob)
      if (!alive()) throw disposed()
      if (typeof amadeus?.listPages !== 'function' || typeof amadeus?.listFiles !== 'function') {
        throw new AddonDataError('unavailable', 'Vault listing is not available on this host')
      }
      touch(`files:${normalizeVaultPath(glob)}`)
      // 直接走桥(不用 ctx.app.listFiles 那份 1.5 秒缓存、读失败当空的清单):读失败照实 reject
      const [pages, files] = await Promise.all([amadeus.listPages(), amadeus.listFiles()])
      const all = new Set([...(pages ?? []), ...(files ?? [])].map((p) => String(p).replace(/\\/g, '/')))
      return settled([...all].filter((p) => re.test(p)).sort())
    },
    data: {
      async read<T>(): Promise<T | null> {
        const base = settled(await privateRead('data'))
        const bridge = dataFor(amadeus, env.scope)?.peekPluginData // 没有只读口的宿主不退回 readPluginData(那条会记账)
        if (!bridge) throw new AddonDataError('unavailable', 'Plugin data is not available on this host')
        // 只读本机那份(readLocalPluginData:读错误 / 坏 JSON → PluginDataUnreadableError),不碰同步、不记账
        const pausedError = (changed: readonly { path: string }[]): AddonDataError => {
          const paths = changed.slice(0, 3).map((c) => c.path.replace(/^\$\.?/, '') || '(root)').join(', ')
          return new AddonDataError('data-changed', `The saved data of "${base.packageId ?? base.id}" changed format in ${base.version} (${paths}); reading it is paused until the user turns this add-on on anyway in Settings › Plugins`)
        }
        let denied: AddonDataError | null = null
        const raw = await readLocalPluginData(base.id, async () => {
          try { return await bridge.call(amadeus, base.id, env.addonId) } catch (e) { denied = mainDenial(e, base.packageId ?? base.id); throw e }
        }).catch((e) => { throw denied ?? e })
        settled(null)
        // 这一版已经判过「变了」、用户还没确认:文件这会儿没了(比如同步暂时移走)也照样停,不交出「没存过」
        const held = addonDataPaused(rid, { id: base.id, version: base.version || '' })
        if (held.paused) throw pausedError(held.changed)
        if (raw == null) return null // 没存过:不判(文件还没生成 = 不知道)
        const json = JSON.parse(raw) as T
        // 数据格式变了 · 等你确认(第 2 期第 2 步):交出去之前比一遍;只主窗推基线 / 记判定。原插件这一代的 setup 还没落定时
        // (它可能正在迁移自己的数据)只判不写:不拿迁移前的旧数据把基线推到新版,落定后主窗的探测再正式比
        const baseSettled = (await import('../pluginStore')).pluginSetupSettled(base.id)
        settled(null)
        const gate = judgeAddonData({
          addonId: rid, base: { id: base.id, version: base.version || '' }, json,
          fieldsAt: (v) => addonDataFieldsAt(rid, v), write: windowKind() === 'main' && baseSettled,
        })
        if (gate.paused) throw pausedError(gate.changed)
        const pkg = base.packageId ?? base.id
        return recordingView(json, (path, type) => noteField(rid, pkg, base.version || '', path, type))
      },
    },
    storage: {
      readText: (path) => storageCall<string | null>('readText', path, false),
      async list(path) {
        const entries = await storageCall<PluginStorageEntry[]>('list', path ?? '', true)
        return (entries ?? []).map((e) => ({ ...e, isDir: e.kind === 'folder' }))
      },
    },
  }
}

/** 「数据还在不在」:挂接这一级不判('unknown');字段级的判断在拓展整体上(dataCheck.ts,第 2 期第 2 步)。 */
export function checkDataTarget(_hook: AddonHookRecord): AddonPresence {
  return 'unknown'
}

/** 只给测试用:清掉内存里的字段记录与待写。 */
export function resetAddonDataForTest(): void {
  fieldRecords.clear()
  dirty.clear()
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
}
