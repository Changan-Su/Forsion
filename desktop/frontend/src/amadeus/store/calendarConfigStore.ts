/** Calendar 视图偏好(按 vault 存 localStorage,不进 vault 文件/不进 git;账号的同步库另以 human/Settings/calendar.db 为真源,
 *  本机这份是镜像,见 calendarSettingsSync):
 *  每个源的事件颜色(手选色 colors + 第一次出现时自动定下的 autoColors)、是否可见、新建事件落入的默认库,以及「日历成员」列映射。
 *  成员制(显式):有 members[dbPath] 才算「在日历中」;旧「有 calendarDate 列即入历」经 migrate 一次性收编。 */
import { create } from 'zustand'
import { isWinRoot, slashRel } from '@amadeus/lib/vaultFiles'
import { diffVaultCfg, type CalMember, type VaultCfg } from './calendarSettingsDoc'
import { createCalendarSettingsSync, type CalendarSettingsSync, type SettingsKey, type SettingsStorage } from './calendarSettingsSync'
import { engineSettingsTransport } from './calendarSettingsIo'
import { resolveCalendarSettingsKey } from './calendarSettingsKey'
import { settingsAccountKeyOf } from '../../../../../tangu-agent/src/contracts/forsionAccount'
import { onAccountWillChange } from '../../services/accountTransition'
import { accountStorageId, homeKind, homeVia, onAccountStorageChanged } from '../../services/engine/targets'

export type { CalMember, VaultCfg } from './calendarSettingsDoc'

export const EVENT_PALETTE = ['#6d8fd6', '#e0925f', '#5aa98b', '#b57bd0', '#d76d8a', '#8a9a5b', '#c99a3f', '#5c9bd1']

interface CalCfgState {
  byVault: Record<string, VaultCfg>
  setColor(vault: string, dbPath: string, color: string): void
  /** 清掉手选色 → 回到自动定下的那个色(不是重新按序号取)。 */
  clearColor(vault: string, dbPath: string): void
  /** 给这一列来源里还没定色的定色并存下(只在出现新路径时写一次)。paths = 此刻的一整列来源,按图例顺序。
   *  seed = 这一列已经到齐、可以做升级播种;库还没播种而 seed 为假时什么都不做(到齐前照旧按序号显示)。 */
  ensureColors(vault: string, paths: readonly string[], seed: boolean): void
  toggleHidden(vault: string, dbPath: string): void
  setDefault(vault: string, dbPath: string): void
  /** 加入日历 / 更新列映射(同一动作:写入即成员)。auto = 不是用户手势(插件 ensureMember):随账号走的库上只补不覆盖。 */
  addMember(vault: string, dbPath: string, dateCol: string, checkboxCol?: string, opts?: { auto?: boolean }): boolean
  /** 移出日历(不删库文件,仅撤成员)。 */
  removeMember(vault: string, dbPath: string): void
  /** 一次性迁移:把 seeds 里尚未登记的库补为成员,并置 migrated 标记。 */
  migrate(vault: string, seeds: Array<{ dbPath: string; dateCol: string; checkboxCol?: string }>): void
  /** .db 文件改名后迁移颜色/自动色/隐藏/默认库/成员五处 dbPath 键,防配置静默丢失。 */
  migratePath(vault: string, oldPath: string, newPath: string): void
  migrateRetiredCalendarKeys(vault: string, account: string, mirror: string, cloud: string, paths: readonly string[]): void
}

const KEY = 'amadeus.calendar.cfg'
/** 读不出来的那份原文另存到这里(见 loadAll)。 */
const ACCOUNT_MIRROR_PREFIX = `${KEY}.account.mirror.`
export const calendarMirrorKey = (acct: string, root: string): string =>
  ACCOUNT_MIRROR_PREFIX + encodeURIComponent(JSON.stringify([acct, root]))
const scopes = new Map<string, string | null>()
const deviceSlots = new Set<string>()
const deviceMirrorKey = (vault: string): string => `${KEY}.device.${encodeURIComponent(vault)}`
const pendingActions = new Map<string, Array<() => void>>()
const rootsAtStart = new Set<string>()
const loadFailed = new Set<string>()
const writeBlocked = new Set<string>()
const runningInHost = (): boolean => typeof window !== 'undefined' && !!window.tangu?.authStatus && !window.tangu.unitPage
let identity: string | null | undefined
let accountKey: string | null = null
let accountGeneration = 0
let accountTransitionGeneration = 0
let identityReady = Promise.resolve()
let awaitingRelay = false
const storageKey = (vault: string): string => {
  const acct = scopes.get(vault)
  return acct ? calendarMirrorKey(acct, vault) : deviceSlots.has(vault) ? deviceMirrorKey(vault) : KEY
}
type Cfg = Record<string, VaultCfg>
const emptyVc = (): VaultCfg => ({ colors: {}, hidden: [], defaultDbPath: null, members: {} })
/** 叠加源的合成路径(`agent://…` / `ics://…` / `human://…` / `mdnote://…` / `otherside:<另一侧根>/…`):不是库内相对路径,原样比对。 */
const SYNTHETIC = /^(?:[a-z][a-z0-9+.-]*:\/\/|otherside:)/i
// Windows 老版本按 `a\b.db` 记的配置:读进来换成 `/`(库根就是键),不然这些库从日历里掉出去,颜色 / 默认库全丢。
// 合成路径不换:`otherside:` 后面跟的是另一侧的绝对根,换了斜杠就和运行时的路径对不上(自动色每次启动都会重定)。
const slashCfg = (vault: string, v: VaultCfg): VaultCfg => {
  const rel = (p: string): string => (SYNTHETIC.test(p) ? p : slashRel(p, vault))
  const keys = <T>(o: Record<string, T> | undefined): Record<string, T> | undefined =>
    o && Object.fromEntries(Object.entries(o).map(([k, x]) => [rel(k), x]))
  const auto = keys(v.autoColors)
  return {
    ...v,
    colors: keys(v.colors) ?? {},
    ...(auto ? { autoColors: auto } : {}), // 没播种过就别凭空造出这个键(有键 = 已播种)
    hidden: Array.isArray(v.hidden) ? v.hidden.map(rel) : [],
    defaultDbPath: typeof v.defaultDbPath === 'string' ? rel(v.defaultDbPath) : v.defaultDbPath ?? null,
    members: keys(v.members) as VaultCfg['members'],
  }
}
/** 读盘。没有这个键 = 空(ok);取不到 / 解析不了 / 不是对象 = 不知道(ok:false),**不能当空**。 */
const readAll = (key = KEY): { ok: true; all: Cfg } | { ok: false; raw: string | null } => {
  if (typeof localStorage === 'undefined') return { ok: true, all: {} } // 没有存储的环境(node 单测):本来就什么都存不下
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
    if (raw === null) return { ok: true, all: {} }
    const all = JSON.parse(raw) as Cfg
    if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error('not an object')
    if (key.startsWith(ACCOUNT_MIRROR_PREFIX)) {
      for (const [vault, v] of Object.entries(all)) {
        if (!v || !isObj(v.colors) || !Array.isArray(v.hidden) || !isObj(v.members) || typeof v.owner !== 'string'
          || calendarMirrorKey(v.owner, vault) !== key) throw new Error('invalid account mirror')
      }
    }
    return { ok: true, all: Object.fromEntries(Object.entries(all).map(([vault, v]) => [vault, isWinRoot(vault) && v ? slashCfg(vault, v) : v])) }
  } catch {
    return { ok: false, raw }
  }
}
/** 把读不出来的那份原文挪到旁边(留着可恢复)。挪成了才允许覆盖主键;取都取不到 / 配额满 → false。 */
const stash = (key: string, raw: string | null): boolean => {
  if (raw === null) return false
  try {
    localStorage.setItem(`${key}.unreadable`, raw)
    return true
  } catch {
    return false
  }
}
const loadAll = (): Cfg => {
  if (runningInHost() || accountStorageId()) return {}
  const r = readAll()
  if (r.ok) return Object.fromEntries(Object.entries(r.all).filter(([, v]) => v && !v.owner))
  loadFailed.add(KEY)
  if (!stash(KEY, r.raw)) writeBlocked.add(KEY)
  console.warn('[amadeus] 日历设置读不出来,按「不知道」处理')
  return {}
}
const writeAll = (m: Cfg, key: string): boolean => {
  if (writeBlocked.has(key)) return false
  try {
    localStorage.setItem(key, JSON.stringify(m))
    return true
  } catch {
    return false
  }
}
/** Persist only the changed vault. Other windows can be editing a different vault or account. */
const persist = (vault: string, value: VaultCfg, moved?: { from: string; to: string }): boolean => {
  const key = storageKey(vault)
  const acct = scopes.get(vault)
  const mine = acct ? { ...value, owner: acct } : value
  const disk = readAll(key)
  if (!disk.ok) {
    if (acct) loadFailed.add(key)
    else if (stash(key, disk.raw)) return writeAll({ [vault]: mine }, key)
    return false
  }
  const saved = disk.all[vault]
  const auto = { ...(saved?.owner === mine.owner ? saved?.autoColors : undefined), ...mine.autoColors }
  if (moved && moved.from in auto && !(moved.from in (mine.autoColors ?? {}))) {
    if (!(moved.to in (mine.autoColors ?? {}))) auto[moved.to] = auto[moved.from]
    delete auto[moved.from]
  }
  return writeAll({ ...disk.all, [vault]: { ...mine, ...(Object.keys(auto).length ? { autoColors: auto } : {}) } }, key)
}
// 归一:旧持久化数据可能没有 members 键,取用前补空,免下游 members[...] 崩。
const vc = (m: Record<string, VaultCfg>, vault: string): VaultCfg => {
  const v = m[vault]
  return v ? { ...v, members: v.members ?? {} } : emptyVc()
}
const member = (dateCol: string, checkboxCol?: string): CalMember => (checkboxCol ? { dateCol, checkboxCol } : { dateCol })

/** 定色(纯函数):给 paths 里还没有自动色的来源定色,返回新的整张 autoColors;没有要定的 → null。
 *  · 还没播种(没有 autoColors):seed 为真才播,按老规则「排第几个取第几个色」存下这一整列 —— 升级那一刻屏幕上的颜色原样留住;
 *  · 播种之后:新来源取这一列里此刻用得最少的调色板色(手选色也算在用),并列按调色板顺序。已有的一律不动。 */
export function planAutoColors(
  cfg: { colors?: Record<string, string>; autoColors?: Record<string, string> } | null | undefined,
  paths: readonly string[],
  seed: boolean,
): Record<string, string> | null {
  const n = EVENT_PALETTE.length
  const stored = cfg?.autoColors
  if (!stored) {
    if (!seed) return null
    const out: Record<string, string> = {}
    paths.forEach((p, i) => { if (typeof out[p] !== 'string') out[p] = EVENT_PALETTE[i % n] })
    return out
  }
  if (paths.every((p) => typeof stored[p] === 'string')) return null
  const out = { ...stored }
  const used = EVENT_PALETTE.map(() => 0)
  for (const p of new Set(paths)) {
    const shown = cfg?.colors?.[p] ?? out[p]
    const at = typeof shown === 'string' ? EVENT_PALETTE.indexOf(shown.toLowerCase()) : -1
    if (at >= 0) used[at]++
  }
  for (const p of paths) {
    if (typeof out[p] === 'string') continue
    const at = used.indexOf(Math.min(...used))
    out[p] = EVENT_PALETTE[at]
    used[at]++ // 新来源已经有手选色时(少见),备着的这个自动色也占名额:清掉手选色回到它时不和同批的别的来源撞
  }
  return out
}

/** 对随账号走的库(或还不知道是不是)把这次改动记成单项改动,交给 calendarSettingsSync 排队落共享文件;留本机的库在那边直接返回。
 *  在 set 之后调(不在 set 的回调里):那边可能要读 store。auto = 不是用户手势(迁移 / 定色 / ensureMember):只补不覆盖。 */
const noteChange = (vault: string, prev: VaultCfg | undefined, auto: boolean, inferred = false): boolean => {
  const next = useCalendarConfig.getState().byVault[vault]
  if (!vault || !next || next === prev) return false
  return calendarSettingsSync.record(vault, diffVaultCfg(prev, next, auto), { inferred })
}

export const useCalendarConfig = create<CalCfgState>((set, get) => {
  /** 包一层:动作本身照旧同步算整份 next、写镜像;算完再把前后差交给共享那半。 */
  const tracked = (vault: string, auto: boolean, fn: (s: CalCfgState) => Partial<CalCfgState> | CalCfgState, inferred = false): boolean => {
    if (!vault) return false
    observeCalendarIdentity()
    if (!scopes.has(vault) && (runningInHost() || identity)) {
      if (identity === null) activateScope(vault, { kind: 'local' })
      else {
        if (identity) {
          const pending = JSON.stringify([identity, vault])
          const actions = pendingActions.get(pending) ?? []
          actions.push(() => tracked(vault, auto, fn, inferred))
          pendingActions.set(pending, actions)
        }
        void calendarSettingsSync.tick(vault)
        return false
      }
    }
    const prev = get().byVault[vault]
    set(fn)
    return noteChange(vault, prev, auto, inferred)
  }
  return {
  byVault: loadAll(),
  setColor: (vault, dbPath, color) =>
    tracked(vault, false, (s) => {
      const cur = vc(s.byVault, vault)
      const next = { ...s.byVault, [vault]: { ...cur, colors: { ...cur.colors, [dbPath]: color } } }
      persist(vault, next[vault])
      return { byVault: next }
    }),
  clearColor: (vault, dbPath) =>
    tracked(vault, false, (s) => {
      const cur = vc(s.byVault, vault)
      const colors = { ...cur.colors }
      delete colors[dbPath]
      const next = { ...s.byVault, [vault]: { ...cur, colors } }
      persist(vault, next[vault])
      return { byVault: next }
    }),
  ensureColors: (vault, paths, seed) =>
    tracked(vault, true, (s) => {
      if (!vault) return s
      const cur = s.byVault[vault]
      if (!planAutoColors(cur, paths, seed)) return s // 没有新来源:不读盘、不落盘、不换引用(调用方挂在 store 订阅上,必须幂等)
      if (calendarSettingsSync.isShared(vault)) {
        // 随账号走的库,内存是共享那份投出来的:本机镜像只写不读 —— 盘上的旧镜像(别的窗口 / 合并前的本机色)不许盖回共享定下的色。
        // 定下的色以 setIfAbsent 进队列:另一台先播种了,重放时让它赢,内存随后换成共享那份(变一次色,不来回跳)。
        const auto = planAutoColors(cur, paths, seed) ?? cur?.autoColors ?? {}
        const next = { ...s.byVault, [vault]: { ...vc(s.byVault, vault), autoColors: auto } }
        persist(vault, next[vault])
        return { byVault: next }
      }
      // 这是唯一一处不由用户手势触发的写:别的窗口(同一份 localStorage)可能先定过色、用户也可能刚在那边改过设置 ——
      // 以盘上那份为底,盘上已有的色照用,只补盘上也没有的;落盘只动 autoColors 一个字段。
      const key = storageKey(vault)
      const disk = readAll(key)
      const saved = disk.ok ? disk.all[vault] : undefined
      const diskVc = saved?.owner === scopes.get(vault) || !saved?.owner ? saved : undefined
      const known = cur?.autoColors || diskVc?.autoColors ? { ...cur?.autoColors, ...diskVc?.autoColors } : undefined
      const auto = planAutoColors({ colors: cur?.colors, autoColors: known }, paths, seed) ?? known ?? {}
      const mine = { ...vc(s.byVault, vault), autoColors: auto }
      const next = { ...s.byVault, [vault]: mine }
      if (disk.ok) writeAll({ ...disk.all, [vault]: { ...(diskVc ?? mine), autoColors: auto } }, key)
      else if (scopes.get(vault)) loadFailed.add(key)
      else if (stash(key, disk.raw)) writeAll({ [vault]: mine }, key) // 盘上那份读不出来 = 不知道:原文另存了才盖,否则只留在内存里
      return { byVault: next }
    }),
  toggleHidden: (vault, dbPath) =>
    tracked(vault, false, (s) => {
      const cur = vc(s.byVault, vault)
      const hidden = cur.hidden.includes(dbPath) ? cur.hidden.filter((x) => x !== dbPath) : [...cur.hidden, dbPath]
      const shown = new Set(cur.shownCloudCalendars)
      if (dbPath.startsWith('otherside:cloud://')) {
        if (cur.hidden.includes(dbPath)) shown.add(dbPath)
        else shown.delete(dbPath)
      }
      const next = { ...s.byVault, [vault]: {
        ...cur, hidden, ...(cur.shownCloudCalendars || shown.size ? { shownCloudCalendars: [...shown] } : {}),
      } }
      persist(vault, next[vault])
      return { byVault: next }
    }),
  setDefault: (vault, dbPath) =>
    tracked(vault, false, (s) => {
      const cur = vc(s.byVault, vault)
      const next = { ...s.byVault, [vault]: { ...cur, defaultDbPath: dbPath } }
      persist(vault, next[vault])
      return { byVault: next }
    }),
  addMember: (vault, dbPath, dateCol, checkboxCol, opts) => {
    let saved = false
    const queued = tracked(vault, !!opts?.auto, (s) => {
      const cur = vc(s.byVault, vault)
      const next = { ...s.byVault, [vault]: { ...cur, members: { ...cur.members, [dbPath]: member(dateCol, checkboxCol) } } }
      saved = persist(vault, next[vault])
      return { byVault: next }
    })
    return saved || queued
  },
  removeMember: (vault, dbPath) =>
    tracked(vault, false, (s) => {
      const cur = vc(s.byVault, vault)
      const members = { ...cur.members }
      delete members[dbPath]
      const next = { ...s.byVault, [vault]: { ...cur, members } }
      persist(vault, next[vault])
      return { byVault: next }
    }),
  migrate: (vault, seeds) =>
    tracked(vault, true, (s) => {
      const cur = vc(s.byVault, vault)
      if (cur.migrated) return s
      const members = { ...cur.members }
      for (const sd of seeds) if (!members[sd.dbPath]) members[sd.dbPath] = member(sd.dateCol, sd.checkboxCol)
      const next = { ...s.byVault, [vault]: { ...cur, members, migrated: true } }
      persist(vault, next[vault])
      return { byVault: next }
    }, true),
  migratePath: (vault, oldPath, newPath) =>
    tracked(vault, false, (s) => {
      const cur = s.byVault[vault]
      if (!cur) return s
      const colors = { ...cur.colors }
      if (oldPath in colors) {
        colors[newPath] = colors[oldPath]
        delete colors[oldPath]
      }
      const members = { ...(cur.members ?? {}) }
      if (oldPath in members) {
        members[newPath] = members[oldPath]
        delete members[oldPath]
      }
      // 自动色跟着走(改了名还是原来的颜色);新名字上若留着别的表的旧色,以被改名的这份为准。没播种过就不造这个键。
      const autoColors = cur.autoColors && { ...cur.autoColors }
      if (autoColors && oldPath in autoColors) {
        autoColors[newPath] = autoColors[oldPath]
        delete autoColors[oldPath]
      }
      const next = {
        ...s.byVault,
        [vault]: {
          ...cur,
          colors,
          ...(autoColors ? { autoColors } : {}),
          hidden: cur.hidden.map((x) => (x === oldPath ? newPath : x)),
          defaultDbPath: cur.defaultDbPath === oldPath ? newPath : cur.defaultDbPath,
          members,
        },
      }
      persist(vault, next[vault], { from: oldPath, to: newPath })
      return { byVault: next }
    }),
  migrateRetiredCalendarKeys: (vault, account, mirror, cloud, paths) => {
    observeCalendarIdentity()
    if (!scopes.has(vault) && (runningInHost() || identity)) {
      if (identity) {
        const key = JSON.stringify([identity, vault])
        const actions = pendingActions.get(key) ?? []
        actions.push(() => get().migrateRetiredCalendarKeys(vault, account, mirror, cloud, paths))
        pendingActions.set(key, actions)
      }
      void calendarSettingsSync.tick(vault)
      return
    }
    set((s) => {
      // Only copy confirmed keys from readable preferences. Use the latest disk
      // values so a setting changed in another window wins over a migration.
      const key = storageKey(vault)
      const disk = readAll(key)
      if (!disk.ok || !disk.all[vault]) return s
      const raw = disk.all[vault]
      if (raw.owner && raw.owner !== scopes.get(vault)) return s
      const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')
      if (!isObj(raw) || (raw.hidden !== undefined && !stringList(raw.hidden))
          || (raw.shownCloudCalendars !== undefined && !stringList(raw.shownCloudCalendars))
          || (raw.colors !== undefined && !isObj(raw.colors)) || (raw.autoColors !== undefined && !isObj(raw.autoColors))
          || (raw.retiredMirrorCalendars !== undefined && !isObj(raw.retiredMirrorCalendars))) return s
      const current = saneVc(raw)!
      const migration = JSON.stringify([account, mirror, cloud])
      const recorded = current.retiredMirrorCalendars?.[migration]
      if (recorded !== undefined && !stringList(recorded)) return s
      const migrated = new Set(recorded)
      const count = migrated.size
      const hidden = new Set(current.hidden)
      const shown = new Set(current.shownCloudCalendars)
      const colors = { ...current.colors }
      const autoColors = current.autoColors && { ...current.autoColors }
      for (const path of paths) {
        if (migrated.has(path)) continue
        const from = `otherside:${mirror}/${path}`
        const to = `otherside:${cloud}/${path}`
        if (!hidden.has(from) && !Object.hasOwn(colors, from) && (!autoColors || !Object.hasOwn(autoColors, from))) continue
        if (hidden.has(from) && !shown.has(to)) hidden.add(to)
        if (Object.hasOwn(colors, from) && !Object.hasOwn(colors, to)) colors[to] = colors[from]!
        if (autoColors && Object.hasOwn(autoColors, from) && !Object.hasOwn(autoColors, to)) autoColors[to] = autoColors[from]!
        migrated.add(path)
      }
      if (count === migrated.size) return s
      const migratedVault = {
        ...current, colors, hidden: [...hidden], ...(autoColors ? { autoColors } : {}),
        retiredMirrorCalendars: { ...current.retiredMirrorCalendars, [migration]: [...migrated] },
      }
      if (!writeAll({ ...disk.all, [vault]: migratedVault }, key)) return s
      const next = calendarSettingsSync.projectMirror(vault, migratedVault) ?? migratedVault
      return { byVault: { ...s.byVault, [vault]: next } }
    })
  },
  }
})

/** 共享那半(缺省实例):桌面问本机引擎、网页 / 手机问 server。内存换成共享那份时走 applyVc —— 照写镜像,不再记改动。 */
/** localStorage → 同步那半要的存储(按前缀列键:挂起改动一条一个键)。每次现取 localStorage(单测会换掉全局)。 */
const browserStorage = (): SettingsStorage => ({
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
  keys: () => {
    const out: string[] = []
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k !== null) out.push(k) }
    return out
  },
})
function activateScope(root: string, key: SettingsKey): void {
  if (key.kind === 'unknown') return
  // Even a library without a confirmed cloud counterpart must keep its
  // preferences under the signed-in account and the current vault.
  const acct = key.kind === 'sync' ? key.acct : accountKey
  if (scopes.has(root) && scopes.get(root) === acct) return
  scopes.set(root, acct)
  if (!acct) {
    const legacy = readAll()
    const device = readAll(deviceMirrorKey(root))
    if ((legacy.ok && legacy.all[root]?.owner) || (device.ok && device.all[root])) deviceSlots.add(root)
  }
  const slot = storageKey(root)
  const disk = readAll(slot)
  const v = disk.ok ? saneVc(disk.all[root]) : null
  const saved = v && (acct ? v.owner === acct : !v.owner) ? v : undefined
  if (!disk.ok || (disk.all[root] !== undefined && !v)) loadFailed.add(slot)
  if (saved && acct) rootsAtStart.add(slot)
  const next = { ...useCalendarConfig.getState().byVault }
  if (saved) next[root] = saved
  else if (acct) next[root] = { ...emptyVc(), owner: acct }
  else delete next[root]
  useCalendarConfig.setState({ byVault: next })
  const pending = JSON.stringify([identity, root])
  const actions = pendingActions.get(pending)
  pendingActions.delete(pending)
  for (const run of actions ?? []) run()
}

function setCalendarIdentity(next: string | null | undefined): void {
  if (next === identity) return
  identity = next
  accountKey = null
  const generation = ++accountGeneration
  calendarSettingsSync.invalidate()
  scopes.clear()
  useCalendarConfig.setState({ byVault: {} })
  identityReady = next ? Promise.resolve().then(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(next))).then((digest) => {
    if (generation === accountGeneration) accountKey = settingsAccountKeyOf(new Uint8Array(digest))
  }).catch(() => {}) : Promise.resolve()
  calendarSettingsSync.refresh()
}

function observeCalendarIdentity(): void {
  if (awaitingRelay) return
  const next = accountStorageId()
  if (next) setCalendarIdentity(next)
  else if (identity) setCalendarIdentity(runningInHost() ? undefined : null)
}

async function refreshCalendarIdentity(): Promise<void> {
  if (awaitingRelay) return
  observeCalendarIdentity()
  if (identity !== undefined || !runningInHost()) return
  const generation = accountGeneration
  try {
    const status = await window.tangu!.authStatus!()
    if (generation === accountGeneration && !awaitingRelay && status?.loggedIn === false) setCalendarIdentity(null)
  } catch { /* Leave the identity unresolved. */ }
}

export const calendarSettingsSync: CalendarSettingsSync = createCalendarSettingsSync({
  io: engineSettingsTransport,
  storage: typeof localStorage === 'undefined' ? null : browserStorage(),
  prepare: async () => { await refreshCalendarIdentity(); await identityReady },
  resolveKey: async (root) => {
    const generation = accountGeneration
    if (identity === null || (identity === undefined && !runningInHost() && !accountStorageId())) return { kind: 'local' }
    if (!accountKey) return { kind: 'unknown' }
    const resolved = await resolveCalendarSettingsKey(root)
    if (generation !== accountGeneration) return { kind: 'unknown' }
    return resolved.kind === 'sync'
      ? resolved.acct === identity ? { kind: 'sync', acct: accountKey } : { kind: 'unknown' }
      : resolved
  },
  activate: activateScope,
  account: () => !awaitingRelay && identity && accountStorageId() === identity ? accountKey : null,
  remote: () => { try { return homeKind() !== 'local' } catch { return true } },
  localTrusted: (root) => !loadFailed.has(storageKey(root)),
  hadLocalAtStart: (root) => rootsAtStart.has(storageKey(root)),
  getVc: (root) => useCalendarConfig.getState().byVault[root],
  applyVc: (root, v) => {
    persist(root, v)
    useCalendarConfig.setState((s) => ({ byVault: { ...s.byVault, [root]: v } }))
  },
})

// A newly activated account can have an empty placeholder until its shared settings arrive.
export function calendarDefaultKnown(vault: string): boolean {
  const slot = storageKey(vault)
  return scopes.has(vault) && !loadFailed.has(slot) &&
    (rootsAtStart.has(slot) || calendarSettingsSync.sourceKnown(vault))
}

const SCOPE_WAIT_MS = 10_000

/** Submit against a settled account and vault, without waiting for the settings
 * endpoint. The current mirror or its persisted queue can accept edits offline. */
export async function saveCalendarMember(
  vault: string, path: string, dateCol: string, checkboxCol: string | undefined, signal: AbortSignal,
): Promise<boolean> {
  if (!vault || signal.aborted) return false
  observeCalendarIdentity()
  const initial = identity
  const transition = accountTransitionGeneration
  const current = (): boolean => !signal.aborted && transition === accountTransitionGeneration &&
    (initial === undefined || initial === identity)
  if (!scopes.has(vault)) {
    const ready = await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean): void => {
        clearTimeout(timer)
        unsubscribe()
        release()
        signal.removeEventListener('abort', abort)
        resolve(ok)
      }
      const abort = (): void => finish(false)
      const check = (): void => {
        if (!current()) finish(false)
        else if (scopes.has(vault)) finish(true)
      }
      const timer = setTimeout(abort, SCOPE_WAIT_MS)
      const release = calendarSettingsSync.acquire(() => vault)
      const unsubscribe = useCalendarConfig.subscribe(check)
      signal.addEventListener('abort', abort, { once: true })
      check()
    })
    if (!ready) return false
  }
  observeCalendarIdentity()
  if (!current() || !scopes.has(vault)) return false
  return useCalendarConfig.getState().addMember(vault, path, dateCol, checkboxCol)
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const saneVc = (v: unknown): VaultCfg | null => {
  if (!isObj(v)) return null
  const o = v as Partial<VaultCfg>
  return {
    ...o,
    colors: isObj(o.colors) ? (o.colors as VaultCfg['colors']) : {},
    hidden: Array.isArray(o.hidden) ? o.hidden : [],
    defaultDbPath: typeof o.defaultDbPath === 'string' ? o.defaultDbPath : null,
    members: isObj(o.members) ? (o.members as VaultCfg['members']) : {},
  }
}

/** A storage event may update only a vault in this window's current scope. */
export function onCalendarCfgStorage(key: string | null): void {
  if (!key || (key !== KEY && !key.startsWith(ACCOUNT_MIRROR_PREFIX) && !key.startsWith(`${KEY}.device.`))) return
  observeCalendarIdentity()
  const r = readAll(key)
  if (!r.ok) return
  const updates: Cfg = {}
  for (const [vault, v] of Object.entries(r.all)) {
    if (storageKey(vault) !== key || (!scopes.has(vault) && (runningInHost() || identity))) continue
    const saved = saneVc(v)
    const acct = scopes.get(vault)
    if (!saved || (acct ? saved.owner !== acct : !!saved.owner)) continue
    updates[vault] = saved
  }
  if (!Object.keys(updates).length) return
  writeBlocked.delete(key)
  if (loadFailed.delete(key) && key !== KEY) rootsAtStart.add(key)
  for (const [vault, saved] of Object.entries(updates)) {
    if (calendarSettingsSync.isShared(vault)) calendarSettingsSync.onMirrorChanged(vault, saved)
    else useCalendarConfig.setState((s) => ({ byVault: { ...s.byVault, [vault]: saved } }))
  }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => onCalendarCfgStorage(e.key))
  onAccountWillChange(() => {
    accountTransitionGeneration++
    awaitingRelay = true
    setCalendarIdentity(undefined)
  })
  window.tangu?.onAuthChanged?.(({ loggedIn }) => {
    if (homeVia() !== 'local') { queueMicrotask(() => { void refreshCalendarIdentity() }); return }
    awaitingRelay = true
    setCalendarIdentity(loggedIn ? undefined : null)
  })
  onAccountStorageChanged(() => {
    awaitingRelay = false
    void refreshCalendarIdentity()
  })
}

/** 手选色 → 自动定下的色 → 都没有(这个库还没播种 / 新来源还没轮到定色的那一拍)才按序号取调色板。 */
export const colorForDb = (vault: string, byVault: Cfg, dbPath: string, dbIndex: number): string => {
  const v = byVault[vault]
  return v?.colors?.[dbPath] ?? v?.autoColors?.[dbPath] ?? EVENT_PALETTE[dbIndex % EVENT_PALETTE.length]
}
/** 这个库的来源颜色播种过没有(有 autoColors 键 = 播过)。 */
export const colorsSeeded = (vault: string, byVault: Cfg): boolean => !!byVault[vault]?.autoColors
export const isHidden = (vault: string, byVault: Cfg, dbPath: string): boolean =>
  byVault[vault]?.hidden.includes(dbPath) ?? false
export const defaultDbPath = (vault: string, byVault: Cfg): string | null => byVault[vault]?.defaultDbPath ?? null
/** A chat may be opened before any calendar view has activated the account mirror. Read the local star without
 * starting settings sync, seeding defaults or changing the active vault. undefined means the star is unknown. */
export async function readCalendarStar(vault: string): Promise<string | null | undefined> {
  const account = accountStorageId()
  if (awaitingRelay || (!account && runningInHost() && identity !== null)) return undefined
  const owner = account ? settingsAccountKeyOf(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(account)))) : null
  if (account !== accountStorageId() || awaitingRelay) return undefined
  const slot = owner ? calendarMirrorKey(owner, vault) : storageKey(vault)
  if (loadFailed.has(slot)) return undefined
  const disk = readAll(slot)
  if (!disk.ok) return undefined
  const saved = disk.all[vault]
  const active = useCalendarConfig.getState().byVault[vault]
  for (const value of [saved, active]) {
    if (value !== undefined && (!isObj(value) || (value.owner ?? null) !== owner ||
        (value.defaultDbPath !== null && (typeof value.defaultDbPath !== 'string' || !value.defaultDbPath.trim())))) return undefined
  }
  // An account scope can publish an empty placeholder before its first settings read.
  if (owner && !saved && !calendarSettingsSync.isShared(vault) && (!active || scopes.has(vault))) return undefined
  if (active && saved && active.defaultDbPath !== saved.defaultDbPath) return undefined
  return (active ?? saved)?.defaultDbPath ?? null
}
export const memberOf = (vault: string, byVault: Cfg, dbPath: string): CalMember | undefined =>
  byVault[vault]?.members?.[dbPath]
export const isMigrated = (vault: string, byVault: Cfg): boolean => byVault[vault]?.migrated ?? false
