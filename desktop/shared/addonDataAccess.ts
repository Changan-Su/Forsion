/**
 * 「读取原插件另存的数据」的用户选择(插件拓展 第 3 期 C3,2026-12-11):主进程和渲染层共用的那几样。
 *
 * 选择按「拓展(运行身份,商店来的 = market-<条目 id>)× 原插件包名」存,true = 给、false = 不给、没有这一项 = 没表态。
 * 存在主进程那份(<forsionHome>/addon-data-access.json,electron/addonDataAccess.ts):读数据的闸在两边都认它 ——
 * 渲染层的 addonDataGrant 读它的缓存,主进程的读口(pluginDataPeek / pluginStorage 代拓展读)自己读这份文件,不信渲染层带来的结论。
 * 读失败 = 不知道:谁也不给,也不拿「不知道」去写回(盖掉原来那份)。
 */
import { MARKET_ITEM_ID } from './products'

/**
 * 封存名单:已知把令牌 / 密钥存进 `saveData` 那份 JSON(或数据文件夹)的原插件,按包名(manifest id)封,拓展读不到这两样。
 * 令牌搬进 `ctx.secrets` 之后再拿掉。依据写在每一条后面(12-05 在仓里逐个查过首方插件的 saveData;只从 localStorage 读登录令牌、不存的不算,如 zotero)。
 * 主进程的读口也按它拒(C3 起两边共用这一份)。
 */
export const SEALED_BASES: ReadonlySet<string> = new Set([
  // 后台管理:登录后把服务器管理员会话令牌存进 JSON(forsion-plugin-server-admin main.js:631 saveCfg → ctx.saveData)
  'server-admin',
  // 健康:小米健康授权的访问密钥 spaceKey 存进 JSON(Genesis extensions/forsion-health main.js:252)
  'forsion-health',
  // Obsidian 桥:替它托管的每个 Obsidian 插件存设置,用户从社区目录装的插件常把 API key 放在设置里(src/runtime.js:270 → persist)
  'forsion-plugin-obsidian-bridge',
  // 方案 4.9 定的首方敏感插件:今天都不调 saveData(账号令牌在主进程 / localStorage),按敏感先封,以后用了也不漏
  'forsion-extend',
  'forsion-business',
])

/** 拓展 → 原插件包名 → 选择。没有原型的字典(键是外来字符串)。 */
export type AddonDataChoices = Record<string, Record<string, boolean>>

const ADDON_ID = /^[a-z0-9][a-z0-9-]{0,99}$/
const PKG_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export const validAddonId = (v: unknown): v is string => typeof v === 'string' && ADDON_ID.test(v)
export const validBasePackage = (v: unknown): v is string => typeof v === 'string' && PKG_ID.test(v)

/** 文件内容 → 选择;形状不对就抛(调用方当「不知道」)。不合格的单项跳过,封存的原插件不收 true。 */
export function parseAddonDataChoices(text: string): AddonDataChoices {
  const parsed = JSON.parse(text) as { v?: unknown; choices?: unknown }
  if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || !parsed.choices || typeof parsed.choices !== 'object' || Array.isArray(parsed.choices)) throw new Error('bad addon data-access file')
  const out = Object.create(null) as AddonDataChoices
  for (const [addon, bases] of Object.entries(parsed.choices as Record<string, unknown>)) {
    if (!validAddonId(addon) || !bases || typeof bases !== 'object' || Array.isArray(bases)) continue
    const row = Object.create(null) as Record<string, boolean>
    for (const [base, value] of Object.entries(bases as Record<string, unknown>)) {
      if (!validBasePackage(base) || typeof value !== 'boolean') continue
      row[base] = value && !SEALED_BASES.has(base)
    }
    if (Object.keys(row).length) out[addon] = row
  }
  return out
}

/** 比较后写(⑯,12-12):`set(addonId, patch, expect)` 的 expect —— 原插件包名 → 写之前此刻应是的值(null = 没设过)。 */
export type AddonDataExpect = Record<string, boolean | null>
/**
 * `addons:dataAccess:set` 的回包。不带 expect:与以前逐字相同(改后的整份;读不出就抛)。带 expect:
 *  - 主进程在同一次写盘里按读出来的口径(parseAddonDataChoices)比对 expect 里每一项,全部相等才写 → `{ ok: true, choices }`;
 *  - 有一项不等 → `{ ok: false, reason: 'changed', current }`(current = expect 里那几项此刻的值,null = 没设过),不写、不广播;
 *  - 原来那份读不出(不是「没有这个文件」)→ `{ ok: false, reason: 'unreadable' }`,不写。
 */
export type AddonDataSetResult =
  | { ok: true; choices: AddonDataChoices }
  | { ok: false; reason: 'changed'; current: Record<string, boolean | null> }
  | { ok: false; reason: 'unreadable' }
  | { ok: false; reason: 'held' }

export type GrantReason = 'changed' | 'replaced' | 'no-instance' | 'no-digest' | 'invalid' | 'legacy'
export interface GrantSnapshot {
  subscriptionId: string | null
  digest: string | null
  expect: boolean | null
}
export interface GrantBaseline {
  was: boolean | null
  wasUnknown: boolean
  // Only imported v1 decisions can have a different local baseline.
  here?: boolean | null
  parts?: { unreadable: boolean; unknown: boolean }
  unresolvedRefusal?: true
}
export interface GrantDecision {
  /** Revision visible to the user before the first asynchronous step of a card. */
  expectedGen?: number
  proto?: 'patch'
  /** A settings allow still needs the GET result or the installed ft1 check. */
  verifyDigest?: true
  want: boolean
  itemId: string
  parentId: string
  snap: GrantSnapshot | null
  legacy: GrantBaseline
}
export type GrantRecord = GrantDecision & { gen: number; at: number; fromSettings?: true } & (
  { state: 'send' } | { state: 'review'; reason: GrantReason }
)
export type GrantGens = Record<string, Record<string, number>>
export type GrantRecords = Record<string, Record<string, Record<string, GrantRecord>>>
export function grantGeneration(gens: GrantGens | undefined, addon: string, base: string): number {
  const row = gens?.[addon]
  return row && Object.hasOwn(row, base) ? row[base] : 0
}
export interface GrantState {
  ok: true
  choices: AddonDataChoices
  masked: AddonDataChoices
  gens: GrantGens
  /** A committed unsubscribe cleanup invalidates old reads even for unanswered parents. */
  epochs?: Record<string, number>
  records: GrantRecords
}
export type GrantRead = GrantState | { ok: false }
export interface LegacyGrantNote {
  slug: string
  itemId: string
  at: number
  want: Record<string, boolean>
  pkg: Record<string, string>
  was: Record<string, boolean>
  here: Record<string, boolean | null> | null
  wasUnknown?: boolean
  parts?: Record<string, { at: number; unknown?: boolean; unreadable?: boolean }>
}

// A v1 refusal without a package mapping applies to each original until that
// original receives its own explicit confirmation.
export const UNBOUND_LEGACY_REFUSAL = '*'

export const legacyGrantKey = (value: unknown): value is string =>
  typeof value === 'string' && !!value && value !== '__proto__'
const legacyObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const legacyChoices = (value: unknown, nullable = false): boolean => legacyObject(value) &&
  Object.entries(value).every(([id, choice]) => legacyGrantKey(id) && (typeof choice === 'boolean' || (nullable && choice === null)))
const optionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean'

export function legacyGrantBase(note: LegacyGrantNote, id: string): string | undefined {
  const base = Object.hasOwn(note.pkg, id) ? note.pkg[id] : undefined
  if (validBasePackage(base)) return base
  const placeholder = id.startsWith('@') ? id.slice(1) : undefined
  if (note.want[id] === false && validBasePackage(placeholder)) return placeholder
}

export function isLegacyGrantNote(value: unknown): value is LegacyGrantNote {
  if (!legacyObject(value) || !legacyGrantKey(value.itemId) || !validAddonId(value.slug) ||
      !MARKET_ITEM_ID.test(value.slug) || value.slug !== 'market-' + value.itemId || !Number.isFinite(value.at) ||
      !legacyChoices(value.want) || !legacyChoices(value.was) || !legacyObject(value.pkg) ||
      (value.here !== null && !legacyChoices(value.here, true)) || !optionalBoolean(value.wasUnknown)) return false
  if (value.parts !== undefined && (!legacyObject(value.parts) || !Object.entries(value.parts).every(([id, part]) =>
    legacyGrantKey(id) && legacyObject(part) && Number.isFinite(part.at) && optionalBoolean(part.unknown) &&
    optionalBoolean(part.unreadable)))) return false
  const note = value as unknown as LegacyGrantNote
  return Object.keys(note.want).every((id) => legacyGrantBase(note, id) !== undefined ||
    (note.want[id] === false && !Object.hasOwn(note.pkg, id)))
}

export type GrantAnnotation = Pick<GrantDecision, 'snap' | 'parentId' | 'proto' | 'verifyDigest'> & {
  was: boolean | null
  wasUnknown?: true
  requireCurrentGen?: true
}
export type GrantResult = 'done' | { review: GrantReason }
export interface GrantOperations {
  confirm(account: string | null, addon: string, patch: Record<string, GrantDecision>, record?: boolean | 'setting', epoch?: number): Promise<GrantState>
  queueSetting(account: string, addon: string, base: string, gen: number, parentId: string, want: boolean, epoch?: number): Promise<GrantState>
  annotate(account: string, addon: string, base: string, gen: number, annotation: GrantAnnotation): Promise<GrantState>
  settle(account: string, addon: string, base: string, gen: number, result: GrantResult): Promise<GrantState>
  retire(account: string, addon: string, base: string, gen: number): Promise<GrantState>
  fill(addon: string, patch: Record<string, boolean>, gensSeen: Record<string, number>, account?: string, epoch?: number): Promise<GrantState>
  /** `gensSeen` null = the choices before the request could not be read: allows are revoked, refusals stay. */
  unsubscribed(account: string, addon: string, gensSeen: Record<string, number> | null): Promise<GrantState>
  importLegacy(account: string, notes: LegacyGrantNote[]): Promise<GrantState>
  digest(addon: string): Promise<string | null>
}
