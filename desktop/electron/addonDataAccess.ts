/**
 * 「读取原插件另存的数据」的用户选择 —— 主进程这一份(插件拓展 第 3 期 C3,2026-12-11)。形状与封存名单在 shared/addonDataAccess.ts。
 *
 *  - addon-data-access.json v1 中 choices 存本机原值,gens 存确认代次,records 按账号保存待送与待复核决定。
 *    没有这一项 = 没表态。写是「读 → 只改目标那一行 → 整份原子写(临时文件 + rename)」,一个接一个排队,别的行(哪怕这一版看不懂)原样留着;
 *    读不出来(不是「没有这个文件」)= 不知道:读的一方当谁都不给,写的一方拒写(绝不拿「不知道」写回去盖掉原来那份)。
 *    只收商店来的拓展(market-<条目 id>);封存的原插件不收 true。
 *  - 闸(`addonReadAllowed`):主进程代拓展读原插件那份 JSON(pluginDataPeek)/ 数据文件夹(pluginStorage 带 addon)时调,
 *    自己读这份文件,不信渲染层带来的结论;只能收窄:
 *      · 封存的原插件一律不给;
 *      · 样例 / 适配核对的沙箱实例(启动参数里带 samples):只给被测的那个拓展,照启动参数里的结论(baseDataBy 按原插件包名;没有就看 baseData);
 *      · 商店来的拓展(market-<条目 id>):它的文件夹在 plugins/ 下、清单 extends 写着这个原插件、用户在这份选择里点过「给」才给;
 *      · 别的拓展(本机做的开发副本、手放进插件文件夹的):这份选择不管它们,照以前(渲染层按「本机做的」判)。
 */
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { extendsEntries } from '../../tangu-agent/src/contracts/addonRebase'
import { MARKET_ITEM_ID } from '../shared/products'
import { authorAllowsAddonData, sanitizeExtensible } from '../shared/amadeus/ipc'
import { SEALED_BASES, UNBOUND_LEGACY_REFUSAL, grantGeneration as generation, isLegacyGrantNote, legacyGrantBase, parseAddonDataChoices, validAddonId, validBasePackage, type AddonDataChoices, type AddonDataExpect, type AddonDataSetResult } from '../shared/addonDataAccess'

import { addonFolderDigest } from './addonDigest'
import type { GrantGens, GrantRecords, GrantRecord, GrantRead, GrantState, GrantOperations, GrantDecision, GrantReason } from '../shared/addonDataAccess'

export const ADDON_DATA_ACCESS_FILE = 'addon-data-access.json'
export type AddonDataChoicesRead = GrantRead
export type AddonDataPatch = Record<string, boolean | null> | null

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const dict = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const key = (v: unknown): v is string => typeof v === 'string' && !!v && v !== '__proto__'
const market = (v: unknown): v is string => validAddonId(v) && MARKET_ITEM_ID.test(v)
const bit = (v: unknown) => v === null || typeof v === 'boolean'
const reasons: GrantReason[] = ['changed', 'replaced', 'no-instance', 'no-digest', 'invalid', 'legacy']
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('addon data access: invalid grant data')
}

type Raw = { v: 1; choices: Record<string, unknown>; gens?: GrantGens; epochs?: GrantState['epochs']; records?: GrantRecords; confirmed?: Record<string, true> }
type Store = Raw & { gens: GrantGens; records: GrantRecords }
const confirmationKey = (account: string, addon: string, base: string) => JSON.stringify([account, addon, base])
function checkGens(row: Record<string, number>) {
  check(dict(row))
  for (const [base, gen] of Object.entries(row)) check(validBasePackage(base) && Number.isSafeInteger(gen) && gen >= 0)
}
function checkDecision(d: GrantDecision) {
  check(dict(d) && key(d.itemId) && key(d.parentId) && typeof d.want === 'boolean')
  const { snap, legacy } = d
  if ('proto' in d) check(d.proto === 'patch' && snap !== null)
  if ('verifyDigest' in d) check(d.verifyDigest === true && d.want && (d.proto === 'patch' || (snap === null && legacy.wasUnknown)))
  check(snap === null || (dict(snap) && (snap.subscriptionId === null || key(snap.subscriptionId)) &&
    (snap.digest === null || key(snap.digest)) && bit(snap.expect)))
  check(dict(legacy) && bit(legacy.was) && typeof legacy.wasUnknown === 'boolean')
  if ('here' in legacy) check(bit(legacy.here))
  if ('parts' in legacy) check(dict(legacy.parts) && typeof legacy.parts.unknown === 'boolean' && typeof legacy.parts.unreadable === 'boolean')
  if ('unresolvedRefusal' in legacy) check(legacy.unresolvedRefusal === true && !d.want)
}

// Invalid sections cannot be treated as empty. Keep the original object for legacy revocation writes.
function snapshot(raw: Raw): GrantState {
  const { gens = {}, records = {} } = raw
  check(dict(gens) && dict(records))
  if (raw.epochs !== undefined) {
    check(dict(raw.epochs))
    for (const [addon, epoch] of Object.entries(raw.epochs))
      check(market(addon) && Number.isSafeInteger(epoch) && epoch >= 0)
  }
  if (raw.confirmed !== undefined) check(dict(raw.confirmed) && Object.values(raw.confirmed).every(v => v === true))
  for (const [a, row] of Object.entries(gens)) { check(market(a)); checkGens(row) }
  const choices = parseAddonDataChoices(JSON.stringify(raw))
  const masked = Object.fromEntries(Object.entries(choices).map(([a, row]) => [a, { ...row }]))
  for (const [account, addons] of Object.entries(records)) {
    check(key(account) && dict(addons))
    for (const [a, row] of Object.entries(addons)) {
      check(market(a) && dict(row))
      for (const [b, r] of Object.entries(row)) {
        checkDecision(r)
        if ('fromSettings' in r) check(r.fromSettings === true)
        if (b === UNBOUND_LEGACY_REFUSAL) {
          check(r.legacy.unresolvedRefusal && r.state === 'review' && r.reason === 'legacy' && r.gen === 0 && Number.isFinite(r.at))
          for (const base of Object.keys(choices[a] ?? {})) {
            if (generation(gens, a, base) === 0) masked[a][base] = false
          }
          continue
        }
        const g = generation(gens, a, b)
        check(validBasePackage(b) && Number.isSafeInteger(r.gen) && r.gen >= -1 && r.gen <= g && Number.isFinite(r.at))
        check(r.state === 'send' || (r.state === 'review' && reasons.includes(r.reason)))
        if (r.gen === g && (r.state === 'review' || !r.want)) (masked[a] ??= {})[b] = false
      }
    }
  }
  return { ok: true, choices, masked, gens, records, epochs: raw.epochs ?? {} }
}
function held(s: GrantState, a: string, b: string) {
  const gen = generation(s.gens, a, b)
  return Object.values(s.records).some((rows) => rows[a]?.[b]?.gen === gen ||
    (gen === 0 && !!rows[a]?.[UNBOUND_LEGACY_REFUSAL]))
}
function writeChoice(s: Raw, a: string, b: string, value: boolean | null) {
  const row = dict(s.choices[a]) ? s.choices[a] : {}
  if (value === null) delete row[b]
  else row[b] = value
  if (Object.keys(row).length) s.choices[a] = row
  else delete s.choices[a]
}
function drop(records: GrantRecords, account: string, a: string, b: string) {
  const row = records[account]?.[a]
  if (!row) return
  delete row[b]
  if (!Object.keys(row).length) delete records[account][a]
  if (!Object.keys(records[account]).length) delete records[account]
}
function put(records: GrantRecords, account: string, a: string, b: string, r: GrantRecord) {
  if (!Object.hasOwn(records, account)) records[account] = {}
  const row = records[account][a] ??= {}
  // Keep the item in place, but move a reconfirmed parent behind its siblings
  // just like the legacy pending-cell merge.
  delete row[b]
  row[b] = r
}

export function createAddonDataAccess(o: {
  home(): string
  broadcast?(r: GrantRead): void
  io?: Pick<typeof import('node:fs/promises'), 'writeFile' | 'rename'>
}) {
  const file = (): string => join(o.home(), ADDON_DATA_ACCESS_FILE)
  const io = o.io ?? { writeFile, rename }
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p }

  function notify(out: GrantRead) {
    try { o.broadcast?.(out) } catch { /* A closed receiver cannot undo a rename. */ }
  }
  async function load(): Promise<Raw> {
    let text: string
    try { text = await readFile(file(), 'utf8') } catch (e) { if (isMissing(e)) return { v: 1, choices: {} }; throw e }
    parseAddonDataChoices(text)
    return JSON.parse(text)
  }
  async function readStore() {
    try {
      const raw = await load()
      return { raw, before: snapshot(raw) }
    } catch (error) {
      notify({ ok: false })
      throw error
    }
  }
  async function read(): Promise<GrantRead> {
    try { return (await readStore()).before } catch { return { ok: false } }
  }
  async function save(raw: Raw, out: GrantRead) {
    const text = JSON.stringify(raw, null, 2)
    await mkdir(o.home(), { recursive: true })
    const tmp = `${file()}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await io.writeFile(tmp, text)
      await io.rename(tmp, file())
    } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e }
    notify(out)
  }

  function change(edit: (raw: Store, before: GrantState) => void | false): Promise<GrantState> {
    return serial(async () => {
      const { raw, before } = await readStore()
      const store = Object.assign(raw, { gens: before.gens, records: before.records })
      if (edit(store, before) === false) return before
      const out = snapshot(store)
      await save(store, out)
      return out
    })
  }
  function onRecord(account: string, a: string, b: string, gen: number, edit: (r: GrantRecord, store: Store) => void | false) {
    return change((s) => {
      check(key(account) && market(a) && validBasePackage(b) && Number.isSafeInteger(gen))
      const r = s.records[account]?.[a]?.[b]
      if (r?.gen !== gen) return false
      return edit(r, s)
    })
  }
  const ops: GrantOperations = {
    confirm: (account, a, patch, record = true, epoch) => change((s) => {
      check((account === null || key(account)) && market(a) && dict(patch) && (typeof record === 'boolean' || record === 'setting'))
      if (epoch !== undefined && epoch !== (s.epochs?.[a] ?? 0)) throw new Error('Subscription changed')
      for (const [b, d] of Object.entries(patch)) {
        checkDecision(d)
        check(validBasePackage(b) && !(d.want && SEALED_BASES.has(b)))
        const { expectedGen, ...decision } = d
        const previous = generation(s.gens, a, b)
        if (expectedGen !== undefined && expectedGen !== previous) throw new Error('Choice changed')
        const gen = previous + 1
        ;(s.gens[a] ??= {})[b] = gen
        writeChoice(s, a, b, d.want)
        if (account !== null) {
          // Distinguish a superseding choice for this account from another
          // account using the same installation, even after delivery settles.
          ;(s.confirmed ??= {})[confirmationKey(account, a, b)] = true
          // Save a refusal even if the process exits before the Store identifies the parent.
          if (record === 'setting' && !d.want) put(s.records, account, a, b, {
            ...decision, parentId: '@' + b, fromSettings: true, gen, at: Date.now(), state: 'send',
          })
          else if (record === true) put(s.records, account, a, b, { ...decision, gen, at: Date.now(), state: 'send' })
          else drop(s.records, account, a, b)
        }
      }
    }),
    // Only a known parent makes a setting eligible for delivery.
    queueSetting: (account, a, b, gen, parentId, want, epoch) => change((s, before) => {
      check(key(account) && market(a) && validBasePackage(b) && key(parentId) && typeof want === 'boolean')
      if (epoch !== undefined && epoch !== (s.epochs?.[a] ?? 0)) return false
      if (!(gen > 0) || gen !== generation(s.gens, a, b) || before.choices[a]?.[b] !== want) return false
      const pending = s.records[account]?.[a]?.[b]
      if (pending?.gen === gen) {
        if (pending.fromSettings && pending.state === 'send' && pending.parentId === '@' + b && !pending.want && !want) {
          pending.parentId = parentId
          return
        }
        return false
      }
      ;(s.confirmed ??= {})[confirmationKey(account, a, b)] = true
      put(s.records, account, a, b, {
        itemId: a.slice('market-'.length), parentId, want, gen, state: 'send', at: Date.now(), fromSettings: true,
        // Until the GET outcome is durable a crash or failed rename cannot
        // certify that an allow is eligible for the legacy protocol.
        ...(want ? { verifyDigest: true as const } : {}),
        snap: null, legacy: { was: null, wasUnknown: true },
      })
    }),
    annotate: (account, a, b, gen, info) => onRecord(account, a, b, gen, (r, s) => {
      if (r.state !== 'send' || r.legacy.unresolvedRefusal || (info.requireCurrentGen && gen !== generation(s.gens, a, b))) return false
      if (info.proto === 'patch') r.proto = info.proto
      if (info.verifyDigest) r.verifyDigest = true
      else delete r.verifyDigest
      r.parentId = info.parentId
      r.snap = info.snap
      r.legacy = { was: info.was, wasUnknown: info.wasUnknown === true }
    }),
    settle: (account, a, b, gen, result) => onRecord(account, a, b, gen, (r, s) => {
      if (result === 'done' && r.legacy.unresolvedRefusal && gen === generation(s.gens, a, b))
        Object.assign(r, { state: 'review', reason: 'legacy' })
      else if (result === 'done') drop(s.records, account, a, b)
      else Object.assign(r, { state: 'review', reason: result.review })
    }),
    retire: (account, a, b, gen) => onRecord(account, a, b, gen, (r, s) => {
      if (r.legacy.unresolvedRefusal && gen === generation(s.gens, a, b))
        Object.assign(r, { state: 'review', reason: 'legacy' })
      else drop(s.records, account, a, b)
    }),
    fill: (a, patch, seen, account, epoch) => change((s, before) => {
      check(market(a) && dict(patch))
      if (epoch !== undefined && epoch !== (s.epochs?.[a] ?? 0)) return false
      checkGens(seen)
      // Restore installs an entire add-on. Validate the whole item under the
      // same lock as the fill, even when the pending parent is not in patch.
      if (account !== undefined) {
        check(key(account))
        const pending = before.records[account]?.[a] ?? {}
        if (Object.keys(pending).some(b => b !== UNBOUND_LEGACY_REFUSAL ||
          Object.keys(patch).some(pkg => generation(s.gens, a, pkg) === 0))) return false
      }
      let touched = false
      for (const [b, v] of Object.entries(patch)) {
        check(validBasePackage(b) && typeof v === 'boolean' && !(v && SEALED_BASES.has(b)))
        if (generation(s.gens, a, b) !== (Object.hasOwn(seen, b) ? seen[b] : 0) || held(before, a, b)) continue
        if (v && before.choices[a]?.[b] !== undefined) continue
        writeChoice(s, a, b, v)
        touched = true
      }
      if (!touched) return false
    }),
    unsubscribed: (account, a, seen) => change((s, before) => {
      check(key(account) && market(a))
      if (seen !== null) checkGens(seen)
      // A parent generation only changes on confirmation. Advancing it here would
      // lift another account's pending refusal. Invalidate old reads separately.
      ;(s.epochs ??= {})[a] = (s.epochs[a] ?? 0) + 1
      const mine = s.records[account]?.[a] ?? {}
      for (const b of new Set([...Object.keys(before.choices[a] ?? {}), ...Object.keys(mine)])) {
        if (b === UNBOUND_LEGACY_REFUSAL) continue
        // Without a baseline an earlier choice cannot be told from a later one: revoke allows, keep refusals.
        if (seen === null) {
          if (before.choices[a]?.[b] !== false) writeChoice(s, a, b, null)
          if (mine[b]?.want) drop(s.records, account, a, b)
          continue
        }
        if (generation(s.gens, a, b) !== (Object.hasOwn(seen, b) ? seen[b] : 0)) continue
        writeChoice(s, a, b, null)
        if (!mine[b]?.legacy?.unresolvedRefusal || mine[b].gen !== generation(s.gens, a, b)) drop(s.records, account, a, b)
      }
    }),
    importLegacy: (account, notes) => change((s, before) => {
      check(key(account) && Array.isArray(notes))
      for (const n of notes) {
        check(isLegacyGrantNote(n))
        const a = n.slug
        for (const [id, want] of Object.entries(n.want)) {
          const b = legacyGrantBase(n, id) ?? UNBOUND_LEGACY_REFUSAL
          if (Object.hasOwn(s.records[account]?.[a] ?? {}, b)) continue
          const part = Object.hasOwn(n.parts ?? {}, id) ? n.parts![id] : undefined
          const unknown = (part ? part.unknown : n.wasUnknown) === true
          const unreadable = n.here === null || part?.unreadable === true
          const here = n.here && Object.hasOwn(n.here, id) ? n.here[id] : null
          if (b === UNBOUND_LEGACY_REFUSAL) {
            put(s.records, account, a, b, {
              itemId: n.itemId, parentId: id, gen: 0, at: part?.at ?? n.at, want: false,
              state: 'review', reason: 'legacy', snap: null,
              legacy: { was: null, wasUnknown: true, unresolvedRefusal: true },
            })
            continue
          }
          const unresolvedRefusal = !want && (unreadable || here === null || id === '@' + b ||
            (here === true && before.choices[a]?.[b] === undefined))
          const currentGen = generation(s.gens, a, b)
          // A v2 confirmation can now reach the host before the v1 migration.
          if (s.confirmed?.[confirmationKey(account, a, b)]) continue
          const current = before.choices[a]?.[b]
          const failedRefusal = !want && here === true
          const matches = failedRefusal ? current === here : current === want
          if (currentGen === 0 && failedRefusal && matches) writeChoice(s, a, b, false)
          const gen = currentGen === 0 && (matches || unresolvedRefusal) ? currentGen : -1
          put(s.records, account, a, b, {
            itemId: n.itemId, parentId: id, gen, at: part?.at ?? n.at, want, state: 'send', snap: null,
            legacy: {
              was: Object.hasOwn(n.was, id) ? n.was[id] : null,
              wasUnknown: unknown, here, parts: { unknown, unreadable },
              ...(unresolvedRefusal ? { unresolvedRefusal: true as const } : {}),
            },
          })
        }
      }
    }),
    digest: async (a) => {
      check(market(a))
      return (await addonFolderDigest(join(o.home(), 'plugins', a))) ?? null
    },
  }
  /** 改一个拓展的选择(拓展 × 原插件包名)。读不出原来那份 → 拒写(抛)。返回改后的整份。
   *  expect(⑯ 比较后写,12-12):给了就在同一次写里先按读出来的口径比对这几项,全部相等才写;不等 → changed + 此刻的值,
   *  读不出 → unreadable(不抛),都不写(shared/addonDataAccess.ts AddonDataSetResult)。不给 = 与以前逐字相同。 */
  function update(addonId: string, patch: AddonDataPatch): Promise<{ ok: true; choices: AddonDataChoices }>
  function update(addonId: string, patch: AddonDataPatch, expect: AddonDataExpect): Promise<AddonDataSetResult>
  function update(addonId: string, patch: AddonDataPatch, expect?: AddonDataExpect): Promise<AddonDataChoicesRead | AddonDataSetResult> {
    return serial(async (): Promise<AddonDataChoicesRead | AddonDataSetResult> => {
      if (!validAddonId(addonId) || !MARKET_ITEM_ID.test(addonId)) throw new Error('addon data access: bad add-on id (only Store add-ons)')
      const entries = patch === null ? [] : Object.entries(patch)
      for (const [base, value] of entries) {
        if (!validBasePackage(base) || (value !== null && typeof value !== 'boolean')) throw new Error('addon data access: bad choice')
        if (value === true && SEALED_BASES.has(base)) throw new Error(`addon data access: "${base}" keeps credentials in its data; add-ons can't read it`)
      }
      const expected = expect === undefined ? null : Object.entries(expect)
      if (expected) for (const [base, value] of expected) if (!validBasePackage(base) || (value !== null && typeof value !== 'boolean')) throw new Error('addon data access: bad choice')
      // 在原文上只动目标那一行(别的行、这一行里看不懂的键原样留着);读不出 / 形状不对 = 不知道,拒写
      let raw: { v: 1; choices: Record<string, unknown> } & Record<string, unknown>
      let seen: AddonDataChoices
      try {
        const text = await readFile(file(), 'utf8')
        seen = parseAddonDataChoices(text) // 形状核一遍(不对就抛)
        raw = JSON.parse(text)
      } catch (e) {
        if (!isMissing(e)) {
          if (expected) return { ok: false, reason: 'unreadable' }
          throw new Error('addon data access: the saved choices could not be read; not overwriting them')
        }
        raw = { v: 1, choices: {} }
        seen = Object.create(null)
      }
      let full: GrantState | undefined
      try { full = snapshot(raw) } catch {
        notify({ ok: false })
        if (entries.some(([, v]) => v === true)) {
          if (expected) return { ok: false, reason: 'unreadable' }
          throw new Error('addon data access: the saved choices could not be read; not overwriting them')
        }
      }
      if (full) {
        const bases = patch === null ? Object.values(full.records).flatMap((r) => Object.keys(r[addonId] ?? {})) : Object.keys(patch)
        if (bases.some((b) => held(full!, addonId, b))) {
          if (expected) return { ok: false, reason: 'held' }
          throw new Error('addon data access: held')
        }
      }
      // ⑯ 比较后写:渲染层读到的是读出来的口径(封存原插件手写的 true 读出来是 false),比的也是它;都对得上才往下写
      if (expected) {
        const current: Record<string, boolean | null> = {}
        let same = true
        for (const [base, want] of expected) {
          const v = seen[addonId]?.[base]
          current[base] = typeof v === 'boolean' ? v : null
          if (current[base] !== want) same = false
        }
        if (!same) return { ok: false, reason: 'changed', current }
      }
      const was = raw.choices[addonId]
      const row: Record<string, unknown> = was && typeof was === 'object' && !Array.isArray(was) ? { ...(was as Record<string, unknown>) } : {}
      if (patch === null) delete raw.choices[addonId]
      else {
        for (const [base, value] of entries) { if (value === null) delete row[base]; else row[base] = value }
        if (Object.keys(row).length) raw.choices[addonId] = row
        else delete raw.choices[addonId]
      }
      await save(raw, full ? snapshot(raw) : { ok: false })
      return { ok: true, choices: parseAddonDataChoices(JSON.stringify(raw)) }
    })
  }

  /** 拓展 × 原插件包名此刻的选择:true / false / undefined(没表态,或读不出来)。 */
  async function grant(addonId: string, basePackage: string): Promise<boolean | undefined> {
    const r = await read()
    if (!r.ok) return undefined
    const v = r.masked[addonId]?.[basePackage]
    return typeof v === 'boolean' ? v : undefined
  }

  return { read, update, grant, file, ...ops }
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

/** 运行身份是 runtimeId 的那份插件的包名。不是商店装的:运行身份就是包名(effectivePluginId:清单 id,没写合法 id 的回落目录名),
 *  不用扫目录;商店装的(market-<条目 id>):读它的清单 id,读不出 = null(调用方当不知道,不给)。 */
export async function installedPackageOf(home: string, runtimeId: string): Promise<string | null> {
  if (!MARKET_ITEM_ID.test(runtimeId)) return validBasePackage(runtimeId) ? runtimeId : null
  const m = await manifestOf(join(home, 'plugins', runtimeId))
  return m && validBasePackage(m.id) ? m.id : null
}

export interface AddonReadGateInput {
  home: string
  /** 代哪个拓展读(它的运行身份)。没有 = 不是拓展的读,不给。 */
  addonId: unknown
  /** 要读哪个原插件(它的运行身份,和 pluginDataFile / pluginStorage 的 id 同一个)。 */
  baseRuntimeId: string
  /** Directory selected by the desktop loader, including a development copy that shadows an install. */
  baseDir?: string | null
  /** 这是样例 / 适配核对的沙箱实例时:被测的拓展和启动参数里的结论(main.ts 的 SANDBOX)。用户那份 = null。 */
  sandbox: { pluginId: string; samples?: { baseData: boolean; baseDataBy?: Record<string, boolean> } } | null
  grant(addonId: string, basePackage: string): Promise<boolean | undefined>
}
export type AddonReadGate = { ok: true } | { ok: false; reason: 'no-addon' | 'sealed' | 'author-closed' | 'sandbox' | 'not-extended' | 'not-allowed' }

const hasOwn = Object.prototype.hasOwnProperty

/** 主进程代拓展读原插件数据的闸(见文件头)。 */
export async function addonReadAllowed(o: AddonReadGateInput): Promise<AddonReadGate> {
  if (!validAddonId(o.addonId)) return { ok: false, reason: 'no-addon' }
  const addonId = o.addonId
  if (!validBasePackage(o.baseRuntimeId) || SEALED_BASES.has(o.baseRuntimeId)) return { ok: false, reason: 'sealed' }
  const dir = o.baseDir === undefined ? join(o.home, 'plugins', o.baseRuntimeId) : o.baseDir
  const base = dir && await manifestOf(dir)
  if (!base) return { ok: false, reason: 'sealed' }
  const basePkg = MARKET_ITEM_ID.test(o.baseRuntimeId) ? base.id : o.baseRuntimeId
  if (!validBasePackage(basePkg) || SEALED_BASES.has(basePkg)) return { ok: false, reason: 'sealed' }
  if (!authorAllowsAddonData(sanitizeExtensible(base.extensible))) return { ok: false, reason: 'author-closed' }
  const samples = o.sandbox?.samples
  if (o.sandbox && samples) {
    if (addonId !== o.sandbox.pluginId) return { ok: false, reason: 'sandbox' }
    const by = samples.baseDataBy
    if (by && typeof by === 'object') return hasOwn.call(by, basePkg) && by[basePkg] === true ? { ok: true } : { ok: false, reason: 'sandbox' }
    return samples.baseData === true ? { ok: true } : { ok: false, reason: 'sandbox' }
  }
  if (!MARKET_ITEM_ID.test(addonId)) return { ok: true } // 不是商店来的:这份选择不管,照以前(渲染层按「本机做的」判)
  const m = await manifestOf(join(o.home, 'plugins', addonId))
  if (!m || !extendsEntries(m).some((x) => x.id === basePkg)) return { ok: false, reason: 'not-extended' }
  return (await o.grant(addonId, basePkg)) === true ? { ok: true } : { ok: false, reason: 'not-allowed' }
}
